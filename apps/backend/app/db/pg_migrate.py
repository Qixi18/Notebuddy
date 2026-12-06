"""Run the PostgreSQL-only Alembic migration line; never auto-upgrade on app startup."""

from __future__ import annotations

import os
import sys
from pathlib import Path

from alembic import command
from alembic.config import Config


def main() -> int:
    dsn = os.getenv("DATABASE_URL", "").strip()
    if not dsn.startswith(("postgresql://", "postgresql+psycopg://", "postgres://")):
        raise SystemExit("DATABASE_URL must point to PostgreSQL for this migration command")
    if dsn.startswith("postgres://"):
        dsn = "postgresql+psycopg://" + dsn.removeprefix("postgres://")
    elif dsn.startswith("postgresql://"):
        dsn = "postgresql+psycopg://" + dsn.removeprefix("postgresql://")
    config = Config(str(Path(__file__).resolve().parents[2] / "alembic_pg.ini"))
    config.set_main_option("sqlalchemy.url", dsn.replace("%", "%%"))
    command.upgrade(config, sys.argv[1] if len(sys.argv) > 1 else "head")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
