# Gemini GitHub Workflows Policy

## 1. Execution & Trust Boundary
- **PR Quality Review (`.github/workflows/gemini-pr-review.yml`):** Runs via `workflow_run` only after `Validation` succeeds on an unambiguous same-repo collaborator pull request, checking out the trusted default branch (`main`). Candidate PR files are never checked out or executed, and Gemini runs inside an empty sandbox with all filesystem, shell, and network tools disabled (`tools.core: []`).
- **Main Security Audit (`.github/workflows/security-code-scanning.yml`):** Runs only on `main` (`push`, weekly `schedule`, or `workflow_dispatch`) with read-only tools.

## 2. Provider Data Boundary
- **PR Review Input:** Bounded to an allowlisted, redacted unified diff (`src/`, `drizzle/`, `docs/`, `.github/`, and root config/docs files, max 80,000 chars). Sensitive paths (`.env*`, keys, certs, `.npmrc`, lockfiles, dotfiles) are dropped deterministically before diff sizing, and secret/credential patterns are replaced with `[REDACTED]`.
- **Main Audit Input:** Bounded to `src/`, `drizzle/` SQL migrations, and `next.config.*` on `main`.

## 3. Public vs. Private Output Channels
- **Public PR Comment:** Strictly a fixed deterministic status template (`event: "COMMENT"`, `comments: []`) showing only reviewed commit SHAs, coverage (`Complete` or `Partial` with omitted count), and fixed-enum integer counts. Detailed model output is withheld from all public-capable channels (no PR SARIF upload/annotations, `GITHUB_STEP_SUMMARY`, logs, or workflow artifacts) pending an approved maintainer-private destination.
- **Main Security SARIF:** `security-code-scanning.yml` uploads SARIF only on `main` (`gemini-security-audit`, default-off) and must be qualified with harmless synthetic data to confirm the maintainer-only audience before enabling `ENABLE_GEMINI_SECURITY_AUDIT=true`.

## 4. Activation & Disable Procedure
- Both Gemini jobs are **default-off** and require explicit repository opt-in variables plus the `GEMINI_API_KEY` secret:
  - `ENABLE_GEMINI_PR_REVIEW=true`
  - `ENABLE_GEMINI_SECURITY_AUDIT=true`
- **Immediate Disable:** Set either repository variable to `false` (or delete it), or remove the `GEMINI_API_KEY` repository secret. CodeQL and `Validation` continue running unaffected.
