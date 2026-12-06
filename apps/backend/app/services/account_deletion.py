"""Recoverable self-service account deletion with ownership preflight and file ledger."""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from pathlib import Path

from sqlalchemy import delete, select, update
from sqlalchemy.orm import Session

from app.core.config import settings
from app.db.account_models import AccountClaim, AccountDeletion
from app.db.database import Base, SessionLocal
from app.db.identity_models import UserDailyUsage, UserPrincipal, UserSystemPolicy
from app.db.model_utils import new_id, utc_now
from app.db.models import Asset, Notebook, NotebookAttachment
from app.notes.assets import AssetUnavailable, storage_path
from app.notes.attachments import AttachmentRejected, attachment_path
from app.services.account_claim_manifest import build_account_claim_manifest
from app.services.errors import ApplicationError

_SYSTEM_TABLES = {
    "user_principals", "user_system_policies", "user_daily_usage",
    "account_claims", "account_claim_items", "auth_inbox", "account_deletions",
    "asset_migration_issues",
}


def request_account_deletion(db: Session, principal_id: str) -> AccountDeletion:
    principal = db.scalar(select(UserPrincipal).where(UserPrincipal.id == principal_id).with_for_update())
    if principal is None or principal.status == "retired":
        raise ApplicationError(404, "account not found")
    current = db.scalar(select(AccountDeletion).where(
        AccountDeletion.principal_id == principal_id,
        AccountDeletion.status.notin_(("completed", "cancelled")),
    ))
    if current is not None:
        return current
    if principal.status != "active":
        raise ApplicationError(409, "account lifecycle is already in progress")
    now = utc_now()
    principal.status = "frozen"
    principal.status_version += 1
    for table in Base.metadata.sorted_tables:
        if table.name in _SYSTEM_TABLES or "owner_id" not in table.c or "status" not in table.c:
            continue
        values = {"status": "cancelled"}
        if "error_code" in table.c:
            values["error_code"] = "account_deletion"
        if "error_message" in table.c:
            values["error_message"] = "账户注销已开始"
        if "finished_at" in table.c:
            values["finished_at"] = now
        if "updated_at" in table.c:
            values["updated_at"] = now
        db.execute(update(table).where(
            table.c.owner_id == principal_id, table.c.status == "pending",
        ).values(**values))
    deletion = AccountDeletion(
        id=new_id(), principal_id=principal.id, principal_version=principal.status_version,
        status="pending", created_at=now, updated_at=now,
    )
    db.add(deletion)
    db.commit()
    db.refresh(deletion)
    return deletion


def expire_old_anonymous_accounts(db: Session, *, now: datetime | None = None, limit: int = 50) -> int:
    policy = db.get(UserSystemPolicy, 1)
    if policy is None:
        return 0
    current_time = now or datetime.now(UTC)
    cutoff = current_time - timedelta(days=policy.anonymous_retention_days)
    candidates = db.scalars(select(UserPrincipal.id).where(
        UserPrincipal.kind == "anonymous",
        UserPrincipal.status == "active",
        UserPrincipal.last_seen_at < cutoff,
    ).order_by(UserPrincipal.last_seen_at, UserPrincipal.id).limit(limit)).all()
    started = 0
    for principal_id in candidates:
        try:
            request_account_deletion(db, principal_id)
            started += 1
        except ApplicationError:
            db.rollback()
    return started


def claim_next_account_deletion(db: Session) -> str | None:
    now = utc_now()
    deletion_id = db.scalar(select(AccountDeletion.id).where(
        (AccountDeletion.status.in_(("pending", "files_pending")))
        | ((AccountDeletion.status == "retryable") & (AccountDeletion.updated_at < now - timedelta(seconds=20)))
        | ((AccountDeletion.status == "processing") & (AccountDeletion.updated_at < now - timedelta(seconds=120))),
    ).order_by(AccountDeletion.updated_at, AccountDeletion.created_at, AccountDeletion.id)
      .with_for_update(skip_locked=True).limit(1))
    if deletion_id is None:
        return None
    changed = db.execute(update(AccountDeletion).where(
        AccountDeletion.id == deletion_id,
        AccountDeletion.status.in_(("pending", "retryable", "files_pending", "processing")),
    ).values(status="processing", updated_at=utc_now()))
    db.commit()
    return deletion_id if changed.rowcount == 1 else None


def process_account_deletion(deletion_id: str) -> None:
    with SessionLocal() as db:
        deletion = db.get(AccountDeletion, deletion_id)
        if deletion is None or deletion.status != "processing":
            return
        try:
            if deletion.pending_files_json:
                _finish_files(db, deletion)
                return
            active_claim = db.scalar(select(AccountClaim.id).where(
                AccountClaim.status.notin_(("completed", "cancelled")),
                (AccountClaim.source_owner_id == deletion.principal_id)
                | (AccountClaim.target_owner_id == deletion.principal_id),
            ).limit(1))
            if active_claim:
                deletion.status = "manual_review"
                deletion.error_code = "active_account_claim"
                deletion.updated_at = utc_now()
                db.commit()
                return
            manifest = build_account_claim_manifest(db, source_owner_id=deletion.principal_id)
            if not manifest.ready:
                only_running_jobs = set(manifest.conflict_codes) == {"active_jobs_require_quiescence"}
                deletion.status = "retryable" if only_running_jobs else "manual_review"
                deletion.error_code = ",".join(manifest.conflict_codes)[:80]
                deletion.updated_at = utc_now()
                db.commit()
                return
            file_keys = _referenced_files(db, manifest.resource_ids)
            deletion.pending_files_json = json.dumps(file_keys, separators=(",", ":"))
            deletion.status = "processing"
            db.flush()
            for table in reversed(Base.metadata.sorted_tables):
                if table.name in _SYSTEM_TABLES:
                    continue
                ids = manifest.resource_ids.get(table.name, ())
                if not ids or len(table.primary_key.columns) != 1:
                    continue
                key = next(iter(table.primary_key.columns))
                db.execute(delete(table).where(key.in_(ids)))
            db.execute(delete(UserDailyUsage).where(UserDailyUsage.principal_id == deletion.principal_id))
            principal = db.get(UserPrincipal, deletion.principal_id)
            if principal is None or principal.status != "frozen" or principal.status_version != deletion.principal_version:
                raise ApplicationError(409, "account lifecycle changed during deletion")
            principal.status = "retired"
            principal.status_version += 1
            db.commit()
            deletion = db.get(AccountDeletion, deletion_id)
            if deletion is not None:
                _finish_files(db, deletion)
        except Exception:
            db.rollback()
            current = db.get(AccountDeletion, deletion_id)
            if current is not None and current.status == "processing":
                current.status = "retryable"
                current.error_code = "deletion_retryable"
                current.updated_at = utc_now()
                db.commit()


def _referenced_files(db: Session, resource_ids: dict[str, tuple[str, ...]]) -> list[str]:
    files: set[str] = set()
    for asset_id in resource_ids.get("assets", ()):
        asset = db.get(Asset, asset_id)
        if asset is None:
            continue
        try:
            path = storage_path(asset)
        except AssetUnavailable:
            continue
        files.add(_relative_path(path))
    for notebook_id in resource_ids.get("notebooks", ()):
        notebook = db.get(Notebook, notebook_id)
        row = db.execute(select(Base.metadata.tables["notebook_cover_assets"]).where(
            Base.metadata.tables["notebook_cover_assets"].c.notebook_id == notebook_id,
        )).mappings().first()
        if row is not None:
            asset = db.get(Asset, row["asset_id"])
            if asset is not None:
                try:
                    files.add(_relative_path(storage_path(asset)))
                except AssetUnavailable:
                    pass
    for attachment_id in resource_ids.get("notebook_attachments", ()):
        attachment = db.get(NotebookAttachment, attachment_id)
        if attachment is None:
            continue
        try:
            path = attachment_path(attachment)
        except AttachmentRejected:
            continue
        if path.is_file():
            files.add(_relative_path(path))
    return sorted(files)


def _relative_path(path: Path) -> str:
    resolved = path.resolve()
    root = settings.data_dir.resolve()
    if not resolved.is_relative_to(root):
        raise ApplicationError(409, "account file path escapes the configured data directory")
    return resolved.relative_to(root).as_posix()


def _finish_files(db: Session, deletion: AccountDeletion) -> None:
    paths = json.loads(deletion.pending_files_json or "[]")
    root = settings.data_dir.resolve()
    for relative in paths:
        target = (root / relative).resolve()
        if not target.is_relative_to(root):
            raise ApplicationError(409, "account deletion file ledger contains an unsafe path")
        target.unlink(missing_ok=True)
    deletion.status = "completed"
    deletion.error_code = None
    deletion.completed_at = deletion.updated_at = datetime.now(UTC)
    db.commit()
