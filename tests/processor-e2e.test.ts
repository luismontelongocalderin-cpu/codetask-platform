import { describe, expect, it } from "vitest";
import type { ExerciseAnalysis, ImplementationPlan, JobStatus } from "../packages/shared/src/index.js";
import type {
  GeminiCodeService,
  GitHubRepositoryService,
  StorageProvider,
  TelegramNotificationPayload,
} from "../packages/core/src/index.js";
import {
  ExerciseJobProcessor,
  type JobPersistenceAdapter,
  type JobRecordForProcessing,
  type TelegramNotifier,
} from "../apps/worker/src/processor.js";

function createInMemoryHarness(initialJob: JobRecordForProcessing) {
  let job = { ...initialJob };
  const stateHistory: JobStatus[] = [];
  const savedFiles: Array<{ path: string; validated: boolean }> = [];
  const sentNotifications: TelegramNotificationPayload[] = [];
  const sentKeys = new Set<string>();

  const persistence: JobPersistenceAdapter = {
    async findJobForProcessing(jobId) {
      return jobId === job.id ? { ...job } : null;
    },
    async updateJobState(_jobId, data) {
      stateHistory.push(data.status);
      job = {
        ...job,
        status: data.status,
        commitSha: data.commitSha ?? job.commitSha,
        retryCount: data.retryCount ?? job.retryCount,
        analysisResult: data.analysisResult ?? job.analysisResult,
      };
    },
    async saveJobFiles(_jobId, files) {
      savedFiles.length = 0;
      for (const f of files) {
        savedFiles.push({ path: f.path, validated: f.validated });
      }
    },
  };

  const telegram: TelegramNotifier = {
    async notifyJobEventOnce(payload) {
      const key = `${payload.jobId}:${payload.eventKey}`;
      if (sentKeys.has(key)) return false;
      sentKeys.add(key);
      sentNotifications.push(payload);
      return true;
    },
  };

  const storage: StorageProvider = {
    async putObject(key, body) {
      return { key, sha256: "abc", sizeBytes: body.length };
    },
    async getObject() {
      return Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 1, 2, 3, 4, 5, 6, 7]);
    },
    async deleteObject() {},
  };

  return {
    getJob: () => job,
    stateHistory,
    savedFiles,
    sentNotifications,
    persistence,
    telegram,
    storage,
  };
}

function makeBaseJob(id = "job-e2e-1"): JobRecordForProcessing {
  return {
    id,
    userId: "user-1",
    status: "QUEUED",
    retryCount: 0,
    commitSha: null,
    repositoryConfig: {
      owner: "luismontelongocalderin-cpu",
      repo: "cosmo",
      baseBranch: "main",
    },
    images: [
      {
        id: "img-1",
        storageKey: "jobs/user-1/key/1.jpg",
        mimeType: "image/jpeg",
        originalName: "ejercicio.jpg",
        deletedAt: null,
      },
    ],
  };
}

function makeMockGitHub(onPublish?: () => void): GitHubRepositoryService {
  return {
    getConfiguredRepo: () => ({
      owner: "luismontelongocalderin-cpu",
      repo: "cosmo",
      baseBranch: "main",
    }),
    async fetchRepositorySnapshot(owner, repo, baseBranch) {
      return {
        owner,
        repo,
        baseBranch,
        baseCommitSha: "base123",
        baseTreeSha: "tree123",
        fileTree: ["index.html", "style.css", "app.js"],
        relevantFiles: new Map([
          ["index.html", `<!DOCTYPE html><html><head><link rel="stylesheet" href="style.css"></head><body><script src="app.js"></script></body></html>`],
          ["style.css", "body { background: #0c1222; }"],
          ["app.js", "console.log('init');"],
        ]),
        techSummary: "HTML5, CSS3, JavaScript",
      };
    },
    async publishValidatedChanges({ jobId, owner, repo }) {
      onPublish?.();
      return {
        branchName: `codetask/job-${jobId}`,
        commitSha: "commit999aaa",
        commitUrl: `https://github.com/${owner}/${repo}/commit/commit999aaa`,
        repoUrl: `https://github.com/${owner}/${repo}`,
        mergedToBase: true,
        alreadyPublished: false,
      };
    },
  };
}

describe("ExerciseJobProcessor full background lifecycle (mocked integrations)", () => {
  it("runs ANALYZING -> PLANNING -> IMPLEMENTING -> VALIDATING -> COMMITTING -> COMPLETED and notifies Telegram", async () => {
    const harness = createInMemoryHarness(makeBaseJob("job-happy"));
    let published = false;

    const gemini: GeminiCodeService = {
      async analyzeExerciseImages(): Promise<ExerciseAnalysis> {
        return {
          legible: true,
          needsReview: false,
          detectedExercises: [
            {
              title: "Botón contador",
              statement: "Añade un botón que incremente un contador.",
              examples: [],
              mandatoryRequirements: ["Incrementar al hacer clic"],
              optionalRequirements: [],
              technicalConstraints: ["Solo JS vanilla"],
              ambiguousOrIllegibleParts: [],
            },
          ],
          targetFiles: ["app.js"],
          confidence: 0.96,
          warnings: [],
        };
      },
      async generateImplementation(): Promise<ImplementationPlan> {
        return {
          summary: "Implementado botón contador en app.js",
          commitMessage: "feat: boton contador",
          files: [
            {
              path: "app.js",
              action: "modify",
              content: "let n = 0; function inc() { n += 1; return n; }\n",
            },
          ],
          tests: [],
          warnings: [],
        };
      },
      async correctImplementation() {
        throw new Error("Should not need correction");
      },
    };

    const processor = new ExerciseJobProcessor({
      persistence: harness.persistence,
      storage: harness.storage,
      gemini,
      github: makeMockGitHub(() => {
        published = true;
      }),
      telegram: harness.telegram,
    });

    await processor.process({ jobId: "job-happy", attemptNumber: 1, maxAttempts: 3 });

    expect(published).toBe(true);
    expect(harness.getJob().status).toBe("COMPLETED");
    expect(harness.stateHistory).toEqual([
      "ANALYZING",
      "ANALYZING",
      "PLANNING",
      "IMPLEMENTING",
      "VALIDATING",
      "COMMITTING",
      "COMPLETED",
    ]);
    expect(harness.sentNotifications.map((n) => n.eventKey)).toEqual([
      "TELEGRAM_STARTED",
      "TELEGRAM_COMPLETED",
    ]);
  });

  it("self-corrects invalid code from Gemini within 3 attempts and publishes only once validated", async () => {
    const harness = createInMemoryHarness(makeBaseJob("job-self-heal"));
    let correctionCalls = 0;

    const gemini: GeminiCodeService = {
      async analyzeExerciseImages(): Promise<ExerciseAnalysis> {
        return {
          legible: true,
          needsReview: false,
          detectedExercises: [
            {
              title: "Ejercicio sintaxis",
              statement: "Función suma",
              examples: [],
              mandatoryRequirements: [],
              optionalRequirements: [],
              technicalConstraints: [],
              ambiguousOrIllegibleParts: [],
            },
          ],
          targetFiles: ["app.js"],
          confidence: 0.9,
          warnings: [],
        };
      },
      async generateImplementation(): Promise<ImplementationPlan> {
        return {
          summary: "Broken initial JS",
          files: [{ path: "app.js", action: "modify", content: "function sum(a, b { return a + b; }" }],
          tests: [],
          warnings: [],
        };
      },
      async correctImplementation(_imgs, _analysis, _repo, _prev, errors): Promise<ImplementationPlan> {
        correctionCalls++;
        expect(errors.some((e) => e.includes("JavaScript syntax error"))).toBe(true);
        return {
          summary: "Fixed JS",
          files: [{ path: "app.js", action: "modify", content: "function sum(a, b) { return a + b; }\n" }],
          tests: [],
          warnings: [],
        };
      },
    };

    const processor = new ExerciseJobProcessor({
      persistence: harness.persistence,
      storage: harness.storage,
      gemini,
      github: makeMockGitHub(),
      telegram: harness.telegram,
    });

    await processor.process({ jobId: "job-self-heal", attemptNumber: 1, maxAttempts: 3 });

    expect(correctionCalls).toBe(1);
    expect(harness.getJob().status).toBe("COMPLETED");
  });

  it("halts publication after 3 failed correction attempts and notifies FAILED on Telegram", async () => {
    const harness = createInMemoryHarness(makeBaseJob("job-fail-validation"));
    let published = false;
    let correctionCalls = 0;

    const gemini: GeminiCodeService = {
      async analyzeExerciseImages(): Promise<ExerciseAnalysis> {
        return {
          legible: true,
          needsReview: false,
          detectedExercises: [
            {
              title: "Ejercicio roto",
              statement: "Test",
              examples: [],
              mandatoryRequirements: [],
              optionalRequirements: [],
              technicalConstraints: [],
              ambiguousOrIllegibleParts: [],
            },
          ],
          targetFiles: ["app.js"],
          confidence: 0.9,
          warnings: [],
        };
      },
      async generateImplementation(): Promise<ImplementationPlan> {
        return {
          summary: "Always broken",
          files: [{ path: "app.js", action: "modify", content: "const x = ;" }],
          tests: [],
          warnings: [],
        };
      },
      async correctImplementation(): Promise<ImplementationPlan> {
        correctionCalls++;
        return {
          summary: "Still broken",
          files: [{ path: "app.js", action: "modify", content: "const y = ;" }],
          tests: [],
          warnings: [],
        };
      },
    };

    const processor = new ExerciseJobProcessor({
      persistence: harness.persistence,
      storage: harness.storage,
      gemini,
      github: makeMockGitHub(() => {
        published = true;
      }),
      telegram: harness.telegram,
      maxCorrectionAttempts: 3,
    });

    await processor.process({ jobId: "job-fail-validation", attemptNumber: 1, maxAttempts: 3 });

    expect(correctionCalls).toBe(3);
    expect(published).toBe(false);
    expect(harness.getJob().status).toBe("FAILED");
    expect(harness.sentNotifications.some((n) => n.status === "FAILED")).toBe(true);
  });

  it("marks illegible images as NEEDS_REVIEW without inventing code or pushing to GitHub", async () => {
    const harness = createInMemoryHarness(makeBaseJob("job-blurry"));
    let published = false;
    let generateCalled = false;

    const gemini: GeminiCodeService = {
      async analyzeExerciseImages(): Promise<ExerciseAnalysis> {
        return {
          legible: false,
          needsReview: true,
          reviewReason: "La fotografía está demasiado borrosa para leer el enunciado.",
          detectedExercises: [],
          targetFiles: [],
          confidence: 0.1,
          warnings: ["Imagen desenfocada"],
        };
      },
      async generateImplementation() {
        generateCalled = true;
        throw new Error("Must not generate code for illegible images");
      },
      async correctImplementation() {
        throw new Error("Must not run");
      },
    };

    const processor = new ExerciseJobProcessor({
      persistence: harness.persistence,
      storage: harness.storage,
      gemini,
      github: makeMockGitHub(() => {
        published = true;
      }),
      telegram: harness.telegram,
    });

    await processor.process({ jobId: "job-blurry", attemptNumber: 1, maxAttempts: 3 });

    expect(generateCalled).toBe(false);
    expect(published).toBe(false);
    expect(harness.getJob().status).toBe("NEEDS_REVIEW");
    expect(harness.sentNotifications.some((n) => n.status === "NEEDS_REVIEW")).toBe(true);
  });

  it("recovers cleanly across BullMQ retries without duplicating Telegram notifications", async () => {
    const harness = createInMemoryHarness(makeBaseJob("job-retry"));
    let analyzeAttempt = 0;

    const gemini: GeminiCodeService = {
      async analyzeExerciseImages(): Promise<ExerciseAnalysis> {
        analyzeAttempt++;
        if (analyzeAttempt === 1) {
          throw new Error("Temporary Gemini 503 timeout");
        }
        return {
          legible: true,
          needsReview: false,
          detectedExercises: [
            {
              title: "Recuperado",
              statement: "Añadir saludo",
              examples: [],
              mandatoryRequirements: [],
              optionalRequirements: [],
              technicalConstraints: [],
              ambiguousOrIllegibleParts: [],
            },
          ],
          targetFiles: ["app.js"],
          confidence: 0.95,
          warnings: [],
        };
      },
      async generateImplementation(): Promise<ImplementationPlan> {
        return {
          summary: "Saludo implementado",
          files: [{ path: "app.js", action: "modify", content: "console.log('hola');\n" }],
          tests: [],
          warnings: [],
        };
      },
      async correctImplementation() {
        throw new Error("Not needed");
      },
    };

    const processor = new ExerciseJobProcessor({
      persistence: harness.persistence,
      storage: harness.storage,
      gemini,
      github: makeMockGitHub(),
      telegram: harness.telegram,
    });

    // Attempt 1 fails transiently -> throws so BullMQ schedules backoff retry
    await expect(
      processor.process({ jobId: "job-retry", attemptNumber: 1, maxAttempts: 3 })
    ).rejects.toThrow("Temporary Gemini 503 timeout");

    // Attempt 2 succeeds
    await processor.process({ jobId: "job-retry", attemptNumber: 2, maxAttempts: 3 });

    expect(harness.getJob().status).toBe("COMPLETED");
    // TELEGRAM_STARTED was NOT duplicated on retry!
    const startedMsgs = harness.sentNotifications.filter((n) => n.eventKey === "TELEGRAM_STARTED");
    expect(startedMsgs).toHaveLength(1);
    expect(harness.sentNotifications.filter((n) => n.eventKey === "TELEGRAM_COMPLETED")).toHaveLength(
      1
    );
  });

  it("notifies Telegram ONCE on 503 saturation, reuses cached analysis, keeps retrying, and completes", async () => {
    const harness = createInMemoryHarness(makeBaseJob("job-saturated"));
    let analyzeCalls = 0;
    let generateCalls = 0;

    const gemini: GeminiCodeService = {
      async analyzeExerciseImages(): Promise<ExerciseAnalysis> {
        analyzeCalls++;
        return {
          legible: true,
          needsReview: false,
          detectedExercises: [
            {
              title: "Ejercicio 1",
              statement: "Añadir alerta",
              examples: [],
              mandatoryRequirements: [],
              optionalRequirements: [],
              technicalConstraints: [],
              ambiguousOrIllegibleParts: [],
            },
          ],
          targetFiles: ["app.js"],
          confidence: 0.95,
          warnings: [],
        };
      },
      async generateImplementation(): Promise<ImplementationPlan> {
        generateCalls++;
        if (generateCalls < 3) {
          throw new Error("503 Service Unavailable: high demand");
        }
        return {
          summary: "Completado tras saturación",
          files: [{ path: "app.js", action: "modify", content: "console.log('ok');\n" }],
          tests: [],
          warnings: [],
        };
      },
      async correctImplementation() {
        throw new Error("Not needed");
      },
    };

    const processor = new ExerciseJobProcessor({
      persistence: harness.persistence,
      storage: harness.storage,
      gemini,
      github: makeMockGitHub(),
      telegram: harness.telegram,
    });

    // Attempt 1 & 2 hit 503 saturation -> stay QUEUED, notify TELEGRAM_SATURATED once, rethrow for BullMQ
    await expect(
      processor.process({ jobId: "job-saturated", attemptNumber: 1, maxAttempts: 25 })
    ).rejects.toThrow("503");
    expect(harness.getJob().status).toBe("QUEUED");

    await expect(
      processor.process({ jobId: "job-saturated", attemptNumber: 2, maxAttempts: 25 })
    ).rejects.toThrow("503");
    expect(harness.getJob().status).toBe("QUEUED");

    // Attempt 3 succeeds!
    await processor.process({ jobId: "job-saturated", attemptNumber: 3, maxAttempts: 25 });

    expect(harness.getJob().status).toBe("COMPLETED");
    // Analysis was cached from attempt 1 and NOT re-run on attempts 2 & 3!
    expect(analyzeCalls).toBe(1);
    expect(generateCalls).toBe(3);
    // Exactly ONE Telegram saturation alert (never spams!) + ONE completed alert
    expect(harness.sentNotifications.filter((n) => n.eventKey === "TELEGRAM_SATURATED")).toHaveLength(1);
    expect(harness.sentNotifications.filter((n) => n.eventKey === "TELEGRAM_COMPLETED")).toHaveLength(1);
  });

  it("skips GitHub commit when skipGitHub is enabled (preview-only mode) and still notifies Telegram", async () => {
    const harness = createInMemoryHarness({ ...makeBaseJob("job-preview"), skipGitHub: true });
    let published = false;

    const gemini: GeminiCodeService = {
      async analyzeExerciseImages(): Promise<ExerciseAnalysis> {
        return {
          legible: true,
          needsReview: false,
          detectedExercises: [
            {
              title: "Solo vista previa",
              statement: "Botón interactivo",
              examples: [],
              mandatoryRequirements: [],
              optionalRequirements: [],
              technicalConstraints: [],
              ambiguousOrIllegibleParts: [],
            },
          ],
          targetFiles: ["app.js"],
          confidence: 0.95,
          warnings: [],
        };
      },
      async generateImplementation(): Promise<ImplementationPlan> {
        return {
          summary: "Listo en vista previa",
          files: [{ path: "app.js", action: "modify", content: "console.log('preview');\n" }],
          tests: [],
          warnings: [],
        };
      },
      async correctImplementation() {
        throw new Error("Not needed");
      },
    };

    const processor = new ExerciseJobProcessor({
      persistence: harness.persistence,
      storage: harness.storage,
      gemini,
      github: makeMockGitHub(() => {
        published = true;
      }),
      telegram: harness.telegram,
    });

    await processor.process({ jobId: "job-preview", attemptNumber: 1, maxAttempts: 25 });

    expect(published).toBe(false);
    expect(harness.getJob().status).toBe("COMPLETED");
    const completedNotice = harness.sentNotifications.find(
      (n) => n.eventKey === "TELEGRAM_COMPLETED"
    );
    expect(completedNotice?.skipGitHub).toBe(true);
  });

  it("starts every job cleanly from canonicalBaseFiles and resets untouched dirty files on main", async () => {
    const harness = createInMemoryHarness(makeBaseJob("job-canonical"));
    let receivedHtmlInGemini = "";
    let publishedChanges: Array<{ path: string; content?: string }> = [];

    const canonicalBaseFiles = {
      "index.html": "<!DOCTYPE html><html><head><link rel=\"stylesheet\" href=\"style.css\"></head><body><h1>BASE LIMPIA</h1><script src=\"app.js\"></script></body></html>",
      "style.css": "body { background: #0c1222; }",
      "app.js": "console.log('base limpia');",
    };

    const dirtyGitHub: GitHubRepositoryService = {
      getConfiguredRepo: () => ({
        owner: "luismontelongocalderin-cpu",
        repo: "cosmo",
        baseBranch: "main",
      }),
      async fetchRepositorySnapshot(owner, repo, baseBranch) {
        return {
          owner,
          repo,
          baseBranch,
          baseCommitSha: "dirty-sha",
          baseTreeSha: "dirty-tree",
          fileTree: ["index.html", "style.css", "app.js"],
          relevantFiles: new Map([
            ["index.html", "<html><body>OLD EXERCISE LEFTOVER</body></html>"],
            ["style.css", ".old-exercise { color: pink; }"],
            ["app.js", "console.log('old leftover');"],
          ]),
          techSummary: "HTML5, CSS3, JavaScript",
        };
      },
      async publishValidatedChanges({ owner, repo, changes }) {
        publishedChanges = changes.map((c) => ({ path: c.path, content: c.content }));
        return {
          branchName: "main",
          commitSha: "clean-sha-1",
          commitUrl: `https://github.com/${owner}/${repo}/commit/clean-sha-1`,
          repoUrl: `https://github.com/${owner}/${repo}`,
          mergedToBase: true,
          alreadyPublished: false,
        };
      },
    };

    const gemini: GeminiCodeService = {
      async analyzeExerciseImages(_imgs, repoCtx): Promise<ExerciseAnalysis> {
        receivedHtmlInGemini =
          repoCtx.relevantFiles.find((f) => f.path === "index.html")?.content ?? "";
        return {
          legible: true,
          needsReview: false,
          detectedExercises: [
            {
              title: "Nuevo ej",
              statement: "Añadir alerta",
              examples: [],
              mandatoryRequirements: [],
              optionalRequirements: [],
              technicalConstraints: [],
              ambiguousOrIllegibleParts: [],
            },
          ],
          targetFiles: ["app.js"],
          confidence: 0.95,
          warnings: [],
        };
      },
      async generateImplementation(): Promise<ImplementationPlan> {
        return {
          summary: "Añadido en app.js sobre base limpia",
          files: [
            {
              path: "app.js",
              action: "modify",
              content: "console.log('base limpia');\nconsole.log('nuevo ej');\n",
            },
          ],
          tests: [],
          warnings: [],
        };
      },
      async correctImplementation() {
        throw new Error("Not needed");
      },
    };

    const processor = new ExerciseJobProcessor({
      persistence: harness.persistence,
      storage: harness.storage,
      gemini,
      github: dirtyGitHub,
      telegram: harness.telegram,
      canonicalBaseFiles,
    });

    await processor.process({ jobId: "job-canonical", attemptNumber: 1, maxAttempts: 25 });

    // Gemini saw the clean canonical base, NOT the old leftover exercise from main
    expect(receivedHtmlInGemini).toContain("BASE LIMPIA");
    expect(receivedHtmlInGemini).not.toContain("OLD EXERCISE LEFTOVER");

    // Published changes include app.js with new code AND reset index.html & style.css cleanly to base
    expect(publishedChanges.map((c) => c.path).sort()).toEqual([
      "app.js",
      "index.html",
      "style.css",
    ]);
    expect(publishedChanges.find((c) => c.path === "style.css")?.content).toBe(
      canonicalBaseFiles["style.css"]
    );
  });
});
