"""Worker-path coverage for the account-claim Saga.

The claim is leased before the Saga runs, so ``claim.status`` is already
``transferring`` on the first execution. These tests pin the ordering: the
manifest ledger must be persisted by the worker itself, resources must actually
move, and only then may the claim complete and the source principal retire.
"""

from __future__ import annotations

import pytest
from sqlalchemy import select

from app.db.account_models import AccountClaim, AccountClaimItem
from app.db.database import SessionLocal
from app.db.identity_models import UserPrincipal
from app.db.migrate import migrate_database
from app.db.model_utils import new_id
from app.db.models import Course
from app.services.account_claim import (
    claim_next_account_claim,
    freeze_account_claim,
    reconcile_account_claim,
    record_verified_claim_event,
)
from app.services.account_claim_manifest import build_account_claim_manifest


@pytest.fixture(scope="module", autouse=True)
def _schema() -> None:
    migrate_database()


def _seed_principals() -> tuple[str, str]:
    source_id, target_id = new_id(), new_id()
    with SessionLocal() as db:
        db.add_all([
            UserPrincipal(id=source_id, kind="anonymous", status="active", status_version=3),
            UserPrincipal(id=target_id, kind="user", status="active", status_version=2),
        ])
        db.commit()
    return source_id, target_id


def _record_claim(source_id: str, target_id: str) -> AccountClaim:
    """Record a claim whose manifest matches the source's current resources."""
    with SessionLocal() as db:
        manifest = build_account_claim_manifest(db, source_owner_id=source_id)
        assert manifest.ready, manifest.conflict_codes
        return record_verified_claim_event(
            db,
            event_id=new_id(),
            authorization_id=new_id(),
            payload_hash="b" * 64,
            source_owner_id=source_id,
            target_owner_id=target_id,
            source_version=3,
            target_version=2,
            idempotency_key=new_id(),
            request_hash="a" * 64,
            manifest_version=manifest.manifest_version,
            manifest_hash=manifest.manifest_hash,
        )


def _lease_and_run(claim_id: str) -> None:
    """Mimic the worker loop: lease the claim, then run the Saga."""
    with SessionLocal() as db:
        leased = claim_next_account_claim(db)
        db.rollback()
    assert leased == claim_id
    reconcile_account_claim(claim_id)


def test_worker_persists_the_ledger_and_moves_resources() -> None:
    source_id, target_id = _seed_principals()
    course_id = new_id()
    with SessionLocal() as db:
        db.add(Course(id=course_id, name="Worker claim course", owner_id=source_id))
        db.commit()

    claim = _record_claim(source_id, target_id)
    with SessionLocal() as db:
        assert freeze_account_claim(db, claim_id=claim.id).status == "frozen"

    _lease_and_run(claim.id)

    with SessionLocal() as db:
        persisted = db.get(AccountClaim, claim.id)
        assert persisted is not None
        assert persisted.status == "completed", persisted.error_code
        items = db.scalars(
            select(AccountClaimItem).where(AccountClaimItem.claim_id == claim.id)
        ).all()
        assert items, "the worker must persist the manifest ledger before completing"
        assert {item.status for item in items} == {"transferred"}
        course = db.get(Course, course_id)
        assert course is not None and course.owner_id == target_id
        source = db.get(UserPrincipal, source_id)
        assert source is not None and source.status == "retired"


def test_worker_never_completes_without_an_initialised_ledger() -> None:
    source_id, target_id = _seed_principals()
    course_id = new_id()
    with SessionLocal() as db:
        db.add(Course(id=course_id, name="Ledger guard course", owner_id=source_id))
        db.commit()

    claim = _record_claim(source_id, target_id)
    with SessionLocal() as db:
        freeze_account_claim(db, claim_id=claim.id)
    _lease_and_run(claim.id)

    with SessionLocal() as db:
        item = db.scalar(
            select(AccountClaimItem).where(
                AccountClaimItem.claim_id == claim.id,
                AccountClaimItem.resource_type == "courses",
                AccountClaimItem.resource_id == course_id,
            )
        )
        assert item is not None, "the transferred course must be tracked by the ledger"
        assert item.status == "transferred"


def test_claim_without_resources_completes_and_retires_the_source() -> None:
    source_id, target_id = _seed_principals()
    claim = _record_claim(source_id, target_id)
    with SessionLocal() as db:
        freeze_account_claim(db, claim_id=claim.id)
    _lease_and_run(claim.id)

    with SessionLocal() as db:
        persisted = db.get(AccountClaim, claim.id)
        assert persisted is not None and persisted.status == "completed"
        source = db.get(UserPrincipal, source_id)
        assert source is not None and source.status == "retired"
