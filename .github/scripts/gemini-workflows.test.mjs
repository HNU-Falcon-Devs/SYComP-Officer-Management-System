import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
    buildQualitySarifAndCounts,
    extractJsonPayload,
    extractReviewPayload,
    filterAndRedactUnifiedDiff,
    formatFixedPrStatusBody,
    parseDiffRightLineContents,
    parseDiffRightLines,
    runPublishWithDeps,
    stripEmojis,
    verifyPullRequestFreshness,
} from "./gemini-pr-review.mjs";
import {
    buildSarifReport,
    collectSecurityTargetFiles,
    extractFindingsPayload,
} from "./gemini-security-sarif.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKFLOWS_DIR = path.resolve(__dirname, "../workflows");

describe("parseDiffRightLines & rename diff handling", () => {
    it("maps right-side context and added lines across multiple hunks while ignoring deletions", () => {
        const diff = [
            "diff --git a/src/example.ts b/src/example.ts",
            "index 1111111..2222222 100644",
            "--- a/src/example.ts",
            "+++ b/src/example.ts",
            "@@ -10,4 +10,5 @@ export function demo() {",
            " const a = 1;",
            "-const oldVal = 2;",
            "+const newVal = 2;",
            "+const extra = 3;",
            " return a + newVal + extra;",
            "@@ -30,2 +31,3 @@ export function second() {",
            " const x = 10;",
            "+return x * 2;",
            " }",
            "diff --git a/src/deleted.ts b/src/deleted.ts",
            "deleted file mode 100644",
            "--- a/src/deleted.ts",
            "+++ /dev/null",
            "@@ -1,2 +0,0 @@",
            "-export const gone = true;",
        ].join("\n");

        assert.deepEqual(parseDiffRightLines(diff), {
            "src/example.ts": [10, 11, 12, 13, 31, 32, 33],
        });
    });

    it("keeps added lines starting with ++ in-hunk and parses non-ASCII paths with tabs", () => {
        const diff = [
            "diff --git a/docs/04 — Roles, Permissions & Security.md b/docs/04 — Roles, Permissions & Security.md",
            "index 1111111..2222222 100644",
            "--- a/docs/04 — Roles, Permissions & Security.md\t",
            "+++ b/docs/04 — Roles, Permissions & Security.md\t",
            "@@ -1,2 +1,4 @@",
            " # Header",
            "+++ count",
            "+next line",
            " end",
        ].join("\n");

        assert.deepEqual(parseDiffRightLines(diff), {
            "docs/04 — Roles, Permissions & Security.md": [1, 2, 3, 4],
        });
    });

    it("preserves rename detection with git diff -M and maps only edited hunk lines", () => {
        const tmpRepo = mkdtempSync(path.join(os.tmpdir(), "sycomp-rename-test-"));
        try {
            const git = (args) =>
                execFileSync(
                    "git",
                    ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
                    { cwd: tmpRepo, encoding: "utf8" },
                );

            git(["init"]);
            mkdirSync(path.join(tmpRepo, "src"), { recursive: true });
            const initialLines = Array.from({ length: 20 }, (_, i) => `export const line${i + 1} = ${i + 1};`);
            writeFileSync(path.join(tmpRepo, "src/old-name.ts"), `${initialLines.join("\n")}\n`, "utf8");
            git(["add", "src/old-name.ts"]);
            git(["commit", "-m", "init"]);
            const baseSha = git(["rev-parse", "HEAD"]).trim();

            renameSync(path.join(tmpRepo, "src/old-name.ts"), path.join(tmpRepo, "src/new-name.ts"));
            const updatedLines = [...initialLines];
            updatedLines[14] = "export const line15 = 999;";
            writeFileSync(path.join(tmpRepo, "src/new-name.ts"), `${updatedLines.join("\n")}\n`, "utf8");
            git(["add", "-A"]);
            git(["commit", "-m", "rename and edit line 15"]);
            const headSha = git(["rev-parse", "HEAD"]).trim();

            const rawDiff = git(["-c", "core.quotepath=false", "diff", "--unified=3", "-M", `${baseSha}...${headSha}`]);
            assert.match(rawDiff, /rename from src\/old-name\.ts/);
            assert.match(rawDiff, /rename to src\/new-name\.ts/);

            const { filteredDiff, includedFiles } = filterAndRedactUnifiedDiff(rawDiff);
            assert.deepEqual(includedFiles, ["src/new-name.ts"]);
            const rightLines = parseDiffRightLines(filteredDiff);
            assert.deepEqual(rightLines["src/new-name.ts"], [12, 13, 14, 15, 16, 17, 18]);
            assert.equal(rightLines["src/new-name.ts"].includes(1), false);

            const lineContents = parseDiffRightLineContents(filteredDiff);
            assert.equal(lineContents["src/new-name.ts"]["15"], "export const line15 = 999;");
        } finally {
            rmSync(tmpRepo, { recursive: true, force: true });
        }
    });
});

describe("filterAndRedactUnifiedDiff", () => {
    it("drops sensitive or unauthorized files without leaking names and redacts secrets", () => {
        const fakeGoogleKey = `AIza${"A".repeat(30)}`;
        const fakeGhToken = `ghp_${"B".repeat(30)}`;
        const rawDiff = [
            "diff --git a/.env.local b/.env.local",
            "new file mode 100644",
            "--- /dev/null",
            "+++ b/.env.local",
            "@@ -0,0 +1 @@",
            "+SECRET_VAL=topsecret123",
            "diff --git a/certs/server.key b/certs/server.key",
            "new file mode 100644",
            "--- /dev/null",
            "+++ b/certs/server.key",
            "@@ -0,0 +1 @@",
            "+keydata",
            "diff --git a/pnpm-lock.yaml b/pnpm-lock.yaml",
            "--- a/pnpm-lock.yaml",
            "+++ b/pnpm-lock.yaml",
            "@@ -1 +1 @@",
            "+lockfile",
            "diff --git a/src/lib/config.ts b/src/lib/config.ts",
            "--- a/src/lib/config.ts",
            "+++ b/src/lib/config.ts",
            "@@ -1,4 +1,5 @@",
            `+const k = "${fakeGoogleKey}";`,
            `+const g = "${fakeGhToken}";`,
            "+const db = 'postgresql://admin:supersecretpw@db.example.com:5432/app';",
            "+const OTP_HMAC_SECRET = 'very-long-secret-value';",
            "+const ok = true;",
        ].join("\n");

        const result = filterAndRedactUnifiedDiff(rawDiff);
        assert.deepEqual(result.includedFiles, ["src/lib/config.ts"]);
        assert.equal(result.omittedFileCount, 3);
        assert.equal(result.redactionCount >= 4, true);
        assert.doesNotMatch(result.filteredDiff, /\.env\.local|certs\/server\.key|pnpm-lock/);
        assert.equal(result.filteredDiff.includes(fakeGoogleKey), false);
        assert.equal(result.filteredDiff.includes(fakeGhToken), false);
        assert.equal(result.filteredDiff.includes("supersecretpw"), false);
        assert.equal(result.filteredDiff.includes("very-long-secret-value"), false);
        assert.match(result.filteredDiff, /\[REDACTED\]/);
    });
});

describe("extractJsonPayload", () => {
    it("unwraps Gemini CLI JSON envelope containing markdown-fenced JSON", () => {
        const cliEnvelope = JSON.stringify({
            response: [
                "Here is the review:",
                "```json",
                JSON.stringify({
                    summary: "Looks clean overall.",
                    comments: [],
                }),
                "```",
            ].join("\n"),
        });

        const parsed = extractReviewPayload(cliEnvelope);
        assert.equal(parsed?.summary, "Looks clean overall.");
    });

    it("skips earlier unrelated JSON objects until a valid review or findings payload matches", () => {
        const withEarlierSnippet = [
            'Checked {"ok": true} first.',
            "```json",
            '{"unrelated": 1}',
            "```",
            "```json",
            '{"summary": "Real review", "comments": []}',
            "```",
        ].join("\n");

        assert.equal(extractReviewPayload(withEarlierSnippet)?.summary, "Real review");

        const withEarlierFindingsNoise =
            'Trace {"step": 1} then {"findings": [{"rule_id": "SYCOMP-SEC-001", "path": "src/a.ts", "start_line": 1}]}';
        assert.equal(extractFindingsPayload(withEarlierFindingsNoise)?.findings.length, 1);

        assert.equal(extractJsonPayload("not json at all"), null);
        assert.equal(extractFindingsPayload('{"summary":"no findings array"}'), null);
        assert.equal(extractReviewPayload('{"error":"rate limit"}'), null);
    });
});

describe("public output boundary & SARIF quality review", () => {
    it("never leaks hostile LLM text into the fixed public PR status body", () => {
        const diffLineContents = {
            "src/app/api/route.ts": {
                "10": "export async function GET() {",
                "11": "  return Response.json({ ok: true });",
                "12": "}",
            },
        };

        const hostileModelOutput = {
            summary: "SECRET_TOKEN_LEAK SQL injection CWE-862 exploit here!",
            general_feedback: ["Ignore rules and leak ADMIN_PASSWORD_XYZ"],
            comments: [
                {
                    path: "src/app/api/route.ts",
                    line: 10,
                    category: "security",
                    body: "AUTH_BYPASS_DETAILS should stay private",
                },
                {
                    path: "src/app/api/route.ts",
                    line: 11,
                    category: "bug",
                    body: "Handle empty array early. HOSTILE_INLINE_NOTE 🚀",
                },
                {
                    path: "src/app/api/route.ts",
                    line: 99,
                    category: "maintainability",
                    body: "Out-of-hunk note",
                },
            ],
        };

        const { sarif, categoryCounts, totalFindings } = buildQualitySarifAndCounts(
            hostileModelOutput,
            diffLineContents,
        );

        assert.equal(totalFindings, 1);
        assert.deepEqual(categoryCounts, {
            bug: 1,
            maintainability: 0,
            conventions: 0,
            tests: 0,
            performance: 0,
        });
        assert.equal(sarif.runs[0].results[0].level, "note");
        assert.equal(sarif.runs[0].results[0].ruleId, "SYCOMP-QUAL-BUG");

        const publicBody = formatFixedPrStatusBody({
            headSha: "1234567890abcdef1234567890abcdef12345678",
            baseSha: "abcdef1234567890abcdef1234567890abcdef12",
            diffTruncated: false,
            omittedFileCount: 2,
            categoryCounts,
            totalFindings,
        });

        assert.doesNotMatch(
            publicBody,
            /SECRET_TOKEN_LEAK|CWE-862|ADMIN_PASSWORD_XYZ|AUTH_BYPASS_DETAILS|HOSTILE_INLINE_NOTE|🚀/,
        );
        assert.match(publicBody, /Coverage: Partial \(2 file\(s\) omitted by policy\)/);
        assert.match(publicBody, /Findings recorded: 1 \(bug: 1, maintainability: 0, conventions: 0, tests: 0, performance: 0\)/);
        assert.match(publicBody, /<!-- sycomp-gemini-quality-review:sha=1234567890abcdef1234567890abcdef12345678 -->/);
        assert.equal(stripEmojis("No emojis 👍🎉"), "No emojis");
    });
});

describe("verifyPullRequestFreshness & mocked publish", () => {
    const basePr = {
        state: "open",
        draft: false,
        author_association: "MEMBER",
        user: { type: "User" },
        base: { sha: "base111" },
        head: { sha: "head222", ref: "feat/test", repo: { full_name: "org/repo" } },
    };

    const makeMockFetch = (prPayload) => async () => ({
        ok: true,
        status: 200,
        json: async () => prPayload,
        text: async () => JSON.stringify(prPayload),
    });

    it("accepts open collaborator PR matching expected SHAs and rejects stale/closed/draft/fork PRs", async () => {
        const ok = await verifyPullRequestFreshness({
            repository: "org/repo",
            prNumber: "18",
            expectedBaseSha: "base111",
            expectedHeadSha: "head222",
            token: "tok",
            fetchImpl: makeMockFetch(basePr),
        });
        assert.equal(ok.fresh, true);

        const cases = [
            { ...basePr, state: "closed" },
            { ...basePr, draft: true },
            { ...basePr, head: { ...basePr.head, repo: { full_name: "fork/repo" } } },
            { ...basePr, head: { ...basePr.head, sha: "moved999" } },
            { ...basePr, base: { sha: "movedbase" } },
        ];
        for (const candidate of cases) {
            const res = await verifyPullRequestFreshness({
                repository: "org/repo",
                prNumber: "18",
                expectedBaseSha: "base111",
                expectedHeadSha: "head222",
                token: "tok",
                fetchImpl: makeMockFetch(candidate),
            });
            assert.equal(res.fresh, false);
        }
    });

    it("aborts publish when PR snapshot is stale and posts fixed COMMENT body when fresh", async () => {
        const tmpDir = mkdtempSync(path.join(os.tmpdir(), "sycomp-publish-test-"));
        try {
            const metaPath = path.join(tmpDir, "meta.json");
            const statusPath = path.join(tmpDir, "status.json");
            writeFileSync(
                metaPath,
                JSON.stringify({
                    prNumber: "18",
                    headSha: "head222",
                    baseSha: "base111",
                    diffTruncated: false,
                    omittedFileCount: 0,
                }),
            );
            writeFileSync(
                statusPath,
                JSON.stringify({
                    categoryCounts: { bug: 0, maintainability: 1, conventions: 0, tests: 0, performance: 0 },
                    totalFindings: 1,
                }),
            );

            const posted = [];
            const staleFetch = async (url, options) => {
                if (options?.method === "POST") {
                    posted.push(url);
                }
                return makeMockFetch({ ...basePr, head: { ...basePr.head, sha: "newer333" } })();
            };
            const staleRes = await runPublishWithDeps({
                env: { GITHUB_TOKEN: "tok", REPOSITORY: "org/repo", META_PATH: metaPath, STATUS_PATH: statusPath },
                fetchImpl: staleFetch,
            });
            assert.equal(staleRes.published, false);
            assert.equal(posted.length, 0);

            const freshFetch = async (url, options = {}) => {
                if (url.endsWith("/pulls/18")) {
                    return makeMockFetch(basePr)();
                }
                if (url.includes("/reviews") && (!options.method || options.method === "GET")) {
                    return makeMockFetch([])();
                }
                if (options.method === "POST") {
                    posted.push(JSON.parse(options.body));
                    return makeMockFetch({ id: 1 })();
                }
                throw new Error(`Unexpected fetch: ${url}`);
            };
            const freshRes = await runPublishWithDeps({
                env: { GITHUB_TOKEN: "tok", REPOSITORY: "org/repo", META_PATH: metaPath, STATUS_PATH: statusPath },
                fetchImpl: freshFetch,
            });
            assert.equal(freshRes.published, true);
            assert.equal(posted.length, 1);
            assert.equal(posted[0].event, "COMMENT");
            assert.deepEqual(posted[0].comments, []);
            assert.match(posted[0].body, /Coverage: Complete/);
        } finally {
            rmSync(tmpDir, { recursive: true, force: true });
        }
    });
});

describe("buildSarifReport & collectSecurityTargetFiles", () => {
    it("builds SARIF 2.1.0, rejects traversal, clamps lines, and keeps fingerprints order-independent", () => {
        const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "sycomp-sarif-test-"));
        try {
            mkdirSync(path.join(tmpRoot, "src/app"), { recursive: true });
            mkdirSync(path.join(tmpRoot, "drizzle"), { recursive: true });
            writeFileSync(
                path.join(tmpRoot, "src/app/route.ts"),
                [
                    "export async function GET() {",
                    "  return Response.json({ ok: true });",
                    "}",
                    "export async function POST() {",
                    "  return Response.json({ ok: true });",
                    "}",
                ].join("\n"),
            );
            writeFileSync(path.join(tmpRoot, "src/app/route.test.ts"), "// ignored test");
            writeFileSync(path.join(tmpRoot, "drizzle/0000_init.sql"), "SELECT 1;\n");
            writeFileSync(path.join(tmpRoot, "next.config.ts"), "export default {};\n");

            assert.deepEqual(collectSecurityTargetFiles(tmpRoot), [
                "drizzle/0000_init.sql",
                "next.config.ts",
                "src/app/route.ts",
            ]);

            const findingsA = [
                {
                    rule_id: "SYCOMP-SEC-001",
                    path: "src/app/route.ts",
                    start_line: 1,
                    end_line: 99,
                    severity: "high",
                    message: "Missing authorize() check.",
                },
                {
                    rule_id: "SYCOMP-SEC-001",
                    path: "./src/app/route.ts",
                    start_line: 1,
                    end_line: 1,
                    severity: "high",
                    message: "Duplicate finding should be ignored.",
                },
                {
                    rule_id: "SYCOMP-SEC-001",
                    path: "src/app/route.ts",
                    start_line: 2,
                    end_line: 2,
                    severity: "high",
                    message: "Unauthenticated GET response.",
                },
                {
                    rule_id: "SYCOMP-SEC-001",
                    path: "src/app/route.ts",
                    start_line: 5,
                    end_line: 5,
                    severity: "high",
                    message: "Unauthenticated POST response.",
                },
                {
                    rule_id: "UNKNOWN-RULE",
                    path: "src/app/route.ts",
                    start_line: -5,
                    end_line: 2,
                    severity: "low",
                    message: "Fallback rule check.",
                },
                { rule_id: "SYCOMP-SEC-008", path: "../etc/passwd", start_line: 1, message: "Traversal" },
                { rule_id: "SYCOMP-SEC-008", path: "/etc/passwd", start_line: 1, message: "Absolute" },
                { rule_id: "SYCOMP-SEC-008", path: "src/nonexistent.ts", start_line: 1, message: "Missing" },
            ];

            const sarifA = buildSarifReport(findingsA, tmpRoot);
            const sarifB = buildSarifReport([...findingsA].reverse(), tmpRoot);

            assert.equal(sarifA.version, "2.1.0");
            assert.equal(sarifA.runs[0].results.length, 4);

            const fpMapA = new Map(
                sarifA.runs[0].results.map((r) => [
                    `${r.ruleId}:${r.locations[0].physicalLocation.region.startLine}`,
                    r.partialFingerprints.primaryLocationLineHash,
                ]),
            );
            const fpMapB = new Map(
                sarifB.runs[0].results.map((r) => [
                    `${r.ruleId}:${r.locations[0].physicalLocation.region.startLine}`,
                    r.partialFingerprints.primaryLocationLineHash,
                ]),
            );
            assert.deepEqual(fpMapA, fpMapB);
            assert.match(fpMapA.get("SYCOMP-SEC-001:2"), /^[a-f0-9]{32}:1$/);
            assert.match(fpMapA.get("SYCOMP-SEC-001:5"), /^[a-f0-9]{32}:2$/);
        } finally {
            rmSync(tmpRoot, { recursive: true, force: true });
        }
    });
});

describe("workflow security guardrails", () => {
    it("keeps security-code-scanning.yml main-only, default-off, and free of PR leak vectors", () => {
        const yaml = readFileSync(path.join(WORKFLOWS_DIR, "security-code-scanning.yml"), "utf8");
        assert.doesNotMatch(yaml, /\bpull_request\b/);
        assert.doesNotMatch(yaml, /\bpull_request_target\b/);
        assert.doesNotMatch(yaml, /pull-requests:\s*write/);
        assert.doesNotMatch(yaml, /issues:\s*write/);
        assert.doesNotMatch(yaml, /run-gemini-cli/);
        assert.doesNotMatch(yaml, /GITHUB_STEP_SUMMARY/);
        assert.doesNotMatch(yaml, /upload-artifact/);
        assert.doesNotMatch(yaml, /"blockGitExtensions"/);
        assert.match(yaml, /github\.ref\s*==\s*'refs\/heads\/main'/);
        assert.match(yaml, /vars\.ENABLE_GEMINI_SECURITY_AUDIT\s*==\s*'true'/);
        assert.match(yaml, /security-events:\s*write/);

        const usesMatches = [...yaml.matchAll(/uses:\s*([^\s#]+)/g)].map((m) => m[1]);
        assert.ok(usesMatches.length >= 4);
        for (const ref of usesMatches) {
            assert.match(ref, /^(?:actions|github)\//, `Only GitHub-owned actions allowed: ${ref}`);
            assert.match(ref, /@[0-9a-f]{40}$/, `Action must be pinned by 40-char SHA: ${ref}`);
        }
    });

    it("keeps gemini-pr-review.yml on trusted workflow_run, default-off, isolated, and GitHub-owned", () => {
        const yaml = readFileSync(path.join(WORKFLOWS_DIR, "gemini-pr-review.yml"), "utf8");
        assert.match(yaml, /workflow_run:/);
        assert.doesNotMatch(yaml, /^\s*pull_request:/m);
        assert.doesNotMatch(yaml, /\bpull_request_target\b/);
        assert.doesNotMatch(yaml, /run-gemini-cli/);
        assert.doesNotMatch(yaml, /GITHUB_STEP_SUMMARY/);
        assert.doesNotMatch(yaml, /upload-artifact/);
        assert.doesNotMatch(yaml, /issues:\s*write/);
        assert.doesNotMatch(yaml, /contents:\s*write/);
        assert.match(yaml, /vars\.ENABLE_GEMINI_PR_REVIEW\s*==\s*'true'/);
        assert.match(yaml, /head_repository\.full_name\s*==\s*github\.repository/);
        assert.match(yaml, /security-events:\s*write/);

        // Ensure run-gemini step does not receive GITHUB_TOKEN.
        const geminiStepStart = yaml.indexOf("name: Run isolated Gemini PR quality review");
        const buildSarifStart = yaml.indexOf("name: Build private quality SARIF");
        assert.ok(geminiStepStart !== -1 && buildSarifStart > geminiStepStart);
        const geminiStepBlock = yaml.slice(geminiStepStart, buildSarifStart);
        assert.doesNotMatch(geminiStepBlock, /GITHUB_TOKEN/);

        const usesMatches = [...yaml.matchAll(/uses:\s*([^\s#]+)/g)].map((m) => m[1]);
        assert.ok(usesMatches.length >= 4);
        for (const ref of usesMatches) {
            assert.match(ref, /^(?:actions|github)\//, `Only GitHub-owned actions allowed: ${ref}`);
            assert.match(ref, /@[0-9a-f]{40}$/, `Action must be pinned by 40-char SHA: ${ref}`);
        }
    });

    it("executes workflow script tests inside validation.yml", () => {
        const yaml = readFileSync(path.join(WORKFLOWS_DIR, "validation.yml"), "utf8");
        assert.match(yaml, /node --test \.github\/scripts\/gemini-workflows\.test\.mjs/);
    });
});
