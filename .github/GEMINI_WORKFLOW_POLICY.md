# Gemini GitHub Workflows Policy

## 1. Execution & Trust Boundary
- **Independent CodeQL Scanning (`.github/workflows/security-code-scanning.yml`):** Runs strictly on `main` pushes, weekly schedule, or manual dispatch using GitHub-owned SHA-pinned actions (`persist-credentials: false`).
- **3-Stage Tokenless PR Reviewer (`.github/workflows/gemini-review.yml`):** Runs only from trusted default-branch YAML via `workflow_run` (after `Validation` succeeds on an open, non-draft, same-repo PR) or explicit `@gemini-cli /review` comments from `OWNER`, `MEMBER`, or `COLLABORATOR` users.
  1. **Prepare & Preflight:** Verifies PR snapshot freshness and deterministically excludes sensitive paths (`.env*`, keys, certs, `.npmrc`, lockfiles, non-`.github` dotfiles) and redacts secret patterns before any model call.
  2. **Isolated Tokenless Execution:** Installs pinned `@google/gemini-cli` and runs inside an empty sandbox with `tools.core: []`, `mcpServers: {}`, `telemetry.enabled: false`, and zero `GH_TOKEN`, `GITHUB_TOKEN`, or private-repo tokens in the environment.
  3. **Freshness Re-Check & Dual-Channel Publish:** Re-verifies exact `(base_sha, head_sha)` freshness before posting.

## 2. Dual-Channel Output Boundary
- **Public PR Review:** Submits `COMMENT`-only reviews (`event: "COMMENT"`) with non-security code-quality feedback, inline diff comments, and suggestions, after deterministic security-disclosure filtering. Reviews are deduplicated per `(base_sha, head_sha)` snapshot on `workflow_run`.
- **Private Security Findings:** Critical and High security findings are routed exclusively to the maintainers' private issue tracker via Actions secrets and are withheld from public PR comments and Actions logs. If the private destination secrets are unset, security issue creation skips silently without falling back to public channels.

## 3. Activation & Disable Procedure
- The Gemini PR reviewer is **default-off** (`ENABLE_GEMINI_PR_REVIEW` must equal `'true'`) and live activation requires maintainer alignment on the updated dual-channel publication policy plus controlled synthetic qualification.
- Required repository secrets when enabled:
  - `GEMINI_API_KEY` (required to run reviews)
  - `PRIVATE_SECURITY_REPO` and `PRIVATE_SECURITY_REPO_TOKEN` (fine-grained token scoped solely to `Issues: Read and write` on the maintainers' private repository)
- **Immediate Disable:** Set repository variable `ENABLE_GEMINI_PR_REVIEW` to `false` (or delete it), or remove the `GEMINI_API_KEY` repository secret. CodeQL and `Validation` continue running unaffected.
