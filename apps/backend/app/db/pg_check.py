"""Check that a PostgreSQL business database is at the dedicated migration head."""

from __future__ import annotations

import os
from pathlib import Path

from alembic.config import Config
from alembic.runtime.migration import MigrationContext
from alembic.script import ScriptDirectory
from sqlalchemy import create_engine

BACKEND_ROOT = Path(__file__).resolve().parents[2]


def check_postgresql_database() -> str:
    dsn = os.getenv("DATABASE_URL", "").strip()
    if not dsn.startswith(("postgresql://", "postgresql+psycopg://", "postgres://")):
        raise RuntimeError("DATABASE_URL must point to PostgreSQL")
    if dsn.startswith("postgres://"):
        dsn = "postgresql+psycopg://" + dsn.removeprefix("postgres://")
    elif dsn.startswith("postgresql://"):
        dsn = "postgresql+psycopg://" + dsn.removeprefix("postgresql://")
    config = Config(str(BACKEND_ROOT / "alembic_pg.ini"))
    config.set_main_option("sqlalchemy.url", dsn.replace("%", "%%"))
    head = ScriptDirectory.from_config(config).get_current_head()
    engine = create_engine(dsn)
    try:
        with engine.connect() as connection:
            current = MigrationContext.configure(connection).get_current_revision()
        if current != head:
            raise RuntimeError(f"business database revision mismatch: current={current!r}, head={head!r}")
    finally:
        engine.dispose()
    return str(head)


def main() -> int:
    try:
        current = check_postgresql_database()
    except RuntimeError as error:
        raise SystemExit(str(error)) from error
    print(f"PostgreSQL schema is current: {current}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
