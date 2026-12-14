import { createHash } from "node:crypto";
import {
  ExerciseAnalysisSchema,
  type ExerciseAnalysis,
  type ImplementationPlan,
  type JobStatus,
} from "@codetask/shared";
import { getEnv } from "../config/env.js";
import { prisma } from "../db/prisma.js";
import { ImplementationEngine, type IsolatedWorkspaceSession, type PreparedFileChange } from "../engine/implementation.engine.js";
import { ValidationEngine } from "../engine/validation.engine.js";
import {
  isSaturationError,
  type GeminiCodeService,
  type ImageInput,
} from "../gemini/gemini.service.js";
import { GitHubConflictError, type GitHubRepositoryService } from "../github/github.service.js";
import { logger } from "../logger/index.js";
import type { StorageProvider } from "../storage/storage.service.js";
import type { TelegramNotificationPayload } from "../telegram/telegram.service.js";
import { COSMO_BASE_FILES } from "../templates/cosmo-base.js";

export interface JobRecordForProcessing {
  id: string;
  userId: string;
  status: JobStatus;
  skipGitHub?: boolean;
  retryCount: number;
  commitSha: string | null;
  analysisResult?: ExerciseAnalysis | null;
  repositoryConfig: {
    owner: string;
    repo: string;
    baseBranch: string;
  };
  images: Array<{
    id: string;
    storageKey: string;
    mimeType: string;
    originalName: string;
    deletedAt: Date | null;
  }>;
}

export interface JobPersistenceAdapter {
  findJobForProcessing(jobId: string): Promise<JobRecordForProcessing | null>;
  updateJobState(
    jobId: string,
    data: {
      status: JobStatus;
      title?: string;
      startedAt?: Date;
      completedAt?: Date;
      branchName?: string;
      baseCommitSha?: string;
      commitSha?: string;
      commitUrl?: string;
      analysisResult?: ExerciseAnalysis;
      implementationPlan?: ImplementationPlan;
      errorMessage?: string | null;
      retryCount?: number;
      correctionAttempts?: number;
    },
    event?: { eventKey: string; message: string }
  ): Promise<void>;
  saveJobFiles(
    jobId: string,
    files: Array<{
      path: string;
      action: "create" | "modify" | "delete";
      content?: string;
      contentSha256?: string;
      validated: boolean;
      validationNotes?: string;
    }>
  ): Promise<void>;
}

export interface TelegramNotifier {
  notifyJobEventOnce(payload: TelegramNotificationPayload): Promise<boolean>;
}

export class PrismaJobPersistenceAdapter implements JobPersistenceAdapter {
  async findJobForProcessing(jobId: string): Promise<JobRecordForProcessing | null> {
    const job = await prisma.job.findUnique({
      where: { id: jobId },
      include: {
        repositoryConfig: true,
        images: true,
      },
    });
    if (!job) return null;
    const parsedCachedAnalysis = job.analysisResult
      ? ExerciseAnalysisSchema.safeParse(job.analysisResult)
      : null;

    return {
      id: job.id,
      userId: job.userId,
      status: job.status as JobStatus,
      skipGitHub: job.skipGitHub,
      retryCount: job.retryCount,
      commitSha: job.commitSha,
      analysisResult: parsedCachedAnalysis?.success ? parsedCachedAnalysis.data : null,
      repositoryConfig: {
        owner: job.repositoryConfig.owner,
        repo: job.repositoryConfig.repo,
        baseBranch: job.repositoryConfig.baseBranch,
      },
      images: job.images.map((img) => ({
        id: img.id,
        storageKey: img.storageKey,
        mimeType: img.mimeType,
        originalName: img.originalName,
        deletedAt: img.deletedAt,
      })),
    };
  }

  async updateJobState(
    jobId: string,
    data: Parameters<JobPersistenceAdapter["updateJobState"]>[1],
    event?: { eventKey: string; message: string }
  ): Promise<void> {
    await prisma.job.update({
      where: { id: jobId },
      data: {
        status: data.status,
        ...(data.title !== undefined ? { title: data.title } : {}),
        ...(data.startedAt !== undefined ? { startedAt: data.startedAt } : {}),
        ...(data.completedAt !== undefined ? { completedAt: data.completedAt } : {}),
        ...(data.branchName !== undefined ? { branchName: data.branchName } : {}),
        ...(data.baseCommitSha !== undefined ? { baseCommitSha: data.baseCommitSha } : {}),
        ...(data.commitSha !== undefined ? { commitSha: data.commitSha } : {}),
        ...(data.commitUrl !== undefined ? { commitUrl: data.commitUrl } : {}),
        ...(data.analysisResult !== undefined
          ? { analysisResult: data.analysisResult as object }
          : {}),
        ...(data.implementationPlan !== undefined
          ? { implementationPlan: data.implementationPlan as object }
          : {}),
        ...(data.errorMessage !== undefined ? { errorMessage: data.errorMessage } : {}),
        ...(data.retryCount !== undefined ? { retryCount: data.retryCount } : {}),
        ...(data.correctionAttempts !== undefined
          ? { correctionAttempts: data.correctionAttempts }
          : {}),
      },
    });

    if (event) {
      await prisma.jobEvent.upsert({
        where: {
          jobId_eventKey: {
            jobId,
            eventKey: event.eventKey,
          },
        },
        update: {
          status: data.status,
          message: event.message,
        },
        create: {
          jobId,
          status: data.status,
          eventKey: event.eventKey,
          message: event.message,
        },
      });
    }
  }

  async saveJobFiles(
    jobId: string,
    files: Parameters<JobPersistenceAdapter["saveJobFiles"]>[1]
  ): Promise<void> {
    await prisma.$transaction(async (tx) => {
      await tx.jobFile.deleteMany({ where: { jobId } });
      for (const file of files) {
        const prismaAction =
          file.action === "create"
            ? "CREATE"
            : file.action === "delete"
              ? "DELETE"
              : "MODIFY";
        await tx.jobFile.create({
          data: {
            jobId,
            path: file.path,
            action: prismaAction,
            content: file.content ?? null,
            contentSha256: file.contentSha256 ?? null,
            validated: file.validated,
            validationNotes: file.validationNotes ?? null,
          },
        });
      }
    });
  }
}

export interface ExerciseProcessorDeps {
  persistence: JobPersistenceAdapter;
  storage: StorageProvider;
  gemini: GeminiCodeService;
  github: GitHubRepositoryService;
  telegram: TelegramNotifier;
  implementationEngine?: ImplementationEngine;
  validationEngine?: ValidationEngine;
  maxCorrectionAttempts?: number;
  canonicalBaseFiles?: Readonly<Record<string, string>> | null;
}

export interface ProcessJobContext {
  jobId: string;
  attemptNumber: number;
  maxAttempts: number;
}

export class ExerciseJobProcessor {
  private readonly implementationEngine: ImplementationEngine;
  private readonly validationEngine: ValidationEngine;
  private readonly maxCorrectionAttempts: number;
  private readonly canonicalBaseFiles: Readonly<Record<string, string>> | null;

  constructor(private readonly deps: ExerciseProcessorDeps) {
    this.implementationEngine = deps.implementationEngine ?? new ImplementationEngine();
    this.validationEngine = deps.validationEngine ?? new ValidationEngine();
    this.maxCorrectionAttempts =
      deps.maxCorrectionAttempts ?? getEnv().MAX_CORRECTION_ATTEMPTS;
    if (deps.canonicalBaseFiles !== undefined) {
      this.canonicalBaseFiles = deps.canonicalBaseFiles;
    } else {
      const env = getEnv();
      this.canonicalBaseFiles =
        env.USE_CANONICAL_BASE && env.NODE_ENV !== "test" ? COSMO_BASE_FILES : null;
    }
  }

  async process(ctx: ProcessJobContext): Promise<void> {
    const { jobId, attemptNumber, maxAttempts } = ctx;
    const job = await this.deps.persistence.findJobForProcessing(jobId);

    if (!job) {
      throw new Error(`Job ${jobId} not found in database`);
    }

    if (job.status === "COMPLETED" && (job.commitSha || job.skipGitHub)) {
      logger.info({ jobId, commitSha: job.commitSha }, "Job already completed; skipping duplicate run");
      return;
    }

    const { owner, repo, baseBranch } = job.repositoryConfig;
    const configured = this.deps.github.getConfiguredRepo();
    if (
      owner !== configured.owner ||
      repo !== configured.repo ||
      baseBranch !== configured.baseBranch
    ) {
      await this.markTerminalFailure(
        job,
        "FAILED",
        `El trabajo no pertenece al repositorio configurado (${configured.owner}/${configured.repo}).`
      );
      return;
    }

    const retryCount = Math.max(0, attemptNumber - 1);
    const branchName = `codetask/job-${job.id}`;

    try {
      await this.deps.persistence.updateJobState(
        job.id,
        {
          status: "ANALYZING",
          startedAt: new Date(),
          branchName,
          retryCount,
          errorMessage: null,
        },
        {
          eventKey: `ANALYZING_${attemptNumber}`,
          message: "Cargando fotografías y analizando el repositorio.",
        }
      );

      await this.deps.telegram.notifyJobEventOnce({
        jobId: job.id,
        userId: job.userId,
        eventKey: "TELEGRAM_STARTED",
        status: "ANALYZING",
      });

      const activeImages = job.images.filter((img) => !img.deletedAt);
      if (activeImages.length === 0) {
        await this.markTerminalFailure(
          job,
          "FAILED",
          "Las fotografías asociadas a este trabajo ya no están disponibles."
        );
        return;
      }

      const imageInputs: ImageInput[] = [];
      for (const img of activeImages) {
        const data = await this.deps.storage.getObject(img.storageKey);
        imageInputs.push({
          mimeType: img.mimeType,
          data,
          filename: img.originalName,
        });
      }

      const snapshot = await this.deps.github.fetchRepositorySnapshot(owner, repo, baseBranch);

      // Always start from the clean canonical base (index.html, style.css, app.js) when enabled
      const workingBaseFiles = new Map<string, string>(snapshot.relevantFiles);
      if (this.canonicalBaseFiles) {
        for (const [basePath, baseContent] of Object.entries(this.canonicalBaseFiles)) {
          workingBaseFiles.set(basePath, baseContent);
        }
      }

      const repoContext = {
        owner: snapshot.owner,
        repo: snapshot.repo,
        baseBranch: snapshot.baseBranch,
        fileTree: snapshot.fileTree,
        relevantFiles: Array.from(workingBaseFiles.entries()).map(([filePath, content]) => ({
          path: filePath,
          content,
        })),
        techSummary: snapshot.techSummary,
      };

      let analysis: ExerciseAnalysis;
      let derivedTitle: string;

      if (job.analysisResult && job.analysisResult.legible && job.analysisResult.detectedExercises.length > 0) {
        analysis = job.analysisResult;
        derivedTitle = analysis.detectedExercises[0]?.title?.slice(0, 100) || "Ejercicio detectado";
        logger.info({ jobId: job.id, attemptNumber }, "Reusing cached exercise analysis on retry");
      } else {
        analysis = await this.deps.gemini.analyzeExerciseImages(imageInputs, repoContext);
        derivedTitle =
          analysis.detectedExercises[0]?.title?.slice(0, 100) || "Ejercicio detectado";

        await this.deps.persistence.updateJobState(
          job.id,
          {
            status: "ANALYZING",
            title: derivedTitle,
            baseCommitSha: snapshot.baseCommitSha,
            analysisResult: analysis,
          },
          {
            eventKey: `ANALYSIS_DONE_${attemptNumber}`,
            message: `Análisis completado (${analysis.detectedExercises.length} ejercicio(s) detectado(s)).`,
          }
        );
      }

      if (!analysis.legible || analysis.needsReview || analysis.detectedExercises.length === 0) {
        const reason =
          analysis.reviewReason ||
          "Las fotografías son ilegibles o falta información imprescindible para resolver el ejercicio sin inventar requisitos.";
        await this.markTerminalFailure(job, "NEEDS_REVIEW", reason);
        return;
      }

      await this.deps.persistence.updateJobState(
        job.id,
        { status: "PLANNING" },
        {
          eventKey: `PLANNING_${attemptNumber}`,
          message: "Generando plan de implementación adaptado al repositorio.",
        }
      );

      let plan = await this.deps.gemini.generateImplementation(imageInputs, analysis, repoContext);

      let validatedChanges: PreparedFileChange[] | null = null;
      let lastErrors: string[] = [];
      let correctionAttempts = 0;

      for (let round = 0; round <= this.maxCorrectionAttempts; round++) {
        await this.deps.persistence.updateJobState(
          job.id,
          {
            status: "IMPLEMENTING",
            implementationPlan: plan,
            correctionAttempts,
          },
          {
            eventKey: `IMPLEMENTING_${attemptNumber}_${round}`,
            message:
              round === 0
                ? `Aplicando cambios en copia aislada (${plan.files.length} archivo(s)).`
                : `Aplicando corrección automática #${round} en copia aislada.`,
          }
        );

        let session: IsolatedWorkspaceSession | null = null;
        try {
          session = await this.implementationEngine.prepareAndApply({
            jobId: job.id,
            existingFiles: workingBaseFiles,
            plan,
          });

          await this.deps.persistence.updateJobState(
            job.id,
            { status: "VALIDATING" },
            {
              eventKey: `VALIDATING_${attemptNumber}_${round}`,
              message: "Validando sintaxis, referencias y reglas de seguridad.",
            }
          );

          const validation = await this.validationEngine.validate({
            workspaceDir: session.workspaceDir,
            changes: session.appliedChanges,
            allFiles: session.allFiles,
            repoTree: snapshot.fileTree,
          });

          await this.deps.persistence.saveJobFiles(
            job.id,
            session.appliedChanges.map((change) => ({
              path: change.path,
              action: change.action,
              content: change.content,
              contentSha256: change.contentSha256,
              validated: validation.valid,
              validationNotes: validation.valid
                ? `OK (${validation.checksRun.join(", ")})`
                : validation.errors.join("; ").slice(0, 500),
            }))
          );

          if (validation.valid) {
            validatedChanges = session.appliedChanges;
            break;
          }

          lastErrors = validation.errors;
        } catch (applyErr) {
          lastErrors = [
            applyErr instanceof Error ? applyErr.message : "Error al aplicar cambios",
          ];
        } finally {
          if (session) {
            await session.cleanup();
          }
        }

        if (round < this.maxCorrectionAttempts) {
          correctionAttempts++;
          logger.warn(
            { jobId: job.id, round: correctionAttempts, errors: lastErrors },
            "Validation failed; requesting Gemini correction"
          );
          plan = await this.deps.gemini.correctImplementation(
            imageInputs,
            analysis,
            repoContext,
            plan,
            lastErrors
          );
        }
      }

      if (!validatedChanges) {
        const failureReason = `La validación del código falló tras ${this.maxCorrectionAttempts} intentos de corrección: ${lastErrors.join(" | ")}`;
        await this.markTerminalFailure(job, "FAILED", failureReason);
        return;
      }

      // Ensure all 3 canonical base files stay cleanly reset from base on GitHub
      // even if Gemini only needed to modify a subset of them for this exercise
      const finalChangesToPublish: PreparedFileChange[] = [...validatedChanges];
      if (this.canonicalBaseFiles) {
        const touched = new Set(validatedChanges.map((c) => c.path));
        for (const [basePath, baseContent] of Object.entries(this.canonicalBaseFiles)) {
          if (!touched.has(basePath)) {
            const currentOnRemote = snapshot.relevantFiles.get(basePath);
            if (currentOnRemote !== baseContent) {
              finalChangesToPublish.push({
                path: basePath,
                action: "modify",
                content: baseContent,
                contentSha256: createHash("sha256").update(baseContent, "utf8").digest("hex"),
                previousContent: currentOnRemote,
              });
            }
          }
        }
      }

      if (job.skipGitHub) {
        await this.deps.persistence.saveJobFiles(
          job.id,
          finalChangesToPublish.map((change) => ({
            path: change.path,
            action: change.action,
            content: change.content,
            contentSha256: change.contentSha256,
            validated: true,
            validationNotes: "OK (canonical base)",
          }))
        );

        await this.deps.persistence.updateJobState(
          job.id,
          {
            status: "COMPLETED",
            correctionAttempts,
            completedAt: new Date(),
            errorMessage: null,
          },
          {
            eventKey: "COMPLETED",
            message: "Ejercicio resuelto y validado en modo solo vista previa (sin commit en GitHub).",
          }
        );

        await this.deps.telegram.notifyJobEventOnce({
          jobId: job.id,
          userId: job.userId,
          eventKey: "TELEGRAM_COMPLETED",
          status: "COMPLETED",
          skipGitHub: true,
          repoName: repo,
          filesModified: finalChangesToPublish.map((c) => c.path),
        });
        return;
      }

      await this.deps.persistence.updateJobState(
        job.id,
        {
          status: "COMMITTING",
          correctionAttempts,
        },
        {
          eventKey: `COMMITTING_${attemptNumber}`,
          message: `Publicando cambios validados en la rama ${branchName} y actualizando ${baseBranch}.`,
        }
      );

      const publishResult = await this.deps.github.publishValidatedChanges({
        jobId: job.id,
        owner,
        repo,
        baseBranch,
        baseCommitSha: snapshot.baseCommitSha,
        commitMessage: getEnv().GITHUB_COMMIT_MESSAGE || "cosmo",
        changes: finalChangesToPublish,
      });

      await this.deps.persistence.updateJobState(
        job.id,
        {
          status: "COMPLETED",
          branchName: publishResult.branchName,
          commitSha: publishResult.commitSha,
          commitUrl: publishResult.commitUrl,
          completedAt: new Date(),
          errorMessage: null,
        },
        {
          eventKey: "COMPLETED",
          message: `Ejercicio implementado y publicado correctamente (${publishResult.commitSha.slice(0, 7)}).`,
        }
      );

      await this.deps.telegram.notifyJobEventOnce({
        jobId: job.id,
        userId: job.userId,
        eventKey: "TELEGRAM_COMPLETED",
        status: "COMPLETED",
        repoName: repo,
        filesModified: validatedChanges.map((c) => c.path),
        commitSha: publishResult.commitSha,
        repoUrl: publishResult.repoUrl,
        commitUrl: publishResult.commitUrl,
      });
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : "Error inesperado";

      if (err instanceof GitHubConflictError) {
        await this.markTerminalFailure(job, "FAILED", errorMessage);
        return;
      }

      const isFinalAttempt = attemptNumber >= maxAttempts;
      const saturated = isSaturationError(err);

      if (isFinalAttempt) {
        await this.markTerminalFailure(job, "FAILED", errorMessage);
      } else {
        const statusNotice = saturated
          ? `Alta demanda en Gemini (reintento ${attemptNumber}/${maxAttempts}). Reintentando automáticamente hasta completar el ejercicio...`
          : `Reintento ${attemptNumber}/${maxAttempts}: ${errorMessage}`;

        await this.deps.persistence.updateJobState(
          job.id,
          {
            status: "QUEUED",
            retryCount: attemptNumber,
            errorMessage: statusNotice,
          },
          {
            eventKey: `RETRY_${attemptNumber}`,
            message: statusNotice,
          }
        );

        if (saturated) {
          // Notify the user ONCE via Telegram that Gemini is busy and we are auto-retrying
          await this.deps.telegram.notifyJobEventOnce({
            jobId: job.id,
            userId: job.userId,
            eventKey: "TELEGRAM_SATURATED",
            status: "QUEUED",
            errorMessage: statusNotice,
          });
        }
      }

      if (!isFinalAttempt) {
        throw err;
      }
    }
  }

  private async markTerminalFailure(
    job: JobRecordForProcessing,
    status: "FAILED" | "NEEDS_REVIEW",
    reason: string
  ): Promise<void> {
    await this.deps.persistence.updateJobState(
      job.id,
      {
        status,
        errorMessage: reason,
        completedAt: new Date(),
      },
      {
        eventKey: status,
        message: reason,
      }
    );

    await this.deps.telegram.notifyJobEventOnce({
      jobId: job.id,
      userId: job.userId,
      eventKey: `TELEGRAM_${status}`,
      status,
      errorMessage: reason,
    });
  }
}

export async function cleanupExpiredImages(storage: StorageProvider): Promise<number> {
  const expired = await prisma.jobImage.findMany({
    where: {
      deletedAt: null,
      expiresAt: { lte: new Date() },
    },
    take: 100,
  });

  let deletedCount = 0;
  for (const image of expired) {
    try {
      await storage.deleteObject(image.storageKey);
      await prisma.jobImage.update({
        where: { id: image.id },
        data: { deletedAt: new Date() },
      });
      deletedCount++;
    } catch (err) {
      logger.warn({ err, imageId: image.id }, "Failed to delete expired image object");
    }
  }

  if (deletedCount > 0) {
    logger.info({ deletedCount }, "Cleaned up expired job photographs");
  }
  return deletedCount;
}
