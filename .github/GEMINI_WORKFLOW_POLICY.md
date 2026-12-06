# Gemini GitHub Workflows Policy

## 1. Execution & Trust Boundary
- **PR Review Only (`.github/workflows/gemini-review.yml`):** Runs strictly from the trusted default branch YAML via `workflow_run` (after `Validation` succeeds on an open, non-draft, same-repository PR) or via explicit `@gemini-cli /review` comments from `OWNER`, `MEMBER`, or `COLLABORATOR` users.
- **No Fork Execution & No Credential Persistence:** External fork PRs are excluded in both workflow triggers and preflight checks. `actions/checkout` runs on the default branch with `persist-credentials: false`, and candidate PR code is never executed.
- **Action & Tool Isolation:** Uses only GitHub-owned actions pinned by 40-character commit SHA and installs `@google/gemini-cli` directly (no third-party actions, no MCP servers). Gemini CLI is restricted via `.gemini/settings.json` to `run_shell_command(gh)` and `run_shell_command(gh-security-issue)`, with telemetry disabled and stdout/stderr redirected to temporary files that are deleted in `if: always()`.

## 2. Dual-Channel Output Boundary
- **Public PR Review:** Submits `COMMENT`-only reviews (`event: "COMMENT"`) with non-security code-quality feedback, inline diff comments, and suggestions. Reviews are deduplicated per `(base_sha, head_sha)` snapshot on `workflow_run`.
- **Private Security Findings:** Critical and High security findings are routed exclusively through `gh-security-issue` to the maintainers' private issue tracker using Actions secrets and are withheld from public PR comments and Actions logs. If the private destination secrets are not configured, security issue creation skips silently without falling back to public channels.

## 3. Activation & Disable Procedure
- The workflow is **default-off** and requires the repository variable `ENABLE_GEMINI_PR_REVIEW=true` plus repository secrets:
  - `GEMINI_API_KEY` (required to run reviews)
  - `PRIVATE_SECURITY_REPO` and `PRIVATE_SECURITY_REPO_TOKEN` (fine-grained token scoped solely to `Issues: Read and write` on the maintainers' private repository)
- **Immediate Disable:** Set repository variable `ENABLE_GEMINI_PR_REVIEW` to `false` (or delete it), or remove the `GEMINI_API_KEY` repository secret. `Validation` continues running unaffected.
