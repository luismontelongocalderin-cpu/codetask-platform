import path from "node:path";
import vm from "node:vm";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import ts from "typescript";
import { validateRepositoryPath } from "@codetask/shared";
import type { PreparedFileChange } from "./implementation.engine.js";

const execFileAsync = promisify(execFile);

export interface ValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  checksRun: string[];
}

export interface ValidationOptions {
  workspaceDir: string;
  changes: PreparedFileChange[];
  allFiles: Map<string, string>;
  repoTree: string[];
  runProjectCommands?: boolean;
  allowPlatformFiles?: boolean;
}

const VOID_HTML_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

function isExternalUrl(ref: string): boolean {
  return (
    /^(https?:|data:|mailto:|tel:|javascript:|#)/i.test(ref.trim()) ||
    ref.trim().startsWith("//")
  );
}

/**
 * Validates JavaScript syntax using Node's V8 compiler without executing the code.
 */
export function validateJavaScriptSyntax(filePath: string, source: string): string[] {
  const errors: string[] = [];
  // First check with TypeScript parser (handles both ESM imports/exports and classic scripts)
  const sourceFile = ts.createSourceFile(
    filePath,
    source,
    ts.ScriptTarget.ES2022,
    true,
    ts.ScriptKind.JS
  );
  const parseDiagnostics = (
    sourceFile as unknown as { parseDiagnostics?: ts.Diagnostic[] }
  ).parseDiagnostics;

  if (parseDiagnostics && parseDiagnostics.length > 0) {
    for (const diag of parseDiagnostics) {
      const msg = ts.flattenDiagnosticMessageText(diag.messageText, "\n");
      const pos =
        diag.start !== undefined ? sourceFile.getLineAndCharacterOfPosition(diag.start) : null;
      const loc = pos ? ` (line ${pos.line + 1}, col ${pos.character + 1})` : "";
      errors.push(`JavaScript syntax error in ${filePath}${loc}: ${msg}`);
    }
    return errors;
  }

  // Additional V8 parse-only verification for classic scripts (no import/export)
  const looksLikeModule = /^\s*(import|export)\s/m.test(source);
  if (!looksLikeModule) {
    try {
      // new vm.Script compiles syntax ONLY; it never executes the script
      new vm.Script(source, { filename: filePath });
    } catch (err) {
      errors.push(
        `JavaScript syntax error in ${filePath}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  return errors;
}

/**
 * Validates TypeScript syntax (and JSX/TSX) without executing code.
 */
export function validateTypeScriptSyntax(filePath: string, source: string): string[] {
  const errors: string[] = [];
  const ext = path.extname(filePath).toLowerCase();
  const scriptKind = ext === ".tsx" ? ts.ScriptKind.TSX : ts.ScriptKind.TS;

  const sourceFile = ts.createSourceFile(
    filePath,
    source,
    ts.ScriptTarget.ES2022,
    true,
    scriptKind
  );
  const parseDiagnostics = (
    sourceFile as unknown as { parseDiagnostics?: ts.Diagnostic[] }
  ).parseDiagnostics;

  if (parseDiagnostics && parseDiagnostics.length > 0) {
    for (const diag of parseDiagnostics) {
      const msg = ts.flattenDiagnosticMessageText(diag.messageText, "\n");
      const pos =
        diag.start !== undefined ? sourceFile.getLineAndCharacterOfPosition(diag.start) : null;
      const loc = pos ? ` (line ${pos.line + 1}, col ${pos.character + 1})` : "";
      errors.push(`TypeScript syntax error in ${filePath}${loc}: ${msg}`);
    }
  }

  return errors;
}

/**
 * Validates CSS balanced braces, unclosed comments, and non-empty rules.
 */
export function validateCssSyntax(filePath: string, source: string): string[] {
  const errors: string[] = [];
  let inComment = false;
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let braceDepth = 0;

  for (let i = 0; i < source.length; i++) {
    const ch = source[i]!;
    const next = source[i + 1];

    if (inComment) {
      if (ch === "*" && next === "/") {
        inComment = false;
        i++;
      }
      continue;
    }

    if (inSingleQuote) {
      if (ch === "\\") {
        i++;
      } else if (ch === "'") {
        inSingleQuote = false;
      }
      continue;
    }

    if (inDoubleQuote) {
      if (ch === "\\") {
        i++;
      } else if (ch === '"') {
        inDoubleQuote = false;
      }
      continue;
    }

    if (ch === "/" && next === "*") {
      inComment = true;
      i++;
      continue;
    }
    if (ch === "'") {
      inSingleQuote = true;
      continue;
    }
    if (ch === '"') {
      inDoubleQuote = true;
      continue;
    }
    if (ch === "{") {
      braceDepth++;
    } else if (ch === "}") {
      braceDepth--;
      if (braceDepth < 0) {
        errors.push(`CSS syntax error in ${filePath}: unexpected closing brace '}'`);
        return errors;
      }
    }
  }

  if (inComment) errors.push(`CSS syntax error in ${filePath}: unclosed /* comment */`);
  if (inSingleQuote || inDoubleQuote) {
    errors.push(`CSS syntax error in ${filePath}: unclosed string literal`);
  }
  if (braceDepth !== 0) {
    errors.push(`CSS syntax error in ${filePath}: unbalanced curly braces (${braceDepth} unclosed)`);
  }

  return errors;
}

/**
 * Validates HTML structure, inline <script> JS syntax, and local asset references (CSS/JS/images).
 */
export function validateHtmlFile(
  filePath: string,
  source: string,
  knownFiles: Set<string>
): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!source.trim()) {
    errors.push(`HTML file ${filePath} is empty`);
    return { errors, warnings };
  }

  const lower = source.toLowerCase();
  if (!lower.includes("<html") || !lower.includes("</html>")) {
    warnings.push(`HTML file ${filePath} is missing <html>...</html> wrapper`);
  }
  if (!lower.includes("<body") || !lower.includes("</body>")) {
    warnings.push(`HTML file ${filePath} is missing <body>...</body> section`);
  }

  // Strip HTML comments before checking references & tags
  const withoutComments = source.replace(/<!--[\s\S]*?-->/g, "");

  // Validate inline <script> blocks (without src)
  const scriptRegex = /<script([^>]*)>([\s\S]*?)<\/script>/gi;
  let scriptMatch: RegExpExecArray | null;
  let inlineIdx = 0;
  while ((scriptMatch = scriptRegex.exec(withoutComments)) !== null) {
    const attrs = scriptMatch[1] ?? "";
    const body = scriptMatch[2] ?? "";
    const hasSrc = /\bsrc\s*=/i.test(attrs);
    const isJsonScript = /\btype\s*=\s*["']application\/(ld\+)?json["']/i.test(attrs);
    if (!hasSrc && !isJsonScript && body.trim().length > 0) {
      inlineIdx++;
      const jsErrors = validateJavaScriptSyntax(`${filePath}#inline-script-${inlineIdx}`, body);
      errors.push(...jsErrors);
    }
  }

  // Validate local <link href="...">, <script src="...">, and <img src="..."> references
  const dir = path.posix.dirname(filePath);
  const resolveRef = (ref: string): string => {
    const clean = ref.split("?")[0]!.split("#")[0]!.trim();
    const joined = clean.startsWith("/")
      ? clean.slice(1)
      : dir === "."
        ? clean
        : path.posix.normalize(path.posix.join(dir, clean));
    return joined.replace(/^\.\//, "");
  };

  const refPatterns: Array<{ regex: RegExp; kind: string }> = [
    { regex: /<link[^>]+href\s*=\s*["']([^"']+)["']/gi, kind: "CSS/link" },
    { regex: /<script[^>]+src\s*=\s*["']([^"']+)["']/gi, kind: "script" },
    { regex: /<img[^>]+src\s*=\s*["']([^"']+)["']/gi, kind: "image" },
  ];

  for (const { regex, kind } of refPatterns) {
    let match: RegExpExecArray | null;
    while ((match = regex.exec(withoutComments)) !== null) {
      const ref = match[1]!;
      if (!ref || isExternalUrl(ref)) continue;
      const target = resolveRef(ref);
      if (!knownFiles.has(target)) {
        errors.push(`Broken local ${kind} reference in ${filePath}: '${ref}' (resolved to '${target}') does not exist`);
      }
    }
  }

  // Check basic structural tag balance for key semantic tags
  const tagCheckSource = withoutComments
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "");

  const stack: string[] = [];
  const tagRegex = /<\/?([a-zA-Z][a-zA-Z0-9-]*)\b[^>]*\/?>/g;
  let tagMatch: RegExpExecArray | null;
  while ((tagMatch = tagRegex.exec(tagCheckSource)) !== null) {
    const full = tagMatch[0]!;
    const tag = tagMatch[1]!.toLowerCase();
    if (VOID_HTML_TAGS.has(tag) || full.endsWith("/>")) continue;

    if (full.startsWith("</")) {
      const last = stack[stack.length - 1];
      if (last === tag) {
        stack.pop();
      } else if (stack.includes(tag)) {
        errors.push(`Mismatched HTML closing tag </${tag}> in ${filePath} (expected </${last}>)`);
        while (stack.length > 0 && stack.pop() !== tag) {
          // unwind to matching tag
        }
      } else {
        errors.push(`Unexpected HTML closing tag </${tag}> in ${filePath}`);
      }
    } else {
      stack.push(tag);
    }
  }

  if (stack.length > 0) {
    errors.push(
      `Unclosed HTML tag(s) in ${filePath}: ${stack.slice(-5).map((t) => `<${t}>`).join(", ")}`
    );
  }

  return { errors, warnings };
}

const TRUNCATION_PLACEHOLDER_PATTERNS = [
  /\/\/\s*\.\.\.\s*(?:resto|rest|existing|código existente|existing code|keep|mantener)/i,
  /\/\*\s*\.\.\.\s*(?:resto|rest|existing|código existente|existing code|keep|mantener)/i,
  /<!--\s*\.\.\.\s*(?:resto|rest|existing|código existente|existing html|keep|mantener)/i,
];

function validateBasePreservation(change: PreparedFileChange): string[] {
  if (change.action !== "modify" || !change.previousContent || change.content === undefined) {
    return [];
  }

  const errors: string[] = [];
  const prev = change.previousContent;
  const next = change.content;

  for (const pattern of TRUNCATION_PLACEHOLDER_PATTERNS) {
    if (pattern.test(next)) {
      errors.push(
        `File ${change.path} contains a truncation placeholder comment instead of the complete base file content.`
      );
      break;
    }
  }

  // Guard real base files (>= 500 chars) against accidental truncation or full overwrites
  if (prev.length >= 500 && next.length < Math.floor(prev.length * 0.85)) {
    errors.push(
      `File ${change.path} lost existing base content (previous length ${prev.length} chars, new length ${next.length} chars). Return the COMPLETE existing base file plus the new exercise.`
    );
  }

  if (change.path.toLowerCase() === "index.html") {
    const prevLower = prev.toLowerCase();
    const nextLower = next.toLowerCase();
    for (const marker of ["<header", "<footer", "app.js"]) {
      if (prevLower.includes(marker) && !nextLower.includes(marker)) {
        errors.push(
          `File index.html is missing existing base element '${marker}'. Preserve the complete base page and insert the new exercise before the footer.`
        );
      }
    }
  }

  return errors;
}

export class ValidationEngine {
  /**
   * Runs comprehensive static & structural validation across all modified/created files
   * inside the isolated workspace. Never leaks secrets into subprocesses.
   */
  async validate(options: ValidationOptions): Promise<ValidationResult> {
    const errors: string[] = [];
    const warnings: string[] = [];
    const checksRun: string[] = [];

    const knownFiles = new Set<string>([
      ...options.repoTree,
      ...options.allFiles.keys(),
    ]);
    for (const change of options.changes) {
      if (change.action === "delete") {
        knownFiles.delete(change.path);
      } else {
        knownFiles.add(change.path);
      }
    }

    checksRun.push("path-security");
    for (const change of options.changes) {
      const pathCheck = validateRepositoryPath(change.path, {
        allowPlatformFiles: options.allowPlatformFiles,
      });
      if (!pathCheck.valid) {
        errors.push(`Forbidden path '${change.path}': ${pathCheck.reason}`);
        continue;
      }

      if (change.action === "delete") continue;
      const content = change.content ?? "";
      const ext = path.extname(change.path).toLowerCase();

      checksRun.push(`base-preservation:${change.path}`);
      errors.push(...validateBasePreservation(change));

      if (ext === ".js" || ext === ".mjs" || ext === ".cjs") {
        checksRun.push(`js-syntax:${change.path}`);
        errors.push(...validateJavaScriptSyntax(change.path, content));
      } else if (ext === ".ts" || ext === ".tsx") {
        checksRun.push(`ts-syntax:${change.path}`);
        errors.push(...validateTypeScriptSyntax(change.path, content));
      } else if (ext === ".css") {
        checksRun.push(`css-syntax:${change.path}`);
        errors.push(...validateCssSyntax(change.path, content));
      } else if (ext === ".html" || ext === ".htm") {
        checksRun.push(`html-validation:${change.path}`);
        const htmlResult = validateHtmlFile(change.path, content, knownFiles);
        errors.push(...htmlResult.errors);
        warnings.push(...htmlResult.warnings);
      } else if (ext === ".json") {
        checksRun.push(`json-syntax:${change.path}`);
        try {
          JSON.parse(content);
        } catch (err) {
          errors.push(
            `JSON syntax error in ${change.path}: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      }
    }

    // Optional isolated project test/build verification when the target repo itself is a Node project
    // Only runs safe predefined scripts if explicitly enabled and package.json exists in workspace
    // with a completely scrubbed environment (ZERO secrets or internal URLs).
    if (options.runProjectCommands && errors.length === 0 && options.allFiles.has("package.json")) {
      const pkgRaw = options.allFiles.get("package.json")!;
      try {
        const pkg = JSON.parse(pkgRaw) as { scripts?: Record<string, string> };
        const scrubbedEnv: Record<string, string> = {
          PATH: process.env.PATH ?? "",
          NODE_ENV: "test",
          CI: "true",
        };

        if (pkg.scripts?.test && !pkg.scripts.test.includes("no test specified")) {
          checksRun.push("isolated-npm-test");
          await execFileAsync(process.platform === "win32" ? "npm.cmd" : "npm", ["test"], {
            cwd: options.workspaceDir,
            env: scrubbedEnv,
            timeout: 60_000,
            maxBuffer: 1024 * 1024,
          });
        }
      } catch (err) {
        errors.push(
          `Isolated project test failed: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    return {
      valid: errors.length === 0,
      errors,
      warnings,
      checksRun,
    };
  }
}
