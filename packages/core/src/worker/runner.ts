import { Worker } from "bullmq";
import { getEnv } from "../config/env.js";
import { GoogleGeminiService } from "../gemini/gemini.service.js";
import { GitHubAppService } from "../github/github.service.js";
import { createLogger } from "../logger/index.js";
import {
  CODETASK_QUEUE_NAME,
  computeCappedBackoffMs,
  createRedisConnection,
  type ExerciseJobPayload,
} from "../queue/job.queue.js";
import { createStorageProvider, type StorageProvider } from "../storage/storage.service.js";
import { TelegramService } from "../telegram/telegram.service.js";
import {
  cleanupExpiredImages,
  ExerciseJobProcessor,
  PrismaJobPersistenceAdapter,
} from "./processor.js";

export interface RunningWorkerHandle {
  close: () => Promise<void>;
}

export function startBullMQWorker(options?: {
  storage?: StorageProvider;
  telegram?: TelegramService;
  serviceName?: string;
}): RunningWorkerHandle {
  const env = getEnv();
  const log = createLogger(options?.serviceName ?? "codetask-worker");
  const storage = options?.storage ?? createStorageProvider();
  const telegram = options?.telegram ?? new TelegramService();
  const gemini = new GoogleGeminiService();
  const github = new GitHubAppService();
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
      settings: {
        backoffStrategy: (attemptsMade: number) => computeCappedBackoffMs(attemptsMade),
      },
    }
  );

  worker.on("completed", (job) => {
    log.info({ jobId: job.data.jobId }, "BullMQ job finished");
  });

  worker.on("failed", (job, err) => {
    log.error({ jobId: job?.data.jobId, err }, "BullMQ job attempt failed");
  });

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
    "CodeTask BullMQ worker started"
  );

  return {
    close: async () => {
      clearInterval(cleanupInterval);
      await Promise.allSettled([worker.close(), connection.quit()]);
    },
  };
}
