"""Recoverable self-service account deletion with ownership preflight and file ledger."""

from __future__ import annotations

import json
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from threading import Event, Thread

from sqlalchemy import delete, func, or_, select, update
from sqlalchemy.orm import Session

from app.core.config import settings
from app.db.account_models import AccountClaim, AccountDeletion
from app.db.database import Base, SessionLocal
from app.db.identity_models import UserDailyUsage, UserPrincipal, UserSystemPolicy
from app.db.model_utils import new_id, utc_now
from app.db.models import Asset, CurriculumImport, Material, NotebookAttachment
from app.db.user_account_models import UserProfileAvatar
from app.notes.assets import AssetUnavailable, storage_path
from app.notes.attachments import AttachmentRejected, attachment_path
from app.services.account_claim_manifest import build_account_claim_manifest
from app.services.errors import ApplicationError
from app.services.user_usage import original_file_path

_SYSTEM_TABLES = {
    "user_principals", "user_system_policies", "user_daily_usage",
    "account_claims", "account_claim_items", "auth_inbox", "account_deletions",
    "asset_migration_issues",
}


@dataclass(frozen=True, slots=True)
class AccountDeletionLease:
    deletion_id: str
    lease_token: str


def request_account_deletion(db: Session, principal_id: str) -> AccountDeletion:
    principal = db.scalar(select(UserPrincipal).where(UserPrincipal.id == principal_id)
                          .with_for_update().execution_options(populate_existing=True))
    if principal is None or principal.status == "retired":
        raise ApplicationError(404, "account not found")
    return _request_locked_account_deletion(db, principal)


def _request_locked_account_deletion(db: Session, principal: UserPrincipal) -> AccountDeletion:
    current = db.scalar(select(AccountDeletion).where(
        AccountDeletion.principal_id == principal.id,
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
            table.c.owner_id == principal.id, table.c.status == "pending",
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
    if current_time.tzinfo is not None:
        current_time = current_time.astimezone(UTC).replace(tzinfo=None)
    cutoff = current_time - timedelta(days=policy.anonymous_retention_days)
    inactive_anonymous = (
        UserPrincipal.kind == "anonymous",
        UserPrincipal.status == "active",
        UserPrincipal.last_seen_at < cutoff,
    )
    candidates = db.scalars(select(UserPrincipal.id).where(*inactive_anonymous)
                            .order_by(UserPrincipal.last_seen_at, UserPrincipal.id).limit(limit)).all()
    started = 0
    for principal_id in candidates:
        principal = db.scalar(select(UserPrincipal).where(
            UserPrincipal.id == principal_id, *inactive_anonymous,
        ).with_for_update(skip_locked=True).execution_options(populate_existing=True))
        if principal is None:
            continue
        try:
            _request_locked_account_deletion(db, principal)
            started += 1
        except ApplicationError:
            db.rollback()
    return started


def claim_next_account_deletion(db: Session) -> AccountDeletionLease | None:
    now = utc_now()
    deletion_id = db.scalar(select(AccountDeletion.id).where(
        (AccountDeletion.status.in_(("pending", "files_pending")))
        | ((AccountDeletion.status == "retryable") & (AccountDeletion.updated_at < now - timedelta(seconds=20)))
        | ((AccountDeletion.status == "processing") & (
            or_(
                AccountDeletion.lease_until.is_(None),
                AccountDeletion.lease_until < now,
            )
        )),
    ).order_by(AccountDeletion.updated_at, AccountDeletion.created_at, AccountDeletion.id)
      .with_for_update(skip_locked=True).limit(1))
    if deletion_id is None:
        return None
    # The lease makes a long deletion exclusive: a second worker only reclaims it
    # after the lease expires, never while the first worker still holds it.
    lease_token = str(uuid.uuid4())
    changed = db.execute(update(AccountDeletion).where(
        AccountDeletion.id == deletion_id,
        AccountDeletion.status.in_(("pending", "retryable", "files_pending", "processing")),
        or_(
            AccountDeletion.lease_token.is_(None),
            AccountDeletion.lease_until.is_(None),
            AccountDeletion.lease_until < now,
        ),
    ).values(
        status="processing", lease_token=lease_token,
        lease_until=now + timedelta(seconds=120), updated_at=now,
    ))
    if changed.rowcount != 1:
        db.rollback()
        return None
    db.commit()
    return AccountDeletionLease(deletion_id, lease_token)


def _heartbeat_deletion(deletion_id: str, lease_token: str, stop: Event, lost: Event) -> None:
    while not stop.wait(30):
        try:
            with SessionLocal() as db:
                refreshed = db.execute(update(AccountDeletion).where(
                    AccountDeletion.id == deletion_id,
                    AccountDeletion.status == "processing",
                    AccountDeletion.lease_token == lease_token,
                    AccountDeletion.lease_until > utc_now(),
                ).values(lease_until=utc_now() + timedelta(seconds=120), updated_at=utc_now()))
                db.commit()
            if refreshed.rowcount != 1:
                lost.set()
                return
        except Exception:
            lost.set()
            return


def _finish_deletion(
    db: Session,
    deletion_id: str,
    lease_token: str,
    *,
    status: str,
    error_code: str | None = None,
) -> bool:
    """CAS the next lifecycle state so a stale worker cannot overwrite it."""
    now = utc_now()
    changed = db.execute(update(AccountDeletion).where(
        AccountDeletion.id == deletion_id,
        AccountDeletion.status == "processing",
        AccountDeletion.lease_token == lease_token,
        AccountDeletion.lease_until > now,
    ).values(
        status=status,
        error_code=error_code,
        updated_at=now,
        completed_at=now if status == "completed" else None,
        lease_token=None,
        lease_until=None,
    ))
    db.commit()
    return changed.rowcount == 1


def process_account_deletion(deletion_id: str, lease_token: str) -> None:
    stop = Event()
    lost = Event()
    heartbeat = Thread(
        target=_heartbeat_deletion,
        args=(deletion_id, lease_token, stop, lost),
        name=f"deletion-lease-{deletion_id[:8]}",
        daemon=True,
    )
    heartbeat.start()
    try:
        _run_deletion(deletion_id, lease_token, lost)
    finally:
        stop.set()
        heartbeat.join(timeout=1)


def _run_deletion(deletion_id: str, lease_token: str, lease_lost: Event) -> None:
    with SessionLocal() as db:
        if lease_lost.is_set():
            return
        now = utc_now()
        claimed = db.execute(update(AccountDeletion).where(
            AccountDeletion.id == deletion_id,
            AccountDeletion.status == "processing",
            AccountDeletion.lease_token == lease_token,
            AccountDeletion.lease_until > now,
        ).values(lease_until=now + timedelta(seconds=120), updated_at=now))
        if claimed.rowcount != 1:
            db.rollback()
            lease_lost.set()
            return
        deletion = db.get(AccountDeletion, deletion_id)
        if (
            deletion is None
            or deletion.status != "processing"
            or deletion.lease_token != lease_token
        ):
            return
        try:
            if deletion.pending_files_json:
                _finish_files(db, deletion, lease_token, lease_lost)
                return
            active_claims = db.scalars(select(AccountClaim.status).where(
                AccountClaim.status.notin_(("completed", "cancelled")),
                (AccountClaim.source_owner_id == deletion.principal_id)
                | (AccountClaim.target_owner_id == deletion.principal_id),
            )).all()
            if active_claims:
                blocked_claim = "blocked" in active_claims
                finished = _finish_deletion(
                    db, deletion_id, lease_token,
                    status="blocked" if blocked_claim else "retryable",
                    error_code="blocked_account_claim" if blocked_claim else "active_account_claim",
                )
                if not finished:
                    lease_lost.set()
                return
            manifest = build_account_claim_manifest(db, source_owner_id=deletion.principal_id)
            if not manifest.ready:
                only_running_jobs = set(manifest.conflict_codes) == {"active_jobs_require_quiescence"}
                finished = _finish_deletion(
                    db, deletion_id, lease_token,
                    status="retryable" if only_running_jobs else "blocked",
                    error_code=",".join(manifest.conflict_codes)[:80],
                )
                if not finished:
                    lease_lost.set()
                return
            file_keys = _referenced_files(db, manifest.resource_ids)
            deletion.pending_files_json = json.dumps(file_keys, separators=(",", ":"))
            deletion.status = "processing"
            # Hold the lease across the destructive batch.
            lease_refresh = db.execute(update(AccountDeletion).where(
                AccountDeletion.id == deletion_id,
                AccountDeletion.status == "processing",
                AccountDeletion.lease_token == lease_token,
                AccountDeletion.lease_until > utc_now(),
            ).values(lease_until=utc_now() + timedelta(seconds=120), updated_at=utc_now()))
            if lease_refresh.rowcount != 1 or lease_lost.is_set():
                raise ApplicationError(409, "account deletion lease was lost")
            db.flush()
            for table in reversed(Base.metadata.sorted_tables):
                if table.name in _SYSTEM_TABLES:
                    continue
                ids = manifest.resource_ids.get(table.name, ())
                if not ids or len(table.primary_key.columns) != 1:
                    continue
                if lease_lost.is_set():
                    raise ApplicationError(409, "account deletion lease was lost")
                key = next(iter(table.primary_key.columns))
                db.execute(delete(table).where(key.in_(ids)))
            db.execute(delete(UserDailyUsage).where(UserDailyUsage.principal_id == deletion.principal_id))
            if lease_lost.is_set():
                raise ApplicationError(409, "account deletion lease was lost")
            live_lease = db.execute(update(AccountDeletion).where(
                AccountDeletion.id == deletion_id,
                AccountDeletion.status == "processing",
                AccountDeletion.lease_token == lease_token,
                AccountDeletion.lease_until > utc_now(),
            ).values(updated_at=utc_now()))
            if live_lease.rowcount != 1:
                lease_lost.set()
                raise ApplicationError(409, "account deletion lease was lost")
            principal = db.get(UserPrincipal, deletion.principal_id)
            if principal is None or principal.status != "frozen" or principal.status_version != deletion.principal_version:
                raise ApplicationError(409, "account lifecycle changed during deletion")
            principal.status = "retired"
            principal.status_version += 1
            db.commit()
            deletion = db.get(AccountDeletion, deletion_id)
            if deletion is not None:
                _finish_files(db, deletion, lease_token, lease_lost)
        except Exception:
            db.rollback()
            if not lease_lost.is_set():
                finished = _finish_deletion(
                    db, deletion_id, lease_token,
                    status="retryable", error_code="deletion_retryable",
                )
                if not finished:
                    lease_lost.set()


def _referenced_files(db: Session, resource_ids: dict[str, tuple[str, ...]]) -> list[str]:
    files: set[str] = set()
    for avatar_id in resource_ids.get("user_profile_avatars", ()):
        avatar = db.get(UserProfileAvatar, avatar_id)
        if avatar is None:
            continue
        try:
            from app.services.user_account_settings import avatar_file_for_deletion

            path = avatar_file_for_deletion(avatar.storage_key)
        except ValueError:
            continue
        if path.is_file():
            files.add(_relative_path(path))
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
    material_ids = resource_ids.get("materials", ())
    curriculum_ids = resource_ids.get("curriculum_imports", ())
    original_names = db.scalars(select(Material.stored_filename).where(
        Material.id.in_(material_ids), Material.asset_id.is_(None),
    ).union(select(CurriculumImport.stored_filename).where(CurriculumImport.id.in_(curriculum_ids))))
    for name in original_names:
        path = original_file_path(name)
        if path is not None:
            files.add(_relative_path(path))

    # Historic data can contain more than one row referencing the same original.
    # Compare normalized names on Windows as well as exact legacy keys.
    original_keys = {key for key in files if Path(key).parent == Path("originals")}
    if original_keys:
        names = {Path(key).name.lower() for key in original_keys}
        asset_keys = db.scalars(select(func.lower(Asset.storage_key)).where(
            Asset.id.not_in(resource_ids.get("assets", ())),
            func.lower(Asset.storage_key).in_(key.lower() for key in original_keys),
        ))
        materials = select(func.lower(Material.stored_filename)).where(
            Material.id.not_in(material_ids), func.lower(Material.stored_filename).in_(names),
        )
        imports = select(func.lower(CurriculumImport.stored_filename)).where(
            CurriculumImport.id.not_in(curriculum_ids), func.lower(CurriculumImport.stored_filename).in_(names),
        )
        shared = set(asset_keys) | {f"originals/{name}" for name in db.scalars(materials.union(imports))}
        files.difference_update(key for key in original_keys if key.lower() in shared)
    return sorted(files)


def _relative_path(path: Path) -> str:
    resolved = path.resolve()
    root = settings.data_dir.resolve()
    if not resolved.is_relative_to(root):
        raise ApplicationError(409, "account file path escapes the configured data directory")
    return resolved.relative_to(root).as_posix()


def _finish_files(db: Session, deletion: AccountDeletion, lease_token: str, lease_lost: Event) -> None:
    paths = json.loads(deletion.pending_files_json or "[]")
    root = settings.data_dir.resolve()
    for relative in paths:
        if lease_lost.is_set():
            raise ApplicationError(409, "account deletion lease was lost")
        target = root / relative
        if target == root or not target.is_relative_to(root) or target.resolve() != target:
            raise ApplicationError(409, "account deletion file ledger contains an unsafe path")
        valid = db.execute(update(AccountDeletion).where(
            AccountDeletion.id == deletion.id,
            AccountDeletion.status == "processing",
            AccountDeletion.lease_token == lease_token,
            AccountDeletion.lease_until > utc_now(),
        ).values(lease_until=utc_now() + timedelta(seconds=120), updated_at=utc_now()))
        if valid.rowcount != 1:
            db.rollback()
            lease_lost.set()
            raise ApplicationError(409, "account deletion lease was lost")
        db.commit()
        if lease_lost.is_set():
            raise ApplicationError(409, "account deletion lease was lost")
        target.unlink(missing_ok=True)
    if not _finish_deletion(db, deletion.id, lease_token, status="completed"):
        lease_lost.set()
