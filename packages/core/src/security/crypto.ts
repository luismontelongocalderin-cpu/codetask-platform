import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import { getEffectiveEncryptionKey, getEffectiveJwtSecret } from "../config/env.js";

const SCRYPT_KEYLEN = 64;
const AES_ALGO = "aes-256-gcm";

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN).toString("hex");
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(":");
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;

  const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN);
  const expected = Buffer.from(keyHex, "hex");
  if (derived.length !== expected.length) return false;

  return crypto.timingSafeEqual(derived, expected);
}

export function encryptSensitive(plaintext: string, key: Buffer = getEffectiveEncryptionKey()): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(AES_ALGO, key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString("base64")}.${authTag.toString("base64")}.${encrypted.toString("base64")}`;
}

export function decryptSensitive(ciphertext: string, key: Buffer = getEffectiveEncryptionKey()): string {
  const parts = ciphertext.split(".");
  if (parts.length !== 3) {
    throw new Error("Invalid encrypted payload format");
  }
  const [ivB64, tagB64, dataB64] = parts;
  const iv = Buffer.from(ivB64!, "base64");
  const authTag = Buffer.from(tagB64!, "base64");
  const encrypted = Buffer.from(dataB64!, "base64");

  const decipher = crypto.createDecipheriv(AES_ALGO, key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  return decrypted.toString("utf8");
}

export function sha256Hex(value: string | Buffer): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

export function hmacSha256Hex(value: string, secret: Buffer = getEffectiveEncryptionKey()): string {
  return crypto.createHmac("sha256", secret).update(value).digest("hex");
}

export function generateLinkCode(length = 6): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = crypto.randomBytes(length);
  let out = "";
  for (let i = 0; i < length; i++) {
    out += alphabet[bytes[i]! % alphabet.length];
  }
  return out;
}

export function timingSafeStringEqual(a: string, b: string): boolean {
  const aBuf = Buffer.from(a, "utf8");
  const bBuf = Buffer.from(b, "utf8");
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
}

export interface AuthJwtPayload {
  sub: string;
  email: string;
}

export function signAuthToken(payload: AuthJwtPayload): string {
  return jwt.sign(payload, getEffectiveJwtSecret(), {
    algorithm: "HS256",
    expiresIn: "30d",
    issuer: "codetask",
  });
}

export function verifyAuthToken(token: string): AuthJwtPayload {
  const decoded = jwt.verify(token, getEffectiveJwtSecret(), {
    algorithms: ["HS256"],
    issuer: "codetask",
  });
  if (typeof decoded !== "object" || !decoded || typeof decoded.sub !== "string") {
    throw new Error("Invalid JWT payload");
  }
  return {
    sub: decoded.sub,
    email: typeof (decoded as Record<string, unknown>).email === "string"
      ? String((decoded as Record<string, unknown>).email)
      : "",
  };
}
