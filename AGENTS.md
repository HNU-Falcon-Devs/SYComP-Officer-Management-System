# AGENTS.md — SYComP OMS

## Project Overview
SYComP Organizational Management System (SYComP OMS) is a full-stack Next.js (App Router, TypeScript strict) + Drizzle ORM + Supabase PostgreSQL + Google Drive API v3 modular monolith running on $0 free-tier infrastructure.

## Exact Commands (Run Before Finishing Any Task)
- Dev server: `pnpm dev`
- Type check: `pnpm typecheck`
- Lint: `pnpm lint`
- Test suite: `pnpm test`
- Single test: `pnpm vitest run <path>`
- Build: `pnpm build`
- Generate migration (Dev 1 on `chore/core-*` ONLY): `pnpm db:generate`
- Apply migration (requires `DIRECT_DATABASE_URL`): `pnpm db:migrate`

## Document Routing Map (Read Only What Applies to Your Task)
- Scope & Non-Goals: `docs/00-project-charter.md`
- Requirements & Acceptance Criteria (`AC-01`–`AC-09`): `docs/01-requirements-specification.md`
- Workflows & Business Rules (`BR-*`): `docs/02-organizational-workflow-and-policies.md`, `docs/02b-business-rules-and-workflows.md`
- 23-Table Schema & Constraints: `docs/03-domain-model-and-data-dictionary.md`
- 3-Layer RBAC, Break-Glass & `SEC-TEST-01`–`08`: `docs/04-roles-permissions-and-security.md`
- UI Tokens, Dual Shells, PWA & 2-Step QR Scanner: `docs/05-ui-ux-and-information-architecture.md`
- Tech Stack, Drizzle, `scrypt`, Drive Resumable Upload & Email Adapter: `docs/06-technical-architecture.md`
- Milestone Checklist: `PLAN.md`

## Team Ownership & Anti-Conflict Boundaries (2-Developer Repo)
Before editing any file, run `git branch --show-current` to confirm your active track:
- `chore/core-*` or `feat/a-*` -> **Track A / Locked Core (`@itsMarchus`)**
- `feat/b-*` -> **Track B (`@Syris-EkzD`)**
- Never commit directly to `main`.

### Path Ownership
- **Locked Shared Core (`@itsMarchus` ONLY):** `src/db/schema/*`, `drizzle/*`, `src/lib/auth/*`, `src/lib/audit.ts`, `src/lib/security/*`, `src/lib/email/*`, `src/lib/notifications/*`, `src/app/api/notifications/*`, `src/config/*`, `src/app/globals.css`, `package.json`, `pnpm-lock.yaml`, `docs/*`, `AGENTS.md`, `.agents/*`, `.github/*`
- **Track A (`@itsMarchus`):** `src/app/(auth)/`, `src/app/api/auth/`, `src/app/(workspace)/admin/`, `src/app/api/admin/`, `src/app/(workspace)/directory/`, `src/app/(workspace)/scanner/`, `src/app/api/attendance/`, `src/components/scanner/`, `src/app/(workspace)/documents/`, `src/app/api/documents/`, `src/lib/drive/`, `src/app/(workspace)/meetings/`, `src/app/api/meetings/`, `src/components/event-hub/attendance-tab.tsx`, `src/components/event-hub/documents-tab.tsx`
- **Track B (`@Syris-EkzD`):** `src/app/manifest.ts`, `src/app/sw.ts`, `src/app/(portal)/`, `src/app/api/portal/`, `src/components/shells/`, `src/components/ui/`, `src/app/(workspace)/dashboard/`, `src/app/(workspace)/account/`, `src/app/(workspace)/events/`, `src/app/api/events/`, `src/components/event-hub/` (excluding `attendance-tab.tsx` & `documents-tab.tsx`), `src/components/editor/`, `src/app/(workspace)/tasks/`, `src/app/api/tasks/`, `src/app/(workspace)/announcements/`, `src/app/api/announcements/`

### Anti-Conflict Rules
1. **Hard Stop on Locked Core:** On a `feat/b-*` branch, NEVER edit Locked Core files or run `pnpm db:generate`. If a Track B task requires a new package, route constant, or schema tweak, stop and output a brief **Core Change Request** for `@itsMarchus` to merge via `chore/core-*` first.
2. **Event Hub Seam:** `@Syris-EkzD` mounts `<EventAttendanceTab />` and `<EventDocumentsTab />` inside `/events/[slug]` passing only `{ eventId, eventStatus, userRole }`. `@itsMarchus` owns those two files.
3. **Zero Drive-By Edits:** Never reformat, rename, or fix warnings outside the current task's files.
4. **End-of-Task Audit:** Run `git status --short` before finishing and confirm every modified path belongs to your track.

## Non-Negotiable Engineering Invariants
1. **Server-Side Security:** Every API route handler, Server Action, and protected Server Component loader must call `authorize()` (`src/lib/auth/authorize.ts`). Never branch RBAC on `officer_appointments.position_title`.
2. **No Hard Deletes & No Client Supabase SDK:** Never hard-delete historical records (`users`, `academic_terms`, `officer_appointments`, `events`, `meetings`, `attendance_records`). Ephemeral `push_subscriptions` device credentials may be hard-deleted on opt-out, account hold/downgrade cleanup, device-cap eviction, or push expiry. All DB access runs server-side via Drizzle (`postgres-js`).
3. **Auth & Secrets:** Hash passwords with Node.js `crypto.scrypt` and OTPs with `HMAC-SHA256`. Keep `src/lib/email/*` strictly scoped to Auth OTPs only (`/api/auth/email/request-otp` and `/api/auth/password/reset-request`). Never expose `password_hash`, `token_hash`, `p256dh_key`, `auth_secret`, `VAPID_*` keys, or env secrets in API DTOs, logs, or `audit_logs`.
4. **Attendance Rules:** Checkpoints are configured/toggled strictly by `EXECUTIVE` (or `SUPER_ADMIN` with `break_glass: true` + `reason >= 10 chars`). Never queue offline QR confirmations in the Service Worker.
5. **UI & `impeccable` Skill Precedence:** Activate `.agents/skills/impeccable/SKILL.md` ONLY when creating or editing UI under `src/app/` or `src/components/`. `impeccable` governs visual craft and spacing, while `docs/05` strictly overrides on SYComP violet/charcoal Light & Dark tokens, Shadcn/ui primitives, Dual-Shell layout, 2-step QR Verification Card, and **zero emojis** (`lucide-react` icons only).
6. **Out-of-Scope Guard:** Do NOT build an in-app student attendance dispute queue, peer-to-peer chat, social feeds, LMS features, or online payments.
7. **Public/Private Coordination Boundary:** This application repository is public. Keep restricted security findings, reproduction harnesses, and sensitive cross-track contract negotiations out of public issues, PRs, commits, and CI outputs; handle them exclusively in the maintainers' private coordination repository when explicitly prompted by a maintainer, and never copy private findings, reproduction details, or private links into public discussions or files. Only maintainer-approved, public-safe conclusions belong in this repository.

## Mandatory Working Loop
1. Check `git branch --show-current` and confirm track ownership (`chore/core-*` / `feat/a-*` = `@itsMarchus`; `feat/b-*` = `@Syris-EkzD`).
2. Output a concise file-level plan before editing non-trivial features.
3. Follow `.agents/skills/ponytail/SKILL.md` (`full` mode) to write the smallest correct change while keeping all validation, security, error handling, and accessibility intact.
4. Write tests covering authorization failures (`403`/`400`/`409`) and happy paths.
5. Run `pnpm typecheck && pnpm lint`, relevant `pnpm vitest run` checks (plus `pnpm build` and any other applicable `CONTRIBUTING.md` checks before PRs), and `git status --short` until green and strictly inside your track.
6. **Verified Auto-Commit (Feature Branches Only):** Once steps 1–5 pass on a non-`main` branch with zero `.env`/secret files and zero out-of-track edits, stage files strictly by explicit path (`git add <file1> <file2>` — NEVER `git add -A` or `git add .`) and create a Conventional Commit following the conventions below. Never commit broken builds, never commit to `main`, and never force-push.

## Git Commit & Pull Request Conventions
- **Commits & PR Titles:** Use Conventional Commits `<type>[optional scope][!]: <description>` with optional body and footers (including `BREAKING CHANGE:` or accepted equivalent). Common types include `feat`, `fix`, `refactor`, `docs`, `test`, `chore`, `perf`, `style`, `build`, `ci`, and `revert` (other valid Conventional Commit types are permitted). Keep descriptions lowercase, imperative, specific (avoid generic `updates`/`fixes`/`improvements`), <=72 chars, and one logical change per commit.
- **PR Description Sections:** Use these headings:
  - `#### Summary` (purpose/outcome; summarize architectural or DB changes when applicable)
  - `#### Changes` (key implementation changes)
  - `#### Validation & Testing` (exact commands run and actual results, consistent with `CONTRIBUTING.md`'s full verification checklist including `pnpm build` and other applicable checks; never claim unrun checks passed)
  - `#### Security Considerations` (public-safe auth/security impact, or `No security-sensitive changes.`)
  - `#### Documentation` (updated docs, or `None`)
  - `#### Related Issues` (`Closes #<n>` only when resolved, relevant milestone/issue if applicable, or `N/A`)
- **PR Guardrails:** Never create a PR targeting `main` without explicit maintainer authorization; a bounded existing maintainer authorization remains sufficient within its stated scope. Verify source/target branches, passing validation checks, and assigned track before opening a PR, and enforce Invariants #3 and #7 (no secrets, restricted security findings, reproduction details, or private coordination info in commits, titles, or PRs). No convention in this section confers its own authority or waives existing review, validation, or confidentiality requirements; shared workflow conventions require explicit agreement by the responsible maintainers (technical review alone does not adopt policy).