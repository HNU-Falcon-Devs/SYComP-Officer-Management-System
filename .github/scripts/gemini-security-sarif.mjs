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

const CODE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".mts", ".sql", ".json"]);

function tryParseObject(candidate) {
    if (typeof candidate !== "string") {
        return null;
    }
    const trimmed = candidate.trim();
    if (!trimmed.startsWith("{")) {
        return null;
    }
    try {
        const parsed = JSON.parse(trimmed);
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

function extractBalancedJsonObject(text, isValid = null) {
    let searchFrom = 0;

    while (searchFrom < text.length) {
        const start = text.indexOf("{", searchFrom);
        if (start === -1) {
            return null;
        }

        let depth = 0;
        let inString = false;
        let escaped = false;
        let closed = false;

        for (let i = start; i < text.length; i += 1) {
            const ch = text[i];
            if (inString) {
                if (escaped) {
                    escaped = false;
                } else if (ch === "\\") {
                    escaped = true;
                } else if (ch === '"') {
                    inString = false;
                }
                continue;
            }

            if (ch === '"') {
                inString = true;
            } else if (ch === "{") {
                depth += 1;
            } else if (ch === "}") {
                depth -= 1;
                if (depth === 0) {
                    const candidate = tryParseObject(text.slice(start, i + 1));
                    if (candidate && (!isValid || isValid(candidate))) {
                        return candidate;
                    }
                    searchFrom = i + 1;
                    closed = true;
                    break;
                }
            }
        }

        if (!closed) {
            searchFrom = start + 1;
        }
    }

    return null;
}

function unwrapJsonFromText(text, isValid = null) {
    if (typeof text !== "string") {
        return null;
    }
    const direct = tryParseObject(text);
    if (direct && (!isValid || isValid(direct))) {
        return direct;
    }

    const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
    let match;
    while ((match = fenceRegex.exec(text)) !== null) {
        const directBlock = tryParseObject(match[1]);
        const parsed =
            directBlock && (!isValid || isValid(directBlock))
                ? directBlock
                : extractBalancedJsonObject(match[1], isValid);
        if (parsed) {
            return parsed;
        }
    }

    return extractBalancedJsonObject(text, isValid);
}

export function extractJsonPayload(rawText, isValid = null) {
    const outerCheck = isValid
        ? (obj) => typeof obj.response === "string" || isValid(obj)
        : null;
    const parsed = unwrapJsonFromText(rawText, outerCheck);
    if (!parsed) {
        return null;
    }

    if (typeof parsed.response === "string") {
        return unwrapJsonFromText(parsed.response, isValid);
    }

    return parsed;
}

export function setGithubOutput(key, value) {
    const outputFile = process.env.GITHUB_OUTPUT;
    if (outputFile) {
        appendFileSync(outputFile, `${key}=${value}\n`, "utf8");
    }
}

export function writeReadOnlyGeminiSettings(
    targetDir,
    { maxSessionTurns = 15, allowReadTools = true, contextFiles = [] } = {},
) {
    const settingsDir = path.join(targetDir, ".gemini");
    mkdirSync(settingsDir, { recursive: true });

    const readTools = ["read_file", "read_many_files", "list_directory", "glob", "grep_search"];
    const writeTools = ["run_shell_command", "write_file", "replace", "web_fetch", "google_web_search"];

    const settings = {
        context: {
            fileName: contextFiles,
        },
        model: {
            maxSessionTurns,
        },
        tools: {
            core: allowReadTools ? readTools : [],
            exclude: allowReadTools ? writeTools : [...writeTools, ...readTools],
        },
        security: {
            blockGitExtensions: true,
        },
        telemetry: {
            enabled: false,
        },
    };

    const settingsPath = path.join(settingsDir, "settings.json");
    writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
    return settingsPath;
}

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
    return extractJsonPayload(rawStdout, (obj) => Array.isArray(obj.findings));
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

function normalizeDiffPath(rawPath) {
    if (typeof rawPath !== "string" || rawPath.trim().length === 0) {
        return null;
    }
    const normalized = rawPath.trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/^b\//, "");
    if (
        !normalized ||
        path.posix.isAbsolute(normalized) ||
        path.win32.isAbsolute(rawPath.trim()) ||
        normalized.split("/").includes("..")
    ) {
        return null;
    }
    return normalized;
}

export function buildSarifReport(findings, repoRoot, options = {}) {
    const {
        rules = SECURITY_RULES,
        defaultRuleId = "SYCOMP-SEC-010",
        toolName = "SYComP Gemini Security Audit",
        informationUri = "https://github.com/google-gemini/gemini-cli",
        includeSecurityTags = true,
        diffLinesMap = null,
    } = options;

    const ruleById = new Map(rules.map((rule) => [rule.id, rule]));
    const fallbackRule = ruleById.get(defaultRuleId) ?? rules[rules.length - 1];
    const normalizedFindings = [];
    const seenKeys = new Set();
    const fileLinesCache = new Map();

    for (const item of Array.isArray(findings) ? findings : []) {
        if (!item || typeof item !== "object") {
            continue;
        }

        const ruleId = typeof item.rule_id === "string" ? item.rule_id.trim().toUpperCase() : "";
        const rule = ruleById.get(ruleId) ?? fallbackRule;

        let uri = null;
        let startLine = 1;
        let endLine = 1;
        let lineContent = "";

        if (diffLinesMap && typeof diffLinesMap === "object") {
            const candidateUri = normalizeDiffPath(item.path);
            if (!candidateUri || !Object.hasOwn(diffLinesMap, candidateUri)) {
                continue;
            }
            const fileLineMap = diffLinesMap[candidateUri];
            if (!fileLineMap || typeof fileLineMap !== "object") {
                continue;
            }

            const rawStart = Number.isInteger(item.start_line)
                ? item.start_line
                : Number.parseInt(String(item.start_line ?? ""), 10);
            if (!Number.isInteger(rawStart) || !Object.hasOwn(fileLineMap, String(rawStart))) {
                continue;
            }

            const rawEnd = Number.isInteger(item.end_line)
                ? item.end_line
                : Number.parseInt(String(item.end_line ?? rawStart), 10);
            uri = candidateUri;
            startLine = rawStart;
            endLine =
                Number.isInteger(rawEnd) &&
                rawEnd >= startLine &&
                Object.hasOwn(fileLineMap, String(rawEnd))
                    ? rawEnd
                    : startLine;
            lineContent = String(fileLineMap[String(startLine)] ?? "").trim();
        } else {
            const safeFile = resolveSafeRepoFile(repoRoot, item.path);
            if (!safeFile) {
                continue;
            }
            uri = safeFile.uri;

            let lines = fileLinesCache.get(uri);
            if (!lines) {
                lines = readFileSync(safeFile.absolutePath, "utf8").split(/\r?\n/);
                fileLinesCache.set(uri, lines);
            }
            const maxLine = Math.max(1, lines.length);

            const rawStart = Number.isInteger(item.start_line)
                ? item.start_line
                : Number.parseInt(String(item.start_line ?? "1"), 10);
            startLine = Math.min(maxLine, Math.max(1, Number.isFinite(rawStart) ? rawStart : 1));

            const rawEnd = Number.isInteger(item.end_line)
                ? item.end_line
                : Number.parseInt(String(item.end_line ?? startLine), 10);
            endLine = Math.min(
                maxLine,
                Math.max(startLine, Number.isFinite(rawEnd) ? rawEnd : startLine),
            );
            lineContent = (lines[startLine - 1] ?? "").trim();
        }

        const dedupeKey = `${rule.id}:${uri}:${startLine}`;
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

        normalizedFindings.push({
            rule,
            uri,
            startLine,
            endLine,
            level: includeSecurityTags
                ? mapSeverityToSarifLevel(item.severity, rule.defaultLevel)
                : rule.defaultLevel,
            messageText: `${messageText}${remediation}`,
            lineContent,
        });
    }

    // Sort before assigning :N occurrences so SARIF fingerprints do not churn with LLM order.
    normalizedFindings.sort(
        (a, b) =>
            a.uri.localeCompare(b.uri) ||
            a.startLine - b.startLine ||
            a.rule.id.localeCompare(b.rule.id),
    );

    const fingerprintCounts = new Map();
    const results = normalizedFindings.map((entry) => {
        const baseHash = createHash("sha256")
            .update(`${entry.rule.id}:${entry.uri}:${entry.lineContent}`)
            .digest("hex")
            .slice(0, 32);
        const occurrence = (fingerprintCounts.get(baseHash) ?? 0) + 1;
        fingerprintCounts.set(baseHash, occurrence);

        return {
            ruleId: entry.rule.id,
            level: entry.level,
            message: {
                text: entry.messageText,
            },
            locations: [
                {
                    physicalLocation: {
                        artifactLocation: {
                            uri: entry.uri,
                            uriBaseId: "%SRCROOT%",
                        },
                        region: {
                            startLine: entry.startLine,
                            endLine: entry.endLine,
                        },
                    },
                },
            ],
            partialFingerprints: {
                primaryLocationLineHash: `${baseHash}:${occurrence}`,
            },
        };
    });

    return {
        $schema: "https://json.schemastore.org/sarif-2.1.0.json",
        version: "2.1.0",
        runs: [
            {
                tool: {
                    driver: {
                        name: toolName,
                        informationUri,
                        rules: rules.map((rule) => ({
                            id: rule.id,
                            name: rule.name,
                            shortDescription: { text: rule.shortDescription },
                            fullDescription: { text: rule.fullDescription },
                            defaultConfiguration: { level: rule.defaultLevel },
                            properties: includeSecurityTags
                                ? {
                                      "security-severity": rule.securitySeverity,
                                      tags: ["security", `external/cwe/${rule.cwe.toLowerCase()}`],
                                  }
                                : {
                                      tags: ["code-quality"],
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

    writeReadOnlyGeminiSettings(repoRoot, {
        maxSessionTurns: 25,
        allowReadTools: true,
        contextFiles: ["AGENTS.md"],
    });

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
