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

When reviewing a Pull Request after CI completes, evaluate every changed file across these four dimensions:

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

Never approve a PR (`event: "COMMENT"` only). Do not repeat unresolved comments from earlier review iterations unless critical new context applies.

---

## Issue-Creation Guidelines

- **Comment inline on the PR** for PR-local fixes, logic bugs, and small quality improvements.
- **Create a new GitHub Issue** only when you discover:
  - A `[CRITICAL]` or `[HIGH]` security vulnerability that requires tracked remediation or affects shared code, **or**
  - Systemic maintainability or architectural technical debt that is out of scope for the current PR.
- **Always deduplicate first:** Check the open repository issues list provided in the review context before proposing or creating a new issue.
- **Cap:** Create at most **3** new issues per PR review, and reference every created issue number in the PR review summary.
