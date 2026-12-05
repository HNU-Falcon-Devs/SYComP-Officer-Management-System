import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const MAX_DIFF_CHARS = 120_000;
const MAX_INLINE_COMMENTS = 10;
const MAX_GENERAL_FEEDBACK = 6;
const REVIEW_MARKER_PREFIX = "<!-- sycomp-gemini-quality-review:sha=";

const IGNORED_PATH_PATTERNS = [
    /^pnpm-lock\.yaml$/,
    /^skills-lock\.json$/,
    /\.tsbuildinfo$/,
    /\.lock$/,
    /\.(?:png|jpe?g|gif|webp|ico|pdf|woff2?|ttf|eot|mp4|webm|zip)$/i,
];

const SECURITY_DISCLOSURE_PATTERN =
    /\b(?:vulnerabilit(?:y|ies)|exploit(?:able|ation)?|cwe-\d+|cve-\d+|sql\s*injection|sqli|xss|cross-site\s+scripting|csrf|ssrf|rce|idor|path\s+traversal|directory\s+traversal|open\s+redirect|auth(?:entication|orization)?\s+bypass|privilege\s+escalation|broken\s+access\s+control|missing\s+authorize|hardcoded\s+(?:secret|credential|password|key|token)s?|secret\s+leak(?:age)?|password_hash|token_hash|prompt\s+injection|command\s+injection|prototype\s+pollution|session\s+hijack(?:ing)?|break_glass\s+bypass|rbac\s+bypass|insecure\s+direct\s+object)\b/i;

export function parseDiffRightLines(diffText) {
    if (typeof diffText !== "string" || diffText.length === 0) {
        return {};
    }

    const linesByPath = new Map();
    let currentPath = null;
    let rightLine = 0;
    let inHunk = false;

    for (const line of diffText.split(/\r?\n/)) {
        if (line.startsWith("diff --git ")) {
            currentPath = null;
            rightLine = 0;
            inHunk = false;
            continue;
        }

        if (!inHunk && line.startsWith("+++ ")) {
            const target = line.slice(4).trim();
            if (target === "/dev/null") {
                currentPath = null;
            } else {
                currentPath = target.startsWith("b/") ? target.slice(2) : target;
                if (!linesByPath.has(currentPath)) {
                    linesByPath.set(currentPath, new Set());
                }
            }
            inHunk = false;
            continue;
        }

        if (!inHunk && line.startsWith("--- ")) {
            continue;
        }

        const hunkMatch = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
        if (hunkMatch) {
            rightLine = Number.parseInt(hunkMatch[1], 10);
            inHunk = true;
            continue;
        }

        if (!inHunk || !currentPath) {
            continue;
        }

        if (line.startsWith("\\") || line.startsWith("-")) {
            continue;
        }

        if (line.startsWith("+") || line.startsWith(" ")) {
            linesByPath.get(currentPath).add(rightLine);
            rightLine += 1;
        }
    }

    const result = {};
    for (const [filePath, lineSet] of linesByPath.entries()) {
        if (lineSet.size > 0) {
            result[filePath] = Array.from(lineSet).sort((a, b) => a - b);
        }
    }
    return result;
}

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

function extractBalancedJsonObject(text) {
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
                    if (candidate) {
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

function unwrapJsonFromText(text) {
    if (typeof text !== "string") {
        return null;
    }
    const direct = tryParseObject(text);
    if (direct) {
        return direct;
    }

    const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
    let match;
    while ((match = fenceRegex.exec(text)) !== null) {
        const parsed = tryParseObject(match[1]) ?? extractBalancedJsonObject(match[1]);
        if (parsed) {
            return parsed;
        }
    }

    return extractBalancedJsonObject(text);
}

export function extractJsonPayload(rawText) {
    const parsed = unwrapJsonFromText(rawText);
    if (!parsed) {
        return null;
    }

    if (typeof parsed.response === "string") {
        return unwrapJsonFromText(parsed.response);
    }

    return parsed;
}

export function extractReviewPayload(rawText) {
    const parsed = extractJsonPayload(rawText);
    if (!parsed) {
        return null;
    }
    if (
        typeof parsed.summary === "string" ||
        Array.isArray(parsed.comments) ||
        Array.isArray(parsed.general_feedback)
    ) {
        return parsed;
    }
    return null;
}

export function containsSecurityDisclosure(text) {
    if (typeof text !== "string" || text.length === 0) {
        return false;
    }
    return SECURITY_DISCLOSURE_PATTERN.test(text);
}

export function stripEmojis(text) {
    if (typeof text !== "string") {
        return "";
    }
    return text
        .replace(/[\p{Extended_Pictographic}\uFE0E\uFE0F\u200D]/gu, "")
        .replace(/[ \t]{2,}/g, " ")
        .trim();
}

export function sanitizeReviewPayload(
    rawReview,
    diffLinesByPath,
    maxInlineComments = MAX_INLINE_COMMENTS,
) {
    const source =
        rawReview && typeof rawReview === "object" && !Array.isArray(rawReview) ? rawReview : {};

    const rawSummary = stripEmojis(typeof source.summary === "string" ? source.summary : "");
    const summary =
        rawSummary && !containsSecurityDisclosure(rawSummary)
            ? rawSummary
            : "Automated code quality review completed.";

    const generalFeedback = [];
    const seenFeedback = new Set();

    const addGeneralFeedback = (note) => {
        if (!note || generalFeedback.length >= MAX_GENERAL_FEEDBACK || seenFeedback.has(note)) {
            return;
        }
        seenFeedback.add(note);
        generalFeedback.push(note);
    };

    if (Array.isArray(source.general_feedback)) {
        for (const item of source.general_feedback) {
            const clean = stripEmojis(typeof item === "string" ? item : "");
            if (clean && !containsSecurityDisclosure(clean)) {
                addGeneralFeedback(clean);
            }
        }
    }

    const validLineSets = new Map();
    if (diffLinesByPath && typeof diffLinesByPath === "object") {
        for (const [filePath, lines] of Object.entries(diffLinesByPath)) {
            if (Array.isArray(lines)) {
                validLineSets.set(filePath, new Set(lines));
            }
        }
    }

    const comments = [];
    const seenInlineKeys = new Set();
    const rawComments = Array.isArray(source.comments) ? source.comments : [];

    for (const item of rawComments) {
        if (!item || typeof item !== "object") {
            continue;
        }

        const category =
            typeof item.category === "string" ? item.category.trim().toLowerCase() : "";
        if (category === "security") {
            continue;
        }

        const cleanBody = stripEmojis(typeof item.body === "string" ? item.body : "");
        if (!cleanBody || containsSecurityDisclosure(cleanBody)) {
            continue;
        }

        const normalizedPath =
            typeof item.path === "string"
                ? item.path.trim().replace(/^\.\//, "").replace(/^b\//, "")
                : "";
        if (!normalizedPath || !validLineSets.has(normalizedPath)) {
            continue;
        }

        const severityRaw =
            typeof item.severity === "string" ? item.severity.trim().toLowerCase() : "medium";
        const severity = ["high", "medium", "low"].includes(severityRaw)
            ? severityRaw.toUpperCase()
            : "MEDIUM";

        const lineNumber = Number.isInteger(item.line)
            ? item.line
            : Number.parseInt(String(item.line ?? ""), 10);

        const validLines = validLineSets.get(normalizedPath);
        if (!Number.isInteger(lineNumber) || lineNumber <= 0 || !validLines.has(lineNumber)) {
            addGeneralFeedback(`\`${normalizedPath}\`: [${severity}] ${cleanBody}`);
            continue;
        }

        const dedupeKey = `${normalizedPath}:${lineNumber}`;
        if (seenInlineKeys.has(dedupeKey) || comments.length >= maxInlineComments) {
            continue;
        }
        seenInlineKeys.add(dedupeKey);

        let formattedBody = `[${severity}] ${cleanBody}`;
        if (
            typeof item.suggestion === "string" &&
            item.suggestion.trim().length > 0 &&
            !containsSecurityDisclosure(item.suggestion)
        ) {
            const cleanSuggestion = item.suggestion
                .replace(/\r\n/g, "\n")
                .replace(/^```[^\n]*\n([\s\S]*?)\n```[ \t]*$/, "$1")
                .trimEnd();
            if (cleanSuggestion.trim().length > 0) {
                const backtickRuns = cleanSuggestion.match(/`+/g) || [];
                const fenceLen = Math.max(3, ...backtickRuns.map((run) => run.length + 1));
                const fence = "`".repeat(fenceLen);
                formattedBody += `\n\n${fence}suggestion\n${cleanSuggestion}\n${fence}`;
            }
        }

        comments.push({
            path: normalizedPath,
            line: lineNumber,
            side: "RIGHT",
            body: formattedBody,
        });
    }

    return {
        summary,
        generalFeedback,
        comments,
    };
}

export function formatReviewBody({ summary, generalFeedback, headSha }) {
    const safeSummary =
        typeof summary === "string" && summary.trim().length > 0
            ? stripEmojis(summary)
            : "Automated code quality review completed.";

    const parts = ["## Code Quality Review", "", safeSummary];

    if (Array.isArray(generalFeedback) && generalFeedback.length > 0) {
        parts.push("", "### General Notes", "");
        for (const item of generalFeedback) {
            const clean = stripEmojis(String(item));
            if (clean) {
                parts.push(`- ${clean}`);
            }
        }
    }

    if (headSha) {
        parts.push("", `${REVIEW_MARKER_PREFIX}${headSha} -->`);
    }

    return parts.join("\n");
}

function setGithubOutput(key, value) {
    const outputFile = process.env.GITHUB_OUTPUT;
    if (outputFile) {
        appendFileSync(outputFile, `${key}=${value}\n`, "utf8");
    }
}

function isIgnoredReviewPath(filePath) {
    return IGNORED_PATH_PATTERNS.some((pattern) => pattern.test(filePath));
}

async function hasExistingReviewForSha(repository, prNumber, headSha, token) {
    const marker = `${REVIEW_MARKER_PREFIX}${headSha} -->`;
    const reviewsUrl = `https://api.github.com/repos/${repository}/pulls/${prNumber}/reviews`;
    const existingReviews = await githubRequest(`${reviewsUrl}?per_page=100`, token);
    return (
        Array.isArray(existingReviews) &&
        existingReviews.some((r) => typeof r?.body === "string" && r.body.includes(marker))
    );
}

async function runPrepare() {
    const baseSha = process.env.BASE_SHA;
    const headSha = process.env.HEAD_SHA;
    const diffLinesPath = process.env.DIFF_LINES_PATH;
    const contextPath = process.env.CONTEXT_PATH || ".gemini/context.json";

    if (!baseSha || !headSha || !diffLinesPath) {
        throw new Error("Missing BASE_SHA, HEAD_SHA, or DIFF_LINES_PATH.");
    }

    mkdirSync(path.dirname(diffLinesPath), { recursive: true });
    mkdirSync(path.dirname(contextPath), { recursive: true });

    const token = process.env.GITHUB_TOKEN;
    const repository = process.env.REPOSITORY;
    const prNumber = process.env.PR_NUMBER;
    if (token && repository && prNumber) {
        if (await hasExistingReviewForSha(repository, prNumber, headSha, token)) {
            writeFileSync(diffLinesPath, "{}\n", "utf8");
            setGithubOutput("has_reviewable_diff", "false");
            console.log(`Review already exists for commit ${headSha}; skipping.`);
            return;
        }
    }

    const nameOutput = execFileSync(
        "git",
        ["-c", "core.quotepath=false", "diff", "--name-only", `${baseSha}...${headSha}`],
        {
            encoding: "utf8",
        },
    );

    const reviewableFiles = nameOutput
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0 && !isIgnoredReviewPath(line));

    if (reviewableFiles.length === 0) {
        writeFileSync(diffLinesPath, "{}\n", "utf8");
        setGithubOutput("has_reviewable_diff", "false");
        console.log("No reviewable source changes found.");
        return;
    }

    const rawDiff = execFileSync(
        "git",
        [
            "-c",
            "core.quotepath=false",
            "diff",
            "--unified=3",
            `${baseSha}...${headSha}`,
            "--",
            ...reviewableFiles,
        ],
        { encoding: "utf8", maxBuffer: 15 * 1024 * 1024 },
    );

    const diffLinesByPath = parseDiffRightLines(rawDiff);
    if (Object.keys(diffLinesByPath).length === 0) {
        writeFileSync(diffLinesPath, "{}\n", "utf8");
        setGithubOutput("has_reviewable_diff", "false");
        console.log("No diff hunks found.");
        return;
    }

    const diffTruncated = rawDiff.length > MAX_DIFF_CHARS;
    const boundedDiff = diffTruncated
        ? `${rawDiff.slice(0, MAX_DIFF_CHARS)}\n... [diff truncated at ${MAX_DIFF_CHARS} chars]`
        : rawDiff;

    const contextPayload = {
        pull_request_number: process.env.PR_NUMBER || "",
        branch: process.env.PR_BRANCH || "",
        title: stripEmojis(process.env.PR_TITLE || ""),
        changed_files: reviewableFiles,
        diff_truncated: diffTruncated,
        diff: boundedDiff,
    };

    writeFileSync(diffLinesPath, `${JSON.stringify(diffLinesByPath, null, 2)}\n`, "utf8");
    writeFileSync(contextPath, `${JSON.stringify(contextPayload, null, 2)}\n`, "utf8");
    setGithubOutput("has_reviewable_diff", "true");
    console.log(`Prepared PR review context for ${reviewableFiles.length} file(s).`);
}

async function githubRequest(url, token, options = {}) {
    const response = await fetch(url, {
        ...options,
        headers: {
            Accept: "application/vnd.github+json",
            Authorization: `Bearer ${token}`,
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "sycomp-oms-gemini-pr-review",
            ...(options.headers || {}),
        },
    });

    if (!response.ok) {
        const text = await response.text();
        throw new Error(`GitHub API ${response.status}: ${text.slice(0, 300)}`);
    }

    return response.json();
}

async function runPublish() {
    const token = process.env.GITHUB_TOKEN;
    const repository = process.env.REPOSITORY;
    const prNumber = process.env.PR_NUMBER;
    const headSha = process.env.HEAD_SHA;
    const diffLinesPath = process.env.DIFF_LINES_PATH;
    const stdoutLogPath = process.env.STDOUT_LOG_PATH || "gemini-artifacts/stdout.log";

    if (!token || !repository || !prNumber || !headSha || !diffLinesPath) {
        throw new Error("Missing required publish environment variables.");
    }

    if (await hasExistingReviewForSha(repository, prNumber, headSha, token)) {
        console.log(`Review already exists for commit ${headSha}; skipping.`);
        return;
    }

    const reviewsUrl = `https://api.github.com/repos/${repository}/pulls/${prNumber}/reviews`;
    const stdoutLog = existsSync(stdoutLogPath) ? readFileSync(stdoutLogPath, "utf8") : "";
    const parsed =
        extractReviewPayload(stdoutLog) ??
        extractReviewPayload(process.env.GEMINI_RESPONSE || "");
    if (!parsed) {
        throw new Error("PR quality review failed at stage=parse.");
    }

    const diffLinesByPath = existsSync(diffLinesPath)
        ? JSON.parse(readFileSync(diffLinesPath, "utf8"))
        : {};

    const sanitized = sanitizeReviewPayload(parsed, diffLinesByPath);
    const body = formatReviewBody({
        summary: sanitized.summary,
        generalFeedback: sanitized.generalFeedback,
        headSha,
    });

    await githubRequest(reviewsUrl, token, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            commit_id: headSha,
            event: "COMMENT",
            body,
            comments: sanitized.comments,
        }),
    });

    console.log(
        `Submitted PR code quality review with ${sanitized.comments.length} inline comment(s).`,
    );
}

async function main() {
    const command = process.argv[2];
    if (command === "prepare") {
        await runPrepare();
        return;
    }
    if (command === "publish") {
        await runPublish();
        return;
    }
    throw new Error("Usage: node gemini-pr-review.mjs <prepare|publish>");
}

const isDirectExecution =
    process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectExecution) {
    main().catch((error) => {
        console.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
    });
}
