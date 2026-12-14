import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  GitHubAppService,
  GitHubConflictError,
} from "../packages/core/src/github/github.service.js";

function generateTestRsaKey(): string {
  const { privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  return privateKey;
}

describe("GitHubAppService (mocked API, zero real pushes)", () => {
  const testPrivateKey = generateTestRsaKey();

  it("authenticates as GitHub App, creates codetask/job-{id} branch, commits, and safely fast-forwards main", async () => {
    const calls: Array<{ method: string; url: string; body?: unknown }> = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, url, body });

      if (url.endsWith("/app/installations/999/access_tokens")) {
        return new Response(
          JSON.stringify({
            token: "ghs_mock_installation_token",
            expires_at: new Date(Date.now() + 3600_000).toISOString(),
          }),
          { status: 201 }
        );
      }

      // Check existing job branch -> 404 (not created yet)
      if (method === "GET" && url.includes("/git/ref/heads/codetask%2Fjob-job123")) {
        return new Response("Not Found", { status: 404 });
      }

      if (method === "GET" && url.includes("/git/commits/base-sha-1")) {
        return new Response(JSON.stringify({ tree: { sha: "base-tree-1" } }), { status: 200 });
      }

      if (method === "POST" && url.endsWith("/git/blobs")) {
        return new Response(JSON.stringify({ sha: "blob-sha-1" }), { status: 201 });
      }

      if (method === "POST" && url.endsWith("/git/trees")) {
        return new Response(JSON.stringify({ sha: "new-tree-1" }), { status: 201 });
      }

      if (method === "POST" && url.endsWith("/git/commits")) {
        return new Response(JSON.stringify({ sha: "new-commit-sha-1" }), { status: 201 });
      }

      if (method === "POST" && url.endsWith("/git/refs")) {
        return new Response(JSON.stringify({ ref: "refs/heads/codetask/job-job123" }), {
          status: 201,
        });
      }

      if (method === "GET" && url.includes("/git/ref/heads/main")) {
        return new Response(JSON.stringify({ object: { sha: "base-sha-1" } }), { status: 200 });
      }

      if (method === "PATCH" && url.includes("/git/refs/heads/main")) {
        expect((body as { force: boolean }).force).toBe(false);
        return new Response(JSON.stringify({ object: { sha: "new-commit-sha-1" } }), {
          status: 200,
        });
      }

      if (method === "DELETE" && url.includes("/git/refs/heads/codetask%2Fjob-job123")) {
        return new Response("", { status: 204 });
      }

      return new Response("Unexpected endpoint: " + url, { status: 500 });
    };

    const service = new GitHubAppService({
      appId: "12345",
      privateKey: testPrivateKey,
      installationId: "999",
      owner: "luismontelongocalderin-cpu",
      repo: "cosmo",
      baseBranch: "main",
      fetchImpl: mockFetch,
    });

    const result = await service.publishValidatedChanges({
      jobId: "job123",
      owner: "luismontelongocalderin-cpu",
      repo: "cosmo",
      baseBranch: "main",
      baseCommitSha: "base-sha-1",
      commitMessage: "cosmo",
      changes: [
        {
          path: "app.js",
          action: "modify",
          content: "console.log('solved');",
        },
      ],
    });

    expect(result.branchName).toBe("main");
    expect(result.commitSha).toBe("new-commit-sha-1");
    expect(result.commitUrl).toBe(
      "https://github.com/luismontelongocalderin-cpu/cosmo/commit/new-commit-sha-1"
    );
    expect(result.mergedToBase).toBe(true);
    expect(result.alreadyPublished).toBe(false);
    const commitCall = calls.find((c) => c.method === "POST" && c.url.endsWith("/git/commits"));
    const commitBody = commitCall?.body as {
      message?: string;
      author?: { name: string; email: string };
      committer?: { name: string; email: string };
    };
    expect(commitBody?.message).toBe("cosmo");
    expect(commitBody?.author?.name).toBe("luismontelongocalderin");
    expect(commitBody?.committer?.name).toBe("luismontelongocalderin");
    expect(calls.some((c) => c.method === "DELETE" && c.url.includes("codetask%2Fjob-job123"))).toBe(
      true
    );
  });

  it("prevents duplicate commits on idempotent retry when job branch commit already exists", async () => {
    let createCommitCalls = 0;

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";

      if (url.endsWith("/access_tokens")) {
        return new Response(
          JSON.stringify({
            token: "ghs_mock",
            expires_at: new Date(Date.now() + 3600_000).toISOString(),
          }),
          { status: 201 }
        );
      }

      if (method === "GET" && url.includes("codetask%2Fjob-job-dup")) {
        return new Response(JSON.stringify({ object: { sha: "existing-commit-sha" } }), {
          status: 200,
        });
      }

      if (method === "GET" && url.includes("/git/commits/existing-commit-sha")) {
        return new Response(
          JSON.stringify({ message: "cosmo" }),
          { status: 200 }
        );
      }

      if (method === "GET" && url.includes("/git/ref/heads/main")) {
        return new Response(JSON.stringify({ object: { sha: "existing-commit-sha" } }), {
          status: 200,
        });
      }

      if (method === "POST" && url.endsWith("/git/commits")) {
        createCommitCalls++;
      }

      return new Response("{}", { status: 200 });
    };

    const service = new GitHubAppService({
      appId: "12345",
      privateKey: testPrivateKey,
      installationId: "999",
      owner: "luismontelongocalderin-cpu",
      repo: "cosmo",
      baseBranch: "main",
      fetchImpl: mockFetch,
    });

    const result = await service.publishValidatedChanges({
      jobId: "job-dup",
      owner: "luismontelongocalderin-cpu",
      repo: "cosmo",
      baseBranch: "main",
      baseCommitSha: "base-sha-1",
      commitMessage: "cosmo",
      changes: [{ path: "app.js", action: "modify", content: "console.log(1);" }],
    });

    expect(createCommitCalls).toBe(0);
    expect(result.alreadyPublished).toBe(true);
    expect(result.commitSha).toBe("existing-commit-sha");
  });

  it("raises GitHubConflictError without force pushing when main diverged with a merge conflict", async () => {
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";

      if (url.endsWith("/access_tokens")) {
        return new Response(
          JSON.stringify({
            token: "ghs_mock",
            expires_at: new Date(Date.now() + 3600_000).toISOString(),
          }),
          { status: 201 }
        );
      }
      if (method === "GET" && url.includes("codetask%2Fjob-job-conflict")) {
        return new Response("Not Found", { status: 404 });
      }
      if (method === "GET" && url.includes("/git/commits/base-sha-old")) {
        return new Response(JSON.stringify({ tree: { sha: "base-tree-old" } }), { status: 200 });
      }
      if (method === "POST" && url.endsWith("/git/blobs")) {
        return new Response(JSON.stringify({ sha: "blob-1" }), { status: 201 });
      }
      if (method === "POST" && url.endsWith("/git/trees")) {
        return new Response(JSON.stringify({ sha: "tree-new" }), { status: 201 });
      }
      if (method === "POST" && url.endsWith("/git/commits")) {
        return new Response(JSON.stringify({ sha: "commit-new" }), { status: 201 });
      }
      if (method === "POST" && url.endsWith("/git/refs")) {
        return new Response(JSON.stringify({}), { status: 201 });
      }
      if (method === "GET" && url.includes("/git/ref/heads/main")) {
        // Main moved externally!
        return new Response(JSON.stringify({ object: { sha: "external-commit-sha" } }), {
          status: 200,
        });
      }
      if (method === "POST" && url.endsWith("/merges")) {
        return new Response(JSON.stringify({ message: "Merge conflict" }), { status: 409 });
      }
      return new Response("{}", { status: 500 });
    };

    const service = new GitHubAppService({
      appId: "12345",
      privateKey: testPrivateKey,
      installationId: "999",
      owner: "luismontelongocalderin-cpu",
      repo: "cosmo",
      baseBranch: "main",
      fetchImpl: mockFetch,
    });

    await expect(
      service.publishValidatedChanges({
        jobId: "job-conflict",
        owner: "luismontelongocalderin-cpu",
        repo: "cosmo",
        baseBranch: "main",
        baseCommitSha: "base-sha-old",
        commitMessage: "feat: conflict test",
        changes: [{ path: "index.html", action: "modify", content: "<html></html>" }],
      })
    ).rejects.toThrow(GitHubConflictError);
  });

  it("refuses operations targeting any repository other than the configured fixed repository", async () => {
    const service = new GitHubAppService({
      appId: "12345",
      privateKey: testPrivateKey,
      installationId: "999",
      owner: "luismontelongocalderin-cpu",
      repo: "cosmo",
      baseBranch: "main",
    });

    await expect(
      service.fetchRepositorySnapshot("attacker", "other-repo", "main")
    ).rejects.toThrow(/Repository mismatch/i);
  });
});
