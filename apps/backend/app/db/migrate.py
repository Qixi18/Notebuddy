"""PostgreSQL-only business database migration and version checks."""

from __future__ import annotations

import os
from pathlib import Path

from alembic import command
from alembic.config import Config
from alembic.runtime.migration import MigrationContext
from alembic.script import ScriptDirectory

from app.core.config import settings
from app.db.database import engine


def _config() -> Config:
    config = Config(str(Path(__file__).resolve().parents[2] / "alembic_pg.ini"))
    config.set_main_option("sqlalchemy.url", settings.database_url.replace("%", "%%"))
    return config


def auto_migrate_enabled() -> bool:
    """Whether local startup may apply PostgreSQL migrations automatically."""
    value = os.getenv("NOTEBOOK_AUTO_MIGRATE", "true").strip().lower()
    return value not in {"0", "false", "no", "off"}


def _revision() -> str | None:
    with engine.connect() as connection:
        return MigrationContext.configure(connection).get_current_revision()


def check_database_version() -> str:
    """Fail unless the configured PostgreSQL business database is at its head."""
    config = _config()
    head = ScriptDirectory.from_config(config).get_current_head()
    current = _revision()
    if current != head:
        raise RuntimeError(
            "PostgreSQL business schema is not at head "
            f"(current={current!r}, head={head!r}); run the explicit migration command"
        )
    return head


def migrate_database() -> None:
    """Create file directories, then migrate the configured PostgreSQL business DB."""
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    settings.originals_dir.mkdir(parents=True, exist_ok=True)
    settings.derived_dir.mkdir(parents=True, exist_ok=True)
    settings.backups_dir.mkdir(parents=True, exist_ok=True)
    if auto_migrate_enabled():
        command.upgrade(_config(), "head")
    else:
        check_database_version()
