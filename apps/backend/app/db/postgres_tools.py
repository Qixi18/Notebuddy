"""Secret-safe PostgreSQL utility wrappers used by local backup operations."""

from __future__ import annotations

import os
import shutil
import subprocess
from contextlib import contextmanager
from pathlib import Path

import psycopg
from sqlalchemy.engine import make_url

_ROUTING_QUERY_KEYS = {"host", "hostaddr", "port", "dbname", "user", "password", "service", "servicefile"}


def _postgres_url(dsn: str):
    url = make_url(dsn)
    if url.get_backend_name() != "postgresql":
        raise ValueError("PostgreSQL DSN is required")
    if _ROUTING_QUERY_KEYS.intersection(url.query):
        raise ValueError("PostgreSQL DSN must specify connection routing in its authority and path")
    if not url.database or "=" in url.database or url.database.startswith(("postgresql://", "postgres://")):
        raise ValueError("PostgreSQL DSN must name a database")
    return url


def psycopg_dsn(dsn: str) -> str:
    url = _postgres_url(dsn)
    return url.set(drivername="postgresql").render_as_string(hide_password=False)


def _utility(name: str) -> str:
    found = shutil.which(name)
    if found:
        return found
    configured_bin = os.getenv("NOTEBOOK_PG_BIN", "").strip()
    if configured_bin:
        configured_path = Path(configured_bin) / (f"{name}.exe" if os.name == "nt" else name)
        if configured_path.is_file():
            return str(configured_path)
    raise RuntimeError(f"PostgreSQL utility {name} is required on PATH or in NOTEBOOK_PG_BIN for database backup operations")


def _libpq_args(dsn: str) -> tuple[list[str], dict[str, str]]:
    url = _postgres_url(dsn)
    args = ["-h", str(url.host or "localhost"), "-p", str(url.port or 5432),
            "-U", str(url.username or ""), "-d", str(url.database or "")]
    env = os.environ.copy()
    if url.password is not None:
        env["PGPASSWORD"] = url.password
    for key in ("sslmode", "sslrootcert", "sslcert", "sslkey", "target_session_attrs", "options"):
        value = url.query.get(key)
        if isinstance(value, str):
            env[{"sslmode": "PGSSLMODE", "sslrootcert": "PGSSLROOTCERT", "sslcert": "PGSSLCERT",
                 "sslkey": "PGSSLKEY", "target_session_attrs": "PGTARGETSESSIONATTRS", "options": "PGOPTIONS"}[key]] = value
    return args, env


@contextmanager
def database_snapshot(dsn: str):
    """Keep SQL metadata reads and pg_dump on the same PostgreSQL snapshot."""
    with psycopg.connect(psycopg_dsn(dsn)) as connection:
        connection.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        snapshot = connection.execute("SELECT pg_export_snapshot()").fetchone()[0]
        yield connection, snapshot


def pg_dump_custom(
    dsn: str, destination: Path, *, schema: str, snapshot: str | None = None, schema_only: bool = False,
) -> None:
    """Write a custom-format dump without putting credentials in process arguments."""
    args, env = _libpq_args(dsn)
    # pg_dump interprets schema names as patterns unless they are quoted.
    options = ["--schema", '"' + schema.replace('"', '""') + '"']
    if snapshot:
        options.extend(["--snapshot", snapshot])
    if schema_only:
        options.extend(["--schema-only", "--no-comments", "--no-security-labels", "--no-publications", "--no-subscriptions"])
    result = subprocess.run(
        [_utility("pg_dump"), "--format=custom", "--compress=6", "--no-owner", "--no-acl",
         *options, "--file", str(destination), *args],
        env=env, capture_output=True, text=True, check=False,
    )
    if result.returncode:
        destination.unlink(missing_ok=True)
        raise RuntimeError("pg_dump failed; check PostgreSQL connectivity and database privileges")


def pg_restore_listing(dump: Path) -> str:
    """Validate the container and return its table-of-contents text."""
    result = subprocess.run(
        [_utility("pg_restore"), "--list", str(dump)],
        capture_output=True, text=True, check=False,
    )
    if result.returncode:
        raise ValueError("PostgreSQL dump is invalid or unreadable")
    return result.stdout


def pg_restore_validate(dump: Path) -> None:
    """Decompress and validate every custom-dump entry without executing SQL."""
    result = subprocess.run(
        [_utility("pg_restore"), "--no-owner", "--no-acl", "--exit-on-error",
         "--file", os.devnull, str(dump)],
        stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True, check=False,
    )
    if result.returncode:
        raise ValueError("PostgreSQL dump failed archive and data-block validation")


def pg_restore_into(dump: Path, dsn: str, *, section: str | None = None) -> None:
    args, env = _libpq_args(dsn)
    options = ["--section", section] if section else []
    result = subprocess.run(
        [_utility("pg_restore"), "--no-owner", "--no-acl", "--exit-on-error", *options, *args, str(dump)],
        env=env, capture_output=True, text=True, check=False,
    )
    if result.returncode:
        raise RuntimeError("pg_restore failed while validating the isolated PostgreSQL snapshot")
