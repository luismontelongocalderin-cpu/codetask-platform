import fs from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { ImplementationEngine } from "../packages/core/src/engine/implementation.engine.js";
import { ValidationEngine } from "../packages/core/src/engine/validation.engine.js";

describe("ImplementationEngine & ValidationEngine", () => {
  const implEngine = new ImplementationEngine();
  const validationEngine = new ValidationEngine();

  it("applies changes in an isolated workspace, preserves unrelated files, validates HTML/CSS/JS, and cleans up", async () => {
    const existingFiles = new Map<string, string>([
      [
        "index.html",
        `<!DOCTYPE html><html lang="es"><head><link rel="stylesheet" href="style.css"></head><body><h1>Cosmos</h1><script src="app.js"></script></body></html>`,
      ],
      ["style.css", "body { background: #0c1222; color: #fff; }"],
      ["app.js", "console.log('ready');"],
      ["readme.md", "# Cosmos Explorer\n"],
    ]);

    const session = await implEngine.prepareAndApply({
      jobId: "job-valid-1",
      existingFiles,
      plan: {
        summary: "Implementa contador interactivo",
        files: [
          {
            path: "index.html",
            action: "modify",
            content: `<!DOCTYPE html><html lang="es"><head><link rel="stylesheet" href="style.css"></head><body><h1>Cosmos</h1><button id="counter">0</button><script src="app.js"></script></body></html>`,
          },
          {
            path: "app.js",
            action: "modify",
            content: `const btn = document.getElementById("counter");\nlet count = 0;\nif (btn) { btn.addEventListener("click", () => { count++; btn.textContent = String(count); }); }\n`,
          },
        ],
        tests: [],
        warnings: [],
      },
    });

    const workspacePath = session.workspaceDir;

    try {
      // Unrelated files preserved
      expect(session.allFiles.get("readme.md")).toBe("# Cosmos Explorer\n");
      expect(session.allFiles.get("style.css")).toBe("body { background: #0c1222; color: #fff; }");

      const validation = await validationEngine.validate({
        workspaceDir: session.workspaceDir,
        changes: session.appliedChanges,
        allFiles: session.allFiles,
        repoTree: ["index.html", "style.css", "app.js", "readme.md"],
      });

      expect(validation.valid).toBe(true);
      expect(validation.errors).toEqual([]);
    } finally {
      await session.cleanup();
    }

    // Verify isolated temp workspace was deleted
    await expect(fs.access(workspacePath)).rejects.toThrow();
  });

  it("detects JavaScript syntax errors, broken HTML local references, CSS brace errors, and unclosed tags", async () => {
    const existingFiles = new Map<string, string>([
      ["index.html", "<!DOCTYPE html><html><body></body></html>"],
      ["style.css", "body { color: white; }"],
      ["app.js", "console.log(1);"],
    ]);

    const session = await implEngine.prepareAndApply({
      jobId: "job-invalid-1",
      existingFiles,
      plan: {
        summary: "Broken code test",
        files: [
          {
            path: "index.html",
            action: "modify",
            content: `<!DOCTYPE html><html><head><link rel="stylesheet" href="missing.css"></head><body><div><span>unclosed</body></html>`,
          },
          {
            path: "style.css",
            action: "modify",
            content: "body { color: red; ",
          },
          {
            path: "app.js",
            action: "modify",
            content: "function broken( { return 42; }",
          },
        ],
        tests: [],
        warnings: [],
      },
    });

    try {
      const validation = await validationEngine.validate({
        workspaceDir: session.workspaceDir,
        changes: session.appliedChanges,
        allFiles: session.allFiles,
        repoTree: ["index.html", "style.css", "app.js"],
      });

      expect(validation.valid).toBe(false);
      expect(validation.errors.some((e) => e.includes("missing.css"))).toBe(true);
      expect(validation.errors.some((e) => e.includes("CSS syntax error"))).toBe(true);
      expect(validation.errors.some((e) => e.includes("JavaScript syntax error"))).toBe(true);
    } finally {
      await session.cleanup();
    }
  });

  it("rejects truncated base files or placeholder comments when modifying existing index.html/style.css/app.js", async () => {
    const baseHtml = `<!DOCTYPE html><html lang="es"><head><link rel="stylesheet" href="style.css"></head><body><header>Cosmos</header><main>${"<p>Contenido base del proyecto.</p>".repeat(25)}</main><footer>Pie</footer><script src="app.js"></script></body></html>`;
    const baseCss = `body { background: #0c1222; color: #fff; }\n${".card { padding: 12px; }\n".repeat(30)}`;

    const session = await implEngine.prepareAndApply({
      jobId: "job-truncated-base",
      existingFiles: new Map([
        ["index.html", baseHtml],
        ["style.css", baseCss],
        ["app.js", "console.log('base');"],
      ]),
      plan: {
        summary: "Bad truncated output",
        files: [
          {
            path: "index.html",
            action: "modify",
            content: `<!DOCTYPE html><html><body><!-- ... resto del html existente ... --><div>Solo ejercicio</div></body></html>`,
          },
          {
            path: "style.css",
            action: "modify",
            content: `.nuevo { color: blue; }`,
          },
        ],
        tests: [],
        warnings: [],
      },
    });

    try {
      const validation = await validationEngine.validate({
        workspaceDir: session.workspaceDir,
        changes: session.appliedChanges,
        allFiles: session.allFiles,
        repoTree: ["index.html", "style.css", "app.js"],
      });

      expect(validation.valid).toBe(false);
      expect(validation.errors.some((e) => e.includes("truncation placeholder"))).toBe(true);
      expect(validation.errors.some((e) => e.includes("lost existing base content"))).toBe(true);
    } finally {
      await session.cleanup();
    }
  });

  it("rejects Gemini plans attempting path traversal outside project root", async () => {
    await expect(
      implEngine.prepareAndApply({
        jobId: "job-evil-1",
        existingFiles: new Map(),
        plan: {
          summary: "Malicious path",
          files: [
            {
              path: "../../outside.js",
              action: "create",
              content: "alert(1);",
            },
          ],
          tests: [],
          warnings: [],
        },
      })
    ).rejects.toThrow(/Invalid file path/i);
  });
});
