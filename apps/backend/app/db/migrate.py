"""Versioned startup migration with a verified pre-upgrade checkpoint.

方言边界（ADR-0019 决定 4）：服务启动**默认仍自动迁移**，以保持本地开发与
`scripts/dev.ps1` 的自助建库行为；设置 `NOTEBOOK_AUTO_MIGRATE=false` 后启动只校验
版本是否对齐 head，不对齐则拒绝启动。生产部署应使用后者，迁移由独立命令执行。
PostgreSQL 迁移线尚未落地前，非 SQLite DSN 直接失败关闭，避免对服务端库做未审阅的操作。
"""

from __future__ import annotations

import os
from datetime import UTC, datetime
from pathlib import Path

from alembic import command
from alembic.config import Config
from alembic.runtime.migration import MigrationContext
from alembic.script import ScriptDirectory
from sqlalchemy import inspect, text

from app.core.config import settings
from app.db import models  # noqa: F401 - register tables
from app.db.checkpoint import create_checkpoint
from app.db.database import Base, engine

INITIAL_REVISION = "964d70a06320"
NOTEBOOK_COLUMNS = {
    "courses": {"notebook_order_revision", "last_opened_at"},
    "materials": {"chapter_order", "notebook_id"},
    "notes": {"material_id", "section_key", "section_order", "notebook_id", "tree_slot"},
}
PHASE_ONE_COLUMNS = {
    "courses": {"deleted_at"},
    "materials": {"content_hash", "deleted_at"},
    "processing_jobs": {
        "error_code", "attempt_count", "idempotency_key", "started_at",
        "finished_at", "heartbeat_at",
    },
}
TASK_LEASE_COLUMNS = {
    "processing_jobs": {"lease_token"},
    "asset_processing_jobs": {"lease_token"},
    "notebook_generation_jobs": {"lease_token"},
    "forest_jobs": {"lease_token"},
}
PHASE_TWO_COLUMNS = {
    "materials": {"parser_version", "document_warning"},
    "material_pages": {"location_type", "location_label", "stable_location_key", "extraction_method", "confidence", "is_active"},
    "page_blocks": {"object_id", "location_label", "extraction_method", "confidence", "warning"},
    "source_refs": {"status", "target_label", "parser_version"},
}
ASSET_COLUMNS = {
    "materials": {"asset_id"},
    "notebook_attachments": {"asset_id"},
}
PHASE_THREE_TABLES = {
    "conversations", "conversation_messages", "message_evidence",
    "knowledge_proposals", "knowledge_changes", "note_suggestions",
    "feedback", "backup_records", "provider_calls",
}
IDENTITY_TABLES = {"user_principals", "account_claims", "account_claim_items", "auth_inbox", "account_deletions", "user_system_policies", "user_daily_usage"}
FOREST_TABLES = {
    "forest_course_profiles", "curriculum_imports", "forest_jobs", "cross_course_relations",
}
MIGRATED_TABLES = PHASE_THREE_TABLES | FOREST_TABLES | IDENTITY_TABLES | {
    "notebooks", "notebook_reading_positions", "unbound_notebooks",
    "notebook_document_revisions", "notebook_attachments", "notebook_relations",
    "assets", "asset_migration_issues", "notebook_assets", "notebook_cover_assets",
    "notebook_revision_assets", "asset_processing_jobs", "asset_parse_results",
    "notebook_generation_jobs", "notebook_generation_candidates",
    "notebook_upload_batches", "notebook_generation_inputs",
    "document_parse_runs", "document_pages", "document_blocks", "document_sections",
    "document_chunks", "notebook_block_sources", "notebook_sections",
    "notebook_edit_suggestions",
    "file_processing_budgets", "provider_usage_reservations",
}
LEGACY_COLUMNS = {
    "materials": {"topic_title": "VARCHAR(200)"},
    "processing_jobs": {
        "phase": "VARCHAR(30) NOT NULL DEFAULT 'queued'",
        "web_search_status": "VARCHAR(30) NOT NULL DEFAULT 'not_started'",
    },
}


def _config() -> Config:
    return Config(str(Path(__file__).resolve().parents[2] / "alembic.ini"))


def auto_migrate_enabled() -> bool:
    """启动时是否自动迁移。默认启用，保持既有本地开发行为。"""
    value = os.getenv("NOTEBOOK_AUTO_MIGRATE", "true").strip().lower()
    return value not in {"0", "false", "no", "off"}


def check_database_version() -> str | None:
    """只校验版本是否对齐 head；不执行任何迁移。"""
    head = ScriptDirectory.from_config(_config()).get_current_head()
    current = _revision()
    if current != head:
        raise RuntimeError(
            "Database schema is not at head "
            f"(current={current!r}, head={head!r}); "
            "run the migration command before starting the service "
            "or set NOTEBOOK_AUTO_MIGRATE=true for local development"
        )
    return current


def _revision() -> str | None:
    with engine.connect() as connection:
        return MigrationContext.configure(connection).get_current_revision()


def _prepare_legacy_schema() -> None:
    """Bridge pre-Alembic databases to the frozen initial revision."""
    found = set(inspect(engine).get_table_names())
    if not found or found == {"alembic_version"}:
        return
    required = {table.name for table in Base.metadata.sorted_tables} - {
        "web_sources", "note_source_mappings", *MIGRATED_TABLES,
    }
    if not required.issubset(found):
        raise RuntimeError(f"Unsupported legacy schema; missing tables: {sorted(required - found)}")
    with engine.begin() as connection:
        for table, columns in LEGACY_COLUMNS.items():
            existing = {column["name"] for column in inspect(connection).get_columns(table)}
            for name, declaration in columns.items():
                if name not in existing:
                    connection.execute(text(f"ALTER TABLE {table} ADD COLUMN {name} {declaration}"))
    # Create only legacy bridge tables here. Phase three/four tables must be
    # created by their Alembic revision below, otherwise the revision would
    # attempt to create tables that this compatibility bridge already made.
    Base.metadata.create_all(
        engine,
        tables=[table for table in Base.metadata.sorted_tables if table.name not in MIGRATED_TABLES],
    )
    with engine.connect() as connection:
        inspector = inspect(connection)
        for table in Base.metadata.sorted_tables:
            if table.name in MIGRATED_TABLES:
                continue
            existing = {column["name"] for column in inspector.get_columns(table.name)}
            baseline = (
                {column.name for column in table.columns}
                - PHASE_ONE_COLUMNS.get(table.name, set())
                - PHASE_TWO_COLUMNS.get(table.name, set())
                - NOTEBOOK_COLUMNS.get(table.name, set())
                - ASSET_COLUMNS.get(table.name, set())
                - TASK_LEASE_COLUMNS.get(table.name, set())
            )
            if not baseline.issubset(existing):
                raise RuntimeError(f"Unsupported legacy columns in {table.name}: {sorted(baseline - existing)}")


def migrate_database() -> Path | None:
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    settings.originals_dir.mkdir(parents=True, exist_ok=True)
    settings.derived_dir.mkdir(parents=True, exist_ok=True)
    settings.backups_dir.mkdir(parents=True, exist_ok=True)
    if not settings.is_sqlite:
        raise RuntimeError(
            "PostgreSQL migration is managed separately; run `python -m app.db.pg_migrate upgrade head` "
            "before starting Backend"
        )
    config = _config()
    head = ScriptDirectory.from_config(config).get_current_head()
    database = settings.data_dir / "notebook.sqlite3"
    current = _revision() if database.exists() else None
    if current == head:
        return None
    if not auto_migrate_enabled():
        # 生产模式：只校验，不迁移；落后即拒绝启动。
        check_database_version()
    checkpoint = None
    if database.exists() and database.stat().st_size:
        suffix = datetime.now(UTC).strftime("%Y%m%dT%H%M%S%fZ")
        checkpoint = create_checkpoint(settings.data_dir, settings.backups_dir / f"pre-migration-{suffix}")
    if current is None and database.exists() and inspect(engine).get_table_names():
        _prepare_legacy_schema()
        command.stamp(config, INITIAL_REVISION)
    command.upgrade(config, "head")
    return checkpoint
