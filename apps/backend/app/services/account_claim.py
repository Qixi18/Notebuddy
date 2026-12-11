"""Durable intake for Gateway-verified account-claim events."""

from __future__ import annotations

import hashlib
import re
import shutil
import uuid
from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path
from threading import Event, Thread

from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import settings
from app.db.account_models import AccountClaim, AccountClaimItem, AuthInbox
from app.db.database import Base
from app.db.identity_models import UserPrincipal
from app.db.model_utils import new_id, utc_now
from app.db.models import Asset
from app.notes.assets import AssetUnavailable, storage_path
from app.services.account_claim_manifest import build_account_claim_manifest
from app.services.errors import ApplicationError
from app.services.user_usage import assert_storage_quota

_SHA256 = re.compile(r"^[0-9a-f]{64}$")


@dataclass(frozen=True, slots=True)
class AccountClaimLease:
    claim_id: str
    lease_token: str


def freeze_account_claim(db: Session, *, claim_id: str) -> AccountClaim:
    """Fence the anonymous source and advance its claim in one transaction."""
    claim = db.scalar(
        select(AccountClaim).where(AccountClaim.id == claim_id).with_for_update()
    )
    if claim is None:
        raise ApplicationError(404, "account claim not found")

    source = db.get(UserPrincipal, claim.source_owner_id)
    if source is None:
        raise ApplicationError(409, "claim source principal is missing")
    target = db.scalar(
        select(UserPrincipal)
        .where(UserPrincipal.id == claim.target_owner_id)
        .with_for_update()
    )
    if target is None or target.kind != "user" or target.status != "active":
        raise ApplicationError(409, "claim target is not an active registered account")
    if target.status_version != claim.target_version:
        raise ApplicationError(409, "claim target lifecycle version changed")
    if claim.status == "frozen":
        if source.status == "frozen" and source.status_version == claim.source_version:
            return claim
        raise ApplicationError(409, "frozen claim and source lifecycle are inconsistent")
    if claim.status != "pending":
        raise ApplicationError(409, "claim cannot be frozen from its current state")
    if source.kind != "anonymous" or source.status != "active":
        raise ApplicationError(409, "claim source is not an active anonymous account")
    if source.status_version != claim.source_version:
        raise ApplicationError(409, "claim source lifecycle version changed")

    next_version = claim.source_version + 1
    now = utc_now()
    try:
        source_result = db.execute(
            update(UserPrincipal)
            .where(
                UserPrincipal.id == source.id,
                UserPrincipal.kind == "anonymous",
                UserPrincipal.status == "active",
                UserPrincipal.status_version == claim.source_version,
            )
            .values(status="frozen", status_version=next_version)
        )
        claim_result = db.execute(
            update(AccountClaim)
            .where(
                AccountClaim.id == claim.id,
                AccountClaim.status == "pending",
                AccountClaim.source_version == claim.source_version,
            )
            .values(status="frozen", source_version=next_version, updated_at=now)
        )
        if source_result.rowcount != 1 or claim_result.rowcount != 1:
            db.rollback()
            raise ApplicationError(409, "claim or source lifecycle changed while freezing")
        db.commit()
    except ApplicationError:
        raise
    except Exception:
        db.rollback()
        raise

    db.refresh(claim)
    return claim


def execute_frozen_account_claim(
    db: Session, *, claim_id: str, lease_token: str, lease_lost: Event | None = None,
) -> AccountClaim:
    """Run a resumable item-ledger Saga for a frozen account claim."""
    if lease_lost is not None and lease_lost.is_set():
        raise ApplicationError(409, "claim worker lease was lost")
    claim = db.scalar(select(AccountClaim).where(AccountClaim.id == claim_id).with_for_update())
    if claim is None:
        raise ApplicationError(404, "account claim not found")
    if claim.status == "completed":
        raise ApplicationError(409, "claim transfer is already completed")
    if claim.status not in {"frozen", "failed_retryable", "reconciled", "transferring"}:
        raise ApplicationError(409, "claim is not ready for transfer")
    if claim.status != "transferring" or claim.lease_token != lease_token:
        raise ApplicationError(409, "claim lease was taken by another worker")
    if claim.lease_until is None or claim.lease_until <= utc_now():
        raise ApplicationError(409, "claim worker lease expired")
    source = db.scalar(select(UserPrincipal).where(UserPrincipal.id == claim.source_owner_id).with_for_update())
    target = db.scalar(select(UserPrincipal).where(UserPrincipal.id == claim.target_owner_id).with_for_update())
    if (source is None or target is None or source.status != "frozen" or target.status != "active"
            or source.status_version != claim.source_version or target.status_version != claim.target_version):
        now = utc_now()
        changed = db.execute(update(AccountClaim).where(
            AccountClaim.id == claim_id,
            AccountClaim.status == "transferring",
            AccountClaim.lease_token == lease_token,
            AccountClaim.lease_until > now,
        ).values(status="blocked", error_code="principal_lifecycle_changed",
                 lease_token=None, lease_until=None, updated_at=now))
        if changed.rowcount != 1:
            db.rollback()
            raise ApplicationError(409, "claim worker lease was lost")
        db.commit()
        db.refresh(claim)
        return claim
    valid_lease = db.execute(update(AccountClaim).where(
        AccountClaim.id == claim_id,
        AccountClaim.status == "transferring",
        AccountClaim.lease_token == lease_token,
        AccountClaim.lease_until > utc_now(),
    ).values(updated_at=utc_now()))
    if valid_lease.rowcount != 1:
        db.rollback()
        raise ApplicationError(409, "claim worker lease expired")
    db.commit()

    # A worker leases the claim before calling into this Saga, so ``claim.status``
    # is already ``transferring`` on the very first execution. Decide from the
    # ledger instead of the claim status: build and persist the resource manifest
    # only while no item row exists. Rebuilding it on a resume would derive a
    # shrunken manifest (transferred resources already left the source owner) and
    # trip the ``manifest_changed`` guard below.
    ledger_initialized = db.scalar(select(AccountClaimItem.id).where(
        AccountClaimItem.claim_id == claim.id,
    ).limit(1)) is not None
    if not ledger_initialized:
        manifest = build_account_claim_manifest(db, source_owner_id=source.id)
        if not manifest.ready:
            now = utc_now()
            next_status = (
                "failed_retryable"
                if manifest.conflict_codes and set(manifest.conflict_codes) == {"active_jobs_require_quiescence"}
                else "blocked"
            )
            changed = db.execute(update(AccountClaim).where(
                AccountClaim.id == claim.id,
                AccountClaim.status == "transferring",
                AccountClaim.lease_token == lease_token,
                AccountClaim.lease_until > now,
            ).values(status=next_status, error_code=",".join(manifest.conflict_codes)[:80],
                     lease_token=None, lease_until=None, updated_at=now))
            if changed.rowcount != 1:
                db.rollback()
                raise ApplicationError(409, "claim worker lease was lost")
            db.commit()
            db.refresh(claim)
            return claim
        if manifest.manifest_version != claim.manifest_version or manifest.manifest_hash != claim.manifest_hash:
            changed = db.execute(update(AccountClaim).where(
                AccountClaim.id == claim.id,
                AccountClaim.status == "transferring",
                AccountClaim.lease_token == lease_token,
                AccountClaim.lease_until > utc_now(),
            ).values(status="blocked", error_code="manifest_changed",
                     lease_token=None, lease_until=None, updated_at=utc_now()))
            if changed.rowcount != 1:
                db.rollback()
                raise ApplicationError(409, "claim worker lease was lost")
            db.commit()
            db.refresh(claim)
            return claim
        now = utc_now()
        for resource_type, resource_ids in sorted(manifest.resource_ids.items()):
            for resource_id in resource_ids:
                if resource_type not in Base.metadata.tables or resource_type in {
                    "user_principals", "user_system_policies", "user_daily_usage",
                    "account_claims", "account_claim_items", "auth_inbox", "account_deletions",
                }:
                    continue
                db.add(AccountClaimItem(
                    claim_id=claim.id, resource_type=resource_type, resource_id=resource_id,
                    source_owner_id=source.id, target_owner_id=target.id,
                    status="pending", expected_hash=manifest.manifest_hash,
                    created_at=now, updated_at=now,
                ))
        ledger_initialized = True
        now = utc_now()
        lease_update = db.execute(update(AccountClaim).where(
            AccountClaim.id == claim.id,
            AccountClaim.status == "transferring",
            AccountClaim.lease_token == lease_token,
            AccountClaim.lease_until > now,
        ).values(lease_until=now + timedelta(seconds=120), error_code=None, updated_at=now))
        if lease_update.rowcount != 1 or (lease_lost is not None and lease_lost.is_set()):
            db.rollback()
            raise ApplicationError(409, "claim worker lease was lost")
        db.commit()
    while True:
        if lease_lost is not None and lease_lost.is_set():
            raise ApplicationError(409, "claim worker lease was lost")
        now = utc_now()
        lease_update = db.execute(update(AccountClaim).where(
            AccountClaim.id == claim.id,
            AccountClaim.status == "transferring",
            AccountClaim.lease_token == lease_token,
            AccountClaim.lease_until > now,
        ).values(lease_until=now + timedelta(seconds=120), updated_at=now))
        if lease_update.rowcount != 1:
            db.rollback()
            raise ApplicationError(409, "claim worker lease was lost")
        if lease_lost is not None and lease_lost.is_set():
            db.rollback()
            raise ApplicationError(409, "claim worker lease was lost")
        # A long-running Saga must not continue writing into an account that
        # was frozen or retired after a previous batch committed.
        principals = db.execute(select(UserPrincipal.id, UserPrincipal.status, UserPrincipal.status_version).where(
            UserPrincipal.id.in_((source.id, target.id)),
        ).with_for_update()).all()
        states = {row.id: (row.status, row.status_version) for row in principals}
        if states.get(source.id) != ("frozen", claim.source_version) or states.get(target.id) != ("active", claim.target_version):
            changed = db.execute(update(AccountClaim).where(
                AccountClaim.id == claim.id,
                AccountClaim.status == "transferring",
                AccountClaim.lease_token == lease_token,
                AccountClaim.lease_until > utc_now(),
            ).values(
                status="blocked", error_code="principal_lifecycle_changed",
                lease_token=None, lease_until=None, updated_at=utc_now(),
            ))
            if changed.rowcount != 1:
                db.rollback()
                raise ApplicationError(409, "claim worker lease was lost")
            db.commit()
            db.refresh(claim)
            return claim
        if not _claim_has_storage_capacity(db, claim, lease_token):
            return claim
        items = db.scalars(select(AccountClaimItem).where(
            AccountClaimItem.claim_id == claim.id,
            AccountClaimItem.status == "pending",
        ).order_by(AccountClaimItem.resource_type, AccountClaimItem.resource_id)
          .with_for_update(skip_locked=True).limit(100)).all()
        if not items:
            break
        try:
            for item in items:
                table = Base.metadata.tables.get(item.resource_type)
                if table is not None and item.resource_type == "assets":
                    _transfer_claim_asset(db, item, source_owner_id=source.id, target_owner_id=target.id)
                elif table is not None and "owner_id" in table.c and len(table.primary_key.columns) == 1 and item.resource_type != "notebooks":
                    key = next(iter(table.primary_key.columns))
                    current_owner = db.scalar(select(table.c.owner_id).where(key == item.resource_id))
                    if current_owner == target.id:
                        if "principal_version" in table.c:
                            db.execute(update(table).where(
                                key == item.resource_id, table.c.owner_id == target.id,
                            ).values(principal_version=target.status_version))
                        item.status = "transferred"
                        item.updated_at = utc_now()
                        continue
                    if current_owner != source.id:
                        raise ApplicationError(409, "claim resource ownership changed; manual review required")
                    values = {"owner_id": target.id}
                    if "principal_version" in table.c:
                        values["principal_version"] = target.status_version
                    moved = db.execute(update(table).where(
                        key == item.resource_id, table.c.owner_id == source.id,
                    ).values(**values))
                    if moved.rowcount != 1:
                        current_owner = db.scalar(select(table.c.owner_id).where(key == item.resource_id))
                        if current_owner != target.id:
                            raise ApplicationError(409, "claim resource ownership changed; manual review required")
                        if "principal_version" in table.c:
                            db.execute(update(table).where(
                                key == item.resource_id, table.c.owner_id == target.id,
                            ).values(principal_version=target.status_version))
                elif table is not None and item.resource_type == "notebooks":
                    key = next(iter(table.primary_key.columns))
                    notebook = db.execute(select(table).where(key == item.resource_id)).mappings().first()
                    if notebook is None or notebook.get("owner_id") not in {None, source.id}:
                        raise ApplicationError(409, "claim notebook disappeared; manual review required")
                    if notebook.get("owner_id") == source.id:
                        db.execute(update(table).where(
                            key == item.resource_id, table.c.owner_id == source.id,
                        ).values(owner_id=target.id))
                    elif notebook.get("course_id") is None:
                        db.execute(update(table).where(
                            key == item.resource_id, table.c.owner_id.is_(None),
                        ).values(owner_id=target.id))
                elif table is not None and item.resource_type == "curriculum_imports":
                    key = next(iter(table.primary_key.columns))
                    if "owner_id" in table.c:
                        db.execute(update(table).where(
                            key == item.resource_id,
                            table.c.owner_id == source.id,
                        ).values(owner_id=target.id))
                item.status = "transferred"
                item.updated_at = utc_now()
            live_claim = db.scalar(select(AccountClaim).where(
                AccountClaim.id == claim.id,
                AccountClaim.status == "transferring",
                AccountClaim.lease_token == lease_token,
                AccountClaim.lease_until > utc_now(),
            ).with_for_update())
            if live_claim is None:
                raise ApplicationError(409, "claim transfer is already being processed")
            now = utc_now()
            renewed = db.execute(update(AccountClaim).where(
                AccountClaim.id == claim.id,
                AccountClaim.status == "transferring",
                AccountClaim.lease_token == lease_token,
                AccountClaim.lease_until > now,
            ).values(lease_until=now + timedelta(seconds=120), error_code=None, updated_at=now))
            if renewed.rowcount != 1 or (lease_lost is not None and lease_lost.is_set()):
                raise ApplicationError(409, "claim worker lease was lost")
            db.commit()
            _cleanup_claim_asset_files(db, claim.id, lease_token, lease_lost)
        except Exception:
            db.rollback()
            raise

    pending_count = db.scalar(select(AccountClaimItem.id).where(
        AccountClaimItem.claim_id == claim.id,
        AccountClaimItem.status != "transferred",
    ).limit(1))
    if pending_count is not None:
        raise ApplicationError(409, "claim ledger still has unresolved resources")
    _cleanup_claim_asset_files(db, claim.id, lease_token, lease_lost)
    claim = db.scalar(select(AccountClaim).where(
        AccountClaim.id == claim_id,
        AccountClaim.status == "transferring",
        AccountClaim.lease_token == lease_token,
        AccountClaim.lease_until > utc_now(),
    ).with_for_update())
    if claim is None:
        raise ApplicationError(409, "claim worker lease was lost before completion")
    if lease_lost is not None and lease_lost.is_set():
        db.rollback()
        raise ApplicationError(409, "claim worker lease was lost before completion")
    source = db.scalar(select(UserPrincipal).where(UserPrincipal.id == claim.source_owner_id).with_for_update())
    target = db.scalar(select(UserPrincipal).where(UserPrincipal.id == claim.target_owner_id).with_for_update())
    if (
        source is None or target is None or source.status != "frozen"
        or target.status != "active" or source.status_version != claim.source_version
        or target.status_version != claim.target_version
    ):
        now = utc_now()
        changed = db.execute(update(AccountClaim).where(
            AccountClaim.id == claim.id,
            AccountClaim.status == "transferring",
            AccountClaim.lease_token == lease_token,
            AccountClaim.lease_until > now,
        ).values(status="blocked", error_code="principal_lifecycle_changed",
                 lease_token=None, lease_until=None, updated_at=now))
        if changed.rowcount != 1:
            db.rollback()
            raise ApplicationError(409, "claim worker lease was lost before blocking")
        db.commit()
        db.refresh(claim)
        return claim
    pending_count = db.scalar(select(AccountClaimItem.id).where(
        AccountClaimItem.claim_id == claim.id,
        AccountClaimItem.status != "transferred",
    ).limit(1))
    if pending_count is not None:
        raise ApplicationError(409, "claim ledger still has unresolved resources")
    if not ledger_initialized:
        raise ApplicationError(409, "claim ledger was never initialised")
    if not _claim_has_storage_capacity(db, claim, lease_token):
        return claim
    if lease_lost is not None and lease_lost.is_set():
        db.rollback()
        raise ApplicationError(409, "claim worker lease was lost before completion")
    now = utc_now()
    completed = db.execute(update(AccountClaim).where(
        AccountClaim.id == claim.id,
        AccountClaim.status == "transferring",
        AccountClaim.lease_token == lease_token,
        AccountClaim.lease_until > now,
    ).values(status="completed", lease_token=None, lease_until=None,
             error_code=None, completed_at=now, updated_at=now))
    if completed.rowcount != 1:
        db.rollback()
        raise ApplicationError(409, "claim worker lease was lost before completion")
    claim.status = "completed"
    claim.lease_token = None
    claim.lease_until = None
    claim.error_code = None
    claim.completed_at = claim.updated_at = now
    source.status = "retired"
    source.status_version += 1
    db.commit()
    db.refresh(claim)
    return claim


def _claim_has_storage_capacity(db: Session, claim: AccountClaim, lease_token: str) -> bool:
    try:
        assert_storage_quota(db, claim.target_owner_id, 0, claim_id=claim.id)
    except ApplicationError as exc:
        if exc.status_code != 413:
            raise
        if not _mark_claim_retryable(db, claim.id, lease_token, error_code="storage_quota_exceeded"):
            raise ApplicationError(409, "claim worker lease expired") from exc
        db.refresh(claim)
        return False
    return True


def _transfer_claim_asset(
    db: Session,
    item: AccountClaimItem,
    *,
    source_owner_id: str,
    target_owner_id: str,
) -> None:
    asset = db.get(Asset, item.resource_id)
    if asset is None:
        raise ApplicationError(409, "claim asset disappeared; manual review required")
    current_key = asset.storage_key
    source_prefix = f"owners/{source_owner_id}/"
    logical_key = current_key.removeprefix(source_prefix)
    logical_path = Path(logical_key)
    if logical_path.is_absolute() or "\\" in logical_key or any(part in {"", ".", ".."} for part in logical_path.parts):
        raise ApplicationError(409, "claim asset has an unsafe storage key")
    target_key = (Path("owners") / target_owner_id / "assets" / asset.id / logical_path.name).as_posix()
    root = settings.data_dir.resolve()
    target_path = (root / target_key).resolve()
    if not target_path.is_relative_to(root):
        raise ApplicationError(409, "claim asset target path escapes configured storage")
    try:
        source_path = storage_path(asset)
    except AssetUnavailable as exc:
        raise ApplicationError(409, "claim asset file is unavailable") from exc
    source_digest = hashlib.sha256(source_path.read_bytes()).hexdigest()
    if not asset.sha256 or source_digest != asset.sha256:
        raise ApplicationError(409, "claim source file hash verification failed")
    if target_path.exists():
        digest = hashlib.sha256(target_path.read_bytes()).hexdigest()
        if digest != source_digest:
            # The destination name is unique to this owner and Asset ID, so a
            # mismatching existing file can only be an interrupted prior copy.
            target_path.unlink(missing_ok=True)
    if not target_path.exists():
        target_path.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source_path, target_path)
        digest = hashlib.sha256(target_path.read_bytes()).hexdigest()
        if digest != source_digest:
            target_path.unlink(missing_ok=True)
            raise ApplicationError(409, "claim file hash verification failed")
    if item.before_ref is None:
        item.before_ref = current_key
    item.after_ref = target_key
    asset.storage_key = target_key


def _cleanup_claim_asset_files(
    db: Session, claim_id: str, lease_token: str, lease_lost: Event | None = None,
) -> None:
    items = db.scalars(select(AccountClaimItem).where(
        AccountClaimItem.claim_id == claim_id,
        AccountClaimItem.resource_type == "assets",
        AccountClaimItem.status == "transferred",
        AccountClaimItem.before_ref.is_not(None),
        AccountClaimItem.after_ref.is_not(None),
    )).all()
    root = settings.data_dir.resolve()
    changed = False
    claim = db.get(AccountClaim, claim_id)
    for item in items:
        if lease_lost is not None and lease_lost.is_set():
            raise ApplicationError(409, "claim worker lease was lost during file cleanup")
        if (
            claim is None or claim.status != "transferring"
            or claim.lease_token != lease_token or claim.lease_until is None
            or claim.lease_until <= utc_now()
        ):
            raise ApplicationError(409, "claim worker lease was lost during file cleanup")
        if item.before_ref == item.after_ref:
            item.before_ref = None
            changed = True
            continue
        old_path = (root / item.before_ref).resolve()
        if not old_path.is_relative_to(root):
            raise ApplicationError(409, "claim ledger contains an unsafe source path")
        valid = db.execute(update(AccountClaim).where(
            AccountClaim.id == claim_id,
            AccountClaim.status == "transferring",
            AccountClaim.lease_token == lease_token,
            AccountClaim.lease_until > utc_now(),
        ).values(updated_at=utc_now()))
        if valid.rowcount != 1:
            db.rollback()
            raise ApplicationError(409, "claim worker lease was lost during file cleanup")
        db.commit()
        if lease_lost is not None and lease_lost.is_set():
            raise ApplicationError(409, "claim worker lease was lost during file cleanup")
        old_path.unlink(missing_ok=True)
        item.before_ref = None
        changed = True
    if changed:
        db.commit()


def claim_next_account_claim(db: Session) -> AccountClaimLease | None:
    now = utc_now()
    claim = db.scalar(select(AccountClaim.id).where(
        (AccountClaim.status.in_(("frozen", "reconciled")))
        | ((AccountClaim.status == "failed_retryable") & (AccountClaim.updated_at < now - timedelta(seconds=20)))
        | ((AccountClaim.status == "transferring") & (
            AccountClaim.lease_until.is_(None) | (AccountClaim.lease_until < now)
        )),
    ).order_by(AccountClaim.created_at, AccountClaim.id).with_for_update(skip_locked=True).limit(1))
    if claim is None:
        return None
    claim_row = db.get(AccountClaim, claim)
    if claim_row is None:
        db.rollback()
        return None
    if claim_row.status not in {"frozen", "reconciled", "failed_retryable", "transferring"}:
        db.rollback()
        return None
    lease_token = str(uuid.uuid4())
    result = db.execute(update(AccountClaim).where(
        AccountClaim.id == claim_row.id,
        AccountClaim.status == claim_row.status,
        ((AccountClaim.status != "transferring") | AccountClaim.lease_until.is_(None) | (AccountClaim.lease_until < now)),
    ).values(status="transferring", lease_token=lease_token,
             lease_until=now + timedelta(seconds=120), updated_at=now))
    if result.rowcount != 1:
        db.rollback()
        return None
    db.commit()
    return AccountClaimLease(claim, lease_token)


def _heartbeat_account_claim(claim_id: str, lease_token: str, stop: Event, lost: Event) -> None:
    from app.db.database import SessionLocal

    while not stop.wait(30):
        now = utc_now()
        try:
            with SessionLocal() as db:
                result = db.execute(update(AccountClaim).where(
                    AccountClaim.id == claim_id,
                    AccountClaim.status == "transferring",
                    AccountClaim.lease_token == lease_token,
                    AccountClaim.lease_until > now,
                ).values(lease_until=now + timedelta(seconds=120), updated_at=now))
                db.commit()
                if result.rowcount != 1:
                    lost.set()
                    return
        except Exception:
            lost.set()
            return


def reconcile_account_claim(claim_id: str, lease_token: str) -> None:
    from app.db.database import SessionLocal

    with SessionLocal() as db:
        claim = db.scalar(select(AccountClaim).where(
            AccountClaim.id == claim_id,
            AccountClaim.status == "transferring",
            AccountClaim.lease_token == lease_token,
            AccountClaim.lease_until > utc_now(),
        ))
        if claim is None:
            return
        stop = Event()
        lost = Event()
        heartbeat = Thread(
            target=_heartbeat_account_claim,
            args=(claim_id, lease_token, stop, lost),
            name=f"account-claim-lease-{claim_id[:8]}",
            daemon=True,
        )
        heartbeat.start()
        try:
            execute_frozen_account_claim(db, claim_id=claim_id, lease_token=lease_token, lease_lost=lost)
        except ApplicationError:
            db.rollback()
            claim = db.get(AccountClaim, claim_id)
            _mark_claim_retryable(db, claim_id, lease_token)
        except Exception:
            db.rollback()
            claim = db.get(AccountClaim, claim_id)
            _mark_claim_retryable(db, claim_id, lease_token)
        finally:
            stop.set()
            heartbeat.join(timeout=1)


def _mark_claim_retryable(
    db: Session, claim_id: str, lease_token: str, *, error_code: str = "transfer_retryable",
) -> bool:
    now = utc_now()
    result = db.execute(update(AccountClaim).where(
        AccountClaim.id == claim_id,
        AccountClaim.status == "transferring",
        AccountClaim.lease_token == lease_token,
        AccountClaim.lease_until > now,
    ).values(status="failed_retryable", error_code=error_code,
             lease_token=None, lease_until=None, updated_at=now))
    if result.rowcount == 1:
        db.commit()
        return True
    db.rollback()
    return False


def _validate_hash(name: str, value: str) -> None:
    if not _SHA256.fullmatch(value):
        raise ApplicationError(422, f"{name} must be a lowercase SHA-256 digest")


def _replay_claim(
    db: Session,
    *,
    source_owner_id: str,
    target_owner_id: str,
    idempotency_key: str,
    request_hash: str,
    manifest_version: int,
    manifest_hash: str,
) -> AccountClaim | None:
    claim = db.scalar(select(AccountClaim).where(
        AccountClaim.source_owner_id == source_owner_id,
        AccountClaim.idempotency_key == idempotency_key,
    ))
    if claim is None:
        return None
    if (
        claim.target_owner_id != target_owner_id
        or claim.request_hash != request_hash
        or claim.manifest_version != manifest_version
        or claim.manifest_hash != manifest_hash
    ):
        raise ApplicationError(409, "idempotency key was already used for a different claim request")
    return claim


def _record_inbox(
    db: Session,
    *,
    event_id: str,
    authorization_id: str,
    payload_hash: str,
    claim_id: str,
) -> None:
    inbox = AuthInbox(
        event_id=event_id,
        authorization_id=authorization_id,
        claim_id=claim_id,
        payload_hash=payload_hash,
        status="processed",
        received_at=utc_now(),
        processed_at=utc_now(),
    )
    db.add(inbox)
    db.flush()


def _validate_principals(
    db: Session,
    *,
    source_owner_id: str,
    target_owner_id: str,
    source_version: int,
    target_version: int,
) -> tuple[UserPrincipal, UserPrincipal]:
    if source_owner_id == target_owner_id:
        raise ApplicationError(422, "source and target principals must differ")
    source = db.get(UserPrincipal, source_owner_id)
    target = db.get(UserPrincipal, target_owner_id)
    if source is None or target is None:
        raise ApplicationError(404, "principal not found")
    if source.kind != "anonymous" or source.status != "active":
        raise ApplicationError(409, "source principal is not an active anonymous account")
    if target.kind != "user" or target.status != "active":
        raise ApplicationError(409, "target principal is not an active registered account")
    if source.status_version != source_version or target.status_version != target_version:
        raise ApplicationError(409, "principal lifecycle version changed")
    return source, target


def record_verified_claim_event(
    db: Session,
    *,
    event_id: str,
    authorization_id: str,
    payload_hash: str,
    source_owner_id: str,
    target_owner_id: str,
    source_version: int,
    target_version: int,
    idempotency_key: str,
    request_hash: str,
    manifest_version: int,
    manifest_hash: str,
) -> AccountClaim:
    """Atomically record a verified event and its idempotent business claim.

    The caller must authenticate the dedicated Gateway signature before invoking
    this function. Browser supplied IDs or authorization facts are not sufficient.
    """
    if not event_id.strip() or len(event_id) > 128:
        raise ApplicationError(422, "event ID is invalid")
    if not authorization_id.strip() or len(authorization_id) > 128:
        raise ApplicationError(422, "authorization ID is invalid")
    if not idempotency_key.strip() or len(idempotency_key) > 200:
        raise ApplicationError(422, "idempotency key is invalid")
    if source_version <= 0 or target_version <= 0 or manifest_version <= 0:
        raise ApplicationError(422, "claim versions must be positive")
    _validate_hash("payload_hash", payload_hash)
    _validate_hash("request_hash", request_hash)
    _validate_hash("manifest_hash", manifest_hash)

    prior_event = db.get(AuthInbox, event_id)
    if prior_event is not None:
        if prior_event.payload_hash != payload_hash or prior_event.authorization_id != authorization_id:
            raise ApplicationError(409, "event ID was replayed with different authorization content")
        claim = db.get(AccountClaim, prior_event.claim_id)
        if claim is None:
            raise ApplicationError(500, "claim inbox references a missing claim")
        return claim

    existing = _replay_claim(
        db,
        source_owner_id=source_owner_id,
        target_owner_id=target_owner_id,
        idempotency_key=idempotency_key,
        request_hash=request_hash,
        manifest_version=manifest_version,
        manifest_hash=manifest_hash,
    )
    if existing is not None:
        try:
            _record_inbox(
                db, event_id=event_id, authorization_id=authorization_id,
                payload_hash=payload_hash, claim_id=existing.id,
            )
            db.commit()
            db.refresh(existing)
        except IntegrityError as exc:
            db.rollback()
            raise ApplicationError(409, "claim authorization was already consumed") from exc
        return existing

    source, target = _validate_principals(
        db,
        source_owner_id=source_owner_id,
        target_owner_id=target_owner_id,
        source_version=source_version,
        target_version=target_version,
    )
    claim = AccountClaim(
        id=new_id(),
        source_owner_id=source.id,
        target_owner_id=target.id,
        source_version=source.status_version,
        target_version=target.status_version,
        status="pending",
        authorization_id=authorization_id,
        idempotency_key=idempotency_key,
        request_hash=request_hash,
        manifest_version=manifest_version,
        manifest_hash=manifest_hash,
        created_at=utc_now(),
        updated_at=utc_now(),
    )
    db.add(claim)
    try:
        db.flush()
        _record_inbox(
            db, event_id=event_id, authorization_id=authorization_id,
            payload_hash=payload_hash, claim_id=claim.id,
        )
        db.commit()
        db.refresh(claim)
        return claim
    except IntegrityError as exc:
        db.rollback()
        replay = db.get(AuthInbox, event_id)
        if replay is not None and replay.payload_hash == payload_hash:
            replayed_claim = db.get(AccountClaim, replay.claim_id)
            if replayed_claim is not None:
                return replayed_claim
        existing = _replay_claim(
            db,
            source_owner_id=source_owner_id,
            target_owner_id=target_owner_id,
            idempotency_key=idempotency_key,
            request_hash=request_hash,
            manifest_version=manifest_version,
            manifest_hash=manifest_hash,
        )
        if existing is not None:
            try:
                _record_inbox(
                    db, event_id=event_id, authorization_id=authorization_id,
                    payload_hash=payload_hash, claim_id=existing.id,
                )
                db.commit()
                db.refresh(existing)
                return existing
            except IntegrityError:
                db.rollback()
        raise ApplicationError(409, "claim event conflicts with an existing authorization or active claim") from exc
