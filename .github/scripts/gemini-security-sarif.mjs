import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
    appendFileSync,
    existsSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    statSync,
    writeFileSync,
} from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { extractJsonPayload } from "./gemini-pr-review.mjs";

export const SECURITY_RULES = [
    {
        id: "SYCOMP-SEC-001",
        name: "MissingServerAuthorize",
        shortDescription: "Missing server-side authorize() enforcement",
        fullDescription:
            "Every API route handler, Server Action, and protected Server Component loader must enforce server-side authorize() and active account lifecycle checks.",
        cwe: "CWE-862",
        securitySeverity: "9.0",
        defaultLevel: "error",
    },
    {
        id: "SYCOMP-SEC-002",
        name: "NonAuthoritativeTitleRbac",
        shortDescription: "Authorization branches on officer_appointments.position_title",
        fullDescription:
            "Authorization decisions must rely on account_status, system_role, and committee/ownership context rather than officer_appointments.position_title metadata.",
        cwe: "CWE-863",
        securitySeverity: "8.5",
        defaultLevel: "error",
    },
    {
        id: "SYCOMP-SEC-003",
        name: "ProtectedRecordHardDelete",
        shortDescription: "Hard delete of protected historical domain record",
        fullDescription:
            "Historical domain records (users, academic_terms, officer_appointments, events, meetings, attendance_records) must not be hard-deleted.",
        cwe: "CWE-285",
        securitySeverity: "7.5",
        defaultLevel: "error",
    },
    {
        id: "SYCOMP-SEC-004",
        name: "SensitiveCredentialExposure",
        shortDescription: "Sensitive credential or secret exposed in DTO or audit log",
        fullDescription:
            "password_hash, token_hash, session secrets, or environment credentials must never be returned in API DTOs, responses, or audit_logs payloads.",
        cwe: "CWE-200",
        securitySeverity: "8.5",
        defaultLevel: "error",
    },
    {
        id: "SYCOMP-SEC-005",
        name: "WeakAuthCryptography",
        shortDescription: "Weak password/OTP cryptography or session handling",
        fullDescription:
            "Passwords must use Node.js crypto.scrypt, OTPs must use HMAC-SHA256 with bounded attempt invalidation, and sessions must enforce revocation.",
        cwe: "CWE-916",
        securitySeverity: "8.0",
        defaultLevel: "error",
    },
    {
        id: "SYCOMP-SEC-006",
        name: "MissingBreakGlassSafeguards",
        shortDescription: "Missing SUPER_ADMIN break-glass validation or audit logging",
        fullDescription:
            "SUPER_ADMIN operational overrides require break_glass: true, a reason of at least 10 characters, and an immutable audit_logs entry.",
        cwe: "CWE-778",
        securitySeverity: "7.5",
        defaultLevel: "error",
    },
    {
        id: "SYCOMP-SEC-007",
        name: "ClientDatabaseBoundaryViolation",
        shortDescription: "Client-side database access or server-only boundary violation",
        fullDescription:
            "All database queries must run strictly server-side via Drizzle (postgres-js) without exposing client Supabase SDKs or server-only modules to client components.",
        cwe: "CWE-602",
        securitySeverity: "8.0",
        defaultLevel: "error",
    },
    {
        id: "SYCOMP-SEC-008",
        name: "InjectionOrTraversalFlaw",
        shortDescription: "SQL injection, XSS, CSV formula injection, or path traversal",
        fullDescription:
            "Dynamic SQL interpolation, unsanitized HTML rendering, unescaped CSV export formulas, or unsanitized Drive/file path segments create injection risks.",
        cwe: "CWE-74",
        securitySeverity: "8.5",
        defaultLevel: "error",
    },
    {
        id: "SYCOMP-SEC-009",
        name: "IntegrityOrRequestForgeryFlaw",
        shortDescription: "Attendance/upload integrity, CSRF, open redirect, or SSRF flaw",
        fullDescription:
            "Attendance recording, file upload validation, external link allowlisting, and mutating endpoints must enforce server-derived identity and origin checks.",
        cwe: "CWE-352",
        securitySeverity: "7.0",
        defaultLevel: "warning",
    },
    {
        id: "SYCOMP-SEC-010",
        name: "GeneralApplicationSecurityIssue",
        shortDescription: "General application security issue",
        fullDescription:
            "Security hardening weakness identified during automated static security review.",
        cwe: "CWE-693",
        securitySeverity: "5.5",
        defaultLevel: "warning",
    },
];

const RULE_BY_ID = new Map(SECURITY_RULES.map((rule) => [rule.id, rule]));
const DEFAULT_RULE = RULE_BY_ID.get("SYCOMP-SEC-010");
const CODE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".mts", ".sql", ".json"]);

function walkFiles(dirPath, repoRoot, filterFn, results) {
    if (!existsSync(dirPath)) {
        return;
    }
    const entries = readdirSync(dirPath, { withFileTypes: true }).sort((a, b) =>
        a.name.localeCompare(b.name),
    );

    for (const entry of entries) {
        const fullPath = path.join(dirPath, entry.name);
        if (entry.isDirectory()) {
            walkFiles(fullPath, repoRoot, filterFn, results);
            continue;
        }
        if (!entry.isFile()) {
            continue;
        }
        const relPath = path.relative(repoRoot, fullPath).split(path.sep).join("/");
        if (filterFn(relPath, entry.name)) {
            results.push(relPath);
        }
    }
}

export function collectSecurityTargetFiles(repoRoot) {
    const resolvedRoot = path.resolve(repoRoot);
    const targets = [];

    walkFiles(
        path.join(resolvedRoot, "src"),
        resolvedRoot,
        (relPath, name) =>
            !name.endsWith(".test.ts") &&
            !name.endsWith(".test.tsx") &&
            name !== ".gitkeep" &&
            CODE_EXTENSIONS.has(path.extname(name).toLowerCase()),
        targets,
    );

    walkFiles(
        path.join(resolvedRoot, "drizzle"),
        resolvedRoot,
        (_relPath, name) => path.extname(name).toLowerCase() === ".sql",
        targets,
    );

    for (const entry of readdirSync(resolvedRoot, { withFileTypes: true })) {
        if (entry.isFile() && /^next\.config\.(?:ts|mjs|js)$/.test(entry.name)) {
            targets.push(entry.name);
        }
    }

    return Array.from(new Set(targets)).sort((a, b) => a.localeCompare(b));
}

export function extractFindingsPayload(rawStdout) {
    const parsed = extractJsonPayload(rawStdout);
    if (!parsed || !Array.isArray(parsed.findings)) {
        return null;
    }
    return parsed;
}

function mapSeverityToSarifLevel(severity, fallbackLevel) {
    const normalized = typeof severity === "string" ? severity.trim().toLowerCase() : "";
    if (normalized === "critical" || normalized === "high") {
        return "error";
    }
    if (normalized === "medium") {
        return "warning";
    }
    if (normalized === "low") {
        return "note";
    }
    return fallbackLevel;
}

function resolveSafeRepoFile(repoRoot, rawPath) {
    if (typeof rawPath !== "string" || rawPath.trim().length === 0) {
        return null;
    }

    const normalized = rawPath.trim().replace(/\\/g, "/").replace(/^\.\//, "");
    if (path.posix.isAbsolute(normalized) || path.win32.isAbsolute(rawPath.trim())) {
        return null;
    }

    const resolvedRoot = path.resolve(repoRoot);
    const candidate = path.resolve(resolvedRoot, normalized);
    if (!candidate.startsWith(`${resolvedRoot}${path.sep}`)) {
        return null;
    }

    if (!existsSync(candidate) || !statSync(candidate).isFile()) {
        return null;
    }

    return {
        uri: path.relative(resolvedRoot, candidate).split(path.sep).join("/"),
        absolutePath: candidate,
    };
}

export function buildSarifReport(findings, repoRoot) {
    const results = [];
    const seenKeys = new Set();
    const fingerprintCounts = new Map();
    const fileLinesCache = new Map();

    for (const item of Array.isArray(findings) ? findings : []) {
        if (!item || typeof item !== "object") {
            continue;
        }

        const safeFile = resolveSafeRepoFile(repoRoot, item.path);
        if (!safeFile) {
            continue;
        }

        const ruleId = typeof item.rule_id === "string" ? item.rule_id.trim().toUpperCase() : "";
        const rule = RULE_BY_ID.get(ruleId) ?? DEFAULT_RULE;

        let lines = fileLinesCache.get(safeFile.uri);
        if (!lines) {
            lines = readFileSync(safeFile.absolutePath, "utf8").split(/\r?\n/);
            fileLinesCache.set(safeFile.uri, lines);
        }
        const maxLine = Math.max(1, lines.length);

        const rawStart = Number.isInteger(item.start_line)
            ? item.start_line
            : Number.parseInt(String(item.start_line ?? "1"), 10);
        const startLine = Math.min(maxLine, Math.max(1, Number.isFinite(rawStart) ? rawStart : 1));

        const rawEnd = Number.isInteger(item.end_line)
            ? item.end_line
            : Number.parseInt(String(item.end_line ?? startLine), 10);
        const endLine = Math.min(
            maxLine,
            Math.max(startLine, Number.isFinite(rawEnd) ? rawEnd : startLine),
        );

        const dedupeKey = `${rule.id}:${safeFile.uri}:${startLine}`;
        if (seenKeys.has(dedupeKey)) {
            continue;
        }
        seenKeys.add(dedupeKey);

        const messageText =
            typeof item.message === "string" && item.message.trim().length > 0
                ? item.message.trim()
                : rule.shortDescription;
        const remediation =
            typeof item.remediation === "string" && item.remediation.trim().length > 0
                ? ` Remediation: ${item.remediation.trim()}`
                : "";

        const lineContent = (lines[startLine - 1] ?? "").trim();
        const baseHash = createHash("sha256")
            .update(`${rule.id}:${safeFile.uri}:${lineContent}`)
            .digest("hex")
            .slice(0, 32);
        const occurrence = (fingerprintCounts.get(baseHash) ?? 0) + 1;
        fingerprintCounts.set(baseHash, occurrence);
        const lineHash = `${baseHash}:${occurrence}`;

        results.push({
            ruleId: rule.id,
            level: mapSeverityToSarifLevel(item.severity, rule.defaultLevel),
            message: {
                text: `${messageText}${remediation}`,
            },
            locations: [
                {
                    physicalLocation: {
                        artifactLocation: {
                            uri: safeFile.uri,
                            uriBaseId: "%SRCROOT%",
                        },
                        region: {
                            startLine,
                            endLine,
                        },
                    },
                },
            ],
            partialFingerprints: {
                primaryLocationLineHash: lineHash,
            },
        });
    }

    return {
        $schema: "https://json.schemastore.org/sarif-2.1.0.json",
        version: "2.1.0",
        runs: [
            {
                tool: {
                    driver: {
                        name: "SYComP Gemini Security Audit",
                        informationUri: "https://github.com/google-github-actions/run-gemini-cli",
                        rules: SECURITY_RULES.map((rule) => ({
                            id: rule.id,
                            name: rule.name,
                            shortDescription: { text: rule.shortDescription },
                            fullDescription: { text: rule.fullDescription },
                            defaultConfiguration: { level: rule.defaultLevel },
                            properties: {
                                "security-severity": rule.securitySeverity,
                                tags: ["security", `external/cwe/${rule.cwe.toLowerCase()}`],
                            },
                        })),
                    },
                },
                results,
            },
        ],
    };
}

function buildSecurityAuditPrompt(targetFiles) {
    const ruleSummary = SECURITY_RULES.map(
        (r) => `- ${r.id} (${r.cwe}): ${r.shortDescription} — ${r.fullDescription}`,
    ).join("\n");

    return [
        "You are conducting a private, read-only application security audit of SYComP OMS on the main branch.",
        "Read `AGENTS.md` and `docs/04 — Roles, Permissions & Security.md` (if needed) to verify security invariants.",
        "Inspect ONLY the source/migration files listed below using `read_file`, `read_many_files`, `grep_search`, `glob`, and `list_directory`.",
        "Report ONLY concrete, verified vulnerabilities present in existing code — never report speculative issues or already-guarded patterns.",
        "",
        "Rule Catalog:",
        ruleSummary,
        "",
        "Target Files:",
        ...targetFiles.map((filePath) => `- ${filePath}`),
        "",
        "Respond with ONLY a valid JSON object (no markdown fences, no commentary):",
        "{",
        '  "findings": [',
        "    {",
        '      "rule_id": "SYCOMP-SEC-001",',
        '      "path": "src/path/to/file.ts",',
        '      "start_line": 12,',
        '      "end_line": 15,',
        '      "severity": "critical" | "high" | "medium" | "low",',
        '      "message": "Concise technical description of the security flaw.",',
        '      "remediation": "Concise fix recommendation."',
        "    }",
        "  ]",
        "}",
        'If no concrete security issues exist, return {"findings": []}.',
    ].join("\n");
}

function setGithubOutput(key, value) {
    const outputFile = process.env.GITHUB_OUTPUT;
    if (outputFile) {
        appendFileSync(outputFile, `${key}=${value}\n`, "utf8");
    }
}

function runCliAudit() {
    const sarifOutputPath = process.env.SARIF_OUTPUT_PATH;
    if (!sarifOutputPath) {
        throw new Error("Missing SARIF_OUTPUT_PATH.");
    }

    const repoRoot = process.cwd();
    const targetFiles = collectSecurityTargetFiles(repoRoot);
    mkdirSync(path.dirname(sarifOutputPath), { recursive: true });

    if (targetFiles.length === 0) {
        const emptySarif = buildSarifReport([], repoRoot);
        writeFileSync(sarifOutputPath, `${JSON.stringify(emptySarif, null, 2)}\n`, "utf8");
        setGithubOutput("sarif_ready", "true");
        console.log("Gemini security audit completed and SARIF written.");
        return;
    }

    const childEnv = {
        ...process.env,
        GEMINI_CLI_TRUST_WORKSPACE: "true",
    };
    if (!childEnv.GEMINI_MODEL || childEnv.GEMINI_MODEL.trim().length === 0) {
        delete childEnv.GEMINI_MODEL;
    }

    const prompt = buildSecurityAuditPrompt(targetFiles);
    const result = spawnSync("gemini", ["--yolo", "--prompt", prompt, "--output-format", "json"], {
        encoding: "utf8",
        maxBuffer: 10 * 1024 * 1024,
        env: childEnv,
    });

    if (result.error || result.status !== 0) {
        console.error("Gemini security audit failed at stage=cli.");
        process.exit(1);
    }

    const payload = extractFindingsPayload(result.stdout);
    if (!payload) {
        console.error("Gemini security audit failed at stage=parse.");
        process.exit(1);
    }

    const sarifReport = buildSarifReport(payload.findings, repoRoot);
    writeFileSync(sarifOutputPath, `${JSON.stringify(sarifReport, null, 2)}\n`, "utf8");
    setGithubOutput("sarif_ready", "true");
    console.log("Gemini security audit completed and SARIF written.");
}

const isDirectExecution =
    process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectExecution) {
    runCliAudit();
}
