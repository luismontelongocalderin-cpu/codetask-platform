import request from "supertest";
import { describe, expect, it } from "vitest";
import { signAuthToken, TelegramService, type JobQueueProducer, type StorageProvider } from "../packages/core/src/index.js";
import { createApp } from "../apps/api/src/app.js";

function makeMockDeps() {
  const storedObjects = new Map<string, Buffer>();
  const enqueued: Array<{ jobId: string; userId: string }> = [];

  const storage: StorageProvider = {
    async putObject(key, body) {
      storedObjects.set(key, body);
      return { key, sha256: "mocksha", sizeBytes: body.length };
    },
    async getObject(key) {
      const buf = storedObjects.get(key);
      if (!buf) throw new Error("Not found");
      return buf;
    },
    async deleteObject(key) {
      storedObjects.delete(key);
    },
  };

  const queue: JobQueueProducer = {
    async enqueueExerciseJob(payload) {
      enqueued.push({ jobId: payload.jobId, userId: payload.userId });
      return payload.jobId;
    },
    async ping() {
      return true;
    },
    async close() {},
  };

  const telegram = new TelegramService({
    webhookSecret: "test-webhook-secret",
    transport: { sendMessage: async () => {} },
  });

  return { storage, queue, telegram, storedObjects, enqueued };
}

describe("Express API security, health, and upload validation", () => {
  it("GET /api/health reports healthy when DB and Redis checks pass", async () => {
    const deps = makeMockDeps();
    const app = createApp({
      ...deps,
      checkDatabase: async () => true,
    });

    const res = await request(app).get("/api/health");
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("ok");
    expect(res.body.repository).toBe("luismontelongocalderin-cpu/cosmo");
  });

  it("blocks unauthenticated requests to POST /api/jobs and GET /api/jobs", async () => {
    const deps = makeMockDeps();
    const app = createApp({ ...deps, checkDatabase: async () => true });

    const postRes = await request(app).post("/api/jobs");
    expect(postRes.status).toBe(401);

    const getRes = await request(app).get("/api/jobs");
    expect(getRes.status).toBe(401);
  });

  it("rejects empty uploads and spoofed non-image files on POST /api/jobs", async () => {
    const deps = makeMockDeps();
    const app = createApp({ ...deps, checkDatabase: async () => true });
    const token = signAuthToken({ sub: "user_test", email: "user@test.local" });

    // No files attached
    const emptyRes = await request(app)
      .post("/api/jobs")
      .set("Authorization", `Bearer ${token}`);
    expect(emptyRes.status).toBe(400);

    // Spoofed shell script pretending to be image/jpeg
    const fakeJpg = Buffer.from("#!/bin/sh\necho pwned\n", "utf8");
    const spoofRes = await request(app)
      .post("/api/jobs")
      .set("Authorization", `Bearer ${token}`)
      .attach("images", fakeJpg, { filename: "fake.jpg", contentType: "image/jpeg" });
    expect(spoofRes.status).toBe(400);
    expect(deps.storedObjects.size).toBe(0);
    expect(deps.enqueued).toHaveLength(0);
  });

  it("protects POST /api/telegram/webhook with X-Telegram-Bot-Api-Secret-Token", async () => {
    const deps = makeMockDeps();
    const app = createApp({ ...deps, checkDatabase: async () => true });

    const forbidden = await request(app)
      .post("/api/telegram/webhook")
      .set("x-telegram-bot-api-secret-token", "wrong-secret")
      .send({ update_id: 1 });
    expect(forbidden.status).toBe(403);

    const allowed = await request(app)
      .post("/api/telegram/webhook")
      .set("x-telegram-bot-api-secret-token", "test-webhook-secret")
      .send({
        update_id: 2,
        message: {
          message_id: 1,
          text: "/help",
          chat: { id: 42, type: "private" },
        },
      });
    expect(allowed.status).toBe(200);
    expect(allowed.body.ok).toBe(true);
  });
});
