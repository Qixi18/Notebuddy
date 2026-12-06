"""Durable intake for Gateway-verified account-claim events."""

from __future__ import annotations

import re

from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.db.account_models import AccountClaim, AuthInbox
from app.db.identity_models import UserPrincipal
from app.db.model_utils import new_id, utc_now
from app.services.errors import ApplicationError

_SHA256 = re.compile(r"^[0-9a-f]{64}$")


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
