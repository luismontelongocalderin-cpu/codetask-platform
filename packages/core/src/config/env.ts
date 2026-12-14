import crypto from "node:crypto";
import { z } from "zod";

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),

  DATABASE_URL: z.string().min(1).default("postgresql://codetask:codetask@localhost:5432/codetask"),
  REDIS_URL: z.string().min(1).default("redis://localhost:6379"),

  GEMINI_API_KEY: z.string().trim().default(""),
  GEMINI_MODEL: z.string().trim().min(1).default("gemini-3.5-flash-lite"),

  GITHUB_APP_ID: z.string().trim().default(""),
  GITHUB_PRIVATE_KEY: z.string().trim().default(""),
  GITHUB_INSTALLATION_ID: z.string().trim().default(""),
  GITHUB_OWNER: z.string().trim().min(1).default("luismontelongocalderin-cpu"),
  GITHUB_REPO: z.string().trim().min(1).default("cosmo"),
  GITHUB_BASE_BRANCH: z.string().trim().min(1).default("main"),
  GITHUB_COMMIT_MESSAGE: z.string().trim().min(1).default("cosmo"),
  GITHUB_COMMIT_AUTHOR_NAME: z.string().trim().default("luismontelongocalderin"),
  GITHUB_COMMIT_AUTHOR_EMAIL: z
    .string()
    .trim()
    .default("luismontelongocalderin@alumno.ieselrincon.es"),

  TELEGRAM_BOT_TOKEN: z.string().trim().default(""),
  TELEGRAM_WEBHOOK_SECRET: z.string().trim().default(""),

  JWT_SECRET: z.string().default(""),
  ENCRYPTION_KEY: z.string().default(""),

  APP_URL: z.string().default("http://localhost:5173"),
  PUBLIC_API_URL: z.string().default(""),
  RENDER_EXTERNAL_URL: z.string().default(""),
  CORS_ORIGINS: z.string().default("http://localhost:5173,http://localhost:3000"),
  ENABLE_EMBEDDED_WORKER: z
    .string()
    .transform((v) => v === "true")
    .default("false"),
  USE_CANONICAL_BASE: z
    .string()
    .transform((v) => v !== "false")
    .default("true"),

  STORAGE_ENDPOINT: z.string().default(""),
  STORAGE_REGION: z.string().default("us-east-1"),
  STORAGE_BUCKET: z.string().default("codetask-uploads"),
  STORAGE_ACCESS_KEY: z.string().default(""),
  STORAGE_SECRET_KEY: z.string().default(""),
  STORAGE_FORCE_PATH_STYLE: z
    .string()
    .transform((v) => v !== "false")
    .default("true"),
  LOCAL_STORAGE_DIR: z.string().default(".codetask-storage"),

  MAX_IMAGES_PER_JOB: z.coerce.number().int().min(1).max(30).default(10),
  MAX_IMAGE_SIZE_MB: z.coerce.number().int().min(1).max(50).default(10),
  IMAGE_RETENTION_HOURS: z.coerce.number().int().min(1).max(720).default(24),
  MAX_CORRECTION_ATTEMPTS: z.coerce.number().int().min(1).max(3).default(3),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(2),
});

export type AppEnv = z.infer<typeof EnvSchema>;

let cachedEnv: AppEnv | null = null;

export function getEnv(overrides?: Partial<Record<string, string>>): AppEnv {
  if (!overrides && cachedEnv) return cachedEnv;

  const parsed = EnvSchema.parse({
    ...process.env,
    ...overrides,
  });

  if (parsed.NODE_ENV === "production") {
    if (!parsed.JWT_SECRET || parsed.JWT_SECRET.length < 32) {
      throw new Error("JWT_SECRET must be set and at least 32 characters in production");
    }
    if (!parsed.ENCRYPTION_KEY || parsed.ENCRYPTION_KEY.length < 32) {
      throw new Error("ENCRYPTION_KEY must be set and at least 32 characters (or 64 hex chars) in production");
    }
  }

  if (!overrides) {
    cachedEnv = parsed;
  }
  return parsed;
}

export function resetEnvCache(): void {
  cachedEnv = null;
}

export function getEffectiveJwtSecret(env: AppEnv = getEnv()): string {
  if (env.JWT_SECRET && env.JWT_SECRET.length >= 16) {
    return env.JWT_SECRET;
  }
  if (env.NODE_ENV === "production") {
    throw new Error("Missing JWT_SECRET in production");
  }
  return "codetask-dev-only-jwt-secret-change-me-in-production";
}

export function getEffectiveEncryptionKey(env: AppEnv = getEnv()): Buffer {
  if (/^[0-9a-fA-F]{64}$/.test(env.ENCRYPTION_KEY)) {
    return Buffer.from(env.ENCRYPTION_KEY, "hex");
  }
  if (env.ENCRYPTION_KEY && env.ENCRYPTION_KEY.length >= 32) {
    return crypto.createHash("sha256").update(env.ENCRYPTION_KEY, "utf8").digest();
  }
  if (env.NODE_ENV === "production") {
    throw new Error("Missing valid ENCRYPTION_KEY (min 32 chars or 64 hex chars) in production");
  }
  return Buffer.from("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef", "hex");
}
