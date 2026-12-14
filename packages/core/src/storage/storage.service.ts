import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getEnv } from "../config/env.js";
import { prisma } from "../db/prisma.js";
import { logger } from "../logger/index.js";

export interface StoredObjectResult {
  key: string;
  sha256: string;
  sizeBytes: number;
}

export interface StorageProvider {
  putObject(key: string, body: Buffer, contentType: string): Promise<StoredObjectResult>;
  getObject(key: string): Promise<Buffer>;
  deleteObject(key: string): Promise<void>;
}

/**
 * Private S3-compatible object storage (AWS S3, Cloudflare R2, MinIO).
 * Objects are uploaded strictly private (never public-read).
 */
export class S3StorageProvider implements StorageProvider {
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(options: {
    endpoint: string;
    region: string;
    bucket: string;
    accessKeyId: string;
    secretAccessKey: string;
    forcePathStyle: boolean;
  }) {
    this.bucket = options.bucket;
    this.client = new S3Client({
      endpoint: options.endpoint,
      region: options.region,
      forcePathStyle: options.forcePathStyle,
      credentials: {
        accessKeyId: options.accessKeyId,
        secretAccessKey: options.secretAccessKey,
      },
    });
  }

  async putObject(key: string, body: Buffer, contentType: string): Promise<StoredObjectResult> {
    const sha256 = crypto.createHash("sha256").update(body).digest("hex");
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        Metadata: { sha256 },
      })
    );
    return { key, sha256, sizeBytes: body.length };
  }

  async getObject(key: string): Promise<Buffer> {
    const response = await this.client.send(
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
      })
    );
    if (!response.Body) {
      throw new Error(`Storage object body missing for key: ${key}`);
    }
    const bytes = await response.Body.transformToByteArray();
    return Buffer.from(bytes);
  }

  async deleteObject(key: string): Promise<void> {
    await this.client.send(
      new DeleteObjectCommand({
        Bucket: this.bucket,
        Key: key,
      })
    );
  }
}

/**
 * Local private filesystem storage fallback for development/testing when S3 is not configured.
 */
export class LocalPrivateStorageProvider implements StorageProvider {
  private readonly baseDir: string;

  constructor(baseDir: string) {
    this.baseDir = path.resolve(baseDir);
  }

  private resolveSafeKey(key: string): string {
    const sanitized = key.replace(/\\/g, "/").replace(/^\/+/, "");
    if (sanitized.includes("..")) {
      throw new Error(`Invalid storage key: ${key}`);
    }
    const target = path.resolve(this.baseDir, sanitized);
    if (!target.startsWith(this.baseDir)) {
      throw new Error(`Storage key escapes base directory: ${key}`);
    }
    return target;
  }

  async putObject(key: string, body: Buffer, _contentType: string): Promise<StoredObjectResult> {
    const target = this.resolveSafeKey(key);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, body, { mode: 0o600 });
    const sha256 = crypto.createHash("sha256").update(body).digest("hex");
    return { key, sha256, sizeBytes: body.length };
  }

  async getObject(key: string): Promise<Buffer> {
    const target = this.resolveSafeKey(key);
    return fs.readFile(target);
  }

  async deleteObject(key: string): Promise<void> {
    const target = this.resolveSafeKey(key);
    try {
      await fs.unlink(target);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        throw err;
      }
    }
  }
}

/**
 * Persistent private storage backed by PostgreSQL BYTEA.
 * Used automatically when S3 (STORAGE_ENDPOINT) is not configured so images
 * survive container restarts, deploys, and sleep/wake cycles on ephemeral hosts like Render.
 */
export class PostgresStorageProvider implements StorageProvider {
  async putObject(key: string, body: Buffer, contentType: string): Promise<StoredObjectResult> {
    const sha256 = crypto.createHash("sha256").update(body).digest("hex");
    const bytes = Uint8Array.from(body);
    await prisma.storedObject.upsert({
      where: { key },
      update: {
        contentType,
        data: bytes,
        sha256,
        sizeBytes: body.length,
      },
      create: {
        key,
        contentType,
        data: bytes,
        sha256,
        sizeBytes: body.length,
      },
    });
    return { key, sha256, sizeBytes: body.length };
  }

  async getObject(key: string): Promise<Buffer> {
    const record = await prisma.storedObject.findUnique({
      where: { key },
      select: { data: true },
    });
    if (!record) {
      throw new Error(`Stored object not found for key: ${key}`);
    }
    return Buffer.from(record.data);
  }

  async deleteObject(key: string): Promise<void> {
    await prisma.storedObject.deleteMany({ where: { key } });
  }
}

export function createStorageProvider(): StorageProvider {
  const env = getEnv();
  if (env.STORAGE_ENDPOINT && env.STORAGE_ACCESS_KEY && env.STORAGE_SECRET_KEY) {
    logger.info({ bucket: env.STORAGE_BUCKET }, "Using S3-compatible private object storage");
    return new S3StorageProvider({
      endpoint: env.STORAGE_ENDPOINT,
      region: env.STORAGE_REGION,
      bucket: env.STORAGE_BUCKET,
      accessKeyId: env.STORAGE_ACCESS_KEY,
      secretAccessKey: env.STORAGE_SECRET_KEY,
      forcePathStyle: env.STORAGE_FORCE_PATH_STYLE,
    });
  }

  if (env.NODE_ENV === "test") {
    return new LocalPrivateStorageProvider(env.LOCAL_STORAGE_DIR);
  }

  logger.info(
    "STORAGE_ENDPOINT not configured; using persistent PostgreSQL private object storage"
  );
  return new PostgresStorageProvider();
}
