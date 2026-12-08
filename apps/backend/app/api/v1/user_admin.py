"""Administrator controls for the user-system policy and principal roles."""

from __future__ import annotations

import hashlib
import hmac
import time
from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.core.feature_flags import user_admin_enabled
from app.core.identity import current_principal, internal_secret
from app.db.account_models import AccountClaim, AccountDeletion
from app.db.database import get_db
from app.db.identity_models import UserPrincipal, UserSystemPolicy
from app.services.principal_registry import require_admin

router = APIRouter(prefix="/admin/user-system", tags=["user-system-admin"])
internal_router = APIRouter(tags=["internal-user-system"])


class PolicyDTO(BaseModel):
    allow_anonymous: bool
    anonymous_retention_days: int
    anonymous_daily_ai_calls: int
    anonymous_storage_bytes: int
    registered_daily_ai_calls: int
    registered_storage_bytes: int
    global_worker_concurrency: int
    per_principal_worker_concurrency: int


class PolicyUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    allow_anonymous: bool
    anonymous_retention_days: int = Field(ge=1, le=3650)
    anonymous_daily_ai_calls: int = Field(ge=0, le=1_000_000)
    anonymous_storage_bytes: int = Field(ge=0, le=10**13)
    registered_daily_ai_calls: int = Field(ge=0, le=1_000_000)
    registered_storage_bytes: int = Field(ge=0, le=10**13)
    global_worker_concurrency: int = Field(default=8, ge=1, le=1024)
    per_principal_worker_concurrency: int = Field(default=2, ge=1, le=128)


class RoleUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    role: str = Field(pattern="^(user|admin)$")


class PrincipalDTO(BaseModel):
    id: str
    kind: str
    status: str
    role: str
    status_version: int
    display_name: str | None
    created_at: datetime
    last_seen_at: datetime


class DeletionDTO(BaseModel):
    id: str
    principal_id: str
    status: str
    error_code: str | None
    created_at: datetime
    updated_at: datetime


class ClaimDTO(BaseModel):
    id: str
    source_owner_id: str
    target_owner_id: str
    status: str
    error_code: str | None
    created_at: datetime
    updated_at: datetime
    completed_at: datetime | None


def _admin(request: Request, db: Session) -> UserPrincipal:
    if not user_admin_enabled():
        raise HTTPException(404, "administrator features are disabled")
    principal = current_principal(request)
    return require_admin(db, principal.id if principal else None)


@router.get("/policy", response_model=PolicyDTO)
def read_policy(request: Request, db: Session = Depends(get_db)) -> PolicyDTO:
    _admin(request, db)
    row = db.get(UserSystemPolicy, 1)
    if row is None:
        raise HTTPException(503, "user system policy is not initialized")
    return PolicyDTO.model_validate(row, from_attributes=True)


@router.get("/principals", response_model=list[PrincipalDTO])
def list_principals(
    request: Request, limit: int = 200, db: Session = Depends(get_db),
) -> list[PrincipalDTO]:
    _admin(request, db)
    rows = db.scalars(select(UserPrincipal).order_by(
        UserPrincipal.created_at.desc(), UserPrincipal.id,
    ).limit(max(1, min(limit, 500)))).all()
    return [PrincipalDTO.model_validate(row, from_attributes=True) for row in rows]


@router.put("/policy", response_model=PolicyDTO)
def update_policy(payload: PolicyUpdate, request: Request, db: Session = Depends(get_db)) -> PolicyDTO:
    _admin(request, db)
    row = db.get(UserSystemPolicy, 1)
    if row is None:
        row = UserSystemPolicy(id=1)
        db.add(row)
    for key, value in payload.model_dump().items():
        setattr(row, key, value)
    row.updated_at = datetime.now(UTC)
    db.commit()
    db.refresh(row)
    return PolicyDTO.model_validate(row, from_attributes=True)


@router.put("/principals/{principal_id}/role", status_code=204)
def set_principal_role(
    principal_id: str, payload: RoleUpdate, request: Request, db: Session = Depends(get_db),
) -> None:
    actor = _admin(request, db)
    target = db.get(UserPrincipal, principal_id)
    if target is None:
        raise HTTPException(404, "principal not found")
    if target.id == actor.id and payload.role != "admin":
        raise HTTPException(409, "an administrator cannot remove their own administrator role")
    # Only registered accounts may hold the administrator role. Rejecting the
    # promotion here keeps anonymous principals out of the administrative
    # surface even though they share the same role column.
    if payload.role == "admin" and target.kind != "user":
        raise HTTPException(409, "administrator role can only be assigned to a registered account")
    target.role = payload.role
    db.commit()


@router.get("/deletions", response_model=list[DeletionDTO])
def list_deletions(request: Request, db: Session = Depends(get_db)) -> list[DeletionDTO]:
    _admin(request, db)
    rows = db.scalars(select(AccountDeletion).order_by(AccountDeletion.created_at.desc()).limit(200)).all()
    return [DeletionDTO.model_validate(row, from_attributes=True) for row in rows]


@router.post("/deletions/{deletion_id}/retry", response_model=DeletionDTO)
def retry_deletion(deletion_id: str, request: Request, db: Session = Depends(get_db)) -> DeletionDTO:
    _admin(request, db)
    row = db.get(AccountDeletion, deletion_id)
    if row is None:
        raise HTTPException(404, "deletion request not found")
    if row.status not in {"blocked", "retryable"}:
        raise HTTPException(409, "deletion request is not awaiting administrator retry")
    row.status = "files_pending" if row.pending_files_json is not None else "retryable"
    row.error_code = None
    row.updated_at = datetime.now(UTC)
    db.commit()
    db.refresh(row)
    return DeletionDTO.model_validate(row, from_attributes=True)


@router.get("/claims", response_model=list[ClaimDTO])
def list_claims(request: Request, db: Session = Depends(get_db)) -> list[ClaimDTO]:
    _admin(request, db)
    rows = db.scalars(select(AccountClaim).order_by(
        AccountClaim.created_at.desc(), AccountClaim.id,
    ).limit(200)).all()
    return [ClaimDTO.model_validate(row, from_attributes=True) for row in rows]


@router.post("/claims/{claim_id}/retry", response_model=ClaimDTO)
def retry_claim(claim_id: str, request: Request, db: Session = Depends(get_db)) -> ClaimDTO:
    _admin(request, db)
    row = db.get(AccountClaim, claim_id)
    if row is None:
        raise HTTPException(404, "account claim not found")
    if row.status != "blocked":
        raise HTTPException(409, "claim is not awaiting administrator review")
    source = db.get(UserPrincipal, row.source_owner_id)
    target = db.get(UserPrincipal, row.target_owner_id)
    if source is None or source.status != "frozen" or source.status_version != row.source_version:
        raise HTTPException(409, "claim source is no longer frozen at the recorded version")
    if target is None or target.status != "active" or target.status_version != row.target_version:
        raise HTTPException(409, "claim target is no longer active at the recorded version")
    row.status = "failed_retryable"
    row.error_code = None
    row.updated_at = datetime.now(UTC)
    db.commit()
    db.refresh(row)
    return ClaimDTO.model_validate(row, from_attributes=True)


@router.post("/deletions/{deletion_id}/restore", response_model=DeletionDTO)
def restore_deleted_account(deletion_id: str, request: Request, db: Session = Depends(get_db)) -> DeletionDTO:
    _admin(request, db)
    row = db.get(AccountDeletion, deletion_id)
    if row is None:
        raise HTTPException(404, "deletion request not found")
    if row.status not in {"pending", "retryable", "blocked"} or row.pending_files_json is not None:
        raise HTTPException(409, "deletion has progressed beyond the reversible stage")
    principal = db.get(UserPrincipal, row.principal_id)
    if principal is None or principal.status != "frozen" or principal.status_version != row.principal_version:
        raise HTTPException(409, "account lifecycle changed")
    principal.status = "active"
    principal.status_version += 1
    row.status = "cancelled"
    row.error_code = None
    row.updated_at = datetime.now(UTC)
    db.commit()
    db.refresh(row)
    return DeletionDTO.model_validate(row, from_attributes=True)


@internal_router.get("/internal/user-system/anonymous-policy", include_in_schema=False)
def anonymous_policy(request: Request, db: Session = Depends(get_db)) -> dict[str, bool]:
    secret = internal_secret()
    timestamp = request.headers.get("x-nb-policy-timestamp", "")
    signature = request.headers.get("x-nb-policy-signature", "")
    if len(secret) < 16 or not timestamp.isdigit() or abs(int(time.time()) - int(timestamp)) > 60:
        raise HTTPException(401, "invalid policy request")
    expected = hmac.new(secret.encode(), f"anonymous-policy-v1.{timestamp}".encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected, signature):
        raise HTTPException(401, "invalid policy request")
    row = db.get(UserSystemPolicy, 1)
    if row is None:
        raise HTTPException(503, "user system policy is unavailable")
    return {"allow_anonymous": row.allow_anonymous}


@internal_router.get("/internal/user-system/completed-deletions", include_in_schema=False)
def completed_deletions(request: Request, db: Session = Depends(get_db)) -> dict[str, list[str]]:
    secret = internal_secret()
    timestamp = request.headers.get("x-nb-policy-timestamp", "")
    signature = request.headers.get("x-nb-policy-signature", "")
    if len(secret) < 16 or not timestamp.isdigit() or abs(int(time.time()) - int(timestamp)) > 60:
        raise HTTPException(401, "invalid lifecycle request")
    expected = hmac.new(secret.encode(), f"completed-deletions-v1.{timestamp}".encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected, signature):
        raise HTTPException(401, "invalid lifecycle request")
    rows = db.scalars(select(AccountDeletion.principal_id).where(
        AccountDeletion.status == "completed",
        AccountDeletion.auth_cleanup_completed.is_(False),
    ).order_by(AccountDeletion.completed_at.desc()).limit(1000)).all()
    return {"principal_ids": rows}


class DeletionCleanupAcknowledgement(BaseModel):
    model_config = ConfigDict(extra="forbid")
    principal_ids: list[str] = Field(min_length=1, max_length=1000)


@internal_router.post("/internal/user-system/completed-deletions/ack", include_in_schema=False)
async def acknowledge_completed_deletions(
    request: Request, db: Session = Depends(get_db),
) -> dict[str, int]:
    secret = internal_secret()
    timestamp = request.headers.get("x-nb-policy-timestamp", "")
    signature = request.headers.get("x-nb-policy-signature", "")
    if len(secret) < 16 or not timestamp.isdigit() or abs(int(time.time()) - int(timestamp)) > 60:
        raise HTTPException(401, "invalid lifecycle request")
    body = await request.body()
    expected = hmac.new(
        secret.encode(), b"completed-deletions-ack-v1." + timestamp.encode() + b"." + body,
        hashlib.sha256,
    ).hexdigest()
    if not hmac.compare_digest(expected, signature):
        raise HTTPException(401, "invalid lifecycle request")
    try:
        payload = DeletionCleanupAcknowledgement.model_validate_json(body)
    except Exception as exc:
        raise HTTPException(422, "invalid lifecycle acknowledgement") from exc
    result = db.execute(update(AccountDeletion).where(
        AccountDeletion.principal_id.in_(payload.principal_ids),
        AccountDeletion.status == "completed",
        AccountDeletion.auth_cleanup_completed.is_(False),
    ).values(auth_cleanup_completed=True, updated_at=datetime.now(UTC)))
    db.commit()
    return {"acknowledged": result.rowcount or 0}


@internal_router.get("/internal/user-system/completed-claims", include_in_schema=False)
def completed_claims(request: Request, db: Session = Depends(get_db)) -> dict[str, list[str]]:
    secret = internal_secret()
    timestamp = request.headers.get("x-nb-policy-timestamp", "")
    signature = request.headers.get("x-nb-policy-signature", "")
    if len(secret) < 16 or not timestamp.isdigit() or abs(int(time.time()) - int(timestamp)) > 60:
        raise HTTPException(401, "invalid lifecycle request")
    expected = hmac.new(secret.encode(), f"completed-claims-v1.{timestamp}".encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected, signature):
        raise HTTPException(401, "invalid lifecycle request")
    rows = db.scalars(select(AccountClaim.source_owner_id).where(
        AccountClaim.status == "completed",
        AccountClaim.auth_cleanup_completed.is_(False),
    ).order_by(AccountClaim.completed_at, AccountClaim.id).limit(1000)).all()
    return {"principal_ids": rows}


@internal_router.post("/internal/user-system/completed-claims/ack", include_in_schema=False)
async def acknowledge_completed_claims(
    request: Request, db: Session = Depends(get_db),
) -> dict[str, int]:
    secret = internal_secret()
    timestamp = request.headers.get("x-nb-policy-timestamp", "")
    signature = request.headers.get("x-nb-policy-signature", "")
    if len(secret) < 16 or not timestamp.isdigit() or abs(int(time.time()) - int(timestamp)) > 60:
        raise HTTPException(401, "invalid lifecycle request")
    body = await request.body()
    expected = hmac.new(
        secret.encode(), b"completed-claims-ack-v1." + timestamp.encode() + b"." + body,
        hashlib.sha256,
    ).hexdigest()
    if not hmac.compare_digest(expected, signature):
        raise HTTPException(401, "invalid lifecycle request")
    try:
        payload = DeletionCleanupAcknowledgement.model_validate_json(body)
    except Exception as exc:
        raise HTTPException(422, "invalid lifecycle acknowledgement") from exc
    result = db.execute(update(AccountClaim).where(
        AccountClaim.source_owner_id.in_(payload.principal_ids),
        AccountClaim.status == "completed",
        AccountClaim.auth_cleanup_completed.is_(False),
    ).values(auth_cleanup_completed=True, updated_at=datetime.now(UTC)))
    db.commit()
    return {"acknowledged": result.rowcount or 0}
