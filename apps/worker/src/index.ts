import { Worker } from "bullmq";
import {
  CODETASK_QUEUE_NAME,
  createLogger,
  createRedisConnection,
  createStorageProvider,
  getEnv,
  GitHubAppService,
  GoogleGeminiService,
  prisma,
  TelegramService,
  type ExerciseJobPayload,
} from "@codetask/core";
import { ExerciseJobProcessor, PrismaJobPersistenceAdapter } from "./processor.js";
import { cleanupExpiredImages } from "./cleanup.js";

const log = createLogger("codetask-worker");

async function main() {
  const env = getEnv();
  const storage = createStorageProvider();
  const gemini = new GoogleGeminiService();
  const github = new GitHubAppService();
  const telegram = new TelegramService();
  const persistence = new PrismaJobPersistenceAdapter();

  const processor = new ExerciseJobProcessor({
    persistence,
    storage,
    gemini,
    github,
    telegram,
  });

  const connection = createRedisConnection(env.REDIS_URL);

  const worker = new Worker<ExerciseJobPayload>(
    CODETASK_QUEUE_NAME,
    async (bullJob) => {
      const attemptNumber = bullJob.attemptsMade + 1;
      const maxAttempts = bullJob.opts.attempts ?? 3;
      log.info(
        { jobId: bullJob.data.jobId, attemptNumber, maxAttempts },
        "Processing exercise job"
      );

      await processor.process({
        jobId: bullJob.data.jobId,
        attemptNumber,
        maxAttempts,
      });
    },
    {
      connection: connection as unknown as import("bullmq").ConnectionOptions,
      concurrency: env.WORKER_CONCURRENCY,
    }
  );

  worker.on("completed", (job) => {
    log.info({ jobId: job.data.jobId }, "BullMQ job finished");
  });

  worker.on("failed", (job, err) => {
    log.error({ jobId: job?.data.jobId, err }, "BullMQ job attempt failed");
  });

  // Periodic storage retention policy cleanup (every 30 minutes)
  const cleanupInterval = setInterval(() => {
    void cleanupExpiredImages(storage).catch((err) => {
      log.warn({ err }, "Scheduled expired image cleanup failed");
    });
  }, 30 * 60 * 1000);

  log.info(
    {
      queue: CODETASK_QUEUE_NAME,
      concurrency: env.WORKER_CONCURRENCY,
      model: env.GEMINI_MODEL,
      repo: `${env.GITHUB_OWNER}/${env.GITHUB_REPO}@${env.GITHUB_BASE_BRANCH}`,
    },
    "CodeTask Worker started"
  );

  const shutdown = async (signal: string) => {
    log.info({ signal }, "Shutting down CodeTask Worker");
    clearInterval(cleanupInterval);
    await Promise.allSettled([worker.close(), connection.quit(), prisma.$disconnect()]);
    process.exit(0);
  };

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err) => {
  log.fatal({ err }, "Failed to start CodeTask Worker");
  process.exit(1);
});
