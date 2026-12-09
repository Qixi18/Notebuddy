"""Opt-in integration checks for the dedicated PostgreSQL business test database."""

from __future__ import annotations

import os
from pathlib import Path
from uuid import uuid4

import pytest
from alembic import command
from alembic.config import Config
from alembic.runtime.migration import MigrationContext
from alembic.script import ScriptDirectory
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.engine import make_url

from app.db import models  # noqa: F401
from app.db.database import Base
from app.db.pg_check import check_postgresql_database

pytestmark = pytest.mark.skipif(
    os.getenv("NOTEBOOK_RUN_PG_TESTS") != "1",
    reason="set NOTEBOOK_RUN_PG_TESTS=1 to run against dedicated notebuddy_business_test",
)


def _pg_url() -> str:
    url = os.getenv("DATABASE_URL", "").strip()
    if not url.startswith(("postgresql://", "postgresql+psycopg://", "postgres://")):
        pytest.fail("DATABASE_URL must use PostgreSQL")
    if url.startswith("postgres://"):
        url = "postgresql+psycopg://" + url.removeprefix("postgres://")
    elif url.startswith("postgresql://"):
        url = "postgresql+psycopg://" + url.removeprefix("postgresql://")
    engine = create_engine(url)
    try:
        if engine.url.database != "notebuddy_business_test":
            pytest.fail("PG migration integration tests require notebuddy_business_test exactly")
    finally:
        engine.dispose()
    return url


def _config(url: str) -> Config:
    config = Config(str(Path(__file__).resolve().parents[1] / "alembic_pg.ini"))
    config.set_main_option("sqlalchemy.url", url.replace("%", "%%"))
    return config


@pytest.mark.parametrize("marker", ["notebuddy_auth_schema", "better_auth_tables", "verification", "jwks"])
def test_business_migration_rejects_auth_tables_outside_search_path(monkeypatch, marker) -> None:
    url = _pg_url()
    auth_schema = f"auth_probe_{uuid4().hex}"
    business_schema = f"business_probe_{uuid4().hex}"
    probe_url = make_url(url).update_query_dict({"options": f"-csearch_path={business_schema}"})
    probe_dsn = probe_url.render_as_string(hide_password=False)
    engine = create_engine(url)
    try:
        with engine.begin() as connection:
            connection.execute(text(f'CREATE SCHEMA "{auth_schema}"'))
            connection.execute(text(f'CREATE SCHEMA "{business_schema}"'))
            tables = ("user", "session", "account") if marker == "better_auth_tables" else (marker,)
            for table in tables:
                connection.execute(text(f'CREATE TABLE "{auth_schema}"."{table}" (id TEXT)'))
        with pytest.raises(RuntimeError, match="authentication database"):
            command.upgrade(_config(probe_dsn), "head")
        assert inspect(engine).get_table_names(schema=business_schema) == []
        monkeypatch.setenv("DATABASE_URL", url)
        with pytest.raises(RuntimeError, match="authentication database"):
            check_postgresql_database()
    finally:
        with engine.begin() as connection:
            connection.execute(text(f'DROP SCHEMA IF EXISTS "{auth_schema}" CASCADE'))
            connection.execute(text(f'DROP SCHEMA IF EXISTS "{business_schema}" CASCADE'))
        engine.dispose()


def test_business_migration_rejects_configured_auth_target_with_other_credentials(monkeypatch) -> None:
    url = _pg_url()
    auth_url = make_url(url).set(drivername="postgresql", username="gateway", password="different")
    monkeypatch.setenv("GATEWAY_AUTH_DATABASE_URL", auth_url.render_as_string(hide_password=False))

    with pytest.raises(RuntimeError, match="authentication database"):
        command.upgrade(_config(url), "head")


def test_postgresql_baseline_migrates_and_matches_metadata() -> None:
    url = _pg_url()
    config = _config(url)
    command.upgrade(config, "head")
    engine = create_engine(url)
    try:
        inspector = inspect(engine)
        expected = set(Base.metadata.tables)
        actual = set(inspector.get_table_names()) - {"alembic_version"}
        assert actual == expected
        with engine.connect() as connection:
            assert MigrationContext.configure(connection).get_current_revision() == ScriptDirectory.from_config(config).get_current_head()
    finally:
        engine.dispose()


def test_postgresql_partial_unique_index_keeps_predicate() -> None:
    url = _pg_url()
    command.upgrade(_config(url), "head")
    engine = create_engine(url)
    try:
        indexes = inspect(engine).get_indexes("notebooks")
        default_index = next(item for item in indexes if item["name"] == "uq_notebooks_default")
        predicate = default_index.get("dialect_options", {}).get("postgresql_where")
        assert predicate is not None and "is true" in str(predicate).lower()
    finally:
        engine.dispose()


def test_postgresql_owner_constraints_match_orm_metadata() -> None:
    url = _pg_url()
    command.upgrade(_config(url), "head")
    engine = create_engine(url)
    owner_tables = (
        "courses", "notebooks", "processing_jobs", "asset_processing_jobs",
        "notebook_generation_jobs", "forest_jobs", "curriculum_imports",
    )
    try:
        inspector = inspect(engine)
        for table in owner_tables:
            columns = {column["name"]: column for column in inspector.get_columns(table)}
            assert columns["owner_id"]["nullable"] is False, table
            foreign_keys = inspector.get_foreign_keys(table)
            assert any(
                fk["constrained_columns"] == ["owner_id"]
                and fk["referred_table"] == "user_principals"
                for fk in foreign_keys
            ), table
            owner_column = Base.metadata.tables[table].c.owner_id
            assert owner_column.nullable is False
            assert any(fk.target_fullname == "user_principals.id" for fk in owner_column.foreign_keys)
        for table in owner_tables[2:]:
            columns = {column["name"]: column for column in inspector.get_columns(table)}
            assert columns["principal_version"]["nullable"] is False, table
            assert Base.metadata.tables[table].c.principal_version.nullable is False
    finally:
        engine.dispose()
