"""PostgreSQL-only migration environment, isolated from the frozen SQLite line."""

from alembic import context
from sqlalchemy import Connection, engine_from_config, pool, text

from app.db import models  # noqa: F401
from app.db.database import Base
from app.db.pg_check import require_business_database

config = context.config
target_metadata = Base.metadata


def run_migrations_offline() -> None:
    context.configure(
        url=config.get_main_option("sqlalchemy.url"),
        target_metadata=target_metadata,
        literal_binds=True,
        compare_type=True,
        dialect_opts={"paramstyle": "named"},
    )
    with context.begin_transaction():
        context.run_migrations()


def _run_migrations(connection: Connection, *, initialize_version_table: bool) -> None:
    require_business_database(connection)
    if initialize_version_table:
        # Alembic defaults version_num to VARCHAR(32), shorter than several
        # descriptive revision IDs in this migration line.
        connection.execute(text(
            "CREATE TABLE IF NOT EXISTS alembic_version "
            "(version_num VARCHAR(128) NOT NULL PRIMARY KEY)"
        ))
        connection.execute(text(
            "ALTER TABLE alembic_version ALTER COLUMN version_num TYPE VARCHAR(128)"
        ))
        connection.commit()
    context.configure(connection=connection, target_metadata=target_metadata, compare_type=True)
    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    connection = config.attributes.get("connection")
    if connection is not None:
        # The caller manages the transaction, including any preflight locks.
        _run_migrations(connection, initialize_version_table=False)
        return

    connectable = engine_from_config(
        config.get_section(config.config_ini_section, {}),
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )
    with connectable.connect() as connection:
        _run_migrations(connection, initialize_version_table=True)


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
