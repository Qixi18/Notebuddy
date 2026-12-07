"""Verifiable PostgreSQL-only NoteBuddy backup packages."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import tempfile
import uuid
import zipfile
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import psycopg
from sqlalchemy.engine import make_url

from app.core.config import settings
from app.core.security import validate_archive_member
from app.db.checkpoint import (
    referenced_asset_keys,
    referenced_original_names,
    validate_original_name,
)
from app.db.postgres_tools import (
    pg_dump_custom,
    pg_restore_into,
    pg_restore_listing,
    pg_restore_validate,
    psycopg_dsn,
)

FORMAT_VERSION = 3
MAX_FILES = 2000
MAX_ARCHIVE_BYTES = 2 * 1024 * 1024 * 1024
ADMIN_DATABASE_URL = "NOTEBUDDY_PG_ADMIN_URL"


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _archive_sha256(archive: zipfile.ZipFile, member: str) -> tuple[str, int]:
    digest = hashlib.sha256()
    total = 0
    with archive.open(member) as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            total += len(chunk)
            digest.update(chunk)
    return digest.hexdigest(), total


def _asset_source_path(data_dir: Path, storage_key: str) -> Path:
    if (not isinstance(storage_key, str) or not storage_key or "\\" in storage_key
            or ":" in storage_key or Path(storage_key).is_absolute()
            or ".." in Path(storage_key).parts or len(Path(storage_key).parts) < 2
            or storage_key in {".env", "database.dump"}):
        raise ValueError("unsafe Asset storage key")
    root = data_dir.resolve()
    candidate = root / storage_key
    source = candidate.resolve()
    if not source.is_relative_to(root) or source == root:
        raise ValueError("Asset storage key escapes the data directory")
    current = candidate
    while current != root:
        if current.is_symlink():
            raise ValueError("Asset storage path contains a symlink")
        current = current.parent
    return source


def _current_schema(dsn: str) -> str:
    with psycopg.connect(psycopg_dsn(dsn)) as connection:
        return connection.execute("SELECT current_schema()").fetchone()[0] or "public"


def _schema_options(schema: str | None) -> dict[str, str]:
    return {"options": f"-csearch_path={schema}"} if schema else {}


def _collect_db_metadata(dsn: str, schema: str | None = None) -> dict[str, Any]:
    with psycopg.connect(psycopg_dsn(dsn), **_schema_options(schema)) as connection:
        courses = connection.execute(
            "SELECT id, name FROM courses ORDER BY id"
        ).fetchall()
        course_count = int(connection.execute(
            "SELECT count(*) FROM courses WHERE deleted_at IS NULL"
        ).fetchone()[0])
        material_count = int(connection.execute(
            "SELECT count(*) FROM materials WHERE deleted_at IS NULL"
        ).fetchone()[0])
        original_refs = sorted(referenced_original_names(connection, include_removed=False))
        asset_refs = sorted(referenced_asset_keys(connection))
    return {
        "course_count": course_count,
        "material_count": material_count,
        "courses": [{"id": row[0], "name": row[1]} for row in courses],
        "original_refs": original_refs,
        "asset_refs": asset_refs,
    }


@contextmanager
def _course_database(full_dump: Path, source_dsn: str) -> Iterator[str]:
    """Restore a full snapshot to an isolated scratch DB, then remove other courses."""
    admin_dsn = os.getenv(ADMIN_DATABASE_URL, "").strip()
    if not admin_dsn:
        raise RuntimeError(f"{ADMIN_DATABASE_URL} is required for course-scoped PostgreSQL exports")
    admin = make_url(admin_dsn)
    scratch_name = f"notebuddy_export_{uuid.uuid4().hex[:16]}"
    scratch_dsn = admin.set(database=scratch_name).render_as_string(hide_password=False)
    with psycopg.connect(psycopg_dsn(admin_dsn), autocommit=True) as connection:
        connection.execute(f'CREATE DATABASE "{scratch_name}" TEMPLATE template0')
    try:
        pg_restore_into(full_dump, scratch_dsn)
        yield scratch_dsn
    finally:
        with psycopg.connect(psycopg_dsn(admin_dsn), autocommit=True) as connection:
            connection.execute("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = %s", (scratch_name,))
            connection.execute(f'DROP DATABASE IF EXISTS "{scratch_name}"')


def _filter_course(dsn: str, course_id: str, schema: str | None = None) -> None:
    with (
        psycopg.connect(psycopg_dsn(dsn), **_schema_options(schema)) as connection,
        connection.transaction(),
    ):
        if connection.execute("SELECT 1 FROM courses WHERE id = %s", (course_id,)).fetchone() is None:
            raise ValueError("course does not exist in backup snapshot")
        tables = {row[0] for row in connection.execute(
            "SELECT tablename FROM pg_tables WHERE schemaname = current_schema()"
        )}
        if {"notebooks", "materials"}.issubset(tables):
            connection.execute("""
                DELETE FROM materials
                WHERE (notebook_id IS NOT NULL AND notebook_id NOT IN
                       (SELECT id FROM notebooks WHERE course_id = %s))
                   OR (notebook_id IS NULL AND (course_id IS NULL OR course_id <> %s))
            """, (course_id, course_id))
            connection.execute("DELETE FROM notebooks WHERE course_id IS NULL OR course_id <> %s", (course_id,))
        for table in ("cross_course_relations", "forest_jobs", "curriculum_imports"):
            if table in tables:
                connection.execute(f'DELETE FROM "{table}"')
        if "asset_migration_issues" in tables:
            connection.execute("DELETE FROM asset_migration_issues")
        connection.execute("DELETE FROM courses WHERE id <> %s", (course_id,))
        if {"assets", "notebook_assets"}.issubset(tables):
            connection.execute("""
                DELETE FROM assets
                WHERE id NOT IN (SELECT asset_id FROM notebook_assets)
                  AND id NOT IN (SELECT asset_id FROM materials WHERE asset_id IS NOT NULL)
                  AND id NOT IN (SELECT asset_id FROM notebook_attachments WHERE asset_id IS NOT NULL)
                  AND id NOT IN (SELECT asset_id FROM notebook_cover_assets)
            """)


@contextmanager
def _snapshot_database(root: Path, *, course_id: str | None) -> Iterator[tuple[Path, dict[str, Any]]]:
    snapshot = root / "database.dump"
    pg_dump_custom(settings.database_url, snapshot)
    if not course_id:
        yield snapshot, _collect_db_metadata(settings.database_url)
        return
    with _course_database(snapshot, settings.database_url) as course_dsn:
        schema = _current_schema(settings.database_url)
        _filter_course(course_dsn, course_id, schema)
        pg_dump_custom(course_dsn, snapshot)
        yield snapshot, _collect_db_metadata(course_dsn, schema=schema)


def _copy_files(data_dir: Path, root: Path, metadata: dict[str, Any]) -> tuple[list[dict], list[dict], list[dict], list[dict]]:
    originals_dir = data_dir / "originals"
    files: list[dict] = []
    unavailable_originals: list[dict] = []
    for name in metadata["original_refs"]:
        validate_original_name(name)
        source = originals_dir / name
        if source.is_symlink() or source.parent.is_symlink() or not source.is_file():
            unavailable_originals.append({"name": name, "status": "missing"})
            continue
        files.append({"name": name, "bytes": source.stat().st_size, "sha256": _sha256(source)})

    assets: list[dict] = []
    unavailable_assets: list[dict] = []
    for key in metadata["asset_refs"]:
        source = _asset_source_path(data_dir, key)
        if not source.is_file():
            unavailable_assets.append({"key": key, "status": "missing"})
            continue
        assets.append({"key": key, "bytes": source.stat().st_size, "sha256": _sha256(source)})
    return files, unavailable_originals, assets, unavailable_assets


def create_backup_archive(data_dir: Path, destination: Path, *, course_id: str | None = None) -> dict:
    if destination.exists():
        raise FileExistsError(destination)
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="notebuddy-backup-") as temp:
        root = Path(temp)
        with _snapshot_database(root, course_id=course_id) as (dump, metadata):
            files, missing_originals, assets, missing_assets = _copy_files(data_dir, root, metadata)
            manifest = {
                "format": FORMAT_VERSION,
                "database_format": "postgresql-custom-v1",
                "created_at": datetime.now(UTC).isoformat(),
                "database_sha256": _sha256(dump),
                "course_count": metadata["course_count"],
                "material_count": metadata["material_count"],
                "courses": metadata["courses"],
                "original_refs": metadata["original_refs"],
                "asset_refs": metadata["asset_refs"],
                "originals": files,
                "unavailable_originals": missing_originals,
                "assets": assets,
                "unavailable_assets": missing_assets,
                "derived_indexes": "included in PostgreSQL custom dump",
            }
            with zipfile.ZipFile(destination, "w", compression=zipfile.ZIP_DEFLATED) as archive:
                archive.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
                archive.write(dump, "database.dump")
                for entry in files:
                    archive.write(data_dir / "originals" / entry["name"], f"originals/{entry['name']}")
                for entry in assets:
                    archive.write(_asset_source_path(data_dir, entry["key"]), f"resources/{entry['key']}")
    preview = preview_backup(destination)
    if not preview["valid"]:
        destination.unlink(missing_ok=True)
        raise ValueError("created PostgreSQL backup failed validation: " + "; ".join(preview["errors"]))
    return manifest


def _read_manifest(archive: zipfile.ZipFile) -> dict[str, Any]:
    try:
        manifest = json.loads(archive.read("manifest.json"))
    except (KeyError, json.JSONDecodeError) as exc:
        raise ValueError("backup manifest is missing or invalid") from exc
    if not isinstance(manifest, dict) or manifest.get("format") != FORMAT_VERSION:
        raise ValueError("unsupported backup format; only PostgreSQL backup packages are accepted")
    if manifest.get("database_format") != "postgresql-custom-v1":
        raise ValueError("backup database is not a PostgreSQL custom-format dump")
    for group, key, prefix in (("originals", "name", "originals/"), ("assets", "key", "resources/")):
        entries = manifest.get(group)
        if not isinstance(entries, list):
            raise TypeError(f"backup manifest {group} must be a list")
        seen: set[str] = set()
        for entry in entries:
            if not isinstance(entry, dict) or not isinstance(entry.get(key), str):
                raise TypeError(f"backup manifest contains an invalid {group} entry")
            member = entry[key]
            if member in seen:
                raise ValueError(f"backup manifest contains duplicate {group} entries")
            seen.add(member)
            validate_archive_member(prefix + member)
            if not entry.get("sha256") or not isinstance(entry.get("bytes"), int):
                raise ValueError(f"backup manifest contains an unsafe {group} entry")
            if group == "originals":
                validate_original_name(member)
            elif ("\\" in member or ":" in member or Path(member).is_absolute()
                  or ".." in Path(member).parts or len(Path(member).parts) < 2):
                raise ValueError("backup manifest contains an unsafe Asset storage key")
    return manifest


def _database_conflicts(manifest: dict[str, Any], dsn: str) -> list[str]:
    conflicts: list[str] = []
    try:
        with psycopg.connect(psycopg_dsn(dsn)) as connection:
            package_courses = {item["id"]: item["name"] for item in manifest.get("courses", [])}
            current_courses = dict(connection.execute("SELECT id, name FROM courses").fetchall())
    except Exception:
        return conflicts
    conflicts.extend(
        f"课程 ID 冲突：{course_id}（名称不同）"
        for course_id, name in package_courses.items()
        if course_id in current_courses and current_courses[course_id] != name
    )
    current_names = {name: course_id for course_id, name in current_courses.items()}
    conflicts.extend(
        f"课程名称冲突：{name}（已有不同 ID）"
        for course_id, name in package_courses.items()
        if name in current_names and current_names[name] != course_id
    )
    return conflicts[:50]


def _file_conflicts(manifest: dict[str, Any], originals_dir: Path) -> list[str]:
    conflicts = []
    for entry in manifest.get("originals", []):
        current = originals_dir / entry["name"]
        if current.is_file() and _sha256(current) != entry["sha256"]:
            conflicts.append(f"原文件同名但内容不同：{entry['name']}")
    return conflicts[:50]


def preview_backup(
    path: Path,
    *,
    current_database: str | None = None,
    current_files_dir: Path | None = None,
) -> dict:
    if not path.is_file() or path.stat().st_size > MAX_ARCHIVE_BYTES:
        raise ValueError("backup archive is missing or too large")
    with zipfile.ZipFile(path) as archive:
        infos = archive.infolist()
        if len(infos) > MAX_FILES:
            raise ValueError("backup contains too many files")
        names = [info.filename for info in infos]
        if len(names) != len(set(names)):
            raise ValueError("backup contains duplicate archive members")
        for info in infos:
            validate_archive_member(info.filename)
        manifest = _read_manifest(archive)
        errors: list[str] = []
        conflicts = _database_conflicts(manifest, current_database) if current_database else []
        if current_files_dir is not None:
            conflicts.extend(_file_conflicts(manifest, current_files_dir))
        try:
            database_hash, _ = _archive_sha256(archive, "database.dump")
        except KeyError as exc:
            raise ValueError("backup PostgreSQL dump is missing") from exc
        if database_hash != manifest.get("database_sha256"):
            errors.append("database hash mismatch")
        with tempfile.TemporaryDirectory(prefix="notebuddy-restore-preview-") as temp:
            dump = Path(temp) / "database.dump"
            with archive.open("database.dump") as source, dump.open("wb") as target:
                shutil.copyfileobj(source, target)
            try:
                listing = pg_restore_listing(dump)
                pg_restore_validate(dump)
                for required in ("TABLE public courses", "TABLE public materials"):
                    if required not in listing:
                        errors.append(f"PostgreSQL dump missing required schema object: {required}")
            except ValueError as exc:
                errors.append(str(exc))
        for group, prefix, key in (("originals", "originals/", "name"), ("assets", "resources/", "key")):
            entries = manifest.get(group, [])
            manifest_values = {item[key] for item in entries}
            archive_values = {
                name.removeprefix(prefix) for name in names
                if name.startswith(prefix) and not name.endswith("/")
            }
            for extra in sorted(archive_values - manifest_values):
                errors.append(f"unlisted package file: {extra}")
            for missing in sorted(manifest_values - archive_values):
                errors.append(f"missing package file: {missing}")
            for entry in entries:
                member = prefix + entry[key]
                if member not in archive_values:
                    continue
                digest, size = _archive_sha256(archive, member)
                if size != entry["bytes"] or digest != entry["sha256"]:
                    errors.append(f"package file hash mismatch: {entry[key]}")
        if set(manifest.get("original_refs", [])) != {
            item["name"] for item in manifest.get("originals", [])
        } | {item["name"] for item in manifest.get("unavailable_originals", [])}:
            errors.append("PostgreSQL original references do not match the manifest")
        if set(manifest.get("asset_refs", [])) != {
            item["key"] for item in manifest.get("assets", [])
        } | {item["key"] for item in manifest.get("unavailable_assets", [])}:
            errors.append("PostgreSQL Asset references do not match the manifest")
        return {
            "valid": not errors,
            "format": manifest.get("format"),
            "database_format": manifest.get("database_format"),
            "created_at": manifest.get("created_at"),
            "course_count": manifest.get("course_count", 0),
            "material_count": manifest.get("material_count", 0),
            "original_count": len(manifest.get("originals", [])),
            "assets": manifest.get("assets", []),
            "asset_count": len(manifest.get("assets", [])),
            "total_bytes": (
                sum(int(item.get("bytes", 0)) for item in manifest.get("originals", []))
                + sum(int(item.get("bytes", 0)) for item in manifest.get("assets", []))
            ),
            "conflicts": conflicts,
            "errors": errors,
        }


def restore_backup_to_empty(path: Path, destination: Path) -> dict:
    preview = preview_backup(path)
    if not preview["valid"]:
        raise ValueError("backup failed validation: " + "; ".join(preview["errors"]))
    if destination.exists() and any(destination.iterdir()):
        raise FileExistsError("restore destination must be empty")
    destination.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(path) as archive:
        with archive.open("database.dump") as source, (destination / "database.dump").open("wb") as output:
            shutil.copyfileobj(source, output)
        for info in archive.infolist():
            if info.filename.startswith("originals/") and not info.is_dir():
                target = destination / info.filename
                target.parent.mkdir(parents=True, exist_ok=True)
                with archive.open(info) as source, target.open("wb") as output:
                    shutil.copyfileobj(source, output)
            elif info.filename.startswith("resources/") and not info.is_dir():
                target = destination / info.filename.removeprefix("resources/")
                target.parent.mkdir(parents=True, exist_ok=True)
                with archive.open(info) as source, target.open("wb") as output:
                    shutil.copyfileobj(source, output)
    return preview


def main() -> None:
    parser = argparse.ArgumentParser(description="Create, preview or extract a PostgreSQL NoteBuddy package")
    parser.add_argument("action", choices=("create", "preview", "restore"))
    parser.add_argument("path", type=Path)
    parser.add_argument("--data-dir", type=Path)
    parser.add_argument("--destination", type=Path)
    args = parser.parse_args()
    if args.action == "create":
        if args.data_dir is None:
            parser.error("create requires --data-dir")
        result = create_backup_archive(args.data_dir.resolve(), args.path.resolve())
        print(json.dumps(result, ensure_ascii=False, indent=2))
    elif args.action == "preview":
        print(json.dumps(preview_backup(
            args.path.resolve(), current_database=settings.database_url,
            current_files_dir=settings.originals_dir,
        ), ensure_ascii=False, indent=2))
    else:
        if args.destination is None:
            parser.error("restore requires --destination")
        print(json.dumps(restore_backup_to_empty(args.path.resolve(), args.destination.resolve()), ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
