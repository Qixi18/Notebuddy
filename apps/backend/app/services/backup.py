"""Verifiable PostgreSQL-only NoteBuddy backup packages."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import stat
import tempfile
import uuid
import zipfile
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import psycopg
from psycopg import sql
from sqlalchemy.engine import make_url

from app.core.config import settings
from app.db.checkpoint import (
    MAX_EXPANDED_BYTES,
    MAX_MANIFEST_BYTES,
    backup_is_complete,
    backup_payload,
    canonical_backup_path,
    copy_backup_file,
    referenced_asset_keys,
    referenced_legacy_attachment_keys,
    referenced_original_names,
    sha256_file,
    stage_referenced_files,
    staged_backup_directory,
    validate_backup_paths,
)
from app.db.postgres_tools import (
    database_snapshot,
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


# Explicit data scopes. In particular, ownership roots do not grant access to
# unbound content, foreign assets, background jobs, usage, or account records.
_COURSE_SCOPE = """
    WITH export_course AS (
        SELECT * FROM courses WHERE id = %s
    ), export_notebooks AS (
        SELECT n.* FROM notebooks n JOIN export_course c
          ON n.course_id = c.id AND n.owner_id = c.owner_id
    ), export_materials AS (
        SELECT m.* FROM materials m CROSS JOIN export_course c
        WHERE m.notebook_id IN (SELECT id FROM export_notebooks)
           OR (m.notebook_id IS NULL AND m.course_id = c.id)
    ), export_assets AS (
        SELECT a.* FROM assets a CROSS JOIN export_course c
        WHERE (a.id IN (SELECT asset_id FROM export_materials)
            OR a.id IN (SELECT asset_id FROM notebook_assets
                        WHERE is_owner AND notebook_id IN (SELECT id FROM export_notebooks))
            OR a.id IN (SELECT asset_id FROM notebook_attachments WHERE notebook_id IN (SELECT id FROM export_notebooks)))
          AND NOT EXISTS (
              SELECT 1 FROM notebook_assets link
              WHERE link.asset_id = a.id AND link.is_owner AND link.detached_at IS NULL
                AND link.notebook_id NOT IN (SELECT id FROM export_notebooks)
          )
          AND NOT EXISTS (
              SELECT 1 FROM materials m
              WHERE m.asset_id = a.id AND m.id NOT IN (SELECT id FROM export_materials)
          )
          AND NOT EXISTS (
              SELECT 1 FROM notebook_attachments attachment
              WHERE attachment.asset_id = a.id AND attachment.notebook_id NOT IN (SELECT id FROM export_notebooks)
          )
          AND (split_part(a.storage_key, '/', 1) <> 'owners' OR split_part(a.storage_key, '/', 2) = c.owner_id)
          AND (split_part(a.storage_key, '/', 1) NOT IN ('notebooks', 'notebook-covers')
               OR split_part(a.storage_key, '/', 2) IN (SELECT id FROM export_notebooks))
    ), export_runs AS (
        SELECT id FROM document_parse_runs WHERE asset_id IN (SELECT id FROM export_assets)
    ), export_pages AS (
        SELECT id FROM document_pages WHERE parse_run_id IN (SELECT id FROM export_runs)
    ), export_blocks AS (
        SELECT id FROM document_blocks WHERE parse_run_id IN (SELECT id FROM export_runs)
          AND page_id IN (SELECT id FROM export_pages)
    ), export_material_pages AS (
        SELECT id FROM material_pages WHERE material_id IN (SELECT id FROM export_materials)
    ), export_page_blocks AS (
        SELECT id FROM page_blocks WHERE page_id IN (SELECT id FROM export_material_pages)
    ), export_sources AS (
        SELECT id FROM source_refs WHERE page_block_id IN (SELECT id FROM export_page_blocks)
    ), export_nodes AS (
        SELECT id FROM knowledge_nodes WHERE course_id IN (SELECT id FROM export_course)
    ), export_notes AS (
        SELECT id FROM notes WHERE course_id IN (SELECT id FROM export_course)
          AND (notebook_id IS NULL OR notebook_id IN (SELECT id FROM export_notebooks))
          AND (knowledge_node_id IS NULL OR knowledge_node_id IN (SELECT id FROM export_nodes))
          AND (material_id IS NULL OR material_id IN (SELECT id FROM export_materials))
    ), export_conversations AS (
        SELECT id FROM conversations
        WHERE scope IS DISTINCT FROM 'global'
          AND (course_id IS NULL OR course_id IN (SELECT id FROM export_course))
          AND (notebook_id IS NULL OR notebook_id IN (SELECT id FROM export_notebooks))
          AND (course_id IS NOT NULL OR notebook_id IS NOT NULL)
          AND (note_id IS NULL OR note_id IN (SELECT id FROM export_notes))
    ), export_web_sources AS (
        SELECT id FROM web_sources
        WHERE (course_id IS NULL OR course_id IN (SELECT id FROM export_course))
          AND (notebook_id IS NULL OR notebook_id IN (SELECT id FROM export_notebooks))
          AND (material_id IS NULL OR material_id IN (SELECT id FROM export_materials))
          AND (knowledge_node_id IS NULL OR knowledge_node_id IN (SELECT id FROM export_nodes))
          AND (course_id IS NOT NULL OR notebook_id IS NOT NULL OR material_id IS NOT NULL)
    ), export_proposals AS (
        SELECT id FROM knowledge_proposals WHERE course_id IN (SELECT id FROM export_course)
          AND (material_id IS NULL OR material_id IN (SELECT id FROM export_materials))
          AND (target_node_id IS NULL OR target_node_id IN (SELECT id FROM export_nodes))
          AND (source_node_id IS NULL OR source_node_id IN (SELECT id FROM export_nodes))
    ), export_quizzes AS (
        SELECT id FROM quizzes WHERE course_id IN (SELECT id FROM export_course)
          AND (conversation_id IS NULL OR conversation_id IN (SELECT id FROM export_conversations))
          AND (material_id IS NULL OR material_id IN (SELECT id FROM export_materials))
    ), export_quiz_items AS (
        SELECT id FROM quiz_items WHERE quiz_id IN (SELECT id FROM export_quizzes)
          AND (knowledge_node_id IS NULL OR knowledge_node_id IN (SELECT id FROM export_nodes))
    )
"""

_COURSES = "SELECT id FROM export_course"
_NOTEBOOKS = "SELECT id FROM export_notebooks"
_ASSETS = "SELECT id FROM export_assets"
_NODES = "SELECT id FROM export_nodes"
_NOTES = "SELECT id FROM export_notes"
_SOURCES = "SELECT id FROM export_sources"
_CONVERSATIONS = "SELECT id FROM export_conversations"
_MESSAGES = f"SELECT id FROM conversation_messages WHERE conversation_id IN ({_CONVERSATIONS})"
_ROWS = {
    "user_principals": "SELECT * FROM user_principals WHERE id IN (SELECT owner_id FROM export_course)",
    "courses": "SELECT * FROM export_course",
    "notebooks": "SELECT * FROM export_notebooks",
    "materials": f"""
        SELECT (jsonb_populate_record(NULL::materials, to_jsonb(m) || jsonb_build_object(
            'course_id', CASE WHEN m.course_id IN ({_COURSES}) THEN m.course_id END,
            'asset_id', CASE WHEN m.asset_id IN ({_ASSETS}) THEN m.asset_id END
        ))).* FROM export_materials m
    """,
    "assets": f"""
        SELECT (jsonb_populate_record(NULL::assets, to_jsonb(a) || jsonb_build_object(
            'upload_batch_id', CASE WHEN a.upload_batch_id IN (
                SELECT id FROM notebook_upload_batches WHERE notebook_id IN ({_NOTEBOOKS})
            ) THEN a.upload_batch_id END
        ))).* FROM export_assets a
    """,
    "notebook_attachments": f"""
        SELECT (jsonb_populate_record(NULL::notebook_attachments, to_jsonb(a) || jsonb_build_object(
            'course_id', CASE WHEN a.course_id IN ({_COURSES}) THEN a.course_id END
        ))).* FROM notebook_attachments a WHERE a.notebook_id IN ({_NOTEBOOKS})
           AND (a.asset_id IS NULL OR a.asset_id IN ({_ASSETS}))
    """,
}

# Remaining content is selected by scoped parent IDs. Keep this list explicit:
# adopting a new table requires deciding which records and dependencies belong here.
_ROW_FILTERS = {
    "forest_course_profiles": f"course_id IN ({_COURSES})",
    "notebook_relations": f"source_notebook_id IN ({_NOTEBOOKS}) AND target_notebook_id IN ({_NOTEBOOKS})",
    "notebook_relation_suppressions": f"left_notebook_id IN ({_NOTEBOOKS}) AND right_notebook_id IN ({_NOTEBOOKS})",
    "notebook_reading_positions": f"notebook_id IN ({_NOTEBOOKS})",
    "notebook_document_revisions": f"notebook_id IN ({_NOTEBOOKS})",
    "notebook_assets": f"notebook_id IN ({_NOTEBOOKS}) AND asset_id IN ({_ASSETS})",
    "notebook_cover_assets": f"notebook_id IN ({_NOTEBOOKS}) AND asset_id IN ({_ASSETS})",
    "notebook_revision_assets": f"notebook_id IN ({_NOTEBOOKS}) AND asset_id IN ({_ASSETS})",
    "notebook_upload_batches": f"notebook_id IN ({_NOTEBOOKS})",
    "notebook_sections": f"notebook_id IN ({_NOTEBOOKS}) AND (course_id IS NULL OR course_id IN ({_COURSES}))",
    "notebook_edit_suggestions": f"notebook_id IN ({_NOTEBOOKS})",
    "notebook_block_sources": f"""
        notebook_id IN ({_NOTEBOOKS}) AND parse_run_id IN (SELECT id FROM export_runs)
        AND document_block_id IN (SELECT id FROM export_blocks)
    """,
    "document_parse_runs": "id IN (SELECT id FROM export_runs)",
    "document_pages": "id IN (SELECT id FROM export_pages)",
    "document_blocks": "id IN (SELECT id FROM export_blocks)",
    "document_sections": "parse_run_id IN (SELECT id FROM export_runs)",
    "document_chunks": f"parse_run_id IN (SELECT id FROM export_runs) AND asset_id IN ({_ASSETS})",
    "material_pages": "id IN (SELECT id FROM export_material_pages)",
    "page_blocks": "id IN (SELECT id FROM export_page_blocks)",
    "source_refs": f"id IN ({_SOURCES})",
    "knowledge_nodes": f"id IN ({_NODES})",
    "knowledge_edges": f"course_id IN ({_COURSES}) AND source_node_id IN ({_NODES}) AND target_node_id IN ({_NODES})",
    "knowledge_node_source_refs": f"knowledge_node_id IN ({_NODES}) AND source_ref_id IN ({_SOURCES})",
    "knowledge_proposals": "id IN (SELECT id FROM export_proposals)",
    "knowledge_changes": f"""
        course_id IN ({_COURSES})
        AND (proposal_id IS NULL OR proposal_id IN (SELECT id FROM export_proposals))
        AND (node_id IS NULL OR node_id IN ({_NODES}))
    """,
    "web_sources": "id IN (SELECT id FROM export_web_sources)",
    "notes": f"id IN ({_NOTES})",
    "note_revisions": f"note_id IN ({_NOTES})",
    "note_source_mappings": f"note_id IN ({_NOTES}) AND source_ref_id IN ({_SOURCES})",
    "note_source_refs": f"note_id IN ({_NOTES}) AND source_ref_id IN ({_SOURCES})",
    "note_suggestions": f"note_id IN ({_NOTES})",
    "retrieval_chunks": f"course_id IN ({_COURSES}) AND page_block_id IN (SELECT id FROM export_page_blocks)",
    "conversations": f"id IN ({_CONVERSATIONS})",
    "conversation_messages": f"id IN ({_MESSAGES})",
    "message_evidence": f"""
        message_id IN ({_MESSAGES}) AND (source_ref_id IS NULL OR source_ref_id IN ({_SOURCES}))
        AND (web_source_id IS NULL OR web_source_id IN (SELECT id FROM export_web_sources))
    """,
    "quizzes": "id IN (SELECT id FROM export_quizzes)",
    "quiz_items": "id IN (SELECT id FROM export_quiz_items)",
    "quiz_attempts": "quiz_id IN (SELECT id FROM export_quizzes) AND item_id IN (SELECT id FROM export_quiz_items)",
    "review_artifacts": f"course_id IN ({_COURSES}) AND (conversation_id IS NULL OR conversation_id IN ({_CONVERSATIONS}))",
}


def _collect_db_metadata(connection: psycopg.Connection) -> dict[str, Any]:
    courses = connection.execute("SELECT id, name FROM courses ORDER BY id").fetchall()
    legacy_attachments = referenced_legacy_attachment_keys(connection)
    return {
        "database_schema": connection.execute("SELECT current_schema()").fetchone()[0],
        "course_count": connection.execute("SELECT count(*) FROM courses WHERE deleted_at IS NULL").fetchone()[0],
        "material_count": connection.execute("SELECT count(*) FROM materials WHERE deleted_at IS NULL").fetchone()[0],
        "courses": [{"id": row[0], "name": row[1]} for row in courses],
        "original_refs": sorted(referenced_original_names(connection)),
        "asset_refs": sorted(referenced_asset_keys(connection) | legacy_attachments),
        "avatar_refs": sorted(row[0] for row in connection.execute(
            "SELECT storage_key FROM user_profile_avatars ORDER BY storage_key",
        )),
        "legacy_attachments": legacy_attachments,
    }


@contextmanager
def _course_database() -> Iterator[str]:
    """Use an empty scratch database so foreign rows never enter the export."""
    admin_dsn = os.getenv(ADMIN_DATABASE_URL, "").strip()
    if not admin_dsn:
        raise RuntimeError(f"{ADMIN_DATABASE_URL} is required for course-scoped PostgreSQL exports")
    admin = make_url(admin_dsn)
    scratch_name = f"notebuddy_export_{uuid.uuid4().hex[:16]}"
    scratch_dsn = admin.set(database=scratch_name).render_as_string(hide_password=False)
    scratch = sql.Identifier(scratch_name)
    with psycopg.connect(psycopg_dsn(admin_dsn), autocommit=True) as connection:
        connection.execute(sql.SQL("CREATE DATABASE {} TEMPLATE template0").format(scratch))
    try:
        yield scratch_dsn
    finally:
        with psycopg.connect(psycopg_dsn(admin_dsn), autocommit=True) as connection:
            connection.execute(sql.SQL("DROP DATABASE {} WITH (FORCE)").format(scratch))


def _copy_course_data(source: psycopg.Connection, dsn: str, course_id: str, schema: str) -> None:
    tables = {row[0] for row in source.execute(
        "SELECT tablename FROM pg_tables WHERE schemaname = %s", (schema,),
    )}
    if source.execute("SELECT 1 FROM courses WHERE id = %s", (course_id,)).fetchone() is None:
        raise ValueError("course does not exist in backup snapshot")
    if source.execute(_COURSE_SCOPE + """
        SELECT 1 FROM export_materials m WHERE EXISTS (
            SELECT 1 FROM materials other
            WHERE lower(m.stored_filename) = lower(other.stored_filename)
              AND other.id NOT IN (SELECT id FROM export_materials)
        ) OR EXISTS (
            SELECT 1 FROM curriculum_imports i WHERE lower(m.stored_filename) = lower(i.stored_filename)
        ) OR EXISTS (
            SELECT 1 FROM assets a WHERE lower(a.storage_key) = lower('originals/' || m.stored_filename)
              AND a.id NOT IN (SELECT id FROM export_assets)
        )
    """, (course_id,)).fetchone():
        raise ValueError("Course backup has an original filename shared outside the selected course")
    rows = {**_ROWS, **{table: f'SELECT * FROM "{table}" WHERE {predicate}'
                       for table, predicate in _ROW_FILTERS.items()}}
    with psycopg.connect(psycopg_dsn(dsn)) as target, source.cursor() as src, target.cursor() as dst:
        target.execute(sql.SQL("SET LOCAL search_path TO {}").format(sql.Identifier(schema)))
        target.execute("SET LOCAL DateStyle TO ISO")
        target.execute("SET LOCAL IntervalStyle TO postgres")
        if "alembic_version" in tables:
            with src.copy("COPY alembic_version TO STDOUT") as data, dst.copy("COPY alembic_version FROM STDIN") as out:
                for chunk in data:
                    out.write(chunk)
        if "user_system_policies" in tables:
            dst.execute(
                "INSERT INTO user_system_policies (id, updated_at) VALUES (1, %s) ON CONFLICT DO NOTHING",
                (datetime.now(UTC).replace(tzinfo=None),),
            )
        for table, query in rows.items():
            if table not in tables:
                continue
            read = sql.SQL("COPY ({} {}) TO STDOUT").format(sql.SQL(_COURSE_SCOPE), sql.SQL(query))
            write = sql.SQL("COPY {} FROM STDIN").format(sql.Identifier(table))
            with src.copy(read, (course_id,)) as data, dst.copy(write) as out:
                for chunk in data:
                    out.write(chunk)


def _snapshot_database(root: Path, course_id: str | None) -> dict[str, Any]:
    destination = root / "database.dump"
    source_dsn = settings.database_url
    with database_snapshot(source_dsn) as (source, snapshot):
        schema = source.execute("SELECT current_schema()").fetchone()[0]
        if not schema:
            raise ValueError("PostgreSQL backup has no active business schema")
        if not course_id:
            pg_dump_custom(source_dsn, destination, schema=schema, snapshot=snapshot)
            return _collect_db_metadata(source)
        source.execute("SET LOCAL DateStyle TO ISO")
        source.execute("SET LOCAL IntervalStyle TO postgres")
        schema_dump = root / "schema.dump"
        pg_dump_custom(source_dsn, schema_dump, schema=schema, snapshot=snapshot, schema_only=True)
        with _course_database() as dsn:
            pg_restore_into(schema_dump, dsn, section="pre-data")
            _copy_course_data(source, dsn, course_id, schema)
            pg_restore_into(schema_dump, dsn, section="post-data")
            pg_dump_custom(dsn, destination, schema=schema)
            with psycopg.connect(psycopg_dsn(dsn)) as target:
                target.execute(sql.SQL("SET LOCAL search_path TO {}").format(sql.Identifier(schema)))
                return _collect_db_metadata(target)


def create_backup_archive(data_dir: Path, destination: Path, *, course_id: str | None = None) -> dict:
    if destination.exists() or destination.is_symlink():
        raise FileExistsError(destination)
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".notebuddy-backup-", dir=destination.parent) as temp:
        root = Path(temp)
        metadata = _snapshot_database(root, course_id)
        payload = stage_referenced_files(
            data_dir, root, metadata["original_refs"], metadata["asset_refs"], metadata.pop("legacy_attachments"),
            metadata.pop("avatar_refs", []),
        )
        dump = root / "database.dump"
        manifest = {
            "format": FORMAT_VERSION,
            "database_format": "postgresql-custom-v1",
            "created_at": datetime.now(UTC).isoformat(),
            "database_sha256": sha256_file(dump),
            **metadata,
            **payload,
            "complete": backup_is_complete(payload),
            "derived_indexes": "included in PostgreSQL custom dump",
        }
        archive_path = root / "backup.zip"
        with zipfile.ZipFile(archive_path, "x", compression=zipfile.ZIP_DEFLATED) as archive:
            archive.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
            archive.write(dump, "database.dump")
            for member, target in _package_files(manifest).items():
                archive.write(root / target, member)
        preview = preview_backup(archive_path)
        if not preview["valid"]:
            raise ValueError("created PostgreSQL backup failed validation: " + "; ".join(preview["errors"]))
        if os.name == "nt":
            archive_path.rename(destination)
        else:
            os.link(archive_path, destination)
    return manifest


def _read_manifest(archive: zipfile.ZipFile) -> tuple[dict[str, Any], dict[str, dict]]:
    try:
        info = archive.getinfo("manifest.json")
        if info.file_size > MAX_MANIFEST_BYTES:
            raise ValueError("Backup manifest exceeds the size limit")
        with archive.open(info) as source:
            data = source.read(MAX_MANIFEST_BYTES + 1)
        if len(data) > MAX_MANIFEST_BYTES:
            raise ValueError("Backup manifest exceeds the size limit")
        manifest = json.loads(data)
    except (KeyError, json.JSONDecodeError) as exc:
        raise ValueError("backup manifest is missing or invalid") from exc
    if not isinstance(manifest, dict) or manifest.get("format") != FORMAT_VERSION:
        raise ValueError("unsupported backup format; only PostgreSQL backup packages are accepted")
    if manifest.get("database_format") != "postgresql-custom-v1":
        raise ValueError("backup database is not a PostgreSQL custom-format dump")
    payload = backup_payload(manifest)
    for references, available, key in (
        ("original_refs", "originals", "name"), ("asset_refs", "assets", "key"),
        ("avatar_refs", "avatars", "key"),
    ):
        if available == "avatars" and references not in manifest:
            continue  # Older v3 packages predate account profile media.
        refs = manifest.get(references)
        if not isinstance(refs, list) or any(not isinstance(ref, str) for ref in refs):
            raise ValueError(f"Invalid backup manifest references: {references}")
        entries = manifest.get(available, []) + manifest.get(f"unavailable_{available}", [])
        if set(refs) != {item[key] for item in entries} or len(refs) != len(set(refs)):
            raise ValueError(f"PostgreSQL references do not match the manifest: {references}")
    return manifest, payload


def _package_files(manifest: dict) -> dict[str, str]:
    result = {f"originals/{item['name']}": f"originals/{item['name']}" for item in manifest.get("originals", [])}
    result.update({f"resources/{item['key']}": item["key"] for item in manifest.get("assets", [])})
    result.update({f"profile-avatars/{item['key']}": f"profile-avatars/{item['key']}" for item in manifest.get("avatars", [])})
    return result


def _database_conflicts(manifest: dict[str, Any], dsn: str) -> list[str]:
    try:
        with psycopg.connect(psycopg_dsn(dsn)) as connection:
            package_courses = {item["id"]: item["name"] for item in manifest.get("courses", [])}
            current_courses = dict(connection.execute("SELECT id, name FROM courses").fetchall())
    except Exception:
        return []
    conflicts = [
        f"课程 ID 冲突：{course_id}（名称不同）" for course_id, name in package_courses.items()
        if course_id in current_courses and current_courses[course_id] != name
    ]
    current_names = {name: course_id for course_id, name in current_courses.items()}
    conflicts.extend(
        f"课程名称冲突：{name}（已有不同 ID）" for course_id, name in package_courses.items()
        if name in current_names and current_names[name] != course_id
    )
    return conflicts[:50]


def _file_conflicts(manifest: dict[str, Any], originals_dir: Path) -> list[str]:
    conflicts = []
    for entry in manifest.get("originals", []):
        current = originals_dir / entry["name"]
        if current.is_file() and not current.is_symlink() and sha256_file(current) != entry["sha256"]:
            conflicts.append(f"原文件同名但内容不同：{entry['name']}")
    return conflicts[:50]


def _package_inventory(archive: zipfile.ZipFile) -> dict[str, zipfile.ZipInfo]:
    infos = archive.infolist()
    if len(infos) > MAX_FILES:
        raise ValueError("backup contains too many files")
    if sum(info.file_size for info in infos) > MAX_EXPANDED_BYTES:
        raise ValueError("Backup expanded size exceeds the limit")
    inventory = {}
    seen = set()
    for info in infos:
        canonical = canonical_backup_path(info.orig_filename)
        mode = stat.S_IFMT(info.external_attr >> 16)
        if info.is_dir() or mode not in {0, stat.S_IFREG}:
            raise ValueError(f"backup archive member is not a regular file: {info.filename}")
        if canonical in seen:
            raise ValueError("backup contains duplicate archive members")
        seen.add(canonical)
        inventory[info.filename] = info
    validate_backup_paths(inventory)
    return inventory


def _archive_sha256(archive, info, limit: int) -> tuple[str, int]:
    digest = hashlib.sha256()
    size = 0
    with archive.open(info) as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            size += len(chunk)
            if size > limit:
                raise ValueError("Backup expanded size exceeds the limit")
            digest.update(chunk)
    return digest.hexdigest(), size


def _validate_package(path: Path, staging: Path, *, extract: bool) -> tuple[dict, list[str]]:
    if not path.is_file() or path.stat().st_size > MAX_ARCHIVE_BYTES:
        raise ValueError("backup archive is missing or too large")
    with zipfile.ZipFile(path) as archive:
        inventory = _package_inventory(archive)
        manifest, payload = _read_manifest(archive)
        package_files = _package_files(manifest)
        expected = {"manifest.json", "database.dump", *package_files}
        errors = [f"unlisted package file: {name}" for name in sorted(inventory.keys() - expected)]
        errors.extend(
            f"missing package file: {name.removeprefix('originals/').removeprefix('resources/')}"
            for name in sorted(package_files.keys() - inventory.keys())
        )
        if "database.dump" not in inventory:
            raise ValueError("backup PostgreSQL dump is missing")
        dump = staging / "database.dump"
        remaining = MAX_EXPANDED_BYTES - inventory["manifest.json"].file_size
        with archive.open("database.dump") as source:
            digest, size = copy_backup_file(source, dump, limit=remaining)
        remaining -= size
        if digest != manifest.get("database_sha256"):
            errors.append("database hash mismatch")
        else:
            try:
                listing = pg_restore_listing(dump)
                pg_restore_validate(dump)
                schema = manifest.get("database_schema", "public")
                entries = {tuple(line.split(maxsplit=6)[3:6]) for line in listing.splitlines()}
                for table in ("courses", "materials"):
                    if ("TABLE", schema, table) not in entries:
                        errors.append(f"PostgreSQL dump missing required schema object: TABLE {schema} {table}")
            except ValueError as exc:
                errors.append(str(exc))
        written = set()
        for member, name in package_files.items():
            info = inventory.get(member)
            if info is None:
                continue
            if extract and name not in written:
                with archive.open(info) as source:
                    digest, size = copy_backup_file(source, staging / name, limit=remaining)
                written.add(name)
            else:
                digest, size = _archive_sha256(archive, info, remaining)
            remaining -= size
            if size != payload[name]["bytes"] or digest != payload[name]["sha256"]:
                errors.append(f"package file hash mismatch: {name}")
        return manifest, errors


def _preview_result(manifest: dict, errors: list[str], conflicts: list[str]) -> dict:
    originals = manifest.get("originals", [])
    assets = manifest.get("assets", [])
    return {
        "valid": not errors,
        "complete": not errors and backup_is_complete(manifest),
        "format": manifest.get("format"),
        "database_format": manifest.get("database_format"),
        "created_at": manifest.get("created_at"),
        "course_count": manifest.get("course_count", 0),
        "material_count": manifest.get("material_count", 0),
        "original_count": len(originals),
        "assets": assets,
        "asset_count": len(assets),
        "avatar_count": len(manifest.get("avatars", [])),
        "unavailable_originals": manifest.get("unavailable_originals", []),
        "unavailable_assets": manifest.get("unavailable_assets", []),
        "total_bytes": sum(item["bytes"] for item in (*originals, *assets)),
        "conflicts": conflicts,
        "errors": errors,
    }


def preview_backup(
    path: Path,
    *,
    current_database: str | None = None,
    current_files_dir: Path | None = None,
) -> dict:
    with tempfile.TemporaryDirectory(prefix="notebuddy-restore-preview-") as temp:
        manifest, errors = _validate_package(path, Path(temp), extract=False)
    conflicts = _database_conflicts(manifest, current_database) if current_database else []
    if current_files_dir is not None:
        conflicts.extend(_file_conflicts(manifest, current_files_dir))
    return _preview_result(manifest, errors, conflicts)


def restore_backup_to_empty(path: Path, destination: Path) -> dict:
    with staged_backup_directory(destination, allow_empty=True) as staging:
        manifest, errors = _validate_package(path, staging, extract=True)
        if errors:
            raise ValueError("backup failed validation: " + "; ".join(errors))
        if not backup_is_complete(manifest):
            raise ValueError("Backup is incomplete: referenced files were unavailable")
    return _preview_result(manifest, errors, [])


def main() -> None:
    parser = argparse.ArgumentParser(description="Create, preview or extract a PostgreSQL NoteBuddy package")
    parser.add_argument("action", choices=("create", "preview", "restore"))
    parser.add_argument("path", type=Path, nargs="?")
    parser.add_argument("--data-dir", type=Path, default=settings.data_dir)
    parser.add_argument("--destination", type=Path)
    args = parser.parse_args()
    if args.action == "create":
        path = args.path or args.data_dir / "backups" / f"manual-{datetime.now(UTC):%Y%m%dT%H%M%S%fZ}.notebuddy.zip"
        result = create_backup_archive(args.data_dir.resolve(), path.absolute())
    elif args.path is None:
        parser.error(f"{args.action} requires a package path")
    elif args.action == "preview":
        result = preview_backup(
            args.path.absolute(), current_database=settings.database_url,
            current_files_dir=settings.originals_dir,
        )
    else:
        if args.destination is None:
            parser.error("restore requires --destination")
        result = restore_backup_to_empty(args.path.absolute(), args.destination.absolute())
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
