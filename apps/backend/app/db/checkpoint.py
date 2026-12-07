"""Verifiable PostgreSQL checkpoints used before migrations and destructive actions."""

from __future__ import annotations

import argparse
import hashlib
import json
import shutil
from datetime import UTC, datetime
from pathlib import Path

import psycopg

from app.core.config import settings
from app.db.postgres_tools import (
    pg_dump_custom,
    pg_restore_listing,
    pg_restore_validate,
    psycopg_dsn,
)


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def referenced_original_names(connection: psycopg.Connection, *, include_removed: bool = True) -> set[str]:
    """Read source files referenced by business records in the connected PG database."""
    names: set[str] = set()
    suffix = "" if include_removed else " WHERE deleted_at IS NULL"
    names.update(row[0] for row in connection.execute("SELECT stored_filename FROM materials" + suffix)
                 if isinstance(row[0], str) and row[0])
    names.update(row[0] for row in connection.execute(
        "SELECT stored_filename FROM curriculum_imports WHERE stored_filename IS NOT NULL"
    ) if isinstance(row[0], str) and row[0])
    return names


def referenced_asset_keys(connection: psycopg.Connection) -> set[str]:
    return {row[0] for row in connection.execute(
        "SELECT storage_key FROM assets WHERE state NOT IN ('deleted','missing')"
    ) if isinstance(row[0], str) and row[0]}


def validate_original_name(name: str) -> None:
    if not isinstance(name, str) or not name or name in {".", ".."} or any(
        character in name for character in ("/", "\\", ":")
    ) or Path(name).name != name:
        raise ValueError("Unsafe stored filename in database")


def _copy_asset_key(data_dir: Path, destination: Path, key: str) -> dict:
    if (not isinstance(key, str) or not key or Path(key).is_absolute()
            or "\\" in key or ":" in key or ".." in Path(key).parts):
        raise ValueError("Unsafe asset storage key in database")
    source_root = data_dir.resolve()
    candidate = source_root / key
    source = candidate.resolve()
    if not source.is_relative_to(source_root):
        raise ValueError(f"Asset path is unsafe: {key}")
    current = candidate
    while current != source_root:
        if current.is_symlink():
            raise ValueError(f"Asset path contains a symlink: {key}")
        current = current.parent
    if not source.is_file():
        raise FileNotFoundError(key)
    target = destination / key
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.exists():
        if (not target.is_file() or target.stat().st_size != source.stat().st_size
                or _sha256(target) != _sha256(source)):
            raise FileExistsError(target)
    else:
        shutil.copy2(source, target)
    return {"key": key, "bytes": target.stat().st_size, "sha256": _sha256(target)}


def create_checkpoint(data_dir: Path, destination: Path, *, database_url: str | None = None) -> Path:
    """Dump PostgreSQL in custom format and copy referenced originals/assets."""
    dsn = database_url or settings.database_url
    if destination.exists():
        raise FileExistsError(destination)
    destination.mkdir(parents=True)
    try:
        dump = destination / "database.dump"
        pg_dump_custom(dsn, dump)
        with psycopg.connect(psycopg_dsn(dsn)) as connection:
            names = sorted(referenced_original_names(connection))
            asset_keys = sorted(referenced_asset_keys(connection))
        originals = destination / "originals"
        originals.mkdir()
        files = []
        missing_originals = []
        for name in names:
            validate_original_name(name)
            source = data_dir / "originals" / name
            if source.is_symlink() or source.parent.is_symlink():
                raise ValueError(f"Original path is unsafe: {name}")
            if not source.is_file():
                missing_originals.append({"name": name, "status": "missing"})
                continue
            target = originals / name
            shutil.copy2(source, target)
            files.append({"name": name, "bytes": target.stat().st_size, "sha256": _sha256(target)})
        assets = []
        missing_assets = []
        for key in asset_keys:
            try:
                assets.append(_copy_asset_key(data_dir, destination, key))
            except FileNotFoundError:
                missing_assets.append({"key": key, "status": "missing"})
        manifest = {
            "format": 2,
            "database_format": "postgresql-custom-v1",
            "created_at": datetime.now(UTC).isoformat(),
            "database_sha256": _sha256(dump),
            "database_listing_sha256": hashlib.sha256(pg_restore_listing(dump).encode()).hexdigest(),
            "originals": files,
            "assets": assets,
            "unavailable_originals": missing_originals,
            "unavailable_assets": missing_assets,
        }
        (destination / "manifest.json").write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        verify_checkpoint(destination)
        return destination
    except Exception:
        shutil.rmtree(destination)
        raise


def verify_checkpoint(checkpoint: Path) -> dict:
    manifest = json.loads((checkpoint / "manifest.json").read_text(encoding="utf-8"))
    dump = checkpoint / "database.dump"
    if (manifest.get("format") != 2 or manifest.get("database_format") != "postgresql-custom-v1"
            or _sha256(dump) != manifest.get("database_sha256")):
        raise ValueError("Checkpoint PostgreSQL dump hash mismatch")
    listing = pg_restore_listing(dump)
    pg_restore_validate(dump)
    if hashlib.sha256(listing.encode()).hexdigest() != manifest.get("database_listing_sha256"):
        raise ValueError("Checkpoint PostgreSQL dump listing mismatch")
    recorded_names = {entry["name"] for entry in manifest.get("originals", [])}
    recorded_names.update(entry["name"] for entry in manifest.get("unavailable_originals", []))
    for name in recorded_names:
        validate_original_name(name)
    for entry in manifest.get("originals", []):
        path = checkpoint / "originals" / entry["name"]
        if not path.is_file() or path.stat().st_size != entry["bytes"] or _sha256(path) != entry["sha256"]:
            raise ValueError(f"Checkpoint original hash mismatch: {entry['name']}")
    for entry in manifest.get("assets", []):
        key = entry["key"]
        if (not isinstance(key, str) or not key or Path(key).is_absolute()
                or "\\" in key or ":" in key or ".." in Path(key).parts):
            raise ValueError("Unsafe asset storage key in checkpoint manifest")
        path = (checkpoint / key).resolve()
        if (not path.is_relative_to(checkpoint.resolve()) or not path.is_file()
                or path.stat().st_size != entry["bytes"] or _sha256(path) != entry["sha256"]):
            raise ValueError(f"Checkpoint asset hash mismatch: {key}")
    return manifest


def restore_checkpoint(checkpoint: Path, destination: Path) -> None:
    """Extract a validated DB dump and files; restoring into PG is always explicit."""
    manifest = verify_checkpoint(checkpoint)
    if destination.exists() and any(destination.iterdir()):
        raise FileExistsError(destination)
    destination.mkdir(parents=True, exist_ok=True)
    shutil.copy2(checkpoint / "database.dump", destination / "database.dump")
    shutil.copytree(checkpoint / "originals", destination / "originals", dirs_exist_ok=True)
    for entry in manifest.get("assets", []):
        key = entry["key"]
        target = destination / key
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(checkpoint / key, target)


def main() -> None:
    parser = argparse.ArgumentParser(description="Create, verify or restore a NoteBuddy PostgreSQL checkpoint")
    parser.add_argument("action", choices=("create", "verify", "restore"))
    parser.add_argument("path", type=Path, help="Checkpoint directory")
    parser.add_argument("--data-dir", type=Path)
    parser.add_argument("--destination", type=Path)
    args = parser.parse_args()
    if args.action == "create":
        if args.data_dir is None:
            parser.error("create requires --data-dir")
        create_checkpoint(args.data_dir.resolve(), args.path.resolve())
    elif args.action == "verify":
        verify_checkpoint(args.path.resolve())
    else:
        if args.destination is None:
            parser.error("restore requires --destination")
        restore_checkpoint(args.path.resolve(), args.destination.resolve())
    print(f"{args.action} verified: {args.path.resolve()}")


if __name__ == "__main__":
    main()
