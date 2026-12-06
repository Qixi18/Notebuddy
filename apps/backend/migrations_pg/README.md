# PostgreSQL business migration line

This line is independent from the frozen SQLite Alembic history. Never point it
at a SQLite DSN and never use `stamp` or runtime `create_all()` to claim that a
PostgreSQL database has been migrated.

Set `DATABASE_URL` to a dedicated NoteBuddy PostgreSQL database and run:

```powershell
uv run python -m app.db.pg_migrate upgrade head
uv run alembic -c alembic_pg.ini current
```

`0001_pg_baseline` is the reviewed root revision. Its PostgreSQL DDL is frozen
in `pg_baseline_ddl.py`, generated once from SQLAlchemy metadata and then
reviewed with this revision. Runtime migrations never derive schema from current
metadata. Any metadata change requires a new revision and schema-diff review;
do not edit the baseline after it is accepted.

The application startup migration path remains SQLite-only. Production startup
must use `NOTEBOOK_AUTO_MIGRATE=false` and validate the expected PostgreSQL
revision before serving requests. A separate check-only PG command is required
before enabling shared deployments.

Tests must use a dedicated `notebuddy_business_test` database and a restricted
test role. Never point migration tests at ShenZhi databases or user data.
