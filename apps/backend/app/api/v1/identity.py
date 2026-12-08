"""当前主体只读接口（规划 §4.2）。

只返回安全 DTO：不暴露认证库字段、不暴露内部签名细节。
"""

from __future__ import annotations

from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.feature_flags import daily_ai_limit_enabled, user_admin_enabled
from app.core.identity import current_principal
from app.db.account_models import AccountClaim, AccountDeletion, AuthInbox
from app.db.database import get_db
from app.db.identity_models import UserDailyUsage, UserSystemPolicy
from app.services.account_deletion import request_account_deletion
from app.services.principal_registry import ensure_principal
from app.services.user_usage import storage_usage_bytes

router = APIRouter(tags=["identity"])


class IdentityRead(BaseModel):
    id: str
    kind: str
    status: str
    role: str
    daily_ai_limit_enabled: bool = False
    user_admin_enabled: bool = False
    display_name: str | None = None
    daily_ai_calls_used: int = 0
    daily_ai_calls_limit: int = 0
    storage_bytes_used: int = 0
    storage_bytes_limit: int = 0
    anonymous_retention_days: int | None = None
    account_claim_status: str | None = None
    account_claim_error_code: str | None = None
    account_deletion_status: str | None = None


@router.get("/identity", response_model=IdentityRead)
def read_identity(request: Request, db: Session = Depends(get_db)) -> IdentityRead:
    principal = current_principal(request)
    if principal is None:
        raise HTTPException(status_code=401, detail="authentication required")
    row = ensure_principal(db, principal_id=principal.id, kind=principal.kind)
    policy = db.get(UserSystemPolicy, 1)
    usage = db.get(UserDailyUsage, (row.id, datetime.now(UTC).date()))
    claim = db.scalar(select(AccountClaim).where(
        (AccountClaim.source_owner_id == row.id) | (AccountClaim.target_owner_id == row.id),
    ).order_by(AccountClaim.created_at.desc(), AccountClaim.id).limit(1))
    deletion = db.scalar(select(AccountDeletion).where(
        AccountDeletion.principal_id == row.id,
    ).order_by(AccountDeletion.created_at.desc(), AccountDeletion.id).limit(1))
    ai_limit = 0 if policy is None else (
        policy.anonymous_daily_ai_calls if row.kind == "anonymous" else policy.registered_daily_ai_calls
    )
    storage_limit = 0 if policy is None else (
        policy.anonymous_storage_bytes if row.kind == "anonymous" else policy.registered_storage_bytes
    )
    return IdentityRead(
        id=row.id,
        kind=row.kind,
        status=row.status,
        role=row.role,
        daily_ai_limit_enabled=daily_ai_limit_enabled(),
        user_admin_enabled=user_admin_enabled(),
        display_name=row.display_name,
        daily_ai_calls_used=usage.ai_calls if usage else 0,
        daily_ai_calls_limit=ai_limit,
        storage_bytes_used=storage_usage_bytes(db, row.id),
        storage_bytes_limit=storage_limit,
        anonymous_retention_days=policy.anonymous_retention_days if row.kind == "anonymous" and policy else None,
        account_claim_status=claim.status if claim else None,
        account_claim_error_code=claim.error_code if claim else None,
        account_deletion_status=deletion.status if deletion else None,
    )


@router.post("/identity/deletion", status_code=202)
def begin_identity_deletion(request: Request, db: Session = Depends(get_db)) -> dict[str, str]:
    principal = current_principal(request)
    if principal is None:
        raise HTTPException(status_code=401, detail="authentication required")
    deletion = request_account_deletion(db, principal.id)
    return {"deletion_id": deletion.id, "status": deletion.status}


class ClaimEventRead(BaseModel):
    """Progress of one Gateway event and the business claim it created."""

    event_id: str
    claim_id: str
    claim_status: str
    error_code: str | None = None
    received_at: datetime
    updated_at: datetime


@router.get("/identity/claim-events/{event_id}", response_model=ClaimEventRead)
def read_claim_event(
    event_id: str, request: Request, db: Session = Depends(get_db),
) -> ClaimEventRead:
    principal = current_principal(request)
    if principal is None:
        raise HTTPException(status_code=401, detail="authentication required")
    inbox = db.get(AuthInbox, event_id)
    claim = db.get(AccountClaim, inbox.claim_id) if inbox is not None else None
    # Only the two parties of the claim may read its progress. Everything else
    # is reported as missing so an event id cannot be probed for existence.
    if claim is None or principal.id not in {claim.source_owner_id, claim.target_owner_id}:
        raise HTTPException(status_code=404, detail="claim event not found")
    return ClaimEventRead(
        event_id=inbox.event_id,
        claim_id=claim.id,
        claim_status=claim.status,
        error_code=claim.error_code,
        received_at=inbox.received_at,
        updated_at=claim.updated_at,
    )
