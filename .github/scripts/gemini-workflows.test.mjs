import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  extractReviewOutput,
  filterAndRedactDiff,
  normalizeSuggestion,
  parseDiffRightLines,
  publishReviewWithDeps,
  resolvePrSnapshotWithDeps,
  verifyFreshnessWithDeps,
} from "./gemini-review.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GITHUB_DIR = path.resolve(__dirname, "..");

describe("filterAndRedactDiff", () => {
  it("drops excluded secret/lock files, redacts secrets, and marks truncation", () => {
    const rawDiff = [
      "diff --git a/.env b/.env",
      "--- a/.env",
      "+++ b/.env",
      "@@ -0,0 +1 @@",
      "+SECRET=1234567890",
      "diff --git a/config/.env.local b/config/.env.local",
      "--- a/config/.env.local",
      "+++ b/config/.env.local",
      "@@ -0,0 +1 @@",
      "+TOKEN=abcdefghij",
      "diff --git a/certs/dev.key b/certs/dev.key",
      "--- a/certs/dev.key",
      "+++ b/certs/dev.key",
      "@@ -0,0 +1 @@",
      "+private",
      "diff --git a/pnpm-lock.yaml b/pnpm-lock.yaml",
      "--- a/pnpm-lock.yaml",
      "+++ b/pnpm-lock.yaml",
      "@@ -1 +1 @@",
      "+lockfile-change",
      "diff --git a/src/app.ts b/src/app.ts",
      "--- a/src/app.ts",
      "+++ b/src/app.ts",
      "@@ -1,4 +1,6 @@",
      '+const db = "postgresql://user:supersecret@db.example.com:5432/app";',
      '+const gh = "ghp_12345678901234567890123456";',
      '+const goog = "AIzaSyA1234567890123456789012345";',
      '+const openai = "sk-proj123456789012345678901234";',
      "+-----BEGIN PRIVATE KEY-----",
      "+MIIBVQIBADANBgkqhkiG9w0BAQEFAASC",
      "+-----END PRIVATE KEY-----",
    ].join("\n");

    const full = filterAndRedactDiff(rawDiff);
    assert.deepEqual(full.includedFiles, ["src/app.ts"]);
    assert.equal(full.omittedFiles, 4);
    assert.equal(full.truncated, false);
    assert.doesNotMatch(full.diff, /supersecret/);
    assert.doesNotMatch(full.diff, /ghp_/);
    assert.doesNotMatch(full.diff, /AIza/);
    assert.doesNotMatch(full.diff, /sk-proj/);
    assert.doesNotMatch(full.diff, /MIIBVQIBADAN/);
    assert.match(full.diff, /\[REDACTED\]/);

    const truncated = filterAndRedactDiff(rawDiff, 120);
    assert.equal(truncated.truncated, true);
    assert.ok(truncated.diff.length <= 120);
  });
});

describe("parseDiffRightLines", () => {
  it("maps right-side hunk lines, keeps ++ additions, handles renames and non-ASCII tabs", () => {
    const diff = [
      "diff --git a/src/example.ts b/src/example.ts",
      "--- a/src/example.ts",
      "+++ b/src/example.ts",
      "@@ -10,4 +10,5 @@",
      " const a = 1;",
      "-const oldVal = 2;",
      "+const newVal = 2;",
      "+const extra = 3;",
      " return a + newVal + extra;",
      "diff --git a/src/deleted.ts b/src/deleted.ts",
      "--- a/src/deleted.ts",
      "+++ /dev/null",
      "@@ -1,2 +0,0 @@",
      "-export const gone = true;",
      "diff --git a/src/old.ts b/src/renamed.ts",
      "similarity index 90%",
      "rename from src/old.ts",
      "rename to src/renamed.ts",
      "--- a/src/old.ts",
      "+++ b/src/renamed.ts",
      "@@ -4,2 +4,3 @@",
      " export const keep = 1;",
      "+export const added = 2;",
      " export const tail = 3;",
      "diff --git a/docs/04 — Security.md b/docs/04 — Security.md",
      "--- a/docs/04 — Security.md\t",
      "+++ b/docs/04 — Security.md\t",
      "@@ -1,2 +1,4 @@",
      " # Header",
      "+++ count",
      "+next line",
      " end",
    ].join("\n");

    assert.deepEqual(parseDiffRightLines(diff), {
      "src/example.ts": [10, 11, 12, 13],
      "src/renamed.ts": [4, 5, 6],
      "docs/04 — Security.md": [1, 2, 3, 4],
    });
  });
});

describe("extractReviewOutput & normalizeSuggestion", () => {
  it("unwraps Gemini CLI response envelope and skips distracting JSON snippets", () => {
    const inner = [
      "Checked `{\"ok\": true}` first.",
      "```json",
      "{\"unrelated\": 1}",
      "```",
      "```json",
      JSON.stringify({
        public_review: {
          summary: "Clean PR with one edge-case fix needed.",
          general_feedback: [],
          comments: [{ path: "src/app.ts", line: 12, severity: "HIGH", body: "Check null case." }],
        },
        private_security_findings: [],
      }),
      "```",
    ].join("\n");

    const envelope = JSON.stringify({ response: inner });
    const extracted = extractReviewOutput(envelope);
    assert.ok(extracted);
    assert.equal(extracted.public_review.summary, "Clean PR with one edge-case fix needed.");
    assert.equal(extracted.public_review.comments.length, 1);
  });

  it("strips fenced suggestion blocks even with trailing newline", () => {
    const raw = "```ts\nconst x = 1;\n```\n";
    assert.equal(normalizeSuggestion(raw), "const x = 1;");
  });
});

describe("resolvePrSnapshotWithDeps & verifyFreshnessWithDeps", () => {
  const repo = "HNU-Falcon-Devs/SYComP-Officer-Management-System";

  it("rejects ambiguous matches, forks, drafts, closed PRs, and drifted SHAs", async () => {
    const ambiguous = await resolvePrSnapshotWithDeps(
      { eventName: "workflow_run", repository: repo, headSha: "head1", workflowRunPullRequests: [] },
      {
        listOpenPrs: async () => [
          { number: 1, head: { sha: "head1", repo: { full_name: repo } } },
          { number: 2, head: { sha: "head1", repo: { full_name: repo } } },
        ],
      },
    );
    assert.equal(ambiguous.shouldRun, false);

    const fork = await resolvePrSnapshotWithDeps(
      { eventName: "issue_comment", repository: repo, issueNumber: 5 },
      {
        getPull: async () => ({
          state: "open",
          draft: false,
          base: { sha: "b1" },
          head: { sha: "h1", repo: { full_name: "evil/fork" } },
        }),
      },
    );
    assert.equal(fork.shouldRun, false);

    const draft = await resolvePrSnapshotWithDeps(
      { eventName: "issue_comment", repository: repo, issueNumber: 5 },
      {
        getPull: async () => ({
          state: "open",
          draft: true,
          base: { sha: "b1" },
          head: { sha: "h1", repo: { full_name: repo } },
        }),
      },
    );
    assert.equal(draft.shouldRun, false);

    const drifted = await verifyFreshnessWithDeps(
      { repository: repo, pr_number: 5, base_sha: "b1", head_sha: "h1" },
      {
        getPull: async () => ({
          state: "open",
          draft: false,
          base: { sha: "b2" },
          head: { sha: "h1", repo: { full_name: repo } },
        }),
      },
    );
    assert.equal(drifted.isFresh, false);
  });

  it("deduplicates workflow_run reviews per (base, head) while allowing manual issue_comment reruns", async () => {
    const deps = {
      listOpenPrs: async () => [{ number: 7, head: { sha: "h1", repo: { full_name: repo } } }],
      getPull: async () => ({
        state: "open",
        draft: false,
        title: "Test",
        body: "",
        base: { sha: "b1" },
        head: { sha: "h1", repo: { full_name: repo } },
      }),
      listReviews: async () => [{ body: "<!-- sycomp-gemini-review:base=b1:head=h1 -->" }],
    };

    const autoRun = await resolvePrSnapshotWithDeps(
      { eventName: "workflow_run", repository: repo, headSha: "h1", workflowRunPullRequests: [] },
      deps,
    );
    assert.equal(autoRun.shouldRun, false);

    const manualRun = await resolvePrSnapshotWithDeps(
      { eventName: "issue_comment", repository: repo, issueNumber: 7 },
      deps,
    );
    assert.equal(manualRun.shouldRun, true);
  });
});

describe("publishReviewWithDeps", () => {
  const baseMeta = {
    repository: "HNU-Falcon-Devs/SYComP-Officer-Management-System",
    pr_number: 42,
    base_sha: "base123",
    head_sha: "head456",
    omitted_files: 0,
    truncated: false,
  };
  const validLines = { "src/app.ts": [10, 11] };

  it("posts COMMENT review publicly, strips leaked security text, and routes security privately", async () => {
    const publicPayloads = [];
    const privateIssues = [];
    const modelOutput = JSON.stringify({
      public_review: {
        summary: "Fixes null guard; one test gap remains.",
        general_feedback: ["SQL injection risk in auth handler", "Add unit test for empty list"],
        comments: [
          {
            path: "src/app.ts",
            line: 10,
            severity: "HIGH",
            body: "Handle empty array before indexing.",
            suggestion: "```ts\nreturn items[0] ?? null;\n```\n",
          },
          {
            path: "src/app.ts",
            line: 11,
            severity: "HIGH",
            body: "Missing authorize() call exposes admin route.",
          },
        ],
      },
      private_security_findings: [
        {
          severity: "CRITICAL",
          title: "Missing authorization guard on admin mutation",
          path: "src/app.ts",
          line: 11,
          impact: "Unprivileged users can mutate records.",
          remediation: "Call authorize() before executing mutation.",
        },
      ],
    });

    const result = await publishReviewWithDeps(
      baseMeta,
      modelOutput,
      validLines,
      { PRIVATE_SECURITY_REPO: "org/private-security-tracker", PRIVATE_SECURITY_REPO_TOKEN: "tok" },
      {
        getPull: async () => ({
          state: "open",
          draft: false,
          base: { sha: "base123" },
          head: { sha: "head456", repo: { full_name: baseMeta.repository } },
        }),
        postPublicReview: async (payload) => publicPayloads.push(payload),
        hasOpenPrivateSecurityIssue: async () => false,
        createPrivateSecurityIssue: async (issue) => privateIssues.push(issue),
      },
    );

    assert.equal(result.postedPublic, true);
    assert.equal(result.filedPrivate, true);
    assert.equal(result.publicCommentCount, 1);
    assert.equal(publicPayloads[0].event, "COMMENT");
    assert.doesNotMatch(publicPayloads[0].body, /SQL injection|authorize\(\)/i);
    assert.match(publicPayloads[0].comments[0].body, /\[HIGH\] Handle empty array/);
    assert.match(publicPayloads[0].comments[0].body, /```suggestion\nreturn items\[0\] \?\? null;\n```/);
    assert.equal(privateIssues.length, 1);
    assert.match(privateIssues[0].body, /<!-- sycomp-sec:pr=42:head=head456 -->/);
  });

  it("skips private issue silently when secrets are unset and retries public review on 422", async () => {
    const publicPayloads = [];
    const modelOutput = JSON.stringify({
      public_review: {
        summary: "Good refactor.",
        general_feedback: [],
        comments: [{ path: "src/app.ts", line: 10, severity: "LOW", body: "Rename variable." }],
      },
      private_security_findings: [
        { severity: "HIGH", title: "Token leak", path: "src/app.ts", line: 10, impact: "Leak", remediation: "Redact" },
      ],
    });

    const result = await publishReviewWithDeps(
      baseMeta,
      modelOutput,
      validLines,
      {},
      {
        getPull: async () => ({
          state: "open",
          draft: false,
          base: { sha: "base123" },
          head: { sha: "head456", repo: { full_name: baseMeta.repository } },
        }),
        postPublicReview: async (payload) => {
          publicPayloads.push(payload);
          if (payload.comments.length > 0) {
            const err = new Error("422 Unprocessable Entity");
            err.status = 422;
            throw err;
          }
        },
        hasOpenPrivateSecurityIssue: async () => {
          throw new Error("Should not check private repo without secrets");
        },
        createPrivateSecurityIssue: async () => {
          throw new Error("Should not create private issue without secrets");
        },
      },
    );

    assert.equal(result.postedPublic, true);
    assert.equal(result.filedPrivate, false);
    assert.equal(result.publicCommentCount, 0);
    assert.equal(publicPayloads.length, 2);
    assert.deepEqual(publicPayloads[1].comments, []);
  });

  it("aborts publishing when PR snapshot becomes stale before publish", async () => {
    const result = await publishReviewWithDeps(
      baseMeta,
      "{}",
      validLines,
      {},
      {
        getPull: async () => ({
          state: "open",
          draft: false,
          base: { sha: "base123" },
          head: { sha: "new-head", repo: { full_name: baseMeta.repository } },
        }),
        postPublicReview: async () => {
          throw new Error("Should not post on stale snapshot");
        },
      },
    );
    assert.equal(result.postedPublic, false);
    assert.equal(result.filedPrivate, false);
  });
});

describe("workflow & prompt security guardrails", () => {
  it("keeps security-code-scanning.yml main-only, CodeQL-only, and SHA-pinned", () => {
    const yaml = readFileSync(path.join(GITHUB_DIR, "workflows/security-code-scanning.yml"), "utf8");
    assert.doesNotMatch(yaml, /\bpull_request\b/);
    assert.doesNotMatch(yaml, /\bpull_request_target\b/);
    assert.doesNotMatch(yaml, /run-gemini-cli/);
    assert.match(yaml, /github\.ref\s*==\s*'refs\/heads\/main'/);
    assert.match(yaml, /persist-credentials:\s*false/);
    assert.match(yaml, /github\/codeql-action\/analyze@[0-9a-f]{40}/);

    const usesMatches = [...yaml.matchAll(/uses:\s*([^\s#]+)/g)].map((m) => m[1]);
    assert.ok(usesMatches.length >= 3);
    for (const ref of usesMatches) {
      assert.match(ref, /^(?:actions|github)\//, `Only GitHub-owned actions allowed: ${ref}`);
      assert.match(ref, /@[0-9a-f]{40}$/, `Action must be SHA-pinned: ${ref}`);
    }
  });

  it("keeps gemini-review.yml default-off, tokenless during Gemini execution, and SHA-pinned", () => {
    const workflows = readdirSync(path.join(GITHUB_DIR, "workflows")).sort();
    assert.deepEqual(workflows, ["gemini-review.yml", "security-code-scanning.yml", "validation.yml"]);

    const yaml = readFileSync(path.join(GITHUB_DIR, "workflows/gemini-review.yml"), "utf8");
    assert.match(yaml, /vars\.ENABLE_GEMINI_PR_REVIEW\s*==\s*'true'/);
    assert.match(yaml, /^permissions:\s*\{\}/m);
    assert.match(yaml, /persist-credentials:\s*false/);
    assert.doesNotMatch(yaml, /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u);

    for (const forbidden of [
      "run-gemini-cli",
      "pull_request_target",
      "contents: write",
      "issues: write",
      "security-events: write",
      "id-token: write",
      "upload-artifact",
      "GITHUB_STEP_SUMMARY",
    ]) {
      assert.ok(!yaml.includes(forbidden), `Forbidden string in gemini-review.yml: ${forbidden}`);
    }

    const usesMatches = [...yaml.matchAll(/uses:\s*([^\s#]+)/g)].map((m) => m[1]);
    assert.ok(usesMatches.length >= 4);
    for (const ref of usesMatches) {
      assert.match(ref, /^actions\/.+@[0-9a-f]{40}$/, `Must use SHA-pinned actions/*: ${ref}`);
    }

    const runStart = yaml.indexOf("name: Run isolated tokenless Gemini review");
    const publishStart = yaml.indexOf("name: Verify freshness and publish dual-channel review");
    assert.ok(runStart !== -1 && publishStart > runStart);
    const runGeminiBlock = yaml.slice(runStart, publishStart);
    assert.doesNotMatch(runGeminiBlock, /GH_TOKEN|GITHUB_TOKEN|PRIVATE_SECURITY_REPO/);
  });

  it("keeps gemini-review.toml free of shell expansions, MCP tools, and emojis", () => {
    const toml = readFileSync(path.join(GITHUB_DIR, "commands/gemini-review.toml"), "utf8");
    assert.ok(!toml.includes("!{"), "Shell interpolation is forbidden in TOML prompt");
    assert.doesNotMatch(toml, /pull_request_read|create_pending_pull_request_review|add_comment_to_pending_review/);
    assert.doesNotMatch(toml, /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u);
  });

  it("executes workflow guardrail tests inside validation.yml", () => {
    const yaml = readFileSync(path.join(GITHUB_DIR, "workflows/validation.yml"), "utf8");
    assert.match(yaml, /node --test \.github\/scripts\/gemini-workflows\.test\.mjs/);
  });
});
