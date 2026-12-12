# PostgreSQL business migration line

This line is independent from the frozen SQLite Alembic history. Never point it
at a SQLite DSN and never use `stamp` or runtime `create_all()` to claim that a
PostgreSQL database has been migrated.

Set `DATABASE_URL` to a dedicated NoteBuddy PostgreSQL database and run:

```powershell
& .\.venv-document\Scripts\python.exe -m app.db.pg_migrate upgrade head
& .\.venv-document\Scripts\python.exe -m alembic -c alembic_pg.ini current
```

`0001_pg_baseline` is the reviewed root revision. Its PostgreSQL DDL is frozen
in `pg_baseline_ddl.py`, generated once from SQLAlchemy metadata and then
reviewed with this revision. Runtime migrations never derive schema from current
metadata. Any metadata change requires a new revision and schema-diff review;
do not edit the baseline after it is accepted.

The local `scripts/dev.ps1` launcher calls `app.db.migrate:migrate_database`
before starting services. By default that local helper upgrades PostgreSQL;
setting `NOTEBOOK_AUTO_MIGRATE=false` makes it check the expected revision
without applying migrations. The API lifespan and Worker independently fail
closed if the PostgreSQL business schema is not at head.

Shared deployments must run `python -m app.db.pg_migrate upgrade head` and
`python -m app.db.pg_check` explicitly before starting services. Do not rely on
application startup to upgrade a shared database.

Tests must use a dedicated PostgreSQL database whose name ends in `_test` (for example,
`notebuddy_business_test`) and a restricted test role. `NOTEBOOK_TEST_DATABASE_URL`
sets that database; never point it at the development or authentication database. Never point migration tests at ShenZhi databases or user data.
