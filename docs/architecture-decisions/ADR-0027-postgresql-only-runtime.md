# ADR-0027: PostgreSQL-only application runtime

- Status: Proposed
- Date: 2026-12-07

## Context

NoteBuddy currently has two local storage paths: Backend falls back to `<NOTEBOOK_DATA_DIR>/notebook.sqlite3`, and Gateway falls back to `.runtime/gateway-auth.sqlite3`. PostgreSQL support and independent migration lines exist, but local startup still selects SQLite when the DSNs are absent. Backend checkpoint, backup, restore, and several dialect-specific queries also assume SQLite. The user has decided that no existing database rows need to be retained and requires PostgreSQL for the whole application.

## Decision

1. PostgreSQL is the only supported runtime database for business and authentication data. `DATABASE_URL` and `GATEWAY_AUTH_DATABASE_URL` are both mandatory PostgreSQL DSNs in local and shared deployments.
2. Business data and Gateway authentication data keep separate DSNs, owners, and migration lines. They may use one PostgreSQL cluster but must target distinct databases.
3. Missing, malformed, unreachable, or unmigrated databases fail startup before serving requests. Application startup does not create SQLite files or silently fall back to any other engine.
4. `NOTEBOOK_DATA_DIR` stores uploaded originals, derived files, backups, and other filesystem artifacts only. Runtime checkpoint and backup formats use PostgreSQL-native dumps plus the existing verified file manifest.
5. No SQLite data migration is performed for this rollout. Existing SQLite files are inactive and are not read by the new runtime. Frozen SQLite migration files may remain in Git as historical records but are not an executable application migration path.
6. Tests that verify database behavior run against dedicated PostgreSQL test databases. Pure tests may use in-memory values or mocks only where no database semantics are under test.

## Consequences

- Local setup requires a running PostgreSQL server, two DSNs, and both migration commands before the development stack starts.
- Backup/restore, deletion checkpoints, rate limits, claims, and worker scheduling must have PostgreSQL behavior and integration coverage.
- SQLite files left on disk are inactive and may be discarded; `better-sqlite3` has been removed from the Gateway runtime dependencies.
- Existing SQLite database files are not automatically imported; the user confirmed that no rows need to be preserved.

## Validation

- Assert configuration rejects missing and SQLite DSNs for both services.
- Migrate clean isolated PostgreSQL business/auth databases and assert each reaches its own head.
- Verify partial indexes, auth OTP journeys, claim/outbox transactions, worker scheduling, and backup/restore against PostgreSQL.
- Start the complete local stack and verify Backend and Gateway report healthy only after their PostgreSQL checks pass.

## Rollback

Rollback means reverting application code and restoring a PostgreSQL-native backup. It does not re-enable SQLite as a supported runtime backend. No data conversion is planned because the user confirmed there is no data to preserve.
