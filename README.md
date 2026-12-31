# SYComP OMS

Organizational Management System for the **Society of Young Computer Professionals (SYComP)** at Holy Name University. Built as a modular monolith targeting $0 free-tier cloud infrastructure (Vercel Hobby `sin1`, Supabase Free PostgreSQL `ap-southeast-1`, Google Drive API v3, and Resend/SMTP).

## Tech Stack

- **Framework:** Next.js App Router (React 19, TypeScript strict)
- **UI & PWA:** Tailwind CSS v4, Shadcn/ui, `lucide-react`, `next-themes`, `sonner`, Serwist PWA
- **Database:** Supabase PostgreSQL via Drizzle ORM (`drizzle-orm`, `drizzle-kit`, `postgres`) — server-only, no client Supabase SDK
- **Auth & Security:** Custom DB sessions (`user_sessions`), `crypto.scrypt` password hashing, `HMAC-SHA256` OTPs, centralized `authorize()` pipeline, append-only `audit_logs`
- **Documents & Email:** Google Drive API v3 direct resumable uploads (with `mock` local adapter) and swappable `EmailProvider` (`console` | `resend` | `smtp`)
- **Testing:** Vitest

## Prerequisites

- **Node.js 24**
- **`pnpm@12.18.0`** (pinned in `package.json`; enable via Corepack or install globally)
- **PostgreSQL / Supabase** database (use a disposable database for integration tests)
- **Google Drive API v3 OAuth2** credentials (optional locally when `DRIVE_PROVIDER=mock`)

## Local Setup

1. Install dependencies:

    ```bash
    pnpm install --frozen-lockfile
    ```

2. Configure local environment variables:

    ```bash
    cp .env.example .env.local
    ```

    Fill in the required keys in `.env.local`. Startup configuration is validated with fail-fast Zod schemas in [`src/config/env.ts`](src/config/env.ts). When configuring live Google Drive credentials, `GOOGLE_DRIVE_ROOT_FOLDER_ID` must be a raw Google Drive folder ID (or `root`), not a full Google Drive URL or query string. For database-backed tests, configure a disposable PostgreSQL instance in `.env.test.local` (never a shared dev or production database). Never commit `.env*` files or real secrets.

3. Apply migrations and seed development data:

    ```bash
    pnpm db:migrate
    pnpm db:seed
    ```

    By default, `pnpm db:seed` runs a baseline-only seed (`ADMIN-0001`, the active academic term, and default document types) and omits sample demo accounts. To also seed sample demo accounts into a disposable local development database, opt in explicitly:

    ```bash
    SEED_INCLUDE_DEMO=true pnpm db:seed
    ```

    `SEED_INCLUDE_DEMO` is ignored when `NODE_ENV=production`. Production seeding also requires `SEED_ADMIN_PASSWORD` (at least 10 characters).

4. Start the development server:

    ```bash
    pnpm dev
    ```

## Core Commands

| Command             | Purpose                                                                   |
| :------------------ | :------------------------------------------------------------------------ |
| `pnpm dev`          | Start the Next.js development server                                      |
| `pnpm typecheck`    | Run `next typegen && tsc --noEmit`                                        |
| `pnpm lint`         | Run ESLint across the repository                                          |
| `pnpm format:check` | Check Prettier formatting                                                 |
| `pnpm test`         | Run the Vitest suite                                                      |
| `pnpm build`        | Build the Next.js app and Serwist service worker (`scripts/build-sw.mjs`) |
| `pnpm db:generate`  | Generate Drizzle migrations (`chore/core-*` only)                         |
| `pnpm db:migrate`   | Apply Drizzle migrations via `DIRECT_DATABASE_URL`                        |
| `pnpm db:seed`      | Seed baseline data via `src/db/seed.ts` (opt in locally with `SEED_INCLUDE_DEMO=true`) |

## GitHub Actions Free-Tier Ops Workflows

Both scheduled ops workflows run strictly on `main` (and support manual `workflow_dispatch`). Scheduled runs warn and skip **only when completely unconfigured** (`APP_URL` unset for keep-alive; all 6 required backup secrets unset for backup), and fail fast (`exit 1`) on partially configured backup secrets or on manual `workflow_dispatch` if required values are missing.

### 1. 5-Day Supabase Keep-Alive (`.github/workflows/supabase-keepalive.yml`)

Pings `GET /api/health` (`Cache-Control: no-store`, executes `SELECT 1`) every 5 days (`0 2 */5 * *`) to prevent Supabase Free from auto-pausing after 7 days of inactivity.

### 2. Weekly Encrypted Database Backup (`.github/workflows/database-backup.yml`)

Runs weekly on Sundays at `03:00 UTC` (`11:00 PHT`). Creates a custom-format `pg_dump` (`public` + `drizzle` schemas), encrypts it with AES-256-CBC (`PBKDF2`, `600000` iterations, `sha256`), verifies full decryption and the `PGDMP` header in memory, and uploads it via [`scripts/upload-drive-backup.mjs`](scripts/upload-drive-backup.mjs) to a dedicated **private** Google Drive folder with zero sharing permissions. Backups older than `BACKUP_RETENTION_DAYS` (default `30`) tagged with `sycompBackup=true` are pruned while protecting the newly uploaded file.

> **Public Repository Note:** Backups are never uploaded to GitHub Actions Artifacts. They are stored strictly encrypted in SYComP's private Google Drive folder.

### Repository Variables & Secrets

| Name                           | Kind     | Workflow(s) | Notes                                                                                                                                                                                                          |
| :----------------------------- | :------- | :---------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `APP_URL`                      | Variable | Keep-Alive  | Production `https://` base URL (no trailing slash needed)                                                                                                                                                      |
| `BACKUP_DATABASE_URL`          | Secret   | Backup      | Use the **Supabase Session Pooler** connection string on **port `5432`**. GitHub-hosted `ubuntu-latest` runners are IPv4-only, while direct `db.<ref>.supabase.co` hosts are IPv6-only without the IPv4 add-on |
| `BACKUP_ENCRYPTION_PASSPHRASE` | Secret   | Backup      | Minimum **32 characters**; store an offline recovery copy in SYComP's vault                                                                                                                                    |
| `GOOGLE_DRIVE_CLIENT_ID`       | Secret   | Backup      | OAuth2 client ID from SYComP's Google Cloud project                                                                                                                                                            |
| `GOOGLE_DRIVE_CLIENT_SECRET`   | Secret   | Backup      | OAuth2 client secret (keep OAuth Consent Screen **"In Production"** so refresh tokens do not expire after 7 days)                                                                                              |
| `GOOGLE_DRIVE_REFRESH_TOKEN`   | Secret   | Backup      | Long-lived OAuth2 refresh token for SYComP's Google account                                                                                                                                                    |
| `BACKUP_DRIVE_FOLDER_ID`       | Secret   | Backup      | Dedicated **private** Google Drive folder ID for encrypted backups (do not share publicly)                                                                                                                     |
| `BACKUP_PG_MAJOR`              | Variable | Backup      | Optional PostgreSQL major version for `pg_dump` container (default: `17`)                                                                                                                                      |
| `BACKUP_RETENTION_DAYS`        | Variable | Backup      | Optional backup retention window in days (default: `30`)                                                                                                                                                       |

> **GitHub 60-Day Schedule Pause:** GitHub automatically disables scheduled workflows in public repositories with no repository activity for 60 days. During long semester breaks, check the Actions tab and re-enable or manually dispatch both workflows if paused.

## Project Documentation

- [`CONTRIBUTING.md`](CONTRIBUTING.md) — Human contributor guide, branching model, and PR checklist
- [`AGENTS.md`](AGENTS.md) — Coding agent rules, track ownership, and engineering invariants
- [`PLAN.md`](PLAN.md) — Milestone roadmap (`M0`–`M5`) and delivery status
- [`DESIGN.md`](DESIGN.md) — Normative UI design system, tokens, and Dual-Shell rules
- [`PRODUCT.md`](PRODUCT.md) — Product scope, roles, operating context, and v1 exclusions
- [`docs/`](docs/) — Full charter, requirements, business rules, data dictionary, security model, UI/UX, and technical architecture (`00`–`06`)
