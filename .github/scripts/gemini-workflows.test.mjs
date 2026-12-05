import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
    containsSecurityDisclosure,
    extractJsonPayload,
    extractReviewPayload,
    formatReviewBody,
    parseDiffRightLines,
    sanitizeReviewPayload,
    stripEmojis,
} from "./gemini-pr-review.mjs";
import {
    buildSarifReport,
    collectSecurityTargetFiles,
    extractFindingsPayload,
} from "./gemini-security-sarif.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKFLOWS_DIR = path.resolve(__dirname, "../workflows");

describe("parseDiffRightLines", () => {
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

        const result = parseDiffRightLines(diff);
        assert.deepEqual(result, {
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

        const result = parseDiffRightLines(diff);
        assert.deepEqual(result, {
            "docs/04 — Roles, Permissions & Security.md": [1, 2, 3, 4],
        });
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
                    general_feedback: ["Consider extracting helper."],
                    comments: [],
                }),
                "```",
            ].join("\n"),
        });

        const parsed = extractJsonPayload(cliEnvelope);
        assert.equal(parsed?.summary, "Looks clean overall.");
        assert.deepEqual(parsed?.general_feedback, ["Consider extracting helper."]);
    });

    it("parses direct JSON and returns null on malformed output", () => {
        const direct = extractJsonPayload('{"summary":"Direct ok","comments":[]}');
        assert.equal(direct?.summary, "Direct ok");
        assert.equal(extractJsonPayload("not json at all"), null);
        assert.equal(extractFindingsPayload('{"summary":"no findings array"}'), null);
    });

    it("recovers JSON after earlier braces and rejects non-review objects", () => {
        const noisy =
            'Log {foo} and unclosed { before payload {"summary":"Recovered","comments":[]}';
        assert.equal(extractJsonPayload(noisy)?.summary, "Recovered");
        assert.equal(extractReviewPayload('{"error":"rate limit"}'), null);
    });
});

describe("sanitizeReviewPayload & formatting", () => {
    it("drops security category and security-disclosing text without hinting at redaction", () => {
        const diffLines = { "src/app/api/route.ts": [10, 11, 12] };
        const raw = {
            summary: "Found a SQL injection vulnerability and auth bypass risk.",
            general_feedback: [
                "Missing authorize() call exposes admin records (CWE-862).",
                "Extract repeated pagination logic into a helper.",
            ],
            comments: [
                {
                    path: "src/app/api/route.ts",
                    line: 10,
                    severity: "high",
                    category: "security",
                    body: "This exposes user emails.",
                },
                {
                    path: "src/app/api/route.ts",
                    line: 11,
                    severity: "high",
                    category: "bug",
                    body: "Potential XSS if password_hash is rendered.",
                },
                {
                    path: "src/app/api/route.ts",
                    line: 12,
                    severity: "medium",
                    category: "maintainability",
                    body: "Handle empty array early to avoid extra work. 🚀",
                },
            ],
        };

        const sanitized = sanitizeReviewPayload(raw, diffLines);
        assert.equal(sanitized.summary, "Automated code quality review completed.");
        assert.equal(containsSecurityDisclosure(sanitized.summary), false);
        assert.deepEqual(sanitized.generalFeedback, [
            "Extract repeated pagination logic into a helper.",
        ]);
        assert.equal(sanitized.comments.length, 1);
        assert.equal(sanitized.comments[0].line, 12);
        assert.equal(
            sanitized.comments[0].body,
            "[MEDIUM] Handle empty array early to avoid extra work.",
        );
    });

    it("folds out-of-hunk comments, caps inline comments, and strips emojis", () => {
        const diffLines = { "src/lib/util.ts": [1, 2, 3] };
        const comments = [
            { path: "src/lib/util.ts", line: 99, severity: "low", body: "Out of hunk note" },
            { path: "src/unknown.ts", line: 1, severity: "low", body: "Unknown file" },
            { path: "src/lib/util.ts", line: 1, severity: "low", body: "Line 1 note" },
            { path: "src/lib/util.ts", line: 1, severity: "high", body: "Duplicate line 1" },
            { path: "src/lib/util.ts", line: 2, severity: "medium", body: "Line 2 note" },
            { path: "src/lib/util.ts", line: 3, severity: "low", body: "Line 3 note" },
        ];

        const sanitized = sanitizeReviewPayload(
            { summary: "Clean refactor ✅", comments },
            diffLines,
            2,
        );

        assert.equal(sanitized.summary, "Clean refactor");
        assert.equal(sanitized.comments.length, 2);
        assert.deepEqual(sanitized.generalFeedback, ["`src/lib/util.ts`: [LOW] Out of hunk note"]);

        const formatted = formatReviewBody({
            summary: sanitized.summary,
            generalFeedback: sanitized.generalFeedback,
            headSha: "abc123",
        });
        assert.match(formatted, /## Code Quality Review/);
        assert.match(formatted, /<!-- sycomp-gemini-quality-review:sha=abc123 -->/);
        assert.equal(stripEmojis("No emojis 👍🎉"), "No emojis");
    });

    it("unwraps fenced suggestions and uses a longer fence when inner backticks exist", () => {
        const diffLines = { "src/lib/util.ts": [1, 2] };
        const sanitized = sanitizeReviewPayload(
            {
                summary: "Suggestion formatting test",
                comments: [
                    {
                        path: "src/lib/util.ts",
                        line: 1,
                        severity: "low",
                        body: "Fenced suggestion",
                        suggestion: "```ts\nconst x = 1;\n```",
                    },
                    {
                        path: "src/lib/util.ts",
                        line: 2,
                        severity: "low",
                        body: "Nested backticks",
                        suggestion: "```md\nhello\n```",
                    },
                ],
            },
            diffLines,
        );

        assert.equal(
            sanitized.comments[0].body,
            "[LOW] Fenced suggestion\n\n```suggestion\nconst x = 1;\n```",
        );

        const withInnerFence = sanitizeReviewPayload(
            {
                summary: "Inner fence",
                comments: [
                    {
                        path: "src/lib/util.ts",
                        line: 1,
                        severity: "low",
                        body: "Doc example",
                        suggestion: "before\n```ts\nx\n```\nafter",
                    },
                ],
            },
            diffLines,
        );
        assert.match(withInnerFence.comments[0].body, /````suggestion\nbefore\n```ts\nx\n```\nafter\n````/);
    });
});

describe("buildSarifReport & collectSecurityTargetFiles", () => {
    it("builds SARIF 2.1.0, rejects traversal, clamps lines, and deduplicates alerts", () => {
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

            const targets = collectSecurityTargetFiles(tmpRoot);
            assert.deepEqual(targets, [
                "drizzle/0000_init.sql",
                "next.config.ts",
                "src/app/route.ts",
            ]);

            const sarif = buildSarifReport(
                [
                    {
                        rule_id: "SYCOMP-SEC-001",
                        path: "src/app/route.ts",
                        start_line: 1,
                        end_line: 99,
                        severity: "high",
                        message: "Missing authorize() check.",
                        remediation: "Call authorize() before accessing data.",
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
                    {
                        rule_id: "SYCOMP-SEC-008",
                        path: "../etc/passwd",
                        start_line: 1,
                        message: "Traversal must be dropped.",
                    },
                    {
                        rule_id: "SYCOMP-SEC-008",
                        path: "/etc/passwd",
                        start_line: 1,
                        message: "Absolute path must be dropped.",
                    },
                    {
                        rule_id: "SYCOMP-SEC-008",
                        path: "src/nonexistent.ts",
                        start_line: 1,
                        message: "Missing file must be dropped.",
                    },
                ],
                tmpRoot,
            );

            assert.equal(sarif.version, "2.1.0");
            const run = sarif.runs[0];
            assert.equal(run.tool.driver.rules.length, 10);
            assert.equal(run.tool.driver.rules[0].properties["security-severity"], "9.0");
            assert.deepEqual(run.tool.driver.rules[0].properties.tags, [
                "security",
                "external/cwe/cwe-862",
            ]);
            assert.equal(run.results.length, 4);

            const [first, secondLine, fifthLine, fallback] = run.results;
            assert.equal(first.ruleId, "SYCOMP-SEC-001");
            assert.equal(first.level, "error");
            assert.equal(first.locations[0].physicalLocation.region.startLine, 1);
            assert.equal(first.locations[0].physicalLocation.region.endLine, 6);
            assert.match(first.partialFingerprints.primaryLocationLineHash, /^[a-f0-9]{32}:1$/);

            assert.match(secondLine.partialFingerprints.primaryLocationLineHash, /^[a-f0-9]{32}:1$/);
            assert.match(fifthLine.partialFingerprints.primaryLocationLineHash, /^[a-f0-9]{32}:2$/);
            assert.equal(
                secondLine.partialFingerprints.primaryLocationLineHash.slice(0, 32),
                fifthLine.partialFingerprints.primaryLocationLineHash.slice(0, 32),
            );

            assert.equal(fallback.ruleId, "SYCOMP-SEC-010");
            assert.equal(fallback.level, "note");
            assert.equal(fallback.locations[0].physicalLocation.region.startLine, 1);
            assert.equal(fallback.locations[0].physicalLocation.region.endLine, 2);

            const emptySarif = buildSarifReport([], tmpRoot);
            assert.equal(emptySarif.runs[0].results.length, 0);
        } finally {
            rmSync(tmpRoot, { recursive: true, force: true });
        }
    });
});

describe("workflow security guardrails", () => {
    it("keeps security-code-scanning.yml main-only and free of PR leak vectors", () => {
        const yaml = readFileSync(path.join(WORKFLOWS_DIR, "security-code-scanning.yml"), "utf8");
        assert.doesNotMatch(yaml, /\bpull_request\b/);
        assert.doesNotMatch(yaml, /\bpull_request_target\b/);
        assert.doesNotMatch(yaml, /pull-requests:\s*write/);
        assert.doesNotMatch(yaml, /issues:\s*write/);
        assert.doesNotMatch(yaml, /run-gemini-cli/);
        assert.match(yaml, /github\.ref\s*==\s*'refs\/heads\/main'/);
        assert.match(yaml, /security-events:\s*write/);

        const usesMatches = [...yaml.matchAll(/uses:\s*([^\s#]+)/g)].map((m) => m[1]);
        assert.ok(usesMatches.length >= 4);
        for (const ref of usesMatches) {
            assert.match(ref, /@[0-9a-f]{40}$/, `Action must be pinned by 40-char SHA: ${ref}`);
        }
    });

    it("keeps gemini-pr-review.yml strictly gated, pinned, and isolated from security/issue writes", () => {
        const yaml = readFileSync(path.join(WORKFLOWS_DIR, "gemini-pr-review.yml"), "utf8");
        assert.doesNotMatch(yaml, /\bpull_request_target\b/);
        assert.doesNotMatch(yaml, /issues:\s*write/);
        assert.doesNotMatch(yaml, /security-events:\s*write/);
        assert.doesNotMatch(yaml, /contents:\s*write/);
        assert.match(yaml, /head\.repo\.full_name\s*==\s*github\.repository/);
        assert.match(yaml, /author_association/);

        // Ensure run-gemini-cli step does not receive GITHUB_TOKEN.
        const geminiStepStart = yaml.indexOf("uses: google-github-actions/run-gemini-cli@");
        const publishStepStart = yaml.indexOf("name: Filter and submit PR review");
        assert.ok(geminiStepStart !== -1 && publishStepStart > geminiStepStart);
        const geminiStepBlock = yaml.slice(geminiStepStart, publishStepStart);
        assert.doesNotMatch(geminiStepBlock, /GITHUB_TOKEN/);

        const usesMatches = [...yaml.matchAll(/uses:\s*([^\s#]+)/g)].map((m) => m[1]);
        assert.ok(usesMatches.length >= 3);
        for (const ref of usesMatches) {
            assert.match(ref, /@[0-9a-f]{40}$/, `Action must be pinned by 40-char SHA: ${ref}`);
        }
    });

    it("executes workflow script tests inside validation.yml", () => {
        const yaml = readFileSync(path.join(WORKFLOWS_DIR, "validation.yml"), "utf8");
        assert.match(yaml, /node --test \.github\/scripts\/gemini-workflows\.test\.mjs/);
    });
});
