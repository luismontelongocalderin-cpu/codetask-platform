import pino from "pino";
import { getEnv } from "../config/env.js";

const REDACTED_PATHS = [
  "req.headers.authorization",
  "req.headers.cookie",
  "req.headers['x-telegram-bot-api-secret-token']",
  "*.password",
  "*.passwordHash",
  "*.token",
  "*.apiKey",
  "*.GEMINI_API_KEY",
  "*.GITHUB_PRIVATE_KEY",
  "*.TELEGRAM_BOT_TOKEN",
  "*.JWT_SECRET",
  "*.ENCRYPTION_KEY",
  "*.STORAGE_SECRET_KEY",
  "*.chatId",
  "*.encryptedChatId",
];

export function createLogger(service: string) {
  const env = getEnv();
  return pino({
    level: env.NODE_ENV === "test" ? "silent" : env.LOG_LEVEL,
    base: { service },
    redact: {
      paths: REDACTED_PATHS,
      censor: "[REDACTED]",
    },
    timestamp: pino.stdTimeFunctions.isoTime,
  });
}

export const logger = createLogger("codetask");
