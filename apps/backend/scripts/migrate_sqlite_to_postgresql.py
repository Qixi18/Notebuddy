"""Resume an explicitly mapped SQLite migration into a migrated PostgreSQL DB.

Run only after taking a source backup and applying the PostgreSQL Alembic head.
PowerShell example:
  $env:DATABASE_URL = 'postgresql+psycopg://...'
  python scripts/migrate_sqlite_to_postgresql.py --source data/notebook.sqlite3 `
    --source-data-dir data --target-data-dir data-pg `
    --owner-map migration-owners.json --manifest migration-manifest.json --dry-run

The target is never truncated or overwritten. Existing conflicting primary keys stop
the import. Files are copied by referenced storage key and checked by SHA-256.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import sqlite3
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from sqlalchemy import MetaData, Table, create_engine, inspect, select
from sqlalchemy.engine import Engine

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.core.config import settings  # noqa: E402
from app.db import models as _models  # noqa: F401,E402
from app.db.database import Base  # noqa: E402
from app.db.identity_models import UserPrincipal  # noqa: E402

_AUTH_TABLES = {
    "user_principals", "user_system_policies", "user_daily_usage", "account_claims",
    "account_claim_items", "auth_inbox", "account_deletions",
}
_NON_USER_TABLES = _AUTH_TABLES | {"asset_migration_issues"}


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _source_tables(connection: sqlite3.Connection) -> set[str]:
    return {row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")}


def _sqlite_snapshot_hash(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _owner_for_row(
    table_name: str,
    row: dict[str, Any],
    owner_map: dict[str, Any],
    *,
    source: sqlite3.Connection,
) -> str | None:
    explicit = row.get("owner_id")
    if explicit:
        principal_map = owner_map.get("__principal_ids__", {})
        if isinstance(principal_map, dict) and str(explicit) in principal_map:
            return str(principal_map[str(explicit)])
        return str(explicit)
    mapping = owner_map.get(table_name)
    key = str(row.get("id", ""))
    if isinstance(mapping, dict) and key in mapping:
        return str(mapping[key])
    if isinstance(mapping, str):
        return mapping
    # Inherit ownership for the two principal historical root relationships.
    if table_name in {"notebooks", "materials"} and row.get("course_id"):
        parent = source.execute(
            'SELECT owner_id FROM "courses" WHERE id = ?', (row["course_id"],),
        ).fetchone()
        if parent and parent[0]:
            return str(parent[0])
        course_map = owner_map.get("courses")
        if isinstance(course_map, dict) and str(row["course_id"]) in course_map:
            return str(course_map[str(row["course_id"])])
        if isinstance(course_map, str):
            return course_map
    if table_name == "assets":
        tables = _source_tables(source)
        if "notebook_assets" in tables:
            link_columns = {item[1] for item in source.execute('PRAGMA table_info("notebook_assets")')}
            active_filter = " AND detached_at IS NULL" if "detached_at" in link_columns else ""
            link = source.execute(
                f'SELECT notebook_id FROM "notebook_assets" WHERE asset_id = ?{active_filter} LIMIT 1',
                (row.get("id"),),
            ).fetchone()
            if link:
                notebook = source.execute(
                    'SELECT course_id, owner_id FROM "notebooks" WHERE id = ?', (link[0],),
                ).fetchone() if "notebooks" in tables else None
                if notebook:
                    if notebook[1]:
                        return str(notebook[1])
                    owner_id = _mapped_row_owner(owner_map, "notebooks", str(link[0]))
                    if not owner_id and notebook[0]:
                        owner_id = _mapped_row_owner(owner_map, "courses", str(notebook[0]))
                    if owner_id:
                        return owner_id
    return _inherit_related_owner(table_name, row, source, owner_map)


def _copy_rows(
    source: sqlite3.Connection, target: Engine, owner_ids: set[str], owner_map: dict[str, Any], *, dry_run: bool,
) -> dict[str, dict[str, Any]]:
    target_tables = set(inspect(target).get_table_names())
    source_tables = _source_tables(source)
    metadata = Base.metadata
    system_tables = _AUTH_TABLES | {"alembic_version", "sqlite_sequence"}
    unknown_tables = source_tables - set(metadata.tables) - system_tables
    if unknown_tables:
        raise RuntimeError("SQLite 包含尚未纳入迁移清单的表：" + ", ".join(sorted(unknown_tables)))
    missing_target_tables = (source_tables & set(metadata.tables)) - target_tables - _AUTH_TABLES
    if missing_target_tables:
        raise RuntimeError("PostgreSQL schema 缺少源业务表：" + ", ".join(sorted(missing_target_tables)))
    counts: dict[str, dict[str, Any]] = {}
    owners: dict[str, int] = {}
    with target.connect() as connection:
        for owner_id in owner_ids:
            owner = connection.execute(select(
                UserPrincipal.id, UserPrincipal.kind, UserPrincipal.status, UserPrincipal.status_version,
            ).where(UserPrincipal.id == owner_id)).mappings().one_or_none()
            if owner is None or owner["status"] != "active":
                raise RuntimeError(f"目标 PostgreSQL 中不存在 active 主体：{owner_id}")
            owners[owner_id] = owner["status_version"]

    for table in metadata.sorted_tables:
        name = table.name
        if name in _AUTH_TABLES or name not in source_tables:
            continue
        source_columns = {row[1] for row in source.execute(f'PRAGMA table_info("{name}")')}
        unsupported_columns = source_columns - set(table.columns.keys())
        if unsupported_columns:
            raise RuntimeError(f"表 {name} 存在未纳入迁移映射的旧字段：{', '.join(sorted(unsupported_columns))}")
        columns = [column.name for column in table.columns if column.name in source_columns]
        if not columns:
            continue
        pk = [column.name for column in table.primary_key.columns]
        if len(pk) != 1 or pk[0] not in columns:
            raise RuntimeError(f"表 {name} 的主键结构不受迁移工具支持")
        cursor = source.execute(f'SELECT {", ".join(chr(34) + c + chr(34) for c in columns)} FROM "{name}"')
        rows_copied = 0
        rows_seen = 0
        table_digest = hashlib.sha256()
        primary_keys: list[str] = []
        with target.begin() as connection:
            target_table = Table(name, MetaData(), autoload_with=connection)
            for record in cursor:
                row: dict[str, Any] = dict(zip(columns, record, strict=True))
                row_owner = _owner_for_row(name, row, owner_map, source=source)
                if "owner_id" in table.c and row_owner:
                    row["owner_id"] = row_owner
                if name == "assets" and row_owner and isinstance(row.get("storage_key"), str):
                    row["storage_key"] = (Path("owners") / row_owner / row["storage_key"]).as_posix()
                if "owner_id" in table.c and row.get("owner_id") is None:
                    raise RuntimeError(f"表 {name} 主键 {row[pk[0]]} 无 owner；owner-map 未明确声明归属")
                row_owner = row.get("owner_id") or row_owner
                if row_owner is not None and row_owner not in owners:
                    raise RuntimeError(f"表 {name} 包含未映射的 owner {row_owner}；拒绝迁移")
                if name not in _NON_USER_TABLES:
                    if row_owner is None:
                        raise RuntimeError(f"表 {name} 主键 {row[pk[0]]} 无法解析 owner；请补充逐主键 owner-map")
                    if row_owner not in owners:
                        raise RuntimeError(f"表 {name} 主键 {row[pk[0]]} 的 owner {row_owner} 未列入 owner-map")
                    _validate_row_relationships(name, table, row, row_owner, source, owner_map, owners)
                if (
                    "principal_version" in table.c
                    and row_owner in owners
                    and row.get("principal_version") is None
                ):
                    row["principal_version"] = owners[row_owner]
                table_digest.update(json.dumps(
                    row, ensure_ascii=True, sort_keys=True, default=str, separators=(",", ":"),
                ).encode())
                table_digest.update(b"\n")
                rows_seen += 1
                primary_keys.append(str(row[pk[0]]))
                exists = connection.execute(select(target_table.c[pk[0]]).where(
                    target_table.c[pk[0]] == row[pk[0]],
                )).first()
                if exists:
                    old = connection.execute(select(target_table).where(
                        target_table.c[pk[0]] == row[pk[0]],
                    )).mappings().one()
                    def canonical(column: str, value: Any) -> Any:
                        if value is None:
                            return None
                        target_type = target_table.c[column].type
                        if target_type.python_type is bool:
                            return bool(value)
                        if target_type.python_type is datetime:
                            parsed = value if isinstance(value, datetime) else datetime.fromisoformat(str(value))
                            if parsed.tzinfo is None:
                                parsed = parsed.replace(tzinfo=timezone.utc)
                            return parsed.astimezone(timezone.utc).isoformat()
                        if isinstance(value, memoryview):
                            return bytes(value)
                        return value
                    if any(canonical(key, old.get(key)) != canonical(key, value) for key, value in row.items()):
                        raise RuntimeError(f"表 {name} 主键 {row[pk[0]]} 与目标数据冲突；未覆盖")
                    continue
                if not dry_run:
                    connection.execute(target_table.insert().values(**row))
                rows_copied += 1
        counts[name] = {
            "inserted": rows_copied,
            "source_rows": rows_seen,
            "source_digest": table_digest.hexdigest(),
            "primary_keys_digest": hashlib.sha256("\n".join(sorted(primary_keys)).encode()).hexdigest(),
        }
    return counts


def _copy_files(
    source_db: sqlite3.Connection, source_root: Path, target_root: Path,
    owner_map: dict[str, str], *, dry_run: bool,
) -> dict[str, Any]:
    paths: dict[str, str] = {}
    tables = _source_tables(source_db)
    if "assets" in tables:
        cols = {row[1] for row in source_db.execute('PRAGMA table_info("assets")')}
        if {"id", "storage_key"}.issubset(cols):
            query = 'SELECT id, storage_key' + (', owner_id' if "owner_id" in cols else '') + ' FROM assets WHERE storage_key IS NOT NULL'
            for record in source_db.execute(query):
                asset_id, storage_key, *source_owner = record
                if storage_key is None:
                    continue
                owner_id = _translate_principal(source_owner[0], owner_map) if source_owner else None
                if not owner_id:
                    link_columns = {item[1] for item in source_db.execute('PRAGMA table_info("notebook_assets")')} if "notebook_assets" in tables else set()
                    active_filter = " AND detached_at IS NULL" if "detached_at" in link_columns else ""
                    link = source_db.execute(
                        f'SELECT notebook_id FROM "notebook_assets" WHERE asset_id = ?{active_filter} LIMIT 1',
                        (asset_id,),
                    ).fetchone() if "notebook_assets" in tables else None
                    if link:
                        notebook = source_db.execute(
                            'SELECT course_id, owner_id FROM "notebooks" WHERE id = ?', (link[0],),
                        ).fetchone() if "notebooks" in tables else None
                        if notebook:
                            owner_id = _translate_principal(notebook[1], owner_map) or _mapped_row_owner(owner_map, "notebooks", str(link[0]))
                            if not owner_id and notebook[0]:
                                owner_id = _mapped_row_owner(owner_map, "courses", str(notebook[0]))
                    owner_id = owner_id or _mapped_row_owner(owner_map, "assets", str(asset_id))
                if not owner_id:
                    raise RuntimeError(f"Asset {asset_id} 文件没有明确 owner 映射")
                paths[str(storage_key)] = str(owner_id)
    if "notebook_attachments" in tables:
        cols = {row[1] for row in source_db.execute('PRAGMA table_info("notebook_attachments")')}
        if {"notebook_id", "stored_filename", "asset_id"}.issubset(cols):
            for notebook_id, filename in source_db.execute(
                    'SELECT notebook_id, stored_filename FROM notebook_attachments WHERE asset_id IS NULL',
                ):
                notebook = source_db.execute(
                    'SELECT course_id, owner_id FROM "notebooks" WHERE id = ?', (notebook_id,),
                ).fetchone() if "notebooks" in tables else None
                owner_id = (_translate_principal(notebook[1], owner_map) if notebook else None) or _mapped_row_owner(owner_map, "notebooks", str(notebook_id))
                if not owner_id and notebook and notebook[0]:
                    owner_id = _mapped_row_owner(owner_map, "courses", str(notebook[0]))
                owner_id = owner_id or _mapped_row_owner(owner_map, "notebook_attachments", f"{notebook_id}:{filename}")
                if not owner_id:
                    raise RuntimeError("旧版附件缺少 owner_id；owner-map 必须明确指定 notebook_attachments 或 notebooks 归属")
                paths[f"notebooks/{notebook_id}/images/{filename}"] = owner_id
    missing = copied = 0
    file_records: list[dict[str, str]] = []
    for relative, owner_id in sorted(paths.items()):
        raw_path = Path(relative)
        if raw_path.is_absolute() or any(part in {"", ".", ".."} for part in raw_path.parts):
            raise RuntimeError(f"发现不安全的数据库文件索引：{relative}")
        candidate = (source_root / relative).resolve()
        if not candidate.is_file() and relative.startswith("notebooks/") and "/images/" in relative:
            notebook_id, filename = relative.removeprefix("notebooks/").split("/images/", 1)
            legacy_relative = f"notebook-attachments/{notebook_id}/{filename}"
            legacy_candidate = (source_root / legacy_relative).resolve()
            if legacy_candidate.is_file():
                relative = legacy_relative
                candidate = legacy_candidate
        target_relative = Path("owners") / owner_id / relative
        destination = (target_root / target_relative).resolve()
        if not candidate.is_relative_to(source_root.resolve()) or not destination.is_relative_to(target_root.resolve()):
            raise RuntimeError("发现越界文件路径，停止迁移")
        if not candidate.is_file():
            missing += 1
            file_records.append({"source": relative, "owner_id": owner_id, "status": "missing"})
            continue
        if destination.exists():
            if not destination.is_file() or sha256(destination) != sha256(candidate):
                raise RuntimeError(f"目标文件内容冲突：{relative}；未覆盖")
            copied += 1
            file_records.append({"source": relative, "owner_id": owner_id, "target": target_relative.as_posix(), "sha256": sha256(candidate), "status": "verified-existing"})
            continue
        if not dry_run:
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(candidate, destination)
            if sha256(candidate) != sha256(destination):
                raise RuntimeError(f"文件复制校验失败：{relative}")
        copied += 1
        file_records.append({"source": relative, "owner_id": owner_id, "target": target_relative.as_posix(), "sha256": sha256(candidate), "status": "verified"})
    return {"copied_or_verified": copied, "missing": missing, "files": file_records}


def _review_signature(rows: dict[str, dict[str, Any]], files: dict[str, Any]) -> tuple[Any, ...]:
    row_signature = tuple(
        (name, stats["source_rows"], stats["source_digest"], stats["primary_keys_digest"])
        for name, stats in sorted(rows.items())
    )
    file_signature = tuple(sorted(
        (item.get("source"), item.get("owner_id"), item.get("sha256"), item.get("status") == "missing")
        for item in files["files"]
    ))
    return row_signature, file_signature


def _mapped_row_owner(owner_map: dict[str, Any], table: str, row_id: str) -> str | None:
    mapping = owner_map.get(table)
    if isinstance(mapping, dict):
        value = mapping.get(row_id)
        return str(value) if value else None
    return str(mapping) if isinstance(mapping, str) and mapping else None


def _translate_principal(owner_id: Any, owner_map: dict[str, Any]) -> str | None:
    if owner_id is None:
        return None
    principal_map = owner_map.get("__principal_ids__", {})
    if isinstance(principal_map, dict) and str(owner_id) in principal_map:
        return str(principal_map[str(owner_id)])
    return str(owner_id)


def _inherit_related_owner(
    table_name: str,
    row: dict[str, Any],
    source: sqlite3.Connection,
    owner_map: dict[str, Any],
    seen: set[tuple[str, str]] | None = None,
) -> str | None:
    tables = _source_tables(source)
    table = Base.metadata.tables.get(table_name)
    if table is None:
        return _mapped_row_owner(owner_map, table_name, str(row.get("id", "")))
    key = str(row.get("id", ""))
    visited = set(seen or ())
    marker = (table_name, key)
    if marker in visited:
        return None
    visited.add(marker)
    candidates: set[str] = set()
    for column in table.columns:
        if not column.foreign_keys:
            continue
        parent_ref = next(iter(column.foreign_keys)).column
        parent_table = parent_ref.table.name
        if parent_table in _NON_USER_TABLES or parent_table not in tables:
            continue
        parent_id = row.get(column.name)
        if parent_id is None:
            continue
        parent_columns = [item[1] for item in source.execute(f'PRAGMA table_info("{parent_table}")')]
        if parent_ref.name not in parent_columns:
            continue
        parent_values = source.execute(
            f'SELECT * FROM "{parent_table}" WHERE "{parent_ref.name}" = ?', (parent_id,),
        ).fetchone()
        if parent_values is None:
            continue
        parent = dict(zip(parent_columns, parent_values, strict=True))
        owner_id = _translate_principal(parent.get("owner_id"), owner_map) or _mapped_row_owner(owner_map, parent_table, str(parent.get("id", parent_id)))
        if not owner_id:
            owner_id = _inherit_related_owner(parent_table, parent, source, owner_map, visited)
        if owner_id:
            candidates.add(str(owner_id))
    if len(candidates) > 1:
        raise RuntimeError(f"表 {table_name} 主键 {key} 关联到多个主体，必须人工处理")
    if candidates:
        return next(iter(candidates))
    direct = _mapped_row_owner(owner_map, table_name, str(row.get("id", "")))
    if direct:
        return direct
    return None


def _validate_row_relationships(
    table_name: str,
    table: Table,
    row: dict[str, Any],
    row_owner: str,
    source: sqlite3.Connection,
    owner_map: dict[str, Any],
    owners: dict[str, int],
) -> None:
    tables = _source_tables(source)
    for column in table.columns:
        if not column.foreign_keys:
            continue
        parent_table = next(iter(column.foreign_keys)).column.table.name
        parent_id = row.get(column.name)
        if parent_id is None or parent_table not in tables:
            continue
        parent_columns = [item[1] for item in source.execute(f'PRAGMA table_info("{parent_table}")')]
        parent_key = next(iter(column.foreign_keys)).column.name
        if parent_key not in parent_columns:
            continue
        parent_values = source.execute(f'SELECT * FROM "{parent_table}" WHERE "{parent_key}" = ?', (parent_id,)).fetchone()
        if parent_values is None:
            raise RuntimeError(f"表 {table_name} 主键 {row.get(next(iter(table.primary_key.columns)).name)} 引用了不存在的 {parent_table} 行 {parent_id}")
        parent = dict(zip(parent_columns, parent_values, strict=True))
        if parent_table in _NON_USER_TABLES:
            continue
        parent_owner = _translate_principal(parent.get("owner_id"), owner_map) or _mapped_row_owner(owner_map, parent_table, str(parent.get("id", parent_id)))
        if not parent_owner:
            parent_owner = _inherit_related_owner(parent_table, parent, source, owner_map)
        if parent_owner is None:
            raise RuntimeError(f"表 {table_name} 的 {column.name}={parent_id} 无法解析归属")
        if parent_owner not in owners:
            raise RuntimeError(f"表 {table_name} 的关联 owner {parent_owner} 未列入 owner-map")
        if parent_owner != row_owner:
            raise RuntimeError(f"表 {table_name} 主键 {row.get(next(iter(table.primary_key.columns)).name)} 存在跨 owner 关联到 {parent_table} {parent_id}")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", required=True, type=Path, help="SQLite source database")
    parser.add_argument("--source-data-dir", required=True, type=Path, help="source files root")
    parser.add_argument("--target-data-dir", type=Path, default=settings.data_dir, help="destination files root")
    parser.add_argument("--owner-map", required=True, type=Path, help="JSON mapping of source table names with NULL owners to verified target principal IDs")
    parser.add_argument("--manifest", required=True, type=Path, help="durable JSON run manifest; reused to resume and compare a source snapshot")
    parser.add_argument("--dry-run", action="store_true", help="inventory conflicts without writing rows or files")
    args = parser.parse_args()
    database_url = os.getenv("DATABASE_URL", "").strip()
    if not database_url.startswith(("postgres://", "postgresql://", "postgresql+psycopg://")):
        parser.error("DATABASE_URL must point to PostgreSQL; SQLite is never an application target")
    if not args.source.is_file():
        parser.error("source SQLite database does not exist")
    if args.dry_run is False and os.getenv("NOTEBOOK_SQLITE_IMPORT_CONFIRM", "").strip() != "I_HAVE_A_BACKUP_AND_REVIEWED_DRY_RUN":
        parser.error("execution requires NOTEBOOK_SQLITE_IMPORT_CONFIRM=I_HAVE_A_BACKUP_AND_REVIEWED_DRY_RUN after reviewing --dry-run")
    try:
        owner_map = json.loads(args.owner_map.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        parser.error(f"cannot read owner map: {exc}")
    if not isinstance(owner_map, dict) or any(
        not isinstance(k, str) or not (
            (k == "__principal_ids__" and isinstance(v, dict) and all(
                isinstance(source_id, str) and isinstance(target_id, str) and bool(target_id)
                for source_id, target_id in v.items()
            ))
            or
            (isinstance(v, str) and v)
            or (isinstance(v, dict) and all(
                isinstance(row_id, str) and isinstance(owner_id, str) and bool(owner_id)
                for row_id, owner_id in v.items()
            ))
        ) for k, v in owner_map.items()
    ):
        parser.error("owner map values must be principal IDs or per-row ID-to-principal mappings")
    target = create_engine(database_url, pool_pre_ping=True)
    source = sqlite3.connect(f"file:{args.source.resolve().as_posix()}?mode=ro", uri=True)
    try:
        if "alembic_version" not in inspect(target).get_table_names():
            raise RuntimeError("target PostgreSQL schema is not migrated")
        target_owner_ids = {
            owner_id for table_name, value in owner_map.items()
            for owner_id in (value.values() if isinstance(value, dict) else [value])
            if table_name != "__principal_ids__"
        }
        principal_mapping = owner_map.get("__principal_ids__", {})
        if isinstance(principal_mapping, dict):
            target_owner_ids.update(principal_mapping.values())
        # Legacy principal IDs can already match PostgreSQL IDs and therefore
        # need no explicit remap. Include them in target validation as well.
        source_tables = _source_tables(source)
        for table_name in source_tables & set(Base.metadata.tables):
            source_columns = {row[1] for row in source.execute(f'PRAGMA table_info("{table_name}")')}
            if "owner_id" not in source_columns:
                continue
            for (source_owner_id,) in source.execute(
                f'SELECT DISTINCT owner_id FROM "{table_name}" WHERE owner_id IS NOT NULL',
            ):
                translated = _translate_principal(source_owner_id, owner_map)
                if translated:
                    target_owner_ids.add(translated)
        source_hash = _sqlite_snapshot_hash(args.source)
        reviewed = None
        if not args.dry_run:
            if not args.manifest.exists():
                raise RuntimeError("执行迁移前必须存在已审核 dry-run manifest；先对同一源库和 owner-map 运行 --dry-run")
            reviewed = json.loads(args.manifest.read_text(encoding="utf-8"))
            if reviewed.get("mode") != "dry-run" or reviewed.get("source_sha256") != source_hash or reviewed.get("source_owner_map") != owner_map:
                raise RuntimeError("当前源库或 owner-map 与已审核 dry-run 清单不符")

        # Inventory and compare before any writes. This also pins the reviewed
        # file hashes, which are not covered by the SQLite database checksum.
        inventory_rows = _copy_rows(source, target, target_owner_ids, owner_map, dry_run=True)
        inventory_files = _copy_files(source, args.source_data_dir, args.target_data_dir, owner_map, dry_run=True)
        if reviewed is not None and _review_signature(
            inventory_rows, inventory_files,
        ) != _review_signature(reviewed.get("tables", {}), reviewed.get("files", {"files": []})):
            raise RuntimeError("当前表/文件清单与已审核 dry-run manifest 不符；未写入数据")

        if args.dry_run:
            rows, files = inventory_rows, inventory_files
        else:
            rows = _copy_rows(source, target, target_owner_ids, owner_map, dry_run=False)
            files = _copy_files(source, args.source_data_dir, args.target_data_dir, owner_map, dry_run=False)
        result = {
            "format": 1,
            "source_database": str(args.source.resolve()),
            "source_sha256": source_hash,
            "source_owner_map": owner_map,
            "mode": "dry-run" if args.dry_run else "executed",
            "tables": rows,
            "files": files,
            "generated_at_utc": datetime.now(timezone.utc).isoformat(),
        }
        if args.manifest.exists():
            previous = json.loads(args.manifest.read_text(encoding="utf-8"))
            if previous.get("format") != result["format"] or previous.get("source_database") != result["source_database"] or previous.get("source_sha256") != source_hash or previous.get("source_owner_map") != owner_map:
                raise RuntimeError("migration manifest belongs to a different source or owner map")
        if not args.dry_run:
            execution_manifest = args.manifest.with_name(args.manifest.stem + ".execution" + args.manifest.suffix)
            execution_manifest.parent.mkdir(parents=True, exist_ok=True)
            temporary = execution_manifest.with_suffix(execution_manifest.suffix + ".tmp")
            temporary.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            temporary.replace(execution_manifest)
        print("SQLite to PostgreSQL migration inventory")
        for table, stats in sorted(rows.items()):
            action = "would copy" if args.dry_run else "copied"
            print(f"{table}: {stats['inserted']}/{stats['source_rows']} {action}; source SHA-256 {stats['source_digest']}; primary-key SHA-256 {stats['primary_keys_digest']}")
        print(f"files: {files['copied_or_verified']} {'would copy' if args.dry_run else 'copied or verified'}; missing referenced files: {files['missing']}")
        print(f"manifest: {(args.manifest if args.dry_run else args.manifest.with_name(args.manifest.stem + '.execution' + args.manifest.suffix)).resolve()}")
        if files["missing"]:
            raise RuntimeError("referenced files are missing; resolve them before cutover")
    finally:
        source.close()
        target.dispose()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
