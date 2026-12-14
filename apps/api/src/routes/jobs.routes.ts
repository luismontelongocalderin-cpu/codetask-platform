import crypto from "node:crypto";
import path from "node:path";
import { Router } from "express";
import multer from "multer";
import {
  ALLOWED_IMAGE_MIME_TYPES,
  detectImageMimeFromMagicBytes,
  type JobStatus,
} from "@codetask/shared";
import {
  getEnv,
  logger,
  prisma,
  type JobQueueProducer,
  type StorageProvider,
  type TelegramService,
} from "@codetask/core";
import { requireAuth, type AuthenticatedRequest } from "../middleware/auth.js";

const ALLOWED_MIME_SET = new Set<string>(ALLOWED_IMAGE_MIME_TYPES);

export interface JobsRouterDeps {
  storage: StorageProvider;
  queue: JobQueueProducer;
  telegram: TelegramService;
}

export function createJobsRouter(deps: JobsRouterDeps): Router {
  const router = Router();
  const env = getEnv();

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      files: env.MAX_IMAGES_PER_JOB,
      fileSize: env.MAX_IMAGE_SIZE_MB * 1024 * 1024,
    },
  });

  /**
   * POST /api/jobs
   * 1. Receives 1..N photographs
   * 2. Validates MIME type AND real file magic bytes
   * 3. Stores images privately in S3-compatible storage
   * 4. Creates Job + JobImage + JobEvent records in PostgreSQL (locked to fixed repo config)
   * 5. Enqueues job in BullMQ
   * 6. Returns job ID immediately without waiting for Gemini
   */
  router.post("/", requireAuth, (req, res, next) => {
    upload.array("images", env.MAX_IMAGES_PER_JOB)(req, res, (uploadErr) => {
      if (uploadErr) {
        if (uploadErr instanceof multer.MulterError) {
          if (uploadErr.code === "LIMIT_FILE_SIZE") {
            res.status(413).json({
              error: `Cada fotografía debe pesar menos de ${env.MAX_IMAGE_SIZE_MB} MB.`,
            });
            return;
          }
          if (uploadErr.code === "LIMIT_FILE_COUNT") {
            res.status(400).json({
              error: `Máximo ${env.MAX_IMAGES_PER_JOB} fotografías por trabajo.`,
            });
            return;
          }
        }
        res.status(400).json({ error: "Error al procesar los archivos subidos." });
        return;
      }
      next();
    });
  }, async (req: AuthenticatedRequest, res, next) => {
    try {
      const files = (req.files as Express.Multer.File[] | undefined) ?? [];
      if (files.length === 0) {
        res.status(400).json({ error: "Debes adjuntar al menos una fotografía del ejercicio." });
        return;
      }

      // Strictly validate each uploaded file using real magic bytes (defeats spoofed Content-Type)
      const validatedFiles: Array<{
        buffer: Buffer;
        mimeType: string;
        originalName: string;
      }> = [];

      for (const file of files) {
        const detectedMime = detectImageMimeFromMagicBytes(file.buffer);
        if (!detectedMime || !ALLOWED_MIME_SET.has(detectedMime)) {
          res.status(400).json({
            error: `El archivo "${file.originalname}" no es una imagen válida (JPG, PNG, WebP o HEIC).`,
          });
          return;
        }
        const safeOriginalName = path.basename(file.originalname || "foto.jpg").slice(0, 120);
        validatedFiles.push({
          buffer: file.buffer,
          mimeType: detectedMime,
          originalName: safeOriginalName,
        });
      }

      // Repository is strictly fixed by backend environment variables (mobile cannot change it)
      const repoConfig = await prisma.repositoryConfig.upsert({
        where: {
          owner_repo: {
            owner: env.GITHUB_OWNER,
            repo: env.GITHUB_REPO,
          },
        },
        update: {
          baseBranch: env.GITHUB_BASE_BRANCH,
          active: true,
        },
        create: {
          owner: env.GITHUB_OWNER,
          repo: env.GITHUB_REPO,
          baseBranch: env.GITHUB_BASE_BRANCH,
          active: true,
        },
      });

      const userId = req.user!.id;
      const skipGitHub = String(req.body?.skipGitHub ?? "").toLowerCase() === "true";
      const idempotencyKey = crypto.randomUUID();
      const expiresAt = new Date(Date.now() + env.IMAGE_RETENTION_HOURS * 3600 * 1000);

      // Upload images privately before creating the queued job
      const uploadedImages: Array<{
        storageKey: string;
        originalName: string;
        mimeType: string;
        sizeBytes: number;
        sha256: string;
      }> = [];

      try {
        for (let i = 0; i < validatedFiles.length; i++) {
          const item = validatedFiles[i]!;
          const ext = item.mimeType.split("/")[1] || "jpg";
          const storageKey = `jobs/${userId}/${idempotencyKey}/${i + 1}-${crypto.randomBytes(6).toString("hex")}.${ext}`;
          const stored = await deps.storage.putObject(storageKey, item.buffer, item.mimeType);
          uploadedImages.push({
            storageKey: stored.key,
            originalName: item.originalName,
            mimeType: item.mimeType,
            sizeBytes: stored.sizeBytes,
            sha256: stored.sha256,
          });
        }
      } catch (uploadFailure) {
        // Clean up any partial uploads
        await Promise.allSettled(
          uploadedImages.map((img) => deps.storage.deleteObject(img.storageKey))
        );
        throw uploadFailure;
      }

      const job = await prisma.job.create({
        data: {
          userId,
          repositoryConfigId: repoConfig.id,
          title: `Ejercicio (${uploadedImages.length} ${uploadedImages.length === 1 ? "foto" : "fotos"})`,
          status: "RECEIVED",
          skipGitHub,
          idempotencyKey,
          images: {
            create: uploadedImages.map((img) => ({
              ...img,
              expiresAt,
            })),
          },
          events: {
            create: {
              status: "RECEIVED",
              eventKey: "RECEIVED",
              message: `Trabajo recibido con ${uploadedImages.length} imagen(es).`,
            },
          },
        },
      });

      // Enqueue into BullMQ and mark QUEUED
      await deps.queue.enqueueExerciseJob({
        jobId: job.id,
        userId,
        idempotencyKey,
      });

      await prisma.job.update({
        where: { id: job.id },
        data: {
          status: "QUEUED",
          branchName: skipGitHub ? null : `codetask/job-${job.id}`,
          events: {
            create: {
              status: "QUEUED",
              eventKey: "QUEUED",
              message: skipGitHub
                ? "Trabajo encolado en modo solo vista previa (sin commit en GitHub)."
                : "Trabajo encolado para procesamiento en segundo plano.",
            },
          },
        },
      });

      // Fire-and-forget RECEIVED Telegram notification (non-blocking for mobile response)
      void deps.telegram
        .notifyJobEventOnce({
          jobId: job.id,
          userId,
          eventKey: "TELEGRAM_RECEIVED",
          status: "RECEIVED",
        })
        .catch((err) => {
          logger.warn({ err, jobId: job.id }, "Async Telegram RECEIVED notification failed");
        });

      res.status(202).json({
        id: job.id,
        status: "QUEUED",
        repository: `${repoConfig.owner}/${repoConfig.repo}`,
        createdAt: job.createdAt.toISOString(),
        message: "Trabajo recibido y encolado correctamente.",
      });
    } catch (err) {
      next(err);
    }
  });

  /**
   * GET /api/jobs
   * Lists the authenticated user's recent jobs.
   */
  router.get("/", requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const jobs = await prisma.job.findMany({
        where: { userId: req.user!.id },
        orderBy: { createdAt: "desc" },
        take: 50,
        include: {
          repositoryConfig: true,
          images: { select: { id: true } },
          files: { select: { path: true } },
        },
      });

      res.json({
        jobs: jobs.map((job) => ({
          id: job.id,
          title: job.title,
          status: job.status as JobStatus,
          skipGitHub: job.skipGitHub,
          repository: job.repositoryConfig.repo,
          branchName: job.branchName,
          commitSha: job.commitSha,
          commitUrl: job.commitUrl,
          errorMessage: job.errorMessage,
          retryCount: job.retryCount,
          imageCount: job.images.length,
          filesModified: job.files.map((f) => f.path),
          createdAt: job.createdAt.toISOString(),
          startedAt: job.startedAt?.toISOString() ?? null,
          completedAt: job.completedAt?.toISOString() ?? null,
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  /**
   * GET /api/jobs/:id
   * Returns full details, analysis result, events timeline, and modified files for one job.
   */
  router.get("/:id", requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const jobId = String(req.params.id ?? "");
      const job = await prisma.job.findFirst({
        where: {
          id: jobId,
          userId: req.user!.id,
        },
        include: {
          repositoryConfig: true,
          images: { select: { id: true } },
          files: {
            select: {
              path: true,
              action: true,
              validated: true,
              content: true,
            },
          },
          events: {
            orderBy: { createdAt: "asc" },
            select: {
              id: true,
              status: true,
              message: true,
              createdAt: true,
            },
          },
        },
      });

      if (!job) {
        res.status(404).json({ error: "Trabajo no encontrado" });
        return;
      }

      res.json({
        job: {
          id: job.id,
          title: job.title,
          status: job.status as JobStatus,
          skipGitHub: job.skipGitHub,
          repository: job.repositoryConfig.repo,
          branchName: job.branchName,
          commitSha: job.commitSha,
          commitUrl: job.commitUrl,
          errorMessage: job.errorMessage,
          retryCount: job.retryCount,
          imageCount: job.images.length,
          filesModified: job.files.map((f) => f.path),
          analysisResult: job.analysisResult,
          files: job.files,
          events: job.events.map((ev) => ({
            id: ev.id,
            status: ev.status,
            message: ev.message,
            createdAt: ev.createdAt.toISOString(),
          })),
          createdAt: job.createdAt.toISOString(),
          startedAt: job.startedAt?.toISOString() ?? null,
          completedAt: job.completedAt?.toISOString() ?? null,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
