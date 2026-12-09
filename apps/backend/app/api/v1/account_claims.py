"""Private Gateway-to-Backend account-claim event intake."""

from __future__ import annotations

import hashlib
import hmac
import time

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.identity import current_principal, internal_secret
from app.db.database import get_db
from app.db.identity_models import UserPrincipal, UserSystemPolicy
from app.services.account_claim import freeze_account_claim, record_verified_claim_event
from app.services.account_claim_manifest import build_account_claim_manifest
from app.services.errors import ApplicationError
from app.services.user_usage import assert_storage_quota, storage_usage_bytes

router = APIRouter(tags=["internal-account-claims"])
_MAX_EVENT_BYTES = 16 * 1024
_MAX_TIMESTAMP_SKEW_SECONDS = 60


class ClaimEventPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    event_id: str = Field(min_length=1, max_length=128)
    authorization_id: str = Field(min_length=1, max_length=128)
    source_owner_id: str = Field(min_length=1, max_length=64)
    target_owner_id: str = Field(min_length=1, max_length=64)
    source_version: int = Field(gt=0)
    target_version: int = Field(gt=0)
    idempotency_key: str = Field(min_length=1, max_length=200)
    request_hash: str = Field(min_length=64, max_length=64)
    manifest_version: int = Field(gt=0)
    manifest_hash: str = Field(min_length=64, max_length=64)


class ClaimEventAccepted(BaseModel):
    claim_id: str
    status: str


class ClaimPreviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    source_owner_id: str = Field(min_length=1, max_length=64)
    target_owner_id: str = Field(min_length=1, max_length=64)


class ClaimPreviewResponse(BaseModel):
    source_owner_id: str
    target_owner_id: str
    source_version: int
    target_version: int
    manifest_version: int
    manifest_hash: str
    ready: bool
    resource_counts: dict[str, int]
    total_bytes: int
    active_job_count: int
    conflict_codes: list[str]


def _claim_event_signature(secret: str, timestamp: str, body: bytes) -> str:
    signed = b"account-claim-v1." + timestamp.encode("ascii") + b"." + body
    return hmac.new(secret.encode(), signed, hashlib.sha256).hexdigest()


def _claim_preview_signature(secret: str, timestamp: str, body: bytes) -> str:
    signed = b"account-claim-preview-v1." + timestamp.encode("ascii") + b"." + body
    return hmac.new(secret.encode(), signed, hashlib.sha256).hexdigest()


@router.post(
    "/internal/account-claims/preview",
    response_model=ClaimPreviewResponse,
    include_in_schema=False,
)
async def preview_account_claim(
    request: Request,
    db: Session = Depends(get_db),
) -> ClaimPreviewResponse:
    """Return a Gateway-signed, content-free inventory bound to live principals."""
    secret = internal_secret()
    timestamp = request.headers.get("x-nb-claim-timestamp", "")
    signature = request.headers.get("x-nb-claim-signature", "")
    if len(secret) < 16:
        raise HTTPException(status_code=503, detail="internal claim preview authentication is unavailable")
    if not timestamp.isdigit() or abs(int(time.time()) - int(timestamp)) > _MAX_TIMESTAMP_SKEW_SECONDS:
        raise HTTPException(status_code=401, detail="invalid claim preview timestamp")

    body = await request.body()
    if len(body) > _MAX_EVENT_BYTES:
        raise HTTPException(status_code=413, detail="claim preview request is too large")
    expected_signature = _claim_preview_signature(secret, timestamp, body)
    if not hmac.compare_digest(expected_signature, signature):
        raise HTTPException(status_code=401, detail="invalid claim preview signature")

    principal = current_principal(request)
    if principal is None or principal.kind != "user":
        raise HTTPException(status_code=401, detail="authenticated target account required")
    try:
        payload = ClaimPreviewRequest.model_validate_json(body)
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail="invalid claim preview payload") from exc
    if payload.target_owner_id != principal.id:
        raise HTTPException(status_code=403, detail="claim target does not match authenticated account")
    if payload.source_owner_id == payload.target_owner_id:
        raise HTTPException(status_code=422, detail="claim source and target must differ")

    source = db.scalar(select(UserPrincipal).where(UserPrincipal.id == payload.source_owner_id))
    target = db.scalar(select(UserPrincipal).where(UserPrincipal.id == payload.target_owner_id))
    if source is None or source.kind != "anonymous" or source.status != "active":
        raise HTTPException(status_code=409, detail="claim source is not an active anonymous account")
    if target is None or target.kind != "user" or target.status != "active":
        raise HTTPException(status_code=409, detail="claim target is not an active registered account")
    db.rollback()

    manifest = build_account_claim_manifest(db, source_owner_id=source.id)
    result = manifest.to_public_dict()
    try:
        assert_storage_quota(db, target.id, manifest.total_bytes)
    except ApplicationError as exc:
        if exc.status_code == 413:
            conflict_codes = sorted({*result["conflict_codes"], "storage_quota_exceeded"})
            result["conflict_codes"] = conflict_codes
            result["ready"] = False
        elif exc.status_code != 503:
            raise
    finally:
        db.rollback()
    return ClaimPreviewResponse(
        source_owner_id=source.id,
        target_owner_id=target.id,
        source_version=source.status_version,
        target_version=target.status_version,
        **result,
    )


@router.post(
    "/internal/account-claims/events",
    response_model=ClaimEventAccepted,
    status_code=202,
    include_in_schema=False,
)
async def ingest_claim_event(
    request: Request,
    db: Session = Depends(get_db),
) -> ClaimEventAccepted:
    """Accept only fresh, body-signed events from the authenticated Gateway."""
    secret = internal_secret()
    timestamp = request.headers.get("x-nb-claim-timestamp", "")
    signature = request.headers.get("x-nb-claim-signature", "")
    if len(secret) < 16:
        raise HTTPException(status_code=503, detail="internal claim event authentication is unavailable")
    if not timestamp.isdigit() or abs(int(time.time()) - int(timestamp)) > _MAX_TIMESTAMP_SKEW_SECONDS:
        raise HTTPException(status_code=401, detail="invalid claim event timestamp")

    body = await request.body()
    if len(body) > _MAX_EVENT_BYTES:
        raise HTTPException(status_code=413, detail="claim event is too large")
    expected_signature = _claim_event_signature(secret, timestamp, body)
    if not hmac.compare_digest(expected_signature, signature):
        raise HTTPException(status_code=401, detail="invalid claim event signature")

    principal = current_principal(request)
    if principal is None or principal.kind != "user":
        raise HTTPException(status_code=401, detail="authenticated target account required")

    try:
        payload = ClaimEventPayload.model_validate_json(body)
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail="invalid claim event payload") from exc
    if payload.target_owner_id != principal.id:
        raise HTTPException(status_code=403, detail="claim target does not match authenticated account")

    # Reject claims whose source files cannot fit in the target account's entire
    # registered storage limit before freezing the guest account.
    policy = db.get(UserSystemPolicy, 1)
    if policy is not None and storage_usage_bytes(db, payload.source_owner_id) > policy.registered_storage_bytes:
        raise HTTPException(status_code=413, detail="source account files exceed target storage limit")
    db.rollback()

    claim = record_verified_claim_event(
        db,
        event_id=payload.event_id,
        authorization_id=payload.authorization_id,
        payload_hash=hashlib.sha256(body).hexdigest(),
        source_owner_id=payload.source_owner_id,
        target_owner_id=payload.target_owner_id,
        source_version=payload.source_version,
        target_version=payload.target_version,
        idempotency_key=payload.idempotency_key,
        request_hash=payload.request_hash,
        manifest_version=payload.manifest_version,
        manifest_hash=payload.manifest_hash,
    )
    claim = freeze_account_claim(db, claim_id=claim.id)
    return ClaimEventAccepted(claim_id=claim.id, status=claim.status)
