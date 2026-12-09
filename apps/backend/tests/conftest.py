"""PostgreSQL-only test environment isolation."""

from __future__ import annotations

import os
import tempfile
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

import pytest
import sqlalchemy
from sqlalchemy import text
from sqlalchemy.engine import URL, Connection, make_url
from sqlalchemy.exc import ArgumentError

from app.db.pg_check import require_business_database

os.environ["PYTHON_DOTENV_DISABLED"] = "1"
os.environ.pop("NOTEBUDDY_PG_ADMIN_URL", None)


def _dedicated_test_url(dsn: str, variable: str) -> URL:
    try:
        url = make_url(dsn)
    except (ArgumentError, ValueError):
        raise RuntimeError(f"{variable} must be a PostgreSQL test URL") from None
    if url.drivername not in {"postgres", "postgresql", "postgresql+psycopg"}:
        raise RuntimeError(f"{variable} must be a PostgreSQL test URL")
    if not (url.database or "").endswith("_test"):
        raise RuntimeError(f"{variable} must target a dedicated *_test database")
    if url.query.keys() & {"host", "hostaddr", "port", "dbname", "service", "servicefile"}:
        raise RuntimeError(f"{variable} must specify its connection target in the URL authority and path")
    return url.set(drivername="postgresql+psycopg")


def _require_test_database(connection: Connection, url: URL, variable: str) -> None:
    database = require_business_database(connection)
    if database != url.database or not database.endswith("_test"):
        raise RuntimeError(f"{variable} must connect to the dedicated *_test database named in its URL")


def _server_endpoint(connection: Connection):
    return connection.execute(text("""
        SELECT pg_catalog.inet_server_addr(), pg_catalog.current_setting('port'),
               pg_catalog.pg_postmaster_start_time()
    """)).one()


_TEST_DB_VARIABLE = "NOTEBOOK_TEST_DATABASE_URL"
_test_dsn = os.environ.get(_TEST_DB_VARIABLE, "").strip()
if not _test_dsn:
    raise RuntimeError(f"{_TEST_DB_VARIABLE} is required; tests never borrow the development database")
_TEST_URL = _dedicated_test_url(_test_dsn, _TEST_DB_VARIABLE)

# Transitional adapter for legacy ORM unit fixtures. Each former SQLite URL is
# mapped to an isolated schema in the required dedicated PostgreSQL test DB.
_sqlalchemy_create_engine = sqlalchemy.create_engine
_schema_engine = _sqlalchemy_create_engine(_TEST_URL)
_test_schemas: set[str] = set()
_RUN_SCHEMA = f"pytest_run_{uuid4().hex}"


def _create_test_schema(schema: str) -> None:
    with _schema_engine.begin() as connection:
        _require_test_database(connection, _TEST_URL, _TEST_DB_VARIABLE)
        connection.execute(text(f'CREATE SCHEMA "{schema}"'))
    _test_schemas.add(schema)


_create_test_schema(_RUN_SCHEMA)


def _postgres_test_engine(url, *args, **kwargs):
    raw_url = str(url)
    if not raw_url.startswith("sqlite"):
        return _sqlalchemy_create_engine(url, *args, **kwargs)
    schema = f"test_{uuid4().hex}"
    _create_test_schema(schema)
    connect_args = dict(kwargs.pop("connect_args", {}) or {})
    for sqlite_arg in ("check_same_thread", "timeout", "isolation_level"):
        connect_args.pop(sqlite_arg, None)
    connect_args["options"] = f"-csearch_path={schema}"
    kwargs.pop("poolclass", None)
    return _sqlalchemy_create_engine(_TEST_URL, *args, connect_args=connect_args, **kwargs)


sqlalchemy.create_engine = _postgres_test_engine

_TEST_DATA_DIR = Path(tempfile.gettempdir()) / f"notebuddy-tests-{os.getpid()}"
_TEST_DATA_DIR.mkdir(parents=True, exist_ok=True)
os.environ["NOTEBOOK_DATA_DIR"] = str(_TEST_DATA_DIR)
_isolated_run_url = _TEST_URL.update_query_dict(
    {"options": f"-csearch_path={_RUN_SCHEMA}"},
).render_as_string(hide_password=False)
os.environ["DATABASE_URL"] = _isolated_run_url
os.environ["NOTEBOOK_TEST_DATABASE_URL"] = _isolated_run_url
os.environ["NOTEBOOK_DEPLOYMENT_MODE"] = "local"
os.environ["NOTEBOOK_REQUIRE_IDENTITY"] = "false"
os.environ["GATEWAY_INTERNAL_SECRET"] = ""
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
    from app.core import settings_store
    from app.db.migrate import migrate_database

    settings_store.ENV_PATH = _TEST_DATA_DIR / "test.env"
    migrate_database()


@pytest.fixture
def course_backup_admin(monkeypatch) -> None:
    variable = "NOTEBOOK_TEST_PG_ADMIN_URL"
    dsn = os.environ.get(variable, "").strip()
    if not dsn:
        pytest.skip(f"{variable} is required for course backup database DDL")

    admin_url = _dedicated_test_url(dsn, variable)
    admin_engine = _sqlalchemy_create_engine(admin_url)
    try:
        with _schema_engine.connect() as source, admin_engine.connect() as admin:
            _require_test_database(source, _TEST_URL, _TEST_DB_VARIABLE)
            _require_test_database(admin, admin_url, variable)
            if _server_endpoint(source) != _server_endpoint(admin):
                raise RuntimeError(f"{variable} must connect to the same PostgreSQL server as {_TEST_DB_VARIABLE}")
    finally:
        admin_engine.dispose()
    monkeypatch.setenv("NOTEBUDDY_PG_ADMIN_URL", admin_url.render_as_string(hide_password=False))


_LAST_MODULE: str | None = None


def _truncate_business_tables() -> None:
    from app.db.database import Base, engine

    tables = ", ".join(f'"{_RUN_SCHEMA}"."{name}"' for name in Base.metadata.tables)
    with engine.begin() as connection:
        _require_test_database(connection, _TEST_URL, _TEST_DB_VARIABLE)
        if connection.scalar(text("SELECT pg_catalog.current_schema()")) != _RUN_SCHEMA:
            raise RuntimeError("test table reset must run in the isolated pytest schema")
        connection.execute(text(f"TRUNCATE TABLE {tables} RESTART IDENTITY CASCADE"))
        connection.execute(text(
            f'INSERT INTO "{_RUN_SCHEMA}".user_system_policies (id, updated_at) VALUES (1, now()) '
            "ON CONFLICT (id) DO NOTHING"
        ))


@pytest.fixture
def isolated_business_tables() -> None:
    """Start a test of a global worker queue with an empty run schema."""
    _truncate_business_tables()


@pytest.fixture
def local_request_principal():
    """Bind the identity normally supplied by middleware for direct route calls."""
    from app.core.identity import _CURRENT_PRINCIPAL, LOCAL_PRINCIPAL_ID, Principal

    token = _CURRENT_PRINCIPAL.set(Principal(LOCAL_PRINCIPAL_ID, "user"))
    try:
        yield
    finally:
        _CURRENT_PRINCIPAL.reset(token)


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
    _truncate_business_tables()
    _LAST_MODULE = name


def pytest_sessionfinish(session, exitstatus):
    try:
        for schema in sorted(_test_schemas):
            with _schema_engine.begin() as connection:
                _require_test_database(connection, _TEST_URL, _TEST_DB_VARIABLE)
                connection.execute(text(f'DROP SCHEMA IF EXISTS "{schema}" CASCADE'))
    finally:
        _schema_engine.dispose()
