"""PostgreSQL-only test environment isolation."""

from __future__ import annotations

import os
import tempfile
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

import psycopg
import sqlalchemy
from dotenv import dotenv_values
from sqlalchemy.engine import make_url

_REPO_ROOT = Path(__file__).resolve().parents[3]
_project_env = dotenv_values(_REPO_ROOT / ".env")
_TEST_DATABASE_URL = (os.environ.get("NOTEBOOK_TEST_DATABASE_URL")
                      or _project_env.get("NOTEBOOK_TEST_DATABASE_URL") or "").strip()
if not _TEST_DATABASE_URL:
    raise RuntimeError("NOTEBOOK_TEST_DATABASE_URL is required; tests never borrow the development database")
if not _TEST_DATABASE_URL.rsplit("/", 1)[-1].split("?", 1)[0].endswith("_test"):
    raise RuntimeError("NOTEBOOK_TEST_DATABASE_URL must target a dedicated *_test database")

# Transitional adapter for legacy ORM unit fixtures. Each former SQLite URL is
# mapped to an isolated schema in the required dedicated PostgreSQL test DB.
_sqlalchemy_create_engine = sqlalchemy.create_engine
_test_schemas: set[str] = set()
_RUN_SCHEMA = f"pytest_run_{uuid4().hex}"
_test_schemas.add(_RUN_SCHEMA)
_TEST_DSN = make_url(_TEST_DATABASE_URL).set(drivername="postgresql").render_as_string(hide_password=False)
with psycopg.connect(_TEST_DSN, autocommit=True) as _connection:
    _connection.execute(f'CREATE SCHEMA "{_RUN_SCHEMA}"')


def _postgres_test_engine(url, *args, **kwargs):
    raw_url = str(url)
    if not raw_url.startswith("sqlite"):
        return _sqlalchemy_create_engine(url, *args, **kwargs)
    schema = f"test_{uuid4().hex}"
    dsn = make_url(_TEST_DATABASE_URL).set(drivername="postgresql").render_as_string(hide_password=False)
    with psycopg.connect(dsn, autocommit=True) as connection:
        connection.execute(f'CREATE SCHEMA "{schema}"')
    _test_schemas.add(schema)
    connect_args = dict(kwargs.pop("connect_args", {}) or {})
    for sqlite_arg in ("check_same_thread", "timeout", "isolation_level"):
        connect_args.pop(sqlite_arg, None)
    connect_args["options"] = f"-csearch_path={schema}"
    kwargs.pop("poolclass", None)
    return _sqlalchemy_create_engine(_TEST_DATABASE_URL, *args, connect_args=connect_args, **kwargs)


sqlalchemy.create_engine = _postgres_test_engine

_TEST_DATA_DIR = Path(tempfile.gettempdir()) / f"notebuddy-tests-{os.getpid()}"
_TEST_DATA_DIR.mkdir(parents=True, exist_ok=True)
os.environ["NOTEBOOK_DATA_DIR"] = str(_TEST_DATA_DIR)
_isolated_run_url = make_url(_TEST_DATABASE_URL).set(
    drivername="postgresql+psycopg",
    query={"options": f"-csearch_path={_RUN_SCHEMA}"},
).render_as_string(hide_password=False)
os.environ["DATABASE_URL"] = _isolated_run_url
os.environ["NOTEBOOK_TEST_DATABASE_URL"] = _isolated_run_url
os.environ["NOTEBOOK_DEPLOYMENT_MODE"] = "local"
os.environ["NOTEBOOK_REQUIRE_IDENTITY"] = "false"
os.environ["GATEWAY_INTERNAL_SECRET"] = ""
# Backup/restore tests read the pg_dump admin DSN directly from the environment.
if _project_env.get("NOTEBUDDY_PG_ADMIN_URL"):
    os.environ.setdefault("NOTEBUDDY_PG_ADMIN_URL", str(_project_env["NOTEBUDDY_PG_ADMIN_URL"]))
os.environ.setdefault("NOTEBOOK_GENERATOR", "offline-extractive")
os.environ.setdefault("NOTEBOOK_DOCUMENT_PARSER", "native")
os.environ.setdefault("NOTEBOOK_DOCUMENT_PROCESSING_ROUTE", "standard")
# Never let a test call a paid provider by accident.
os.environ["DEEPSEEK_API_KEY"] = ""
os.environ["TAVILY_API_KEY"] = ""
# Synthetic tariffs let mocked worker calls exercise the real budget guard;
# tests that cover missing configuration override these values explicitly.
_TEST_FX_DATE = datetime.now(UTC).date().isoformat()
for _key, _value in {
    "DEEPSEEK_MODEL": "deepseek-test",
    "DEEPSEEK_INPUT_COST_PER_MILLION": "1",
    "DEEPSEEK_OUTPUT_COST_PER_MILLION": "1",
    "DEEPSEEK_PRICE_VERSION": "test-tariff-1",
    "DEEPSEEK_PRICE_SOURCE": "https://test.invalid/pricing/text",
    "NOTEBOOK_VISION_MODEL": "vision-test",
    "NOTEBOOK_VISION_INPUT_COST_PER_MILLION": "1",
    "NOTEBOOK_VISION_OUTPUT_COST_PER_MILLION": "1",
    "NOTEBOOK_VISION_MAX_IMAGE_TOKENS": "10000",
    "NOTEBOOK_VISION_PRICE_VERSION": "test-vision-tariff-1",
    "NOTEBOOK_VISION_PRICE_SOURCE": "https://test.invalid/pricing/vision",
    "NOTEBOOK_BUDGET_USD_CNY_RATE": "7.2",
    "NOTEBOOK_BUDGET_FX_RATE_SOURCE": "https://test.invalid/fx",
    "NOTEBOOK_BUDGET_FX_RATE_AS_OF": _TEST_FX_DATE,
    "NOTEBOOK_BUDGET_FX_BUFFER_PERCENT": "25",
}.items():
    os.environ[_key] = _value


def pytest_sessionstart(session):
    """Create the whole schema once for this run.

    Only a minority of test modules used to call ``migrate_database()``
    themselves; the rest silently depended on an earlier module having created
    the tables. Every module now starts from a fully migrated, empty schema.
    """
    from app.db.migrate import migrate_database

    migrate_database()


_LAST_MODULE: str | None = None


def _truncate_business_tables() -> None:
    from sqlalchemy import text

    from app.db.database import Base, engine

    tables = ", ".join(f'"{name}"' for name in Base.metadata.tables)
    with engine.begin() as connection:
        connection.execute(text(f"TRUNCATE TABLE {tables} RESTART IDENTITY CASCADE"))
        connection.execute(text(
            "INSERT INTO user_system_policies (id, updated_at) VALUES (1, now()) "
            "ON CONFLICT (id) DO NOTHING"
        ))


def pytest_runtest_setup(item):
    """Reset data before the first test of every module.

    Queue-based workers (claims, deletions, jobs) claim the oldest global row,
    so leftover rows from a previous module used to decide which row a test
    leased. Truncating at the module boundary makes each module independent
    without letting a test rewrite another test's rows.
    """
    global _LAST_MODULE
    module = getattr(item, "module", None)
    if module is None:
        return
    name = module.__name__
    if name == _LAST_MODULE:
        return
    _LAST_MODULE = name
    _truncate_business_tables()


def pytest_sessionfinish(session, exitstatus):
    if not _test_schemas:
        return
    dsn = make_url(_TEST_DATABASE_URL).set(drivername="postgresql").render_as_string(hide_password=False)
    with psycopg.connect(dsn, autocommit=True) as connection:
        for schema in sorted(_test_schemas):
            connection.execute(f'DROP SCHEMA IF EXISTS "{schema}" CASCADE')
