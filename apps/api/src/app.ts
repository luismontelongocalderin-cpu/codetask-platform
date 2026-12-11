import express, { type NextFunction, type Request, type Response } from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import {
  getEnv,
  logger,
  prisma,
  type JobQueueProducer,
  type StorageProvider,
  type TelegramService,
} from "@codetask/core";
import { createAuthRouter } from "./routes/auth.routes.js";
import { createJobsRouter } from "./routes/jobs.routes.js";
import { createTelegramRouter } from "./routes/telegram.routes.js";

export interface ApiAppDependencies {
  storage: StorageProvider;
  queue: JobQueueProducer;
  telegram: TelegramService;
  checkDatabase?: () => Promise<boolean>;
}

export function createApp(deps: ApiAppDependencies) {
  const env = getEnv();
  const app = express();

  app.set("trust proxy", 1);

  // Security headers
  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: "same-site" },
    })
  );

  // CORS restricted to configured origins
  const allowedOrigins = env.CORS_ORIGINS.split(",")
    .map((o) => o.trim())
    .filter(Boolean);

  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin || allowedOrigins.includes(origin) || env.NODE_ENV !== "production") {
          callback(null, true);
        } else {
          callback(new Error("CORS origin not allowed"));
        }
      },
      credentials: false,
    })
  );

  app.use(express.json({ limit: "1mb" }));

  // Global API rate limiting
  const apiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: env.NODE_ENV === "test" ? 1000 : 120,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Demasiadas solicitudes. Espera unos minutos e inténtalo de nuevo." },
  });

  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: env.NODE_ENV === "test" ? 1000 : 25,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Demasiados intentos de acceso. Espera unos minutos." },
  });

  app.get("/api/health", async (_req, res) => {
    let dbOk = false;
    try {
      if (deps.checkDatabase) {
        dbOk = await deps.checkDatabase();
      } else {
        await prisma.$queryRaw`SELECT 1`;
        dbOk = true;
      }
    } catch {
      dbOk = false;
    }

    const redisOk = await deps.queue.ping();
    const healthy = dbOk && redisOk;

    res.status(healthy ? 200 : 503).json({
      status: healthy ? "ok" : "degraded",
      service: "codetask-api",
      checks: {
        database: dbOk ? "up" : "down",
        redis: redisOk ? "up" : "down",
      },
      repository: `${env.GITHUB_OWNER}/${env.GITHUB_REPO}`,
      timestamp: new Date().toISOString(),
    });
  });

  app.use("/api/auth", authLimiter, createAuthRouter());
  app.use("/api/jobs", apiLimiter, createJobsRouter(deps));
  app.use("/api/telegram", apiLimiter, createTelegramRouter(deps.telegram));

  app.use((_req, res) => {
    res.status(404).json({ error: "Ruta no encontrada" });
  });

  // Centralized error handler (never leaks stack traces or credentials)
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    logger.error({ err }, "Unhandled API error");
    res.status(500).json({ error: "Error interno del servidor" });
  });

  return app;
}
