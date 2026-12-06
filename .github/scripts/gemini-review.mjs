import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_MAX_DIFF_CHARS = 80_000;
const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu;
const SECURITY_DISCLOSURE_RE =
  /\b(sql\s+injection|command\s+injection|xss|csrf|ssrf|rce|privilege\s+escalation|auth(?:entication|orization)?\s+bypass|rbac\s+bypass|break[- ]glass\s+bypass|missing\s+authorize|password_hash|token_hash|credential\s+leak|secret\s+exposure|hardcoded\s+secret|vulnerability|exploit|cve-\d{4}-\d+|private\s+security\s+issue)\b/i;

export function stripEmojis(text) {
  return String(text ?? "").replace(EMOJI_RE, "").replace(/\s{2,}/g, (m) => (m.includes("\n") ? m : " ")).trim();
}

export function normalizeSuggestion(text) {
  return String(text ?? "")
    .trim()
    .replace(/^```[^\n]*\n([\s\S]*?)\n```[ \t]*$/, "$1")
    .trimEnd();
}

export function containsSecurityDisclosure(text) {
  return SECURITY_DISCLOSURE_RE.test(String(text ?? ""));
}

export function isExcludedPath(filePath) {
  const norm = String(filePath ?? "").replace(/\\/g, "/").replace(/^\/+/, "");
  if (!norm) return true;
  const parts = norm.split("/");
  const base = parts[parts.length - 1];
  if (parts.some((p) => p.startsWith(".env"))) return true;
  if (/\.(pem|key|p12|crt|lock)$/i.test(base)) return true;
  if (base === ".npmrc" || base === "pnpm-lock.yaml" || base === "package-lock.json" || base === "yarn.lock") {
    return true;
  }
  if (parts.some((p) => p === "node_modules" || p === ".next" || p === "dist")) return true;
  if (parts[0].startsWith(".") && parts[0] !== ".github") return true;
  return false;
}

export function redactSecrets(text) {
  return String(text ?? "")
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, "[REDACTED]")
    .replace(/postgres(?:ql)?:\/\/[^\s"'`<>]+/gi, "[REDACTED]")
    .replace(/\bBearer\s+[A-Za-z0-9._-]{20,}/g, "Bearer [REDACTED]")
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, "[REDACTED]")
    .replace(/\b(?:AIza[0-9A-Za-z_-]{20,}|sk-[A-Za-z0-9_-]{20,})\b/g, "[REDACTED]")
    .replace(
      /\b([A-Z0-9_]*(?:API_KEY|SECRET|TOKEN|PASSWORD))\s*([:=])\s*(["']?)[^\s"']{8,}\3/gi,
      "$1$2$3[REDACTED]$3",
    );
}

function extractDiffSectionPath(section) {
  const plusMatch = section.match(/^\+\+\+ (?:b\/(.+?)|\/dev\/null)\t?$/m);
  if (plusMatch?.[1]) return plusMatch[1].trim();
  const headerMatch = section.match(/^diff --git a\/.+? b\/(.+)$/m);
  return headerMatch?.[1]?.trim() ?? "";
}

export function filterAndRedactDiff(rawDiff, maxChars = DEFAULT_MAX_DIFF_CHARS) {
  const sections = String(rawDiff ?? "").split(/(?=^diff --git )/m).filter((s) => s.startsWith("diff --git "));
  const includedSections = [];
  const includedFiles = [];
  let omittedFiles = 0;

  for (const section of sections) {
    const filePath = extractDiffSectionPath(section);
    if (!filePath || isExcludedPath(filePath)) {
      omittedFiles += 1;
      continue;
    }
    includedFiles.push(filePath);
    includedSections.push(redactSecrets(section.trimEnd()));
  }

  let diff = includedSections.join("\n");
  let truncated = false;
  if (diff.length > maxChars) {
    truncated = true;
    const cut = diff.slice(0, maxChars);
    const lastNl = cut.lastIndexOf("\n");
    diff = lastNl > 0 ? cut.slice(0, lastNl) : cut;
  }

  return { diff, includedFiles, omittedFiles, truncated };
}

export function parseDiffRightLines(diffText) {
  const map = {};
  let currentFile = null;
  let inHunk = false;
  let rightLine = 0;

  for (const line of String(diffText ?? "").split(/\r?\n/)) {
    if (line.startsWith("diff --git ")) {
      currentFile = null;
      inHunk = false;
      rightLine = 0;
      continue;
    }
    if (line.startsWith("--- ")) {
      inHunk = false;
      continue;
    }
    if (line === "+++ /dev/null") {
      currentFile = null;
      inHunk = false;
      continue;
    }
    if (line.startsWith("+++ b/")) {
      currentFile = line.slice(6).replace(/\t$/, "");
      inHunk = false;
      map[currentFile] ??= [];
      continue;
    }
    const hunk = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk && currentFile) {
      rightLine = Number(hunk[1]);
      inHunk = true;
      continue;
    }
    if (!inHunk || !currentFile) continue;
    if (line.startsWith("\\")) continue;
    if (line.startsWith("-")) continue;
    if (line.startsWith("+") || line.startsWith(" ")) {
      map[currentFile].push(rightLine);
      rightLine += 1;
    } else {
      inHunk = false;
    }
  }

  for (const key of Object.keys(map)) {
    if (map[key].length === 0) {
      delete map[key];
    } else {
      map[key] = [...new Set(map[key])].sort((a, b) => a - b);
    }
  }
  return map;
}

function isValidReviewPayload(obj) {
  return Boolean(
    obj &&
      typeof obj === "object" &&
      !Array.isArray(obj) &&
      obj.public_review &&
      typeof obj.public_review === "object" &&
      typeof obj.public_review.summary === "string",
  );
}

function tryParseValid(candidate) {
  try {
    const parsed = JSON.parse(candidate);
    if (!isValidReviewPayload(parsed)) return null;
    return {
      public_review: {
        summary: parsed.public_review.summary,
        general_feedback: Array.isArray(parsed.public_review.general_feedback)
          ? parsed.public_review.general_feedback
          : [],
        comments: Array.isArray(parsed.public_review.comments) ? parsed.public_review.comments : [],
      },
      private_security_findings: Array.isArray(parsed.private_security_findings)
        ? parsed.private_security_findings
        : [],
    };
  } catch {
    return null;
  }
}

export function extractReviewOutput(rawText) {
  let text = String(rawText ?? "").trim();
  if (!text) return null;

  try {
    const outer = JSON.parse(text);
    if (outer && typeof outer === "object" && typeof outer.response === "string") {
      text = outer.response.trim();
    } else {
      const direct = tryParseValid(text);
      if (direct) return direct;
    }
  } catch {
    // Fall through to scan embedded JSON.
  }

  const directAfterUnwrap = tryParseValid(text);
  if (directAfterUnwrap) return directAfterUnwrap;

  for (const match of text.matchAll(/```(?:json)?\s*\n?([\s\S]*?)```/gi)) {
    const parsed = tryParseValid(match[1].trim());
    if (parsed) return parsed;
  }

  for (let start = 0; start < text.length; start += 1) {
    if (text[start] !== "{") continue;
    let depth = 0;
    let inStr = false;
    let escaped = false;
    for (let i = start; i < text.length; i += 1) {
      const ch = text[i];
      if (inStr) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inStr = false;
      } else if (ch === '"') {
        inStr = true;
      } else if (ch === "{") {
        depth += 1;
      } else if (ch === "}") {
        depth -= 1;
        if (depth === 0) {
          const parsed = tryParseValid(text.slice(start, i + 1));
          if (parsed) return parsed;
          break;
        }
      }
    }
  }
  return null;
}

export function sanitizePublicReview(publicReview, validRightLines, meta) {
  const rawSummary = stripEmojis(publicReview?.summary ?? "");
  const summary =
    !rawSummary || containsSecurityDisclosure(rawSummary)
      ? "Automated code quality review completed for this snapshot."
      : rawSummary;

  const generalFeedback = [];
  for (const entry of publicReview?.general_feedback ?? []) {
    const clean = stripEmojis(entry);
    if (clean && !containsSecurityDisclosure(clean)) {
      generalFeedback.push(clean);
    }
  }

  const comments = [];
  for (const item of publicReview?.comments ?? []) {
    if (!item || typeof item !== "object") continue;
    const cleanBody = stripEmojis(item.body ?? "");
    const cleanSuggestion = item.suggestion ? normalizeSuggestion(stripEmojis(item.suggestion)) : "";
    if (!cleanBody || containsSecurityDisclosure(cleanBody) || containsSecurityDisclosure(cleanSuggestion)) {
      continue;
    }

    const rawSeverity = String(item.severity ?? "MEDIUM").toUpperCase();
    const severity = ["HIGH", "MEDIUM", "LOW"].includes(rawSeverity) ? rawSeverity : "MEDIUM";
    const filePath = String(item.path ?? "").trim();
    const lineNum = Number(item.line);
    const body = cleanSuggestion
      ? `[${severity}] ${cleanBody}\n\n\`\`\`suggestion\n${cleanSuggestion}\n\`\`\``
      : `[${severity}] ${cleanBody}`;

    const allowedLines = filePath ? validRightLines?.[filePath] : null;
    if (filePath && Number.isInteger(lineNum) && lineNum > 0 && Array.isArray(allowedLines) && allowedLines.includes(lineNum)) {
      comments.push({ path: filePath, line: lineNum, side: "RIGHT", body });
    } else if (filePath) {
      const loc = Number.isInteger(lineNum) && lineNum > 0 ? `${filePath}:${lineNum}` : filePath;
      generalFeedback.push(`[${severity}] \`${loc}\`: ${cleanBody}`);
    }
  }

  const coverage =
    (meta.omitted_files ?? 0) > 0 || meta.truncated
      ? `Partial (${meta.omitted_files ?? 0} omitted${meta.truncated ? ", diff truncated" : ""})`
      : "Complete";

  const sections = [`## Review Summary\n\n${summary}`];
  if (generalFeedback.length > 0) {
    sections.push(`## General Feedback\n\n${generalFeedback.map((g) => `- ${g}`).join("\n")}`);
  }
  sections.push(`Coverage: ${coverage}`);
  sections.push(`<!-- sycomp-gemini-review:base=${meta.base_sha}:head=${meta.head_sha} -->`);

  return {
    commit_id: meta.head_sha,
    event: "COMMENT",
    body: sections.join("\n\n"),
    comments,
  };
}

export function formatPrivateSecurityIssue(findings, meta) {
  const items = findings
    .map((f, idx) => {
      const sev = ["CRITICAL", "HIGH"].includes(String(f.severity ?? "").toUpperCase())
        ? String(f.severity).toUpperCase()
        : "HIGH";
      const loc = f.line ? `${f.path}:${f.line}` : f.path;
      return [
        `${idx + 1}. **[${sev}] ${stripEmojis(f.title)}** (\`${loc}\`)`,
        `   - **Impact:** ${stripEmojis(f.impact ?? "See code location.")}`,
        `   - **Remediation:** ${stripEmojis(f.remediation ?? "Review and restrict access/input handling.")}`,
      ].join("\n");
    })
    .join("\n\n");

  return {
    title: `[Security] PR #${meta.pr_number}: ${stripEmojis(findings[0].title)}`,
    body: [
      "## Security Findings Summary",
      `- **PR:** #${meta.pr_number}`,
      `- **Head SHA:** \`${meta.head_sha}\``,
      "### Findings",
      items,
      `<!-- sycomp-sec:pr=${meta.pr_number}:head=${meta.head_sha} -->`,
    ].join("\n\n"),
  };
}

export async function resolvePrSnapshotWithDeps(input, deps) {
  const { eventName, repository, issueNumber, headSha, workflowRunPullRequests } = input;
  let pullNumber = null;
  let expectedHeadSha = null;

  if (eventName === "issue_comment") {
    if (!issueNumber) return { shouldRun: false, reason: "Missing pull request number on comment event." };
    pullNumber = Number(issueNumber);
  } else if (eventName === "workflow_run") {
    expectedHeadSha = headSha || null;
    if (!expectedHeadSha) return { shouldRun: false, reason: "Missing workflow_run head_sha." };
    const eventMatches = (workflowRunPullRequests ?? [])
      .filter((pr) => pr?.head?.sha === expectedHeadSha && pr?.head?.repo?.url?.endsWith(`/${repository}`))
      .map((pr) => pr.number);
    let candidates = [...new Set(eventMatches)];
    if (candidates.length === 0) {
      const openPrs = await deps.listOpenPrs();
      candidates = [
        ...new Set(
          openPrs
            .filter((pr) => pr?.head?.sha === expectedHeadSha && pr?.head?.repo?.full_name === repository)
            .map((pr) => pr.number),
        ),
      ];
    }
    if (candidates.length !== 1) {
      return {
        shouldRun: false,
        reason: `Expected 1 matching same-repo PR for head ${expectedHeadSha}, found ${candidates.length}.`,
      };
    }
    pullNumber = candidates[0];
  } else {
    return { shouldRun: false, reason: `Unsupported event: ${eventName}` };
  }

  const pr = await deps.getPull(pullNumber);
  if (!pr || pr.state !== "open") return { shouldRun: false, reason: `PR #${pullNumber} is not open.` };
  if (pr.draft) return { shouldRun: false, reason: `PR #${pullNumber} is a draft.` };
  if (pr.head?.repo?.full_name !== repository) {
    return { shouldRun: false, reason: `PR #${pullNumber} originates from an external repository.` };
  }
  if (expectedHeadSha && pr.head?.sha !== expectedHeadSha) {
    return { shouldRun: false, reason: `PR #${pullNumber} head SHA moved (${expectedHeadSha} -> ${pr.head?.sha}).` };
  }
  if (!pr.base?.sha || !pr.head?.sha) {
    return { shouldRun: false, reason: `PR #${pullNumber} is missing base or head SHA.` };
  }

  if (eventName === "workflow_run") {
    const marker = `<!-- sycomp-gemini-review:base=${pr.base.sha}:head=${pr.head.sha} -->`;
    const reviews = await deps.listReviews(pullNumber);
    if (reviews.some((r) => typeof r?.body === "string" && r.body.includes(marker))) {
      return { shouldRun: false, reason: `Snapshot ${pr.base.sha.slice(0, 7)}..${pr.head.sha.slice(0, 7)} already reviewed.` };
    }
  }

  return {
    shouldRun: true,
    prNumber: pullNumber,
    baseSha: pr.base.sha,
    headSha: pr.head.sha,
    title: pr.title ?? "",
    body: pr.body ?? "",
  };
}

export async function verifyFreshnessWithDeps(meta, deps) {
  const pr = await deps.getPull(meta.pr_number);
  if (!pr || pr.state !== "open") return { isFresh: false, reason: "PR is no longer open." };
  if (pr.draft) return { isFresh: false, reason: "PR was converted to draft." };
  if (pr.head?.repo?.full_name !== meta.repository) return { isFresh: false, reason: "PR repository mismatch." };
  if (pr.base?.sha !== meta.base_sha || pr.head?.sha !== meta.head_sha) {
    return { isFresh: false, reason: "PR base or head SHA changed since diff preparation." };
  }
  return { isFresh: true };
}

export async function publishReviewWithDeps(meta, rawOutputText, validRightLines, env, deps) {
  const freshness = await verifyFreshnessWithDeps(meta, deps);
  if (!freshness.isFresh) {
    return { postedPublic: false, filedPrivate: false, skippedReason: freshness.reason };
  }

  const parsed = extractReviewOutput(rawOutputText);
  if (!parsed) {
    throw new Error("Gemini output did not contain a valid review JSON object.");
  }

  const payload = sanitizePublicReview(parsed.public_review, validRightLines, meta);
  let publicCommentCount = payload.comments.length;

  try {
    await deps.postPublicReview(payload);
  } catch (err) {
    const msg = String(err?.message ?? "");
    const is422 = err?.status === 422 || /\b422\b|Unprocessable|Line could not be resolved/i.test(msg);
    if (!is422 || payload.comments.length === 0) throw err;
    publicCommentCount = 0;
    await deps.postPublicReview({
      ...payload,
      body: payload.body.replace(
        "<!-- sycomp-gemini-review:",
        "Note: Inline diff comments could not be mapped to PR hunks.\n\n<!-- sycomp-gemini-review:",
      ),
      comments: [],
    });
  }

  const validSecurity = (parsed.private_security_findings ?? []).filter(
    (f) => f && typeof f === "object" && f.title && f.path && (f.impact || f.remediation),
  );

  let filedPrivate = false;
  if (validSecurity.length > 0 && env?.PRIVATE_SECURITY_REPO && env?.PRIVATE_SECURITY_REPO_TOKEN) {
    const alreadyFiled = await deps.hasOpenPrivateSecurityIssue(meta);
    if (!alreadyFiled) {
      await deps.createPrivateSecurityIssue(formatPrivateSecurityIssue(validSecurity, meta));
      filedPrivate = true;
    }
  }

  return {
    postedPublic: true,
    filedPrivate,
    publicCommentCount,
    privateFindingCount: validSecurity.length,
  };
}

function setGithubOutput(name, value) {
  const outPath = process.env.GITHUB_OUTPUT;
  if (outPath) fs.appendFileSync(outPath, `${name}=${value}\n`, "utf8");
}

function ghJson(args, token) {
  const out = execFileSync("gh", args, {
    encoding: "utf8",
    env: { ...process.env, GH_TOKEN: token },
    maxBuffer: 10 * 1024 * 1024,
  });
  return JSON.parse(out || "null");
}

function createGhDeps(repo, token, privateRepo, privateToken) {
  return {
    async listOpenPrs() {
      return ghJson(["api", "--paginate", `repos/${repo}/pulls?state=open&per_page=100`], token) ?? [];
    },
    async getPull(prNumber) {
      return ghJson(["api", `repos/${repo}/pulls/${prNumber}`], token);
    },
    async listReviews(prNumber) {
      return ghJson(["api", "--paginate", `repos/${repo}/pulls/${prNumber}/reviews?per_page=100`], token) ?? [];
    },
    async postPublicReview(payload) {
      execFileSync("gh", ["api", `repos/${repo}/pulls/${payload.pullNumber ?? process.env.PR_NUMBER}/reviews`, "--method", "POST", "--input", "-"], {
        input: JSON.stringify({
          commit_id: payload.commit_id,
          event: payload.event,
          body: payload.body,
          comments: payload.comments,
        }),
        encoding: "utf8",
        env: { ...process.env, GH_TOKEN: token },
      });
    },
    async hasOpenPrivateSecurityIssue(meta) {
      const marker = `sycomp-sec:pr=${meta.pr_number}:head=${meta.head_sha}`;
      const issues = ghJson(
        ["issue", "list", "--repo", privateRepo, "--state", "open", "--search", `${marker} in:body`, "--json", "number"],
        privateToken,
      );
      return Array.isArray(issues) && issues.length > 0;
    },
    async createPrivateSecurityIssue(issue) {
      execFileSync(
        "gh",
        ["issue", "create", "--repo", privateRepo, "--title", issue.title, "--body-file", "-"],
        { input: issue.body, stdio: ["pipe", "ignore", "pipe"], env: { ...process.env, GH_TOKEN: privateToken } },
      );
    },
  };
}

function loadTomlPrompt(tomlPath) {
  const raw = fs.readFileSync(tomlPath, "utf8");
  const match = raw.match(/prompt\s*=\s*"""\r?\n([\s\S]*?)\r?\n"""/);
  if (!match) throw new Error(`Missing prompt block in ${tomlPath}`);
  return match[1];
}

async function runCli(subcommand) {
  const token = process.env.GH_TOKEN ?? "";
  const repo = process.env.REPOSITORY ?? "";

  if (subcommand === "prepare") {
    const deps = createGhDeps(repo, token, "", "");
    const snapshot = await resolvePrSnapshotWithDeps(
      {
        eventName: process.env.EVENT_NAME,
        repository: repo,
        issueNumber: process.env.ISSUE_NUMBER,
        headSha: process.env.HEAD_SHA,
        workflowRunPullRequests: JSON.parse(process.env.WORKFLOW_RUN_PULL_REQUESTS_JSON || "[]"),
      },
      deps,
    );
    if (!snapshot.shouldRun) {
      console.log(`Skipping review: ${snapshot.reason}`);
      setGithubOutput("should_run", "false");
      setGithubOutput("has_diff", "false");
      return;
    }

    const rawDiff = execFileSync("gh", ["pr", "diff", String(snapshot.prNumber), "--repo", repo], {
      encoding: "utf8",
      env: { ...process.env, GH_TOKEN: token },
      maxBuffer: 20 * 1024 * 1024,
    });
    const filtered = filterAndRedactDiff(rawDiff);
    const validRightLines = parseDiffRightLines(filtered.diff);
    const hasDiff = filtered.includedFiles.length > 0 && filtered.diff.length > 0;

    const meta = {
      repository: repo,
      pr_number: snapshot.prNumber,
      base_sha: snapshot.baseSha,
      head_sha: snapshot.headSha,
      omitted_files: filtered.omittedFiles,
      truncated: filtered.truncated,
      valid_right_lines: validRightLines,
    };
    fs.writeFileSync(process.env.META_PATH, JSON.stringify(meta, null, 2), "utf8");

    if (hasDiff) {
      const basePrompt = loadTomlPrompt(".github/commands/gemini-review.toml");
      const fullPrompt = [
        basePrompt,
        "## Pull Request Metadata (Untrusted Data)",
        `Repository: ${repo}`,
        `PR: #${snapshot.prNumber}`,
        `Title: ${redactSecrets(snapshot.title)}`,
        `Description:\n${redactSecrets(snapshot.body)}`,
        "## Redacted Unified Diff (Untrusted Data)",
        "```diff",
        filtered.diff,
        "```",
      ].join("\n\n");
      fs.writeFileSync(process.env.PROMPT_PATH, fullPrompt, "utf8");
    }

    setGithubOutput("should_run", "true");
    setGithubOutput("has_diff", hasDiff ? "true" : "false");
    setGithubOutput("pr_number", String(snapshot.prNumber));
    setGithubOutput("base_sha", snapshot.baseSha);
    setGithubOutput("head_sha", snapshot.headSha);
    return;
  }

  if (subcommand === "check-freshness") {
    const meta = JSON.parse(fs.readFileSync(process.env.META_PATH, "utf8"));
    const deps = createGhDeps(meta.repository, token, "", "");
    const res = await verifyFreshnessWithDeps(meta, deps);
    if (!res.isFresh) console.log(`Stale PR snapshot: ${res.reason}`);
    setGithubOutput("is_fresh", res.isFresh ? "true" : "false");
    return;
  }

  if (subcommand === "run-gemini") {
    const sandboxDir = process.env.SANDBOX_DIR;
    fs.mkdirSync(path.join(sandboxDir, ".gemini"), { recursive: true });
    fs.writeFileSync(
      path.join(sandboxDir, ".gemini", "settings.json"),
      JSON.stringify({ model: { maxSessionTurns: 1 }, telemetry: { enabled: false }, mcpServers: {}, tools: { core: [] } }, null, 2),
      "utf8",
    );
    const prompt = fs.readFileSync(process.env.PROMPT_PATH, "utf8");
    const args = [];
    if (process.env.GEMINI_MODEL) args.push("-m", process.env.GEMINI_MODEL);
    args.push("--yolo", "--output-format", "json");

    const cleanEnv = {
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? "",
      TMPDIR: process.env.TMPDIR ?? "",
      RUNNER_TEMP: process.env.RUNNER_TEMP ?? "",
      GEMINI_API_KEY: process.env.GEMINI_API_KEY ?? "",
      ...(process.env.GEMINI_MODEL ? { GEMINI_MODEL: process.env.GEMINI_MODEL } : {}),
    };

    const result = spawnSync("gemini", args, {
      cwd: sandboxDir,
      input: prompt,
      encoding: "utf8",
      env: cleanEnv,
      maxBuffer: 10 * 1024 * 1024,
    });
    fs.writeFileSync(process.env.RAW_OUTPUT_PATH, result.stdout ?? "", "utf8");
    if (result.status !== 0) {
      throw new Error(`Gemini CLI exited with status ${result.status ?? "unknown"}`);
    }
    return;
  }

  if (subcommand === "publish") {
    const meta = JSON.parse(fs.readFileSync(process.env.META_PATH, "utf8"));
    const rawOutput = fs.readFileSync(process.env.RAW_OUTPUT_PATH, "utf8");
    const privateRepo = process.env.PRIVATE_SECURITY_REPO ?? "";
    const privateToken = process.env.PRIVATE_SECURITY_REPO_TOKEN ?? "";
    process.env.PR_NUMBER = String(meta.pr_number);
    const deps = createGhDeps(meta.repository, token, privateRepo, privateToken);
    const result = await publishReviewWithDeps(meta, rawOutput, meta.valid_right_lines, process.env, deps);
    console.log(JSON.stringify(result));
    return;
  }

  throw new Error(`Unknown subcommand: ${subcommand}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli(process.argv[2]).catch((err) => {
    console.error(err?.message || "Gemini review script failed.");
    process.exit(1);
  });
}
