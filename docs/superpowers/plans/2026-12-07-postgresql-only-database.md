# PostgreSQL-Only Database Implementation Plan

> **For agentic workers:** Implement task by task in this session. Keep each change covered by a focused test before changing runtime code.

**Goal:** Make PostgreSQL the only supported NoteBuddy application database for both Backend business data and Gateway authentication data, with no silent SQLite fallback.

**Architecture:** Backend business tables and Gateway auth tables remain on separate PostgreSQL DSNs and migration histories. Startup fails closed when either DSN is absent, malformed, unreachable, or behind its migration head. Runtime backup/checkpoint/restore must operate on PostgreSQL; `NOTEBOOK_DATA_DIR` remains for uploaded files and generated artifacts only. Frozen SQLite migration history may remain as historical source, but it is no longer an application database path.

**Tech Stack:** Python 3.12, SQLAlchemy 2, psycopg 3, Alembic PostgreSQL migration line, Node.js, Better Auth, `pg`.

**Spec:** User direction in this chat: retire SQLite, use PostgreSQL for all application databases, configure the local environment, and no existing database rows need to be retained.

## Global Constraints

- Require `DATABASE_URL` and `GATEWAY_AUTH_DATABASE_URL` to use PostgreSQL URLs.
- Preserve distinct business and auth migration owners; never point auth migrations at the business database.
- Never log or display DSNs, passwords, email credentials, or database contents.
- Do not auto-import or reuse old SQLite files; no data needs migration.
- Keep filesystem uploads and generated files under `NOTEBOOK_DATA_DIR`.
- Do not commit or push.

## Review Focus

- Missing or SQLite DSNs fail at config/startup before creating files or running migrations.
- Business and auth migration commands target only their own DSN.
- PostgreSQL partial unique indexes and Boolean predicates match ORM metadata.
- Claim authorization, outbox leases, rate limits, deletion cleanup, and task scheduling keep their transaction/locking behavior under PostgreSQL concurrency.
- Backup/restore validates PostgreSQL dump integrity and file manifests without materializing SQLite databases.

---

### Task 1: Require PostgreSQL in local and shared configuration

**Files:**
- Modify: `.env`, `.env.example`, `apps/backend/app/core/config.py`, `apps/gateway/src/config.ts`
- Modify: `apps/backend/tests/test_database_url.py`, `apps/gateway/tests/config.test.mjs`
- Modify: `scripts/dev.ps1`, `scripts/test.ps1`

- [ ] Add failing tests for absent, SQLite, malformed, and PostgreSQL DSNs in both services.
- [ ] Verify tests fail because SQLite fallback is accepted today.
- [ ] Make both DSNs mandatory PostgreSQL values; keep business and auth URLs distinct.
- [ ] Add startup connection and migration-head checks before service readiness.
- [ ] Configure `.env.example` with required DSN names and placeholders; preserve existing `.env` values and leave unavailable DB credentials blank.
- [ ] Run focused configuration tests.

### Task 2: Remove Gateway SQLite runtime storage

**Files:**
- Modify: `apps/gateway/src/auth/server.ts`, `schema.ts`, `migrate.ts`, `claim-authorization.ts`, `claim-outbox.ts`, `account-deletion.ts`, `main.ts`
- Modify: `apps/gateway/tests/auth.integration.test.mjs`, `email-otp.integration.test.mjs`, `claim-outbox.test.mjs`
- Modify: `apps/gateway/package.json`, `package-lock.json`

- [ ] Add failing tests that local Gateway configuration requires PostgreSQL and all auth lifecycle operations use the PostgreSQL pool.
- [ ] Make `Pool` the sole `AuthDatabase` and remove `better-sqlite3`, local DDL bootstrap, and SQLite query branches.
- [ ] Run the auth migrations against an isolated PostgreSQL auth database and verify OTP signup/login/reset, sessions, claims, outbox, and deletion cleanup.
- [ ] Run Gateway build and complete test suite.

### Task 3: Make Backend runtime and SQL PostgreSQL-only

**Files:**
- Modify: `apps/backend/app/core/config.py`, `app/db/database.py`, `app/db/migrate.py`, `app/db/checkpoint.py`, `app/workers/runner.py`
- Modify: `app/db/models.py`, dialect-specific upsert modules, and affected service tests
- Review: `apps/backend/migrations_pg/`, preserving released SQLite migrations as inactive history only

- [ ] Add failing tests that missing/SQLite DSNs fail before engine creation and worker startup.
- [ ] Remove SQLite URL fallback, PRAGMA hooks, SQLite migration auto-path, SQLite-only upserts, and dialect-specific runtime scheduling branches.
- [ ] Make the PostgreSQL Alembic chain the only active migration path and validate it at startup.
- [ ] Run backend behavior tests against a dedicated PostgreSQL test database; verify migration head and partial indexes.

### Task 4: Move backup, checkpoint, and restore to PostgreSQL

**Files:**
- Modify: `apps/backend/app/services/backup.py`, `app/services/restore.py`, `app/db/checkpoint.py`, `app/api/v1/backup.py`
- Modify: backup/checkpoint/restore tests, `scripts/backup.ps1`, `scripts/restore.ps1`

- [ ] Add failing tests for PostgreSQL dump creation, manifest hashes, unsafe paths, preview conflicts, and restore into a fresh isolated database.
- [ ] Store a versioned PostgreSQL custom-format dump in the existing archive alongside verified original/asset files.
- [ ] Validate with `pg_restore --list` and restore only to a separately provisioned PostgreSQL target; never replace the active DSN implicitly.
- [ ] Preserve full-workspace and course-scoped backup contracts or explicitly fail unsupported scope rather than silently exporting a full database.

### Task 5: Retire SQLite startup/docs and verify full stack

**Files:**
- Modify: `README.md`, `CONTRIBUTING.md`, `docs/architecture.md`, `docs/backend-data-contract.md`, `docs/operations.md`, `docs/api.md`, relevant ADRs
- Modify: `scripts/dev.ps1`, `scripts/test.ps1`, `scripts/setup.ps1`, architecture and QA checks
- Add: `docs/architecture-decisions/ADR-0027-postgresql-only-runtime.md`

- [ ] Update docs and examples so PostgreSQL is mandatory for every app startup; remove claims of SQLite fallback.
- [ ] Remove SQLite from runtime dependencies and ensure remaining mentions are historical documentation only.
- [ ] Verify empty PostgreSQL databases migrate, Backend/Gateway connect to their separate targets, Web registration reaches Gateway, and all services stay healthy.
- [ ] Run lint, full Backend tests, Gateway tests, Web tests/build, and the repository checks; report any verification blocked by unavailable PostgreSQL credentials separately.
