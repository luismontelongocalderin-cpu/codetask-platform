import { createLogger, prisma, startBullMQWorker } from "@codetask/core";

const log = createLogger("codetask-worker");

async function main() {
  const handle = startBullMQWorker({ serviceName: "codetask-worker" });

  const shutdown = async (signal: string) => {
    log.info({ signal }, "Shutting down CodeTask Worker");
    await Promise.allSettled([handle.close(), prisma.$disconnect()]);
    process.exit(0);
  };

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err) => {
  log.fatal({ err }, "Failed to start CodeTask Worker");
  process.exit(1);
});
