"""Check that a PostgreSQL business database is at the dedicated migration head."""

from __future__ import annotations

import os
from pathlib import Path

from alembic.config import Config
from alembic.runtime.migration import MigrationContext
from alembic.script import ScriptDirectory
from sqlalchemy import create_engine, text
from sqlalchemy.engine import URL, Connection, make_url
from sqlalchemy.exc import ArgumentError

BACKEND_ROOT = Path(__file__).resolve().parents[2]


def _database_endpoint(url: URL) -> tuple[str, int]:
    host = (url.host or "localhost").lower().rstrip(".")
    if host in {"127.0.0.1", "::1"}:
        host = "localhost"
    return host, url.port or 5432


def _matches_configured_auth_database(connection: Connection, database: str) -> bool:
    configured = os.getenv("GATEWAY_AUTH_DATABASE_URL", "").strip()
    if not configured:
        return False
    try:
        auth_url = make_url(configured)
    except (ArgumentError, ValueError):
        return False
    return (
        database == auth_url.database
        and _database_endpoint(connection.engine.url) == _database_endpoint(auth_url)
    )


def require_business_database(connection: Connection) -> str:
    """Reject Gateway databases before inspecting or changing the business schema."""
    if connection.dialect.name != "postgresql":
        raise RuntimeError("the business database must use PostgreSQL")
    # Read the whole catalog so a different search_path cannot hide an auth schema.
    database, has_auth_tables = connection.execute(text("""
        SELECT pg_catalog.current_database(), EXISTS (
            SELECT 1 FROM pg_catalog.pg_class
            WHERE relkind IN ('r', 'p') AND relname IN (
                'notebuddy_auth_schema', 'auth_outbox', 'claim_authorizations', 'jwks',
                'user', 'session', 'account', 'verification'
            )
            GROUP BY relnamespace
            HAVING pg_catalog.bool_or(relname IN (
                'notebuddy_auth_schema', 'auth_outbox', 'claim_authorizations', 'verification', 'jwks'
            )) OR pg_catalog.count(*) FILTER (WHERE relname IN ('user', 'session', 'account')) = 3
        )
    """)).one()
    if (
        has_auth_tables
        or database.lower() in {"notebuddy_auth", "notebuddy_auth_test"}
        or _matches_configured_auth_database(connection, database)
    ):
        raise RuntimeError("DATABASE_URL points to the Gateway authentication database; use the business database")
    return database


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
            require_business_database(connection)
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
