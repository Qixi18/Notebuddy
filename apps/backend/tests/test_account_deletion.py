"""Account deletion lifecycle: request, worker execution and recovery."""

from __future__ import annotations

from datetime import timedelta

import pytest
from sqlalchemy import select, update

from app.db.account_models import AccountClaim, AccountDeletion
from app.db.database import SessionLocal
from app.db.identity_models import UserDailyUsage, UserPrincipal
from app.db.migrate import migrate_database
from app.db.model_utils import new_id, utc_now
from app.services.account_deletion import (
    claim_next_account_deletion,
    process_account_deletion,
    request_account_deletion,
)
from app.services.errors import ApplicationError


@pytest.fixture(scope="module", autouse=True)
def _schema() -> None:
    migrate_database()


def _seed(*, status: str = "active", version: int = 1, kind: str = "user") -> str:
    principal_id = new_id()
    with SessionLocal() as db:
        db.add(UserPrincipal(
            id=principal_id, kind=kind, status=status, status_version=version,
        ))
        db.commit()
    return principal_id


def _claim_own_deletion(deletion_id: str) -> None:
    """Lease the deletion under test.

    Deletion rows from other tests share this schema; cancel them first so the
    production queue (which has no per-test scoping) returns the row we created.
    """
    with SessionLocal() as db:
        db.execute(update(AccountDeletion).where(
            AccountDeletion.id != deletion_id,
            AccountDeletion.status.notin_(("completed", "cancelled")),
        ).values(status="cancelled", updated_at=utc_now()))
        db.commit()
    with SessionLocal() as db:
        claimed = claim_next_account_deletion(db)
        db.rollback()
    assert claimed == deletion_id


def test_requesting_deletion_freezes_the_principal_and_is_idempotent() -> None:
    principal_id = _seed()
    with SessionLocal() as db:
        first = request_account_deletion(db, principal_id)
    assert first.status == "pending"

    with SessionLocal() as db:
        second = request_account_deletion(db, principal_id)
    assert second.id == first.id

    with SessionLocal() as db:
        principal = db.get(UserPrincipal, principal_id)
        assert principal is not None
        assert principal.status == "frozen"
        assert principal.status_version == 2
        assert db.get(AccountDeletion, first.id) is not None


def test_worker_completes_the_deletion_and_retires_the_principal() -> None:
    principal_id = _seed()
    with SessionLocal() as db:
        deletion = request_account_deletion(db, principal_id)
    _claim_own_deletion(deletion.id)

    process_account_deletion(deletion.id)

    with SessionLocal() as db:
        principal = db.get(UserPrincipal, principal_id)
        row = db.get(AccountDeletion, deletion.id)
        usage = db.scalar(select(UserDailyUsage).where(
            UserDailyUsage.principal_id == principal_id,
        ))
    assert principal is not None and principal.status == "retired"
    assert principal.status_version == 3
    assert row is not None and row.status == "completed"
    assert usage is None


def test_deletion_is_not_reprocessed_after_completion() -> None:
    principal_id = _seed()
    with SessionLocal() as db:
        deletion = request_account_deletion(db, principal_id)
    _claim_own_deletion(deletion.id)
    process_account_deletion(deletion.id)

    # A duplicate worker pickup must be a no-op, not a second retirement.
    process_account_deletion(deletion.id)
    with SessionLocal() as db:
        row = db.get(AccountDeletion, deletion.id)
        principal = db.get(UserPrincipal, principal_id)
    assert row is not None and row.status == "completed"
    assert principal is not None and principal.status == "retired"
    assert principal.status_version == 3


def test_interrupted_deletion_is_reclaimed_after_its_lease_expires() -> None:
    principal_id = _seed()
    with SessionLocal() as db:
        deletion = request_account_deletion(db, principal_id)
    _claim_own_deletion(deletion.id)

    # Simulate a worker crash after claiming, before finishing.
    with SessionLocal() as db:
        db.execute(update(AccountDeletion).where(
            AccountDeletion.id == deletion.id,
        ).values(status="processing", updated_at=utc_now() - timedelta(minutes=5)))
        db.commit()

    with SessionLocal() as db:
        reclaimed = claim_next_account_deletion(db)
        db.rollback()
    assert reclaimed == deletion.id
    process_account_deletion(deletion.id)

    with SessionLocal() as db:
        row = db.get(AccountDeletion, deletion.id)
        principal = db.get(UserPrincipal, principal_id)
    assert row is not None and row.status == "completed"
    assert principal is not None and principal.status == "retired"


def test_an_active_claim_blocks_the_deletion_for_manual_review() -> None:
    target_id = _seed()
    source_id = _seed(kind="anonymous")
    with SessionLocal() as db:
        db.add(AccountClaim(
            id=new_id(),
            source_owner_id=source_id,
            target_owner_id=target_id,
            source_version=1,
            target_version=1,
            status="pending",
            authorization_id=new_id(),
            idempotency_key=new_id(),
            request_hash="a" * 64,
            manifest_version=1,
            manifest_hash="b" * 64,
            created_at=utc_now(),
            updated_at=utc_now(),
        ))
        db.commit()

    with SessionLocal() as db:
        deletion = request_account_deletion(db, target_id)
    _claim_own_deletion(deletion.id)
    process_account_deletion(deletion.id)

    with SessionLocal() as db:
        row = db.get(AccountDeletion, deletion.id)
        principal = db.get(UserPrincipal, target_id)
    assert row is not None
    assert row.status == "manual_review"
    assert row.error_code == "active_account_claim"
    # The account must not be retired while a claim can still touch it.
    assert principal is not None and principal.status == "frozen"


def test_retired_principal_cannot_request_deletion() -> None:
    principal_id = _seed(status="retired", version=2)
    with SessionLocal() as db, pytest.raises(ApplicationError) as missing:
        request_account_deletion(db, principal_id)
    assert missing.value.status_code == 404


def test_principal_frozen_by_another_lifecycle_cannot_request_deletion() -> None:
    # A frozen account may already be part of an account claim.
    principal_id = _seed(status="frozen", version=2)
    with SessionLocal() as db, pytest.raises(ApplicationError) as conflict:
        request_account_deletion(db, principal_id)
    assert conflict.value.status_code == 409
