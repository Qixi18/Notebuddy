"""Secret-safe PostgreSQL utility wrappers used by local backup operations."""

from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

from sqlalchemy.engine import make_url


def psycopg_dsn(dsn: str) -> str:
    url = make_url(dsn)
    if url.get_backend_name() != "postgresql":
        raise ValueError("PostgreSQL DSN is required")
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
    url = make_url(dsn)
    if url.get_backend_name() != "postgresql":
        raise ValueError("PostgreSQL DSN is required")
    args = ["-h", str(url.host or "localhost"), "-p", str(url.port or 5432),
            "-U", str(url.username or ""), "-d", str(url.database or "")]
    env = os.environ.copy()
    if url.password is not None:
        env["PGPASSWORD"] = url.password
    for key in ("sslmode", "sslrootcert", "sslcert", "sslkey", "target_session_attrs"):
        value = url.query.get(key)
        if isinstance(value, str):
            env[{"sslmode": "PGSSLMODE", "sslrootcert": "PGSSLROOTCERT", "sslcert": "PGSSLCERT",
                 "sslkey": "PGSSLKEY", "target_session_attrs": "PGTARGETSESSIONATTRS"}[key]] = value
    return args, env


def pg_dump_custom(dsn: str, destination: Path) -> None:
    """Write a custom-format dump without putting credentials in process arguments."""
    args, env = _libpq_args(dsn)
    result = subprocess.run(
        [_utility("pg_dump"), "--format=custom", "--compress=6", "--no-owner", "--no-acl",
         "--file", str(destination), *args],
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


def pg_restore_into(dump: Path, dsn: str) -> None:
    args, env = _libpq_args(dsn)
    result = subprocess.run(
        [_utility("pg_restore"), "--no-owner", "--no-acl", "--exit-on-error", *args, str(dump)],
        env=env, capture_output=True, text=True, check=False,
    )
    if result.returncode:
        raise RuntimeError("pg_restore failed while validating the isolated PostgreSQL snapshot")
