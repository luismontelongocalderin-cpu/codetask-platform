import { describe, expect, it } from "vitest";
import {
  detectImageMimeFromMagicBytes,
  validateRepositoryPath,
} from "../packages/shared/src/index.js";
import {
  decryptSensitive,
  encryptSensitive,
  hashPassword,
  signAuthToken,
  verifyAuthToken,
  verifyPassword,
} from "../packages/core/src/security/crypto.js";

describe("Security: Path validation & image magic bytes", () => {
  it("accepts legitimate project exercise file paths", () => {
    expect(validateRepositoryPath("index.html")).toEqual({
      valid: true,
      normalizedPath: "index.html",
    });
    expect(validateRepositoryPath("./ejercicios/ejercicio-1/script.js")).toEqual({
      valid: true,
      normalizedPath: "ejercicios/ejercicio-1/script.js",
    });
    expect(validateRepositoryPath("style.css")).toEqual({
      valid: true,
      normalizedPath: "style.css",
    });
  });

  it("blocks path traversal, absolute paths, Windows drives, and null bytes", () => {
    expect(validateRepositoryPath("../secret.txt").valid).toBe(false);
    expect(validateRepositoryPath("ejercicios/../../etc/passwd").valid).toBe(false);
    expect(validateRepositoryPath("/etc/passwd").valid).toBe(false);
    expect(validateRepositoryPath("C:\\Windows\\System32\\cmd.exe").valid).toBe(false);
    expect(validateRepositoryPath("index.html\0.png").valid).toBe(false);
  });

  it("blocks protected platform directories, secrets, and executable scripts", () => {
    expect(validateRepositoryPath(".env").valid).toBe(false);
    expect(validateRepositoryPath(".env.production").valid).toBe(false);
    expect(validateRepositoryPath(".git/config").valid).toBe(false);
    expect(validateRepositoryPath("apps/api/src/index.ts").valid).toBe(false);
    expect(validateRepositoryPath("packages/core/src/config/env.ts").valid).toBe(false);
    expect(validateRepositoryPath("docker/Dockerfile.api").valid).toBe(false);
    expect(validateRepositoryPath("package.json").valid).toBe(false);
    expect(validateRepositoryPath("malicious.sh").valid).toBe(false);
    expect(validateRepositoryPath("private.pem").valid).toBe(false);
  });

  it("validates real image magic bytes and rejects spoofed non-image files", () => {
    const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const webp = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
    const fakeScript = new TextEncoder().encode("#!/bin/sh\nrm -rf /\n");

    expect(detectImageMimeFromMagicBytes(jpeg)).toBe("image/jpeg");
    expect(detectImageMimeFromMagicBytes(png)).toBe("image/png");
    expect(detectImageMimeFromMagicBytes(webp)).toBe("image/webp");
    expect(detectImageMimeFromMagicBytes(fakeScript)).toBeNull();
  });

  it("encrypts/decrypts sensitive values with AES-256-GCM and hashes passwords safely", () => {
    const encrypted = encryptSensitive("123456789");
    expect(encrypted).not.toContain("123456789");
    expect(decryptSensitive(encrypted)).toBe("123456789");

    const hash = hashPassword("SuperSecretPassword123!");
    expect(verifyPassword("SuperSecretPassword123!", hash)).toBe(true);
    expect(verifyPassword("WrongPassword", hash)).toBe(false);

    const token = signAuthToken({ sub: "user_1", email: "dev@codetask.local" });
    const decoded = verifyAuthToken(token);
    expect(decoded.sub).toBe("user_1");
    expect(decoded.email).toBe("dev@codetask.local");
  });
});
