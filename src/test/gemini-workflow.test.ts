import { describe, expect, it, vi } from "vitest";
import {
    buildCoverageNotice,
    collectPrDiff,
    parseAndSanitizeReviewOutput,
    redactSensitiveText,
    routeEvent,
    runReview,
    sanitizeErrorMessage,
    shouldSkipFile,
} from "../../.github/scripts/gemini-workflow.mjs";

const REPO = "HNU-Falcon-Devs/SYComP-Officer-Management-System";
const OWNER = "HNU-Falcon-Devs";
const REPO_NAME = "SYComP-Officer-Management-System";
const SHA_1 = "1111111111111111111111111111111111111111";
const SHA_2 = "2222222222222222222222222222222222222222";

interface MockCore {
    outputs: Record<string, string>;
    infos: string[];
    warnings: string[];
    failures: string[];
    setOutput: (name: string, value: string) => void;
    info: (msg: string) => void;
    warning: (msg: string) => void;
    setFailed: (msg: string) => void;
}

function createMockCore(): MockCore {
    const outputs: Record<string, string> = {};
    const infos: string[] = [];
    const warnings: string[] = [];
    const failures: string[] = [];
    return {
        outputs,
        infos,
        warnings,
        failures,
        setOutput: (name, value) => {
            outputs[name] = value;
        },
        info: (msg) => {
            infos.push(msg);
        },
        warning: (msg) => {
            warnings.push(msg);
        },
        setFailed: (msg) => {
            failures.push(msg);
        },
    };
}

interface MockPr {
    number: number;
    state: string;
    title?: string;
    body?: string;
    user?: { login: string };
    base: { ref: string };
    head: { sha: string; ref?: string; repo?: { full_name: string } | null };
}

function makePr(overrides: Partial<MockPr> = {}): MockPr {
    return {
        number: 17,
        state: "open",
        title: "Hardened workflow",
        body: "PR body",
        user: { login: "itsMarchus" },
        base: { ref: "main" },
        head: { sha: SHA_1, ref: "gh-workflow-adj", repo: { full_name: REPO } },
        ...overrides,
    };
}

describe("shouldSkipFile and redactSensitiveText", () => {
    it("skips env files, keys/certs, lockfiles, minified assets, maps, and dist outputs", () => {
        expect(shouldSkipFile(".env")).toBe(true);
        expect(shouldSkipFile(".env.local")).toBe(true);
        expect(shouldSkipFile("apps/web/.env.production")).toBe(true);
        expect(shouldSkipFile("certs/private.pem")).toBe(true);
        expect(shouldSkipFile("signing.KEY")).toBe(true);
        expect(shouldSkipFile("pnpm-lock.yaml")).toBe(true);
        expect(shouldSkipFile("package-lock.json")).toBe(true);
        expect(shouldSkipFile("yarn.lock")).toBe(true);
        expect(shouldSkipFile("public/vendor.min.js")).toBe(true);
        expect(shouldSkipFile("public/styles.min.css")).toBe(true);
        expect(shouldSkipFile("bundle.js.map")).toBe(true);
        expect(shouldSkipFile("dist/server.js")).toBe(true);
        expect(shouldSkipFile("packages/app/dist/index.js")).toBe(true);

        expect(shouldSkipFile("src/lib/env.ts")).toBe(false);
        expect(shouldSkipFile("src/lib/auth/otp.ts")).toBe(false);
    });

    it("redacts tokens, API keys, PEM blocks, DB URLs, and secret assignments without mangling env lookups", () => {
        const input = [
            "Authorization: Bearer abcdef123456.xyz_987",
            "jwt = eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.sig_abcdef12",
            "googleKey = AIzaSyDummyKeyValue1234567890abcd",
            "ghToken = ghp_1234567890abcdefghij1234567890",
            "openAiKey = sk-proj-1234567890abcdefghij",
            "DATABASE_URL=postgresql://sycomp_user:supersecretpass@db.example.com:5432/oms",
            "OTP_HMAC_SECRET = 'very-secret-hmac-value-12345'",
            "const safeRef = process.env.OTP_HMAC_SECRET;",
            "-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA123456\n-----END RSA PRIVATE KEY-----",
        ].join("\n");

        const redacted = redactSensitiveText(input);
        expect(redacted).not.toContain("abcdef123456.xyz_987");
        expect(redacted).not.toContain("eyJhbGciOiJIUzI1NiJ9");
        expect(redacted).not.toContain("AIzaSyDummyKeyValue1234567890abcd");
        expect(redacted).not.toContain("ghp_1234567890abcdefghij1234567890");
        expect(redacted).not.toContain("sk-proj-1234567890abcdefghij");
        expect(redacted).not.toContain("sycomp_user:supersecretpass");
        expect(redacted).not.toContain("very-secret-hmac-value-12345");
        expect(redacted).not.toContain("MIIEpAIBAAKCAQEA123456");

        expect(redacted).toContain("Bearer [REDACTED_TOKEN]");
        expect(redacted).toContain("[REDACTED_JWT]");
        expect(redacted).toContain("[REDACTED_API_KEY]");
        expect(redacted).toContain("[REDACTED_GITHUB_TOKEN]");
        expect(redacted).toContain("postgresql://[REDACTED_CREDENTIALS]@db.example.com:5432/oms");
        expect(redacted).toContain("OTP_HMAC_SECRET = '[REDACTED_SECRET]'");
        expect(redacted).toContain("process.env.OTP_HMAC_SECRET");
        expect(redacted).toContain("[REDACTED_PRIVATE_KEY]");
    });

    it("strips explicit secrets from error messages", () => {
        const msg = sanitizeErrorMessage(new Error("Request failed for key AIzaTestSecretKey9876543210abcd"), [
            "AIzaTestSecretKey9876543210abcd",
        ]);
        expect(msg).not.toContain("AIzaTestSecretKey9876543210abcd");
        expect(msg).toContain("[REDACTED]");
    });
});

describe("routeEvent", () => {
    it("routes Validation workflow_run on open same-repo main PR with exact matching SHA", async () => {
        const core = createMockCore();
        const github = {
            rest: {
                pulls: {
                    get: vi.fn().mockResolvedValue({ data: makePr({ number: 17, head: { sha: SHA_1, repo: { full_name: REPO } }, base: { ref: "main" } }) }),
                },
                repos: {
                    listPullRequestsAssociatedWithCommit: vi.fn(),
                },
            },
        };

        await routeEvent({
            github,
            core,
            context: {
                eventName: "workflow_run",
                serverUrl: "https://github.com",
                repo: { owner: OWNER, repo: REPO_NAME },
                payload: {
                    repository: { default_branch: "main" },
                    workflow_run: {
                        id: 9001,
                        event: "pull_request",
                        conclusion: "success",
                        head_sha: SHA_1,
                        head_branch: "gh-workflow-adj",
                        head_repository: { full_name: REPO, owner: { login: OWNER } },
                        pull_requests: [{ number: 17 }],
                    },
                },
            },
        });

        expect(core.outputs.run_review).toBe("true");
        expect(core.outputs.pr_number).toBe("17");
        expect(core.outputs.head_sha).toBe(SHA_1);
        expect(core.outputs.trigger_source).toBe("ci");
    });

    it("skips workflow_run for non-main base branch, fork PR, stale SHA, ambiguous SHA, and push events", async () => {
        // Non-main PR
        const coreNonMain = createMockCore();
        await routeEvent({
            github: {
                rest: {
                    pulls: {
                        get: vi.fn().mockResolvedValue({ data: makePr({ base: { ref: "feat/other" } }) }),
                    },
                },
            },
            core: coreNonMain,
            context: {
                eventName: "workflow_run",
                serverUrl: "https://github.com",
                repo: { owner: OWNER, repo: REPO_NAME },
                payload: {
                    repository: { default_branch: "main" },
                    workflow_run: {
                        id: 1,
                        event: "pull_request",
                        conclusion: "success",
                        head_sha: SHA_1,
                        head_repository: { full_name: REPO },
                        pull_requests: [{ number: 17 }],
                    },
                },
            },
        });
        expect(coreNonMain.outputs.run_review).toBe("false");

        // Fork PR
        const coreFork = createMockCore();
        await routeEvent({
            github: { rest: { pulls: { get: vi.fn() } } },
            core: coreFork,
            context: {
                eventName: "workflow_run",
                serverUrl: "https://github.com",
                repo: { owner: OWNER, repo: REPO_NAME },
                payload: {
                    repository: { default_branch: "main" },
                    workflow_run: {
                        id: 2,
                        event: "pull_request",
                        conclusion: "success",
                        head_sha: SHA_1,
                        head_repository: { full_name: "attacker/SYComP-Officer-Management-System" },
                        pull_requests: [{ number: 99 }],
                    },
                },
            },
        });
        expect(coreFork.outputs.run_review).toBe("false");
        expect(coreFork.warnings.some((w) => w.includes("fork"))).toBe(true);

        // Stale SHA (PR moved to SHA_2; must NOT fall back to openPrs[0])
        const coreStale = createMockCore();
        await routeEvent({
            github: {
                rest: {
                    pulls: {
                        get: vi.fn().mockResolvedValue({ data: makePr({ head: { sha: SHA_2, repo: { full_name: REPO } } }) }),
                        list: vi.fn().mockResolvedValue({ data: [makePr({ head: { sha: SHA_2, repo: { full_name: REPO } } })] }),
                    },
                    repos: {
                        listPullRequestsAssociatedWithCommit: vi.fn().mockResolvedValue({
                            data: [makePr({ head: { sha: SHA_2, repo: { full_name: REPO } } })],
                        }),
                    },
                },
            },
            core: coreStale,
            context: {
                eventName: "workflow_run",
                serverUrl: "https://github.com",
                repo: { owner: OWNER, repo: REPO_NAME },
                payload: {
                    repository: { default_branch: "main" },
                    workflow_run: {
                        id: 3,
                        event: "pull_request",
                        conclusion: "success",
                        head_sha: SHA_1,
                        head_branch: "gh-workflow-adj",
                        head_repository: { full_name: REPO, owner: { login: OWNER } },
                        pull_requests: [],
                    },
                },
            },
        });
        expect(coreStale.outputs.run_review).toBe("false");
        expect(coreStale.warnings.some((w) => w.includes("No open PR found matching exact commit"))).toBe(true);

        // Ambiguous SHA (2 open same-repo PRs targeting main)
        const coreAmbiguous = createMockCore();
        await routeEvent({
            github: {
                rest: {
                    pulls: { get: vi.fn(), list: vi.fn() },
                    repos: {
                        listPullRequestsAssociatedWithCommit: vi.fn().mockResolvedValue({
                            data: [makePr({ number: 17 }), makePr({ number: 18 })],
                        }),
                    },
                },
            },
            core: coreAmbiguous,
            context: {
                eventName: "workflow_run",
                serverUrl: "https://github.com",
                repo: { owner: OWNER, repo: REPO_NAME },
                payload: {
                    repository: { default_branch: "main" },
                    workflow_run: {
                        id: 4,
                        event: "pull_request",
                        conclusion: "success",
                        head_sha: SHA_1,
                        head_repository: { full_name: REPO },
                        pull_requests: [],
                    },
                },
            },
        });
        expect(coreAmbiguous.outputs.run_review).toBe("false");
        expect(coreAmbiguous.warnings.some((w) => w.includes("Ambiguous commit"))).toBe(true);

        // Push failure event (must be skipped)
        const corePush = createMockCore();
        await routeEvent({
            github: { rest: {} },
            core: corePush,
            context: {
                eventName: "workflow_run",
                serverUrl: "https://github.com",
                repo: { owner: OWNER, repo: REPO_NAME },
                payload: {
                    repository: { default_branch: "main" },
                    workflow_run: {
                        id: 5,
                        event: "push",
                        conclusion: "failure",
                        head_sha: SHA_1,
                        head_repository: { full_name: REPO },
                    },
                },
            },
        });
        expect(corePush.outputs.run_review).toBe("false");
    });

    it("enforces role, sender type, PR context, and same-repo checks on issue_comment and workflow_dispatch", async () => {
        // Authorized issue_comment
        const coreCommentOk = createMockCore();
        await routeEvent({
            github: {
                rest: {
                    pulls: {
                        get: vi.fn().mockResolvedValue({ data: makePr({ number: 17 }) }),
                    },
                },
            },
            core: coreCommentOk,
            context: {
                eventName: "issue_comment",
                repo: { owner: OWNER, repo: REPO_NAME },
                payload: {
                    issue: { number: 17, pull_request: {} },
                    sender: { type: "User" },
                    comment: { author_association: "COLLABORATOR", body: "@gemini-cli /review focus on security" },
                },
            },
        });
        expect(coreCommentOk.outputs.run_review).toBe("true");
        expect(coreCommentOk.outputs.additional_context).toBe("focus on security");

        // Unauthorized role, bot, non-PR
        for (const payload of [
            {
                issue: { number: 17, pull_request: {} },
                sender: { type: "User" },
                comment: { author_association: "NONE", body: "@gemini-cli /review" },
            },
            {
                issue: { number: 17, pull_request: {} },
                sender: { type: "Bot" },
                comment: { author_association: "OWNER", body: "@gemini-cli /review" },
            },
            {
                issue: { number: 17 },
                sender: { type: "User" },
                comment: { author_association: "OWNER", body: "@gemini-cli /review" },
            },
        ]) {
            const coreDenied = createMockCore();
            const getPr = vi.fn();
            await routeEvent({
                github: { rest: { pulls: { get: getPr } } },
                core: coreDenied,
                context: { eventName: "issue_comment", repo: { owner: OWNER, repo: REPO_NAME }, payload },
            });
            expect(coreDenied.outputs.run_review).toBe("false");
            expect(getPr).not.toHaveBeenCalled();
        }

        // workflow_dispatch: valid vs invalid pr_number vs fork PR vs closed PR
        const coreDispatchOk = createMockCore();
        await routeEvent({
            github: { rest: { pulls: { get: vi.fn().mockResolvedValue({ data: makePr({ number: 17 }) }) } } },
            core: coreDispatchOk,
            context: {
                eventName: "workflow_dispatch",
                repo: { owner: OWNER, repo: REPO_NAME },
                payload: { inputs: { pr_number: "17", additional_context: "check RBAC" } },
            },
        });
        expect(coreDispatchOk.outputs.run_review).toBe("true");
        expect(coreDispatchOk.outputs.pr_number).toBe("17");

        const coreDispatchInvalid = createMockCore();
        await routeEvent({
            github: { rest: { pulls: { get: vi.fn() } } },
            core: coreDispatchInvalid,
            context: {
                eventName: "workflow_dispatch",
                repo: { owner: OWNER, repo: REPO_NAME },
                payload: { inputs: { pr_number: "abc" } },
            },
        });
        expect(coreDispatchInvalid.outputs.run_review).toBe("false");
        expect(coreDispatchInvalid.failures).toHaveLength(1);

        const coreDispatchFork = createMockCore();
        await routeEvent({
            github: {
                rest: {
                    pulls: {
                        get: vi.fn().mockResolvedValue({
                            data: makePr({ head: { sha: SHA_1, repo: { full_name: "fork-user/repo" } } }),
                        }),
                    },
                },
            },
            core: coreDispatchFork,
            context: {
                eventName: "workflow_dispatch",
                repo: { owner: OWNER, repo: REPO_NAME },
                payload: { inputs: { pr_number: "17" } },
            },
        });
        expect(coreDispatchFork.outputs.run_review).toBe("false");

        const coreDispatchClosed = createMockCore();
        await routeEvent({
            github: {
                rest: {
                    pulls: {
                        get: vi.fn().mockResolvedValue({ data: makePr({ state: "closed" }) }),
                    },
                },
            },
            core: coreDispatchClosed,
            context: {
                eventName: "workflow_dispatch",
                repo: { owner: OWNER, repo: REPO_NAME },
                payload: { inputs: { pr_number: "17" } },
            },
        });
        expect(coreDispatchClosed.outputs.run_review).toBe("false");
    });
});

describe("parseAndSanitizeReviewOutput and collectPrDiff", () => {
    it("drops fabricated paths/lines, normalizes enums, redacts secrets, and caps inline comments at 15", () => {
        const comments = Array.from({ length: 20 }, (_, idx) => ({
            path: "src/app.ts",
            line: 10,
            severity: idx === 0 ? "bogus" : "high",
            category: idx === 0 ? "weird" : "security",
            body: `Finding #${idx} Bearer secret-token-${idx}`,
        }));
        comments.unshift(
            { path: "src/nonexistent.ts", line: 10, severity: "HIGH", category: "Security", body: "Fabricated path" },
            { path: "src/app.ts", line: 999, severity: "HIGH", category: "Security", body: "Invalid line" }
        );

        const result = parseAndSanitizeReviewOutput(
            JSON.stringify({
                summary: "Summary with AIzaSyDummyKeyValue1234567890abcd",
                comments,
                issues: [{ title: "Should be ignored", severity: "CRITICAL", category: "Security", body: "Ignored" }],
            }),
            { "src/app.ts": [10] }
        );

        expect(result.summary).toContain("[REDACTED_API_KEY]");
        expect(result.summary).not.toContain("AIzaSyDummyKeyValue1234567890abcd");
        expect(result.inlineComments).toHaveLength(15);
        expect(result.inlineComments[0]).toEqual({
            path: "src/app.ts",
            line: 10,
            side: "RIGHT",
            body: "[MEDIUM][Quality] Finding #0 Bearer [REDACTED_TOKEN]",
        });
        expect(result.inlineComments[1].body).toBe("[HIGH][Security] Finding #1 Bearer [REDACTED_TOKEN]");
    });

    it("skips .env files, redacts diff secrets, and builds coverage disclosure when truncated", async () => {
        const files = [
            { filename: ".env.local", status: "modified", additions: 1, deletions: 0, patch: "@@ -1,1 +1,1 @@\n+SECRET=12345" },
            {
                filename: "src/a.ts",
                status: "modified",
                additions: 2,
                deletions: 0,
                patch: "@@ -1,1 +1,2 @@\n const a = 1;\n+const k = 'ghp_1234567890abcdefghij1234567890';",
            },
            {
                filename: "src/b.ts",
                status: "modified",
                additions: 1,
                deletions: 0,
                patch: `@@ -1,1 +1,2 @@\n const b = 1;\n+${"x".repeat(400)}`,
            },
        ];

        const github = {
            paginate: vi.fn().mockResolvedValue(files),
            rest: { pulls: { listFiles: vi.fn() } },
        };

        const diffRes = await collectPrDiff(github, { owner: OWNER, repo: REPO_NAME, prNumber: 17, maxChars: 220 });
        expect(diffRes.diffText).not.toContain("SECRET=12345");
        expect(diffRes.diffText).not.toContain("ghp_1234567890abcdefghij1234567890");
        expect(diffRes.coverage.skippedFiles).toEqual([".env.local"]);
        expect(diffRes.coverage.wasTruncated).toBe(true);

        const notice = buildCoverageNotice(diffRes.coverage);
        expect(notice).toContain("Partial Review Coverage");
        expect(notice).toContain(".env.local");
    });
});

describe("runReview", () => {
    it("aborts before Gemini call when PR head SHA is stale or PR is closed", async () => {
        const core = createMockCore();
        const fetchImpl = vi.fn();
        const createReview = vi.fn();
        const github = {
            paginate: vi.fn().mockResolvedValue([]),
            rest: {
                pulls: {
                    get: vi.fn().mockResolvedValue({ data: makePr({ head: { sha: SHA_2, repo: { full_name: REPO } } }) }),
                    createReview,
                },
            },
        };

        await runReview({
            github,
            core,
            fetchImpl: fetchImpl as unknown as typeof fetch,
            env: { PR_NUMBER: "17", HEAD_SHA: SHA_1, GEMINI_API_KEY: "test-key" },
            context: { repo: { owner: OWNER, repo: REPO_NAME } },
        });

        expect(fetchImpl).not.toHaveBeenCalled();
        expect(createReview).not.toHaveBeenCalled();
        expect(core.warnings.some((w) => w.includes("before model call"))).toBe(true);
    });

    it("aborts before GitHub write when PR moves to a newer SHA during Gemini call", async () => {
        const core = createMockCore();
        const createReview = vi.fn();
        const createComment = vi.fn();
        const fetchImpl = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({
                candidates: [{ content: { parts: [{ text: JSON.stringify({ summary: "Looks good", comments: [] }) }] } }],
            }),
        });

        const pullsGet = vi
            .fn()
            .mockResolvedValueOnce({ data: makePr({ head: { sha: SHA_1, repo: { full_name: REPO } } }) })
            .mockResolvedValueOnce({ data: makePr({ head: { sha: SHA_2, repo: { full_name: REPO } } }) });

        const github = {
            paginate: vi.fn().mockImplementation(async (fn: unknown) => {
                if (fn === github.rest.pulls.listReviews) return [];
                if (fn === github.rest.pulls.listFiles) {
                    return [{ filename: "src/app.ts", status: "modified", additions: 1, deletions: 0, patch: "@@ -1,0 +1,1 @@\n+export const x = 1;" }];
                }
                return [];
            }),
            rest: {
                pulls: {
                    get: pullsGet,
                    listReviews: vi.fn(),
                    listFiles: vi.fn(),
                    listReviewComments: vi.fn().mockResolvedValue({ data: [] }),
                    createReview,
                },
                issues: { createComment },
            },
        };

        await runReview({
            github,
            core,
            fetchImpl: fetchImpl as unknown as typeof fetch,
            env: { PR_NUMBER: "17", HEAD_SHA: SHA_1, GEMINI_API_KEY: "test-key", TRIGGER_SOURCE: "ci" },
            context: { repo: { owner: OWNER, repo: REPO_NAME } },
        });

        expect(fetchImpl).toHaveBeenCalledTimes(1);
        expect(createReview).not.toHaveBeenCalled();
        expect(createComment).not.toHaveBeenCalled();
        expect(core.warnings.some((w) => w.includes("before GitHub write"))).toBe(true);
    });

    it("skips duplicate automatic review for identical commit SHA while allowing manual re-review", async () => {
        const coreAuto = createMockCore();
        const fetchAuto = vi.fn();
        const existing = [{ body: `<!-- gemini-review-sha:${SHA_1} -->\n### Gemini AI Code Review` }];

        const githubAuto = {
            paginate: vi.fn().mockResolvedValue(existing),
            rest: {
                pulls: {
                    get: vi.fn().mockResolvedValue({ data: makePr() }),
                    listReviews: vi.fn(),
                },
            },
        };

        await runReview({
            github: githubAuto,
            core: coreAuto,
            fetchImpl: fetchAuto as unknown as typeof fetch,
            env: { PR_NUMBER: "17", HEAD_SHA: SHA_1, GEMINI_API_KEY: "test-key", TRIGGER_SOURCE: "ci" },
            context: { repo: { owner: OWNER, repo: REPO_NAME } },
        });

        expect(fetchAuto).not.toHaveBeenCalled();
        expect(coreAuto.infos.some((m) => m.includes("Skipping duplicate automatic review"))).toBe(true);

        const coreManual = createMockCore();
        const createManualReview = vi.fn().mockResolvedValue({});
        const fetchManual = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({
                candidates: [{ content: { parts: [{ text: JSON.stringify({ summary: "Manual re-review ok", comments: [] }) }] } }],
            }),
        });
        const githubManual = {
            paginate: vi.fn().mockImplementation(async (fn: unknown) => {
                if (fn === githubManual.rest.pulls.listReviews) return existing;
                if (fn === githubManual.rest.pulls.listFiles) {
                    return [{ filename: "src/app.ts", status: "modified", additions: 1, deletions: 0, patch: "@@ -1,0 +1,1 @@\n+export const x = 1;" }];
                }
                return [];
            }),
            rest: {
                pulls: {
                    get: vi.fn().mockResolvedValue({ data: makePr() }),
                    listReviews: vi.fn(),
                    listFiles: vi.fn(),
                    listReviewComments: vi.fn().mockResolvedValue({ data: [] }),
                    createReview: createManualReview,
                },
            },
        };

        await runReview({
            github: githubManual,
            core: coreManual,
            fetchImpl: fetchManual as unknown as typeof fetch,
            env: { PR_NUMBER: "17", HEAD_SHA: SHA_1, GEMINI_API_KEY: "test-key", TRIGGER_SOURCE: "manual" },
            context: { repo: { owner: OWNER, repo: REPO_NAME } },
        });

        expect(fetchManual).toHaveBeenCalledTimes(1);
        expect(createManualReview).toHaveBeenCalledTimes(1);
        expect(createManualReview.mock.calls[0][0].event).toBe("COMMENT");
    });

    it("handles malformed model JSON and Gemini API errors without leaking secrets or posting fallback comments", async () => {
        const secretKey = "AIzaTestLeakPreventionKey1234567890";
        const createComment = vi.fn();
        const createReview = vi.fn();

        const buildGithub = () => {
            const gh = {
                paginate: vi.fn().mockImplementation(async (fn: unknown) => {
                    if (fn === gh.rest.pulls.listReviews) return [];
                    if (fn === gh.rest.pulls.listFiles) {
                        return [{ filename: "src/app.ts", status: "modified", additions: 1, deletions: 0, patch: "@@ -1,0 +1,1 @@\n+export const x = 1;" }];
                    }
                    return [];
                }),
                rest: {
                    pulls: {
                        get: vi.fn().mockResolvedValue({ data: makePr() }),
                        listReviews: vi.fn(),
                        listFiles: vi.fn(),
                        listReviewComments: vi.fn().mockResolvedValue({ data: [] }),
                        createReview,
                    },
                    issues: { createComment },
                },
            };
            return gh;
        };

        // Malformed JSON
        const coreMalformed = createMockCore();
        await runReview({
            github: buildGithub(),
            core: coreMalformed,
            fetchImpl: vi.fn().mockResolvedValue({
                ok: true,
                json: async () => ({ candidates: [{ content: { parts: [{ text: "not-valid-json{" }] } }] }),
            }) as unknown as typeof fetch,
            env: { PR_NUMBER: "17", HEAD_SHA: SHA_1, GEMINI_API_KEY: secretKey, TRIGGER_SOURCE: "ci" },
            context: { repo: { owner: OWNER, repo: REPO_NAME } },
        });
        expect(coreMalformed.failures).toHaveLength(1);
        expect(createReview).not.toHaveBeenCalled();
        expect(createComment).not.toHaveBeenCalled();

        // API HTTP error containing API key
        const coreApiErr = createMockCore();
        await runReview({
            github: buildGithub(),
            core: coreApiErr,
            fetchImpl: vi.fn().mockResolvedValue({
                ok: false,
                status: 403,
                statusText: "Forbidden",
                text: async () => `Invalid API key ${secretKey}`,
            }) as unknown as typeof fetch,
            env: { PR_NUMBER: "17", HEAD_SHA: SHA_1, GEMINI_API_KEY: secretKey, TRIGGER_SOURCE: "ci" },
            context: { repo: { owner: OWNER, repo: REPO_NAME } },
        });
        expect(coreApiErr.failures).toHaveLength(1);
        expect(coreApiErr.failures[0]).not.toContain(secretKey);
        expect(createReview).not.toHaveBeenCalled();
        expect(createComment).not.toHaveBeenCalled();
    });

    it("posts a bounded COMMENT-only review with SHA marker, coverage disclosure, and never creates issues", async () => {
        const core = createMockCore();
        const createReview = vi.fn().mockResolvedValue({});
        const createIssue = vi.fn();
        const fetchImpl = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({
                candidates: [
                    {
                        content: {
                            parts: [
                                {
                                    text: JSON.stringify({
                                        summary: "Validation passed; one minor quality suggestion.",
                                        comments: [
                                            {
                                                path: "src/app.ts",
                                                line: 1,
                                                severity: "LOW",
                                                category: "Quality",
                                                body: "Consider explicit return type.",
                                            },
                                            {
                                                path: "src/fake.ts",
                                                line: 5,
                                                severity: "HIGH",
                                                category: "Security",
                                                body: "Should be dropped.",
                                            },
                                        ],
                                        issues: [
                                            {
                                                title: "Never create issues",
                                                severity: "CRITICAL",
                                                category: "Security",
                                                body: "Should be ignored",
                                            },
                                        ],
                                    }),
                                },
                            ],
                        },
                    },
                ],
            }),
        });

        const github = {
            paginate: vi.fn().mockImplementation(async (fn: unknown) => {
                if (fn === github.rest.pulls.listReviews) return [];
                if (fn === github.rest.pulls.listFiles) {
                    return [
                        { filename: ".env.example", status: "modified", additions: 1, deletions: 0, patch: "@@ -1,0 +1,1 @@\n+TOKEN=abc" },
                        { filename: "src/app.ts", status: "modified", additions: 1, deletions: 0, patch: "@@ -1,0 +1,1 @@\n+export const x = 1;" },
                    ];
                }
                return [];
            }),
            rest: {
                pulls: {
                    get: vi.fn().mockResolvedValue({ data: makePr() }),
                    listReviews: vi.fn(),
                    listFiles: vi.fn(),
                    listReviewComments: vi.fn().mockResolvedValue({ data: [] }),
                    createReview,
                },
                issues: {
                    create: createIssue,
                    createComment: vi.fn(),
                },
            },
        };

        await runReview({
            github,
            core,
            fetchImpl: fetchImpl as unknown as typeof fetch,
            env: {
                PR_NUMBER: "17",
                HEAD_SHA: SHA_1,
                RUN_URL: "https://github.com/org/repo/actions/runs/9001",
                CI_CONCLUSION: "success",
                TRIGGER_SOURCE: "ci",
                GEMINI_API_KEY: "test-key",
            },
            context: { repo: { owner: OWNER, repo: REPO_NAME } },
        });

        expect(core.failures).toHaveLength(0);
        expect(createIssue).not.toHaveBeenCalled();
        expect(createReview).toHaveBeenCalledTimes(1);

        const callArg = createReview.mock.calls[0][0];
        expect(callArg.event).toBe("COMMENT");
        expect(callArg.commit_id).toBe(SHA_1);
        expect(callArg.body).toContain(`<!-- gemini-review-sha:${SHA_1} -->`);
        expect(callArg.body).toContain("Partial Review Coverage");
        expect(callArg.body).toContain(".env.example");
        expect(callArg.comments).toEqual([
            {
                path: "src/app.ts",
                line: 1,
                side: "RIGHT",
                body: "[LOW][Quality] Consider explicit return type.",
            },
        ]);
    });
});
