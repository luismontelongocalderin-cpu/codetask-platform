import {
  BullMQJobQueue,
  createLogger,
  createStorageProvider,
  getEnv,
  prisma,
  startBullMQWorker,
  TelegramService,
  type RunningWorkerHandle,
} from "@codetask/core";
import { createApp } from "./app.js";

const log = createLogger("codetask-api");

async function main() {
  const env = getEnv();
  const storage = createStorageProvider();
  const queue = new BullMQJobQueue(env.REDIS_URL);
  const telegram = new TelegramService();

  const app = createApp({ storage, queue, telegram });

  let embeddedWorker: RunningWorkerHandle | null = null;
  if (env.ENABLE_EMBEDDED_WORKER) {
    embeddedWorker = startBullMQWorker({
      storage,
      telegram,
      serviceName: "codetask-embedded-worker",
    });
  }

  const server = app.listen(env.PORT, "0.0.0.0", () => {
    log.info(
      {
        port: env.PORT,
        env: env.NODE_ENV,
        embeddedWorker: env.ENABLE_EMBEDDED_WORKER,
        repo: `${env.GITHUB_OWNER}/${env.GITHUB_REPO}@${env.GITHUB_BASE_BRANCH}`,
      },
      "CodeTask API listening"
    );

    // Automatically register Telegram webhook when deployed on HTTPS (e.g. Render)
    void telegram.registerWebhookIfConfigured().catch((err) => {
      log.warn({ err }, "Automatic Telegram webhook registration failed");
    });
  });

  const shutdown = async (signal: string) => {
    log.info({ signal }, "Shutting down CodeTask API");
    server.close(async () => {
      await Promise.allSettled([
        embeddedWorker ? embeddedWorker.close() : Promise.resolve(),
        queue.close(),
        prisma.$disconnect(),
      ]);
      process.exit(0);
    });
  };

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err) => {
  log.fatal({ err }, "Failed to start CodeTask API");
  process.exit(1);
});
