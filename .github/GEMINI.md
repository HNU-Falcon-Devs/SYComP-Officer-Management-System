# Project Instructions for Gemini AI Reviewer — SYComP OMS

## Repository Purpose

**SYComP Organizational Management System (SYComP OMS)** is a full-stack Next.js 16 (App Router, React 19, TypeScript strict) + Tailwind CSS v4 + Drizzle ORM (`postgres-js`) + Supabase PostgreSQL + Google Drive API v3 modular monolith packaged as a Serwist Progressive Web App (PWA), tested with Vitest and built with `pnpm@12.18.0` on Node 24.

### Project-Specific Invariants to Enforce

- **Authorization & RBAC:** Every API route handler, Server Action, and protected Server Component loader must call `authorize()` (`src/lib/auth/authorize.ts`). Never branch RBAC on `officer_appointments.position_title`.
- **Server-Only Data Access & Auditability:** All DB access runs server-side via Drizzle (`postgres-js`) — never add a client-side Supabase SDK. Never hard-delete historical records (`users`, `academic_terms`, `officer_appointments`, `events`, `meetings`, `attendance_records`).
- **Auth & Secret Hygiene:** Hash passwords with Node.js `crypto.scrypt` and OTPs with `HMAC-SHA256`. Never expose `password_hash`, `token_hash`, OAuth tokens, or env secrets in API DTOs, logs, or `audit_logs`.
- **Attendance Rules:** Checkpoints are configured/toggled strictly by `EXECUTIVE` (or `SUPER_ADMIN` with `break_glass: true` and `reason >= 10 chars`).
- **PWA & Service Worker (`src/app/manifest.ts`, `src/app/sw.ts`):** Packaged as a Serwist Progressive Web App. Keep `/api/*` strictly `NetworkOnly` (never cache authenticated API responses), never queue offline QR attendance confirmations in the Service Worker, and preserve `44px × 44px` mobile touch targets and safe-area insets (`env(safe-area-inset-*)`).
- **UI & Scope Guardrails:** Enforce zero emojis in JSX, navigation labels, badges, headings, empty states, or toasts (`lucide-react` icons only) and WCAG 2.1 AA contrast. Flag out-of-scope v1 features (student attendance dispute queue, peer-to-peer chat, social feeds/comments, LMS, or online payments).

---

## Code Review Rubric

When reviewing a Pull Request after `Validation` completes or when manually triggered, evaluate changed files across these four dimensions:

1. **Correctness & Bugs**
   - Unhandled edge cases, off-by-one errors, async/await race conditions, swallowed errors, or invalid state transitions.
   - Missing boundary or null/undefined checks on external inputs.
2. **Code Quality**
   - Unclear naming, overly complex or deeply nested functions, dead code, or missing validation.
   - Adherence to project style and modular design.
3. **Web Security**
   - Cross-Site Scripting (XSS), unsafe HTML/DOM insertion (`innerHTML`, `dangerouslySetInnerHTML`), or missing output encoding.
   - Open redirects, SSRF, SQL/command/template injection, prototype pollution, or unsafe deserialization.
   - Broken auth/authz checks, hardcoded secrets/tokens, or overly permissive CORS/CSP configurations.
4. **Maintainability**
   - Excessive coupling, duplicated business logic that should share a helper, brittle or missing tests for new behavior, and undocumented non-obvious invariants.

---

## Severity Labels

Prefix every inline review comment with one severity and category tag:

- `[CRITICAL][<Category>]`: Exploitable security vulnerability, data loss, or guaranteed production outage.
- `[HIGH][<Category>]`: Likely bug in common paths, significant security weakness, or major reliability regression.
- `[MEDIUM][<Category>]`: Moderate maintainability issue, edge-case bug, or missing test coverage for important logic.
- `[LOW][<Category>]`: Minor clarity improvement or non-blocking suggestion.

Never approve or request changes via review state (`event: "COMMENT"` only). Do not repeat unresolved comments from earlier review iterations unless critical new context applies.

---

## Public-Repository Disclosure Rule

This repository is public. Reviews are strictly advisory (`event: "COMMENT"` only) and must never create GitHub Issues or push commits. Never publish raw secrets, credentials, tokens, exploit PoCs, or sensitive reproduction steps in PR summaries or inline comments. If you suspect an exploitable vulnerability or sensitive material, flag the category and affected component at a high level and instruct maintainers to coordinate sensitive security evidence privately. Whenever files are skipped, omitted, or truncated by the diff budget, clearly state partial coverage and never claim a complete review.

---

## Activation, Governance & Data Policy

- **Allowed Targets & Triggers:**
  - Automatic advisory review runs only via `workflow_run` after `Validation` (`workflows: ['Validation']`, `types: ['completed']`) for open same-repo PRs targeting `main` (or the default branch) with an exact matching commit SHA.
  - Manual advisory review runs via `workflow_dispatch` or `@gemini-cli /review` `issue_comment` strictly from repository `OWNER`, `MEMBER`, or `COLLABORATOR` (`sender.type == 'User'`) on open same-repo PRs.
  - Fork PRs, closed PRs, ambiguous/stale SHAs, and `push` runs are always blocked. The reviewer is strictly advisory and independent of mandatory `Validation`.
- **Permissions & Credentials:**
  - Workflows use only GitHub-owned `actions/*` (`actions/checkout@v4`, `actions/github-script@v7`) checking out `.github/scripts` and `.github/GEMINI.md` from the trusted default branch (`persist-credentials: false`).
  - `gemini-dispatch.yml` uses read-only permissions (`contents: read`, `pull-requests: read`); `gemini-review.yml` uses `contents: read` and `pull-requests: write` only (no `issues: write`, no `secrets: inherit`).
  - `GEMINI_API_KEY` is passed explicitly via `workflow_call.secrets` (recommended: scope `GEMINI_API_KEY` inside a `main`-only GitHub Actions Environment).
- **Provider & Data Boundary:**
  - Only minimized, deterministically redacted PR metadata, existing review comment summaries, and line-numbered PR diffs (up to 30,000 chars) are sent to the Google Gemini `generateContent` API.
  - Raw CI diagnostic logs are never fetched or posted, and `.env*`, `*.pem`, `*.key`, lockfiles, minified bundles, `.map`, and `dist/` files are skipped prior to model calls.
- **Quota & Activation / Kill-Switch:**
  - Disabled by default: both `gemini-dispatch.yml` and `gemini-review.yml` require repository variable `vars.GEMINI_REVIEW_ENABLED == 'true'` to run.
  - Set `GEMINI_REVIEW_ENABLED` to `'false'` or delete the variable to disable all AI reviews immediately.
  - Automatic reviews enforce per-commit-SHA idempotency (`<!-- gemini-review-sha:<sha> -->`), cap inline comments at 15, and enforce a 10-minute job timeout (configurable model via `vars.GEMINI_MODEL`, defaulting to `gemini-2.5-flash`).
