"""Run explicit PostgreSQL business database migrations."""

from __future__ import annotations

import os
import sys
from pathlib import Path

from alembic import command
from alembic.config import Config
from alembic.runtime.migration import MigrationContext
from sqlalchemy import create_engine, inspect, text

from app.db.pg_check import require_business_database

_PARTIAL_INDEX_REVISION = "0015_partial_unique_indexes"
_ROLLBACK_TARGET = "0014_blocked_account_state"
_ROLLBACK_INDEX_KEYS = (
    ("uq_document_parse_runs_current", "document_parse_runs", "asset_id"),
    ("uq_notebook_assets_active_use", "notebook_assets", "notebook_id, asset_id, role"),
    ("uq_notebook_assets_one_active_owner_per_asset", "notebook_assets", "asset_id"),
    ("uq_asset_processing_jobs_active", "asset_processing_jobs", "asset_id"),
    ("uq_processing_jobs_active_material", "processing_jobs", "material_id"),
)


def _downgrade_partial_indexes(config: Config, dsn: str) -> None:
    engine = create_engine(dsn)
    try:
        with engine.begin() as connection:
            require_business_database(connection)
            if not inspect(connection).has_table("alembic_version"):
                raise SystemExit(f"Downgrade requires a database at {_PARTIAL_INDEX_REVISION}")
            connection.execute(text("LOCK TABLE alembic_version IN ACCESS EXCLUSIVE MODE"))
            revision = MigrationContext.configure(connection).get_current_revision()
            if revision != _PARTIAL_INDEX_REVISION:
                raise SystemExit(
                    f"Downgrade requires {_PARTIAL_INDEX_REVISION}; current revision is {revision!r}"
                )

            # The predecessor indexes cover every row. Hold the locks through
            # Alembic's DDL so a concurrent write cannot invalidate the result.
            tables = ", ".join(dict.fromkeys(table for _, table, _ in _ROLLBACK_INDEX_KEYS))
            connection.execute(text(f"LOCK TABLE {tables} IN ACCESS EXCLUSIVE MODE"))
            conflicts = []
            for index, table, keys in _ROLLBACK_INDEX_KEYS:
                count = connection.scalar(text(
                    f"SELECT count(*) FROM (SELECT 1 FROM {table} "
                    f"GROUP BY {keys} HAVING count(*) > 1) AS duplicate_keys"
                ))
                if count:
                    conflicts.append(f"{index} ({count} groups)")
            if conflicts:
                raise SystemExit(
                    f"Cannot downgrade {_PARTIAL_INDEX_REVISION}: duplicate keys for "
                    f"{', '.join(conflicts)}. Retain revision 0015 or restore a verified pre-upgrade backup."
                )
            config.attributes["connection"] = connection
            command.downgrade(config, _ROLLBACK_TARGET)
    finally:
        engine.dispose()


def main() -> int:
    arguments = sys.argv[1:]
    downgrade = arguments[:1] == ["downgrade"]
    if arguments[:1] == ["upgrade"]:
        arguments = arguments[1:]
    if (downgrade and arguments[1:] != [_ROLLBACK_TARGET]) or (
        not downgrade and len(arguments) > 1
    ):
        raise SystemExit(
            "Usage: python -m app.db.pg_migrate [upgrade] [revision] "
            f"or python -m app.db.pg_migrate downgrade {_ROLLBACK_TARGET}"
        )

    dsn = os.getenv("DATABASE_URL", "").strip()
    if not dsn.startswith(("postgresql://", "postgresql+psycopg://", "postgres://")):
        raise SystemExit("DATABASE_URL must point to PostgreSQL for this migration command")
    if dsn.startswith("postgres://"):
        dsn = "postgresql+psycopg://" + dsn.removeprefix("postgres://")
    elif dsn.startswith("postgresql://"):
        dsn = "postgresql+psycopg://" + dsn.removeprefix("postgresql://")
    config = Config(str(Path(__file__).resolve().parents[2] / "alembic_pg.ini"))
    config.set_main_option("sqlalchemy.url", dsn.replace("%", "%%"))
    if downgrade:
        _downgrade_partial_indexes(config, dsn)
    else:
        command.upgrade(config, arguments[0] if arguments else "head")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
