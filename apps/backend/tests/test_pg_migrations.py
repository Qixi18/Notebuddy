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
from sqlalchemy.orm import Session

from app.db import pg_migrate
from app.db.database import Base
from app.db.models import Asset, DocumentParseRun
from app.db.pg_check import check_postgresql_database, require_business_database

pytestmark = pytest.mark.skipif(
    os.getenv("NOTEBOOK_RUN_PG_TESTS") != "1",
    reason="set NOTEBOOK_RUN_PG_TESTS=1 to run against dedicated notebuddy_business_test",
)


@pytest.fixture
def pg_url(isolated_pg_schema_url) -> str:
    if make_url(isolated_pg_schema_url).database != "notebuddy_business_test":
        pytest.fail("PG migration integration tests require notebuddy_business_test exactly")
    return isolated_pg_schema_url


def _config(url: str) -> Config:
    config = Config(str(Path(__file__).resolve().parents[1] / "alembic_pg.ini"))
    config.set_main_option("sqlalchemy.url", url.replace("%", "%%"))
    return config


@pytest.mark.parametrize("marker", ["notebuddy_auth_schema", "better_auth_tables", "verification", "jwks"])
def test_business_migration_rejects_auth_tables_outside_search_path(marker, pg_url) -> None:
    auth_schema = f"auth_probe_{uuid4().hex}"
    engine = create_engine(pg_url)
    try:
        # The marker must be visible to the catalog guard on this connection,
        # but must never be committed where other workers could see it.
        with engine.connect() as connection:
            connection.execute(text(f'CREATE SCHEMA "{auth_schema}"'))
            tables = ("user", "session", "account") if marker == "better_auth_tables" else (marker,)
            for table in tables:
                connection.execute(text(f'CREATE TABLE "{auth_schema}"."{table}" (id TEXT)'))
            with engine.connect() as parallel_worker:
                assert require_business_database(parallel_worker) == "notebuddy_business_test"

            config = _config(pg_url)
            config.attributes["connection"] = connection
            with pytest.raises(RuntimeError, match="authentication database"):
                command.upgrade(config, "head")
            assert inspect(connection).get_table_names() == []
    finally:
        engine.dispose()


def test_business_migration_rejects_configured_auth_target_with_other_credentials(monkeypatch, pg_url) -> None:
    url = pg_url
    auth_url = make_url(url).set(drivername="postgresql", username="gateway", password="different")
    monkeypatch.setenv("GATEWAY_AUTH_DATABASE_URL", auth_url.render_as_string(hide_password=False))

    with pytest.raises(RuntimeError, match="authentication database"):
        command.upgrade(_config(url), "head")
    monkeypatch.setenv("DATABASE_URL", url)
    with pytest.raises(RuntimeError, match="authentication database"):
        check_postgresql_database()


def test_postgresql_baseline_migrates_and_matches_metadata(pg_url) -> None:
    url = pg_url
    config = _config(url)
    engine = create_engine(url)
    try:
        assert inspect(engine).get_table_names() == []
        command.upgrade(config, "head")
        inspector = inspect(engine)
        expected = set(Base.metadata.tables)
        actual = set(inspector.get_table_names()) - {"alembic_version"}
        assert actual == expected
        with engine.connect() as connection:
            assert MigrationContext.configure(connection).get_current_revision() == ScriptDirectory.from_config(config).get_current_head()
    finally:
        engine.dispose()


def test_postgresql_partial_unique_index_keeps_predicate(pg_url) -> None:
    url = pg_url
    command.upgrade(_config(url), "head")
    engine = create_engine(url)
    try:
        indexes = inspect(engine).get_indexes("notebooks")
        default_index = next(item for item in indexes if item["name"] == "uq_notebooks_default")
        predicate = default_index.get("dialect_options", {}).get("postgresql_where")
        assert predicate is not None and "is true" in str(predicate).lower()
    finally:
        engine.dispose()


@pytest.mark.parametrize("has_history", [False, True])
def test_0015_downgrade_checks_history_before_rebuilding_indexes(
    monkeypatch, pg_url, has_history,
) -> None:
    config = _config(pg_url)
    command.upgrade(config, "0015_partial_unique_indexes")
    engine = create_engine(pg_url)
    try:
        with Session(engine) as db:
            asset = Asset(
                source_type="user_upload", media_type="document", mime_type="application/pdf",
                extension=".pdf", original_name="fixture.pdf",
                storage_key="originals/fixture.pdf", byte_size=10,
            )
            db.add(asset)
            db.flush()
            db.add(DocumentParseRun(
                asset_id=asset.id, document_id=asset.id, fingerprint="current", is_current=True,
            ))
            if has_history:
                db.add(DocumentParseRun(
                    asset_id=asset.id, document_id=asset.id, fingerprint="historical",
                ))
            db.commit()

        monkeypatch.setenv("DATABASE_URL", pg_url)
        monkeypatch.setattr(pg_migrate.sys, "argv", [
            "pg_migrate", "downgrade", "0014_blocked_account_state",
        ])
        if has_history:
            with pytest.raises(SystemExit, match=r"0015.*duplicate.*uq_document_parse_runs_current"):
                pg_migrate.main()
            expected_revision = "0015_partial_unique_indexes"
        else:
            assert pg_migrate.main() == 0
            expected_revision = "0014_blocked_account_state"

        indexes = inspect(engine).get_indexes("document_parse_runs")
        index = next(item for item in indexes if item["name"] == "uq_document_parse_runs_current")
        predicate = index.get("dialect_options", {}).get("postgresql_where")
        assert (predicate is not None) == has_history
        with engine.connect() as connection:
            assert MigrationContext.configure(connection).get_current_revision() == expected_revision
            assert connection.scalar(text("SELECT count(*) FROM document_parse_runs")) == (
                2 if has_history else 1
            )
    finally:
        engine.dispose()


def test_postgresql_owner_constraints_match_orm_metadata(pg_url) -> None:
    url = pg_url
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
