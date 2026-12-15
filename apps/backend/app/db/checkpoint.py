"""Verifiable PostgreSQL checkpoints for local operators and migrations."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import tempfile
import unicodedata
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path

import psycopg

from app.core.config import settings
from app.db.postgres_tools import (
    database_snapshot,
    pg_dump_custom,
    pg_restore_listing,
    pg_restore_validate,
)

MAX_EXPANDED_BYTES = 8 * 1024 * 1024 * 1024
MAX_MANIFEST_BYTES = 16 * 1024 * 1024
_DEVICE_NAMES = {"con", "prn", "aux", "nul", "conin$", "conout$"} | {
    f"{prefix}{number}" for prefix in ("com", "lpt") for number in "123456789¹²³"
}


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def referenced_original_names(connection: psycopg.Connection, *, include_removed: bool = True) -> set[str]:
    """Read source files referenced by business records in the connected PG database.

    When a Material is linked to an active Asset whose file moved to an
    owner-scoped Asset key (e.g. after account claim), the Asset key is
    authoritative in ``referenced_asset_keys()`` and the legacy ``originals/``
    copy is no longer required.
    """
    clauses = [
        (
            "(m.asset_id IS NULL OR NOT EXISTS ("
            "SELECT 1 FROM assets a WHERE a.id = m.asset_id AND a.state <> 'deleted' "
            "AND a.storage_key IS NOT NULL AND a.storage_key <> '' "
            "AND lower(a.storage_key) <> lower('originals/' || m.stored_filename)"
            "))"
        ),
    ]
    if not include_removed:
        clauses.append("m.deleted_at IS NULL")
    names = {row[0] for row in connection.execute(
        "SELECT m.stored_filename FROM materials m WHERE " + " AND ".join(clauses)
    ) if row[0]}
    names.update(row[0] for row in connection.execute(
        "SELECT stored_filename FROM curriculum_imports WHERE stored_filename IS NOT NULL"
    ) if row[0])
    return names


def referenced_asset_keys(connection: psycopg.Connection) -> set[str]:
    return {row[0] for row in connection.execute(
        "SELECT storage_key FROM assets WHERE state <> 'deleted'"
    ) if row[0]}


def referenced_legacy_attachment_keys(connection: psycopg.Connection) -> set[str]:
    keys = set()
    for notebook_id, filename in connection.execute(
        "SELECT notebook_id, stored_filename FROM notebook_attachments WHERE asset_id IS NULL"
    ):
        validate_original_name(filename)
        keys.add(f"notebooks/{notebook_id}/images/{filename}")
    return keys


def canonical_backup_path(name: str) -> str:
    """Accept one portable representation of each regular file destination."""
    if not isinstance(name, str) or any(
        not part or part in {".", ".."} or part.endswith((" ", "."))
        or part.casefold() == ".env" or part.casefold().startswith(".env.")
        or part.split(".", 1)[0].rstrip(" ").casefold() in _DEVICE_NAMES
        or any(ord(char) < 32 or char in '\\:<>\"|?*' for char in part)
        for part in name.split("/")
    ):
        raise ValueError(f"unsafe archive path: {name!r}")
    return unicodedata.normalize("NFC", name).casefold()


def validate_original_name(name: str) -> None:
    canonical_backup_path(name)
    if "/" in name:
        raise ValueError("Unsafe stored filename in database")


def validate_asset_key(key: str) -> None:
    canonical_backup_path(key)
    parts = key.split("/")
    if not (
        (len(parts) == 2 and parts[0] == "originals")
        or (len(parts) == 3 and parts[0] in {"assets", "notebook-covers"})
        or (len(parts) == 4 and parts[0] == "notebooks" and parts[2] == "images")
        or (len(parts) == 5 and parts[0] == "owners" and parts[2] == "assets")
    ):
        raise ValueError(f"Unsafe Asset storage key: {key}")


def validate_avatar_key(key: str) -> None:
    canonical_backup_path(key)
    if not re.fullmatch(r"[0-9a-f]{32}\.webp", key):
        raise ValueError(f"Unsafe profile avatar storage key: {key}")


def backup_file_path(root: Path, name: str) -> Path:
    canonical_backup_path(name)
    if root.is_symlink() or root.is_junction():
        raise ValueError("Backup directory cannot be a link")
    for part in name.split("/"):
        root /= part
        if root.is_symlink() or root.is_junction():
            raise ValueError(f"Backup path contains a link: {name}")
    return root


def validate_backup_paths(names) -> None:
    """Check final output names, including case aliases and file/directory conflicts."""
    paths: dict[str, tuple[str, bool]] = {}
    for name in names:
        parts = name.split("/")
        for i in range(1, len(parts) + 1):
            prefix = "/".join(parts[:i])
            canonical = canonical_backup_path(prefix)
            entry = (prefix, i == len(parts))
            previous = paths.setdefault(canonical, entry)
            if previous != entry:
                raise ValueError(f"colliding backup destination: {name}")


def backup_payload(manifest: dict) -> dict[str, dict]:
    """Return the manifest's validated output paths and hash records."""
    files: dict[str, dict] = {}
    unavailable: set[str] = set()
    for group, key, prefix, validate in (
        ("originals", "name", "originals/", validate_original_name),
        ("assets", "key", "", validate_asset_key),
        ("avatars", "key", "profile-avatars/", validate_avatar_key),
    ):
        seen: set[str] = set()
        for section in (group, f"unavailable_{group}"):
            entries = manifest.get(section, [])
            if not isinstance(entries, list):
                raise TypeError(f"Invalid backup manifest section: {section}")
            for item in entries:
                if not isinstance(item, dict):
                    raise TypeError(f"Invalid backup manifest entry: {section}")
                name = item.get(key)
                validate(name)
                if name in seen:
                    raise ValueError(f"Duplicate backup manifest entry: {name}")
                seen.add(name)
                target = prefix + name
                if section != group:
                    if item.get("status") != "missing":
                        raise ValueError(f"Invalid unavailable file status: {name}")
                    unavailable.add(target)
                    continue
                size, digest = item.get("bytes"), item.get("sha256")
                if type(size) is not int or size < 0 or not isinstance(digest, str) or not re.fullmatch(
                    r"[0-9a-f]{64}", digest,
                ):
                    raise ValueError(f"Invalid backup manifest size or hash: {name}")
                previous = files.setdefault(target, item)
                if previous["sha256"] != digest or previous["bytes"] != size:
                    raise ValueError(f"colliding backup destination: {target}")
    validate_backup_paths(("manifest.json", "database.dump", *files, *unavailable))
    if unavailable.intersection(files):
        raise ValueError("A backup destination is both present and unavailable")
    return files


def backup_is_complete(manifest: dict) -> bool:
    return not (manifest.get("unavailable_originals") or manifest.get("unavailable_assets")
                or manifest.get("unavailable_avatars"))


def copy_backup_file(source, destination: Path, *, limit: int) -> tuple[str, int]:
    destination.parent.mkdir(parents=True, exist_ok=True)
    digest = hashlib.sha256()
    size = 0
    with destination.open("xb") as target:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            size += len(chunk)
            if size > limit:
                raise ValueError("Backup expanded size exceeds the limit")
            digest.update(chunk)
            target.write(chunk)
    return digest.hexdigest(), size


@contextmanager
def staged_backup_directory(destination: Path, *, allow_empty: bool = False):
    """Publish verified artifacts by a same-filesystem rename."""
    def check_destination():
        if destination.is_symlink() or destination.is_junction() or (
            destination.exists() and (not allow_empty or not destination.is_dir() or any(destination.iterdir()))
        ):
            raise FileExistsError(destination)

    check_destination()
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".notebuddy-stage-", dir=destination.parent) as temp:
        staging = Path(temp) / "payload"
        staging.mkdir()
        yield staging
        check_destination()
        if destination.is_dir():
            destination.rmdir()
        staging.rename(destination)


def stage_referenced_files(
    data_dir: Path, staging: Path, names: list[str], keys: list[str], legacy_attachments: set[str],
    avatar_keys: list[str] | None = None,
) -> dict:
    originals = {}
    assets = {}
    for name in names:
        validate_original_name(name)
        originals[f"originals/{name}"] = name
    for key in keys:
        validate_asset_key(key)
        assets[key] = key
    avatars = {}
    for key in avatar_keys or []:
        validate_avatar_key(key)
        avatars[f"profile-avatars/{key}"] = key
    targets = dict.fromkeys((*originals, *assets, *avatars))
    validate_backup_paths(("manifest.json", "database.dump", *targets))
    result = {"originals": [], "assets": [], "avatars": [], "unavailable_originals": [], "unavailable_assets": [], "unavailable_avatars": []}
    remaining = MAX_EXPANDED_BYTES - (staging / "database.dump").stat().st_size
    if remaining < 0:
        raise ValueError("Backup expanded size exceeds the limit")
    for path in targets:
        source = backup_file_path(data_dir, path)
        parts = path.split("/")
        if not source.is_file() and path in legacy_attachments:
            source = backup_file_path(data_dir, f"notebook-attachments/{parts[1]}/{parts[3]}")
        entries = [(group, field, values[path]) for group, field, values in (
            ("originals", "name", originals), ("assets", "key", assets), ("avatars", "key", avatars),
        ) if path in values]
        if not source.is_file():
            for group, field, name in entries:
                result[f"unavailable_{group}"].append({field: name, "status": "missing"})
            continue
        try:
            opened = source.open("rb")
        except FileNotFoundError:
            for group, field, name in entries:
                result[f"unavailable_{group}"].append({field: name, "status": "missing"})
            continue
        with opened:
            digest, size = copy_backup_file(opened, staging / path, limit=remaining)
        remaining -= size
        for group, field, name in entries:
            result[group].append({field: name, "bytes": size, "sha256": digest})
    return result


def create_checkpoint(data_dir: Path, destination: Path, *, database_url: str | None = None) -> Path:
    """Dump PostgreSQL and copy referenced originals/assets before publication."""
    dsn = database_url or settings.database_url
    with staged_backup_directory(destination) as staging:
        dump = staging / "database.dump"
        with database_snapshot(dsn) as (connection, snapshot):
            schema = connection.execute("SELECT current_schema()").fetchone()[0]
            if not schema:
                raise ValueError("PostgreSQL backup has no active business schema")
            names = sorted(referenced_original_names(connection))
            legacy_attachments = referenced_legacy_attachment_keys(connection)
            asset_keys = sorted(referenced_asset_keys(connection) | legacy_attachments)
            avatar_keys = sorted(row[0] for row in connection.execute(
                "SELECT storage_key FROM user_profile_avatars ORDER BY storage_key",
            ))
            pg_dump_custom(dsn, dump, schema=schema, snapshot=snapshot)
            payload = stage_referenced_files(data_dir, staging, names, asset_keys, legacy_attachments, avatar_keys)
        manifest = {
            "format": 2,
            "database_format": "postgresql-custom-v1",
            "created_at": datetime.now(UTC).isoformat(),
            "database_sha256": sha256_file(dump),
            "database_listing_sha256": hashlib.sha256(pg_restore_listing(dump).encode()).hexdigest(),
            "complete": backup_is_complete(payload),
            **payload,
        }
        (staging / "manifest.json").write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        verify_checkpoint(staging)
    return destination


def _checkpoint_manifest(checkpoint: Path) -> dict:
    path = backup_file_path(checkpoint, "manifest.json")
    if not path.is_file():
        raise ValueError("Checkpoint manifest is missing")
    with path.open("rb") as handle:
        content = handle.read(MAX_MANIFEST_BYTES + 1)
    if len(content) > MAX_MANIFEST_BYTES:
        raise ValueError("Checkpoint manifest exceeds the size limit")
    manifest = json.loads(content)
    if (not isinstance(manifest, dict) or manifest.get("format") != 2
            or manifest.get("database_format") != "postgresql-custom-v1"):
        raise ValueError("Unsupported PostgreSQL checkpoint format")
    manifest["complete"] = backup_is_complete(manifest)
    return manifest


def verify_checkpoint(checkpoint: Path) -> dict:
    manifest = _checkpoint_manifest(checkpoint)
    payload = backup_payload(manifest)
    dump = backup_file_path(checkpoint, "database.dump")
    if not dump.is_file():
        raise ValueError("Checkpoint PostgreSQL dump is missing")
    remaining = MAX_EXPANDED_BYTES - dump.stat().st_size
    if remaining < 0 or sum(item["bytes"] for item in payload.values()) > remaining:
        raise ValueError("Backup expanded size exceeds the limit")
    if sha256_file(dump) != manifest.get("database_sha256"):
        raise ValueError("Checkpoint PostgreSQL dump hash mismatch")
    listing = pg_restore_listing(dump)
    pg_restore_validate(dump)
    if hashlib.sha256(listing.encode()).hexdigest() != manifest.get("database_listing_sha256"):
        raise ValueError("Checkpoint PostgreSQL dump listing mismatch")
    for name, entry in payload.items():
        path = backup_file_path(checkpoint, name)
        if not path.is_file() or path.stat().st_size != entry["bytes"] or sha256_file(path) != entry["sha256"]:
            raise ValueError(f"Checkpoint file hash mismatch: {name}")
    return manifest


def restore_checkpoint(checkpoint: Path, destination: Path) -> None:
    """Copy manifest files to staging and verify that copy before publishing it."""
    manifest = _checkpoint_manifest(checkpoint)
    if not manifest["complete"]:
        raise ValueError("Checkpoint is incomplete: referenced files were unavailable")
    with staged_backup_directory(destination, allow_empty=True) as staging:
        (staging / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")
        paths = ("database.dump", *backup_payload(manifest))
        remaining = MAX_EXPANDED_BYTES
        for name in paths:
            file = backup_file_path(checkpoint, name)
            if not file.is_file():
                raise ValueError(f"Checkpoint file is missing: {name}")
            with file.open("rb") as source:
                _, size = copy_backup_file(source, staging / name, limit=remaining)
            remaining -= size
        verify_checkpoint(staging)


def main() -> None:
    parser = argparse.ArgumentParser(description="Create, verify or restore a NoteBuddy PostgreSQL checkpoint")
    parser.add_argument("action", choices=("create", "verify", "restore"))
    parser.add_argument("path", type=Path, nargs="?", help="Checkpoint directory")
    parser.add_argument("--data-dir", type=Path, default=settings.data_dir)
    parser.add_argument("--destination", type=Path)
    args = parser.parse_args()
    if args.action == "create":
        path = args.path or args.data_dir / "backups" / f"manual-{datetime.now(UTC):%Y%m%dT%H%M%S%fZ}"
        create_checkpoint(args.data_dir.resolve(), path.absolute())
        manifest = _checkpoint_manifest(path)
    elif args.path is None:
        parser.error(f"{args.action} requires a checkpoint directory")
    elif args.action == "verify":
        path = args.path
        manifest = verify_checkpoint(path)
    else:
        if args.destination is None:
            parser.error("restore requires --destination")
        path = args.destination
        restore_checkpoint(args.path, path)
        manifest = _checkpoint_manifest(path)
    print(f"{args.action} {'verified' if manifest['complete'] else 'incomplete'}: {path.absolute()}")


if __name__ == "__main__":
    main()
