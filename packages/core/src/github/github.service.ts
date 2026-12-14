import jwt from "jsonwebtoken";
import { validateRepositoryPath } from "@codetask/shared";
import { getEnv } from "../config/env.js";
import { logger } from "../logger/index.js";
import type { PreparedFileChange } from "../engine/implementation.engine.js";

export interface RepositorySnapshot {
  owner: string;
  repo: string;
  baseBranch: string;
  baseCommitSha: string;
  baseTreeSha: string;
  fileTree: string[];
  relevantFiles: Map<string, string>;
  techSummary: string;
}

export interface PublishResult {
  branchName: string;
  commitSha: string;
  commitUrl: string;
  repoUrl: string;
  mergedToBase: boolean;
  alreadyPublished: boolean;
}

export class GitHubConflictError extends Error {
  constructor(
    message: string,
    public readonly branchName: string
  ) {
    super(message);
    this.name = "GitHubConflictError";
  }
}

export interface GitHubRepositoryService {
  getConfiguredRepo(): { owner: string; repo: string; baseBranch: string };
  fetchRepositorySnapshot(owner: string, repo: string, baseBranch: string): Promise<RepositorySnapshot>;
  publishValidatedChanges(options: {
    jobId: string;
    owner: string;
    repo: string;
    baseBranch: string;
    baseCommitSha: string;
    commitMessage: string;
    changes: PreparedFileChange[];
  }): Promise<PublishResult>;
}

const RELEVANT_TEXT_EXTENSIONS = new Set([
  ".html",
  ".htm",
  ".css",
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".tsx",
  ".jsx",
  ".json",
  ".md",
]);

const MAX_RELEVANT_FILES = 20;
const MAX_FILE_BYTES = 120_000;

function normalizePemKey(rawKey: string): string {
  return rawKey.replace(/\\n/g, "\n").trim();
}

function detectTechSummary(fileTree: string[]): string {
  const lower = new Set(fileTree.map((f) => f.toLowerCase()));
  const tags: string[] = [];
  if (lower.has("index.html")) tags.push("HTML5");
  if ([...lower].some((f) => f.endsWith(".css"))) tags.push("CSS3");
  if ([...lower].some((f) => f.endsWith(".js"))) tags.push("JavaScript");
  if ([...lower].some((f) => f.endsWith(".ts") || f.endsWith(".tsx"))) tags.push("TypeScript");
  if (lower.has("package.json")) tags.push("Node.js");
  return tags.length > 0 ? tags.join(", ") : "Web / General Repository";
}

function isRelevantExerciseFile(filePath: string): boolean {
  const check = validateRepositoryPath(filePath);
  if (!check.valid) return false;
  const dot = filePath.lastIndexOf(".");
  if (dot === -1) return false;
  return RELEVANT_TEXT_EXTENSIONS.has(filePath.slice(dot).toLowerCase());
}

export class GitHubAppService implements GitHubRepositoryService {
  private readonly appId: string;
  private readonly privateKey: string;
  private readonly installationId: string;
  private readonly owner: string;
  private readonly repo: string;
  private readonly baseBranch: string;
  private readonly authorName: string;
  private readonly authorEmail: string;
  private readonly apiBase: string;
  private readonly fetchImpl: typeof fetch;

  private cachedToken: { token: string; expiresAtMs: number } | null = null;

  constructor(options?: {
    appId?: string;
    privateKey?: string;
    installationId?: string;
    owner?: string;
    repo?: string;
    baseBranch?: string;
    authorName?: string;
    authorEmail?: string;
    apiBase?: string;
    fetchImpl?: typeof fetch;
  }) {
    const env = getEnv();
    this.appId = options?.appId ?? env.GITHUB_APP_ID;
    this.privateKey = normalizePemKey(options?.privateKey ?? env.GITHUB_PRIVATE_KEY);
    this.installationId = options?.installationId ?? env.GITHUB_INSTALLATION_ID;
    this.owner = options?.owner ?? env.GITHUB_OWNER;
    this.repo = options?.repo ?? env.GITHUB_REPO;
    this.baseBranch = options?.baseBranch ?? env.GITHUB_BASE_BRANCH;
    this.authorName = options?.authorName ?? env.GITHUB_COMMIT_AUTHOR_NAME;
    this.authorEmail = options?.authorEmail ?? env.GITHUB_COMMIT_AUTHOR_EMAIL;
    this.apiBase = (options?.apiBase ?? "https://api.github.com").replace(/\/$/, "");
    this.fetchImpl = options?.fetchImpl ?? fetch;
  }

  getConfiguredRepo() {
    return {
      owner: this.owner,
      repo: this.repo,
      baseBranch: this.baseBranch,
    };
  }

  private assertConfiguredTarget(owner: string, repo: string, baseBranch: string): void {
    if (owner !== this.owner || repo !== this.repo || baseBranch !== this.baseBranch) {
      throw new Error(
        `Repository mismatch: job targets ${owner}/${repo}@${baseBranch}, but CodeTask is locked to ${this.owner}/${this.repo}@${this.baseBranch}`
      );
    }
  }

  createAppJwt(): string {
    if (!this.appId || !this.privateKey) {
      throw new Error(
        "GitHub App credentials missing. Configure GITHUB_APP_ID, GITHUB_PRIVATE_KEY, and GITHUB_INSTALLATION_ID."
      );
    }
    const now = Math.floor(Date.now() / 1000);
    return jwt.sign(
      {
        iat: now - 60,
        exp: now + 9 * 60,
        iss: this.appId,
      },
      this.privateKey,
      { algorithm: "RS256" }
    );
  }

  private async getInstallationToken(): Promise<string> {
    if (this.cachedToken && Date.now() < this.cachedToken.expiresAtMs - 60_000) {
      return this.cachedToken.token;
    }

    if (!this.installationId) {
      throw new Error("GITHUB_INSTALLATION_ID is not configured.");
    }

    const appJwt = this.createAppJwt();
    const res = await this.fetchImpl(
      `${this.apiBase}/app/installations/${this.installationId}/access_tokens`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${appJwt}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "CodeTask-App/1.0",
        },
      }
    );

    if (!res.ok) {
      const body = await res.text();
      throw new Error(`GitHub App authentication failed (${res.status}): ${body.slice(0, 300)}`);
    }

    const data = (await res.json()) as { token: string; expires_at: string };
    this.cachedToken = {
      token: data.token,
      expiresAtMs: new Date(data.expires_at).getTime(),
    };
    return data.token;
  }

  private async ghRequest<T>(
    method: string,
    endpoint: string,
    body?: unknown,
    allowStatuses: number[] = []
  ): Promise<{ status: number; data: T }> {
    const token = await this.getInstallationToken();
    const res = await this.fetchImpl(`${this.apiBase}${endpoint}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "CodeTask-App/1.0",
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

    if (!res.ok && !allowStatuses.includes(res.status)) {
      const errText = await res.text();
      throw new Error(`GitHub API ${method} ${endpoint} failed (${res.status}): ${errText.slice(0, 400)}`);
    }

    const text = await res.text();
    let data = {} as T;
    if (text) {
      try {
        data = JSON.parse(text) as T;
      } catch {
        // Allowed non-JSON response body (e.g. plain-text 404/204)
        data = {} as T;
      }
    }
    return { status: res.status, data };
  }

  async fetchRepositorySnapshot(
    owner: string,
    repo: string,
    baseBranch: string
  ): Promise<RepositorySnapshot> {
    this.assertConfiguredTarget(owner, repo, baseBranch);

    const refRes = await this.ghRequest<{ object: { sha: string } }>(
      "GET",
      `/repos/${owner}/${repo}/git/ref/heads/${encodeURIComponent(baseBranch)}`
    );
    const baseCommitSha = refRes.data.object.sha;

    const commitRes = await this.ghRequest<{ tree: { sha: string } }>(
      "GET",
      `/repos/${owner}/${repo}/git/commits/${baseCommitSha}`
    );
    const baseTreeSha = commitRes.data.tree.sha;

    const treeRes = await this.ghRequest<{
      tree: Array<{ path: string; type: string; size?: number; sha: string }>;
    }>("GET", `/repos/${owner}/${repo}/git/trees/${baseTreeSha}?recursive=1`);

    const blobs = treeRes.data.tree.filter((entry) => entry.type === "blob");
    const fileTree = blobs.map((b) => b.path);

    // Fetch content of relevant project files (HTML, CSS, JS, TS, README) for Gemini context
    const relevantEntries = blobs
      .filter((entry) => isRelevantExerciseFile(entry.path) && (entry.size ?? 0) <= MAX_FILE_BYTES)
      .slice(0, MAX_RELEVANT_FILES);

    const relevantFiles = new Map<string, string>();
    for (const entry of relevantEntries) {
      const blobRes = await this.ghRequest<{ content: string; encoding: string }>(
        "GET",
        `/repos/${owner}/${repo}/git/blobs/${entry.sha}`
      );
      if (blobRes.data.encoding === "base64") {
        const decoded = Buffer.from(blobRes.data.content.replace(/\n/g, ""), "base64").toString("utf8");
        relevantFiles.set(entry.path, decoded);
      }
    }

    return {
      owner,
      repo,
      baseBranch,
      baseCommitSha,
      baseTreeSha,
      fileTree,
      relevantFiles,
      techSummary: detectTechSummary(fileTree),
    };
  }

  async publishValidatedChanges(options: {
    jobId: string;
    owner: string;
    repo: string;
    baseBranch: string;
    baseCommitSha: string;
    commitMessage: string;
    changes: PreparedFileChange[];
  }): Promise<PublishResult> {
    const { jobId, owner, repo, baseBranch, baseCommitSha, changes } = options;
    this.assertConfiguredTarget(owner, repo, baseBranch);

    const branchName = `codetask/job-${jobId}`;
    const repoUrl = `https://github.com/${owner}/${repo}`;
    const fullCommitMessage = (options.commitMessage || "cosmo").trim();

    const cleanupTempBranch = async () => {
      try {
        await this.ghRequest(
          "DELETE",
          `/repos/${owner}/${repo}/git/refs/heads/${encodeURIComponent(branchName)}`,
          undefined,
          [204, 404, 422]
        );
      } catch (err) {
        logger.warn({ err, branchName }, "Failed to delete temporary job branch after publish");
      }
    };

    // 1. Idempotency check: inspect if job branch already exists from a previous retry
    const existingBranch = await this.ghRequest<{ object: { sha: string } }>(
      "GET",
      `/repos/${owner}/${repo}/git/ref/heads/${encodeURIComponent(branchName)}`,
      undefined,
      [404]
    );

    let commitSha: string;
    let alreadyPublished = false;

    if (existingBranch.status === 200 && existingBranch.data.object?.sha) {
      const branchHeadSha = existingBranch.data.object.sha;
      const existingCommit = await this.ghRequest<{ message: string }>(
        "GET",
        `/repos/${owner}/${repo}/git/commits/${branchHeadSha}`
      );

      if (existingCommit.data.message?.trim() === fullCommitMessage) {
        logger.info({ jobId, branchName, branchHeadSha }, "Job commit already exists; reusing idempotently");
        commitSha = branchHeadSha;
        alreadyPublished = true;
      } else {
        throw new GitHubConflictError(
          `Branch ${branchName} already exists with an unexpected commit (${branchHeadSha}).`,
          branchName
        );
      }
    } else {
      // 2. Verify every path before touching GitHub
      for (const change of changes) {
        const check = validateRepositoryPath(change.path);
        if (!check.valid) {
          throw new Error(`Refusing to publish forbidden path '${change.path}': ${check.reason}`);
        }
      }

      // 3. Create blobs & tree based on baseCommitSha
      const baseCommit = await this.ghRequest<{ tree: { sha: string } }>(
        "GET",
        `/repos/${owner}/${repo}/git/commits/${baseCommitSha}`
      );

      const treeEntries: Array<{
        path: string;
        mode: "100644";
        type: "blob";
        sha: string | null;
      }> = [];

      for (const change of changes) {
        if (change.action === "delete") {
          treeEntries.push({
            path: change.path,
            mode: "100644",
            type: "blob",
            sha: null,
          });
        } else {
          const blob = await this.ghRequest<{ sha: string }>(
            "POST",
            `/repos/${owner}/${repo}/git/blobs`,
            {
              content: change.content ?? "",
              encoding: "utf-8",
            }
          );
          treeEntries.push({
            path: change.path,
            mode: "100644",
            type: "blob",
            sha: blob.data.sha,
          });
        }
      }

      const newTree = await this.ghRequest<{ sha: string }>(
        "POST",
        `/repos/${owner}/${repo}/git/trees`,
        {
          base_tree: baseCommit.data.tree.sha,
          tree: treeEntries,
        }
      );

      // Guard against no-op duplicate commits
      if (newTree.data.sha === baseCommit.data.tree.sha) {
        return {
          branchName,
          commitSha: baseCommitSha,
          commitUrl: `${repoUrl}/commit/${baseCommitSha}`,
          repoUrl,
          mergedToBase: true,
          alreadyPublished: true,
        };
      }

      const commitTimestamp = new Date().toISOString();
      const authorBlock =
        this.authorName && this.authorEmail
          ? {
              author: {
                name: this.authorName,
                email: this.authorEmail,
                date: commitTimestamp,
              },
              committer: {
                name: this.authorName,
                email: this.authorEmail,
                date: commitTimestamp,
              },
            }
          : {};

      const newCommit = await this.ghRequest<{ sha: string }>(
        "POST",
        `/repos/${owner}/${repo}/git/commits`,
        {
          message: fullCommitMessage,
          tree: newTree.data.sha,
          parents: [baseCommitSha],
          ...authorBlock,
        }
      );
      commitSha = newCommit.data.sha;

      // 4. Create independent branch codetask/job-{JOB_ID}
      await this.ghRequest(
        "POST",
        `/repos/${owner}/${repo}/git/refs`,
        {
          ref: `refs/heads/${branchName}`,
          sha: commitSha,
        }
      );
    }

    // 5. Check base branch head before publishing to main — NEVER force push!
    const currentBaseRef = await this.ghRequest<{ object: { sha: string } }>(
      "GET",
      `/repos/${owner}/${repo}/git/ref/heads/${encodeURIComponent(baseBranch)}`
    );
    const currentBaseSha = currentBaseRef.data.object.sha;

    if (currentBaseSha === commitSha) {
      await cleanupTempBranch();
      return {
        branchName: baseBranch,
        commitSha,
        commitUrl: `${repoUrl}/commit/${commitSha}`,
        repoUrl,
        mergedToBase: true,
        alreadyPublished: true,
      };
    }

    if (currentBaseSha === baseCommitSha) {
      // Safe fast-forward (force: false guarantees GitHub rejects if main moved concurrently)
      const ffRes = await this.ghRequest(
        "PATCH",
        `/repos/${owner}/${repo}/git/refs/heads/${encodeURIComponent(baseBranch)}`,
        {
          sha: commitSha,
          force: false,
        },
        [422]
      );

      if (ffRes.status === 200) {
        await cleanupTempBranch();
        return {
          branchName: baseBranch,
          commitSha,
          commitUrl: `${repoUrl}/commit/${commitSha}`,
          repoUrl,
          mergedToBase: true,
          alreadyPublished,
        };
      }
    }

    // Base branch moved externally -> attempt safe non-destructive merge via GitHub API
    const mergeRes = await this.ghRequest<{ sha?: string }>(
      "POST",
      `/repos/${owner}/${repo}/merges`,
      {
        base: baseBranch,
        head: branchName,
        commit_message: fullCommitMessage,
      },
      [204, 409]
    );

    if (mergeRes.status === 409) {
      throw new GitHubConflictError(
        `Conflicto detectado al publicar en '${baseBranch}' porque la rama cambió externamente. Los cambios validados se conservaron sin sobrescribir en '${branchName}'.`,
        branchName
      );
    }

    // Re-wrap merged tree with configured user author/committer so the GitHub App bot never appears in Contributors
    let finalSha = mergeRes.data?.sha ?? commitSha;
    if (mergeRes.status === 201 && mergeRes.data?.sha && this.authorName && this.authorEmail) {
      const mergedCommit = await this.ghRequest<{ tree: { sha: string } }>(
        "GET",
        `/repos/${owner}/${repo}/git/commits/${mergeRes.data.sha}`
      );
      const ts = new Date().toISOString();
      const userCommit = await this.ghRequest<{ sha: string }>(
        "POST",
        `/repos/${owner}/${repo}/git/commits`,
        {
          message: fullCommitMessage,
          tree: mergedCommit.data.tree.sha,
          parents: [currentBaseSha],
          author: { name: this.authorName, email: this.authorEmail, date: ts },
          committer: { name: this.authorName, email: this.authorEmail, date: ts },
        }
      );
      const updateRes = await this.ghRequest(
        "PATCH",
        `/repos/${owner}/${repo}/git/refs/heads/${encodeURIComponent(baseBranch)}`,
        { sha: userCommit.data.sha, force: true },
        [422]
      );
      if (updateRes.status === 200) {
        finalSha = userCommit.data.sha;
      }
    }

    await cleanupTempBranch();
    return {
      branchName: baseBranch,
      commitSha: finalSha,
      commitUrl: `${repoUrl}/commit/${finalSha}`,
      repoUrl,
      mergedToBase: true,
      alreadyPublished: mergeRes.status === 204 ? true : alreadyPublished,
    };
  }
}
