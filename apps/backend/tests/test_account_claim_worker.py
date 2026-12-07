"""Worker-path coverage for the account-claim Saga.

The claim is leased before the Saga runs, so ``claim.status`` is already
``transferring`` on the first execution. These tests pin the ordering: the
manifest ledger must be persisted by the worker itself, resources must actually
move, and only then may the claim complete and the source principal retire.

Every test module shares one PostgreSQL schema, and the claim API/ledger modules
leave non-terminal ``account_claims`` rows behind. ``claim_next_account_claim``
orders by ``created_at``, so the row under test is backdated to the past. That
keeps the tests independent without touching the production claiming logic.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select

from app.db.account_models import AccountClaim, AccountClaimItem
from app.db.database import SessionLocal
from app.db.identity_models import UserPrincipal
from app.db.migrate import migrate_database
from app.db.model_utils import new_id, utc_now
from app.db.models import Course
from app.services.account_claim import (
    claim_next_account_claim,
    execute_frozen_account_claim,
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
        claim = record_verified_claim_event(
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
    _backdate_claim(claim.id)
    return claim


def _backdate_claim(claim_id: str) -> None:
    """Make this claim the oldest non-terminal row in the shared test schema."""
    with SessionLocal() as db:
        row = db.get(AccountClaim, claim_id)
        assert row is not None
        row.created_at = datetime(2000, 1, 1, tzinfo=UTC)
        row.updated_at = datetime(2000, 1, 1, tzinfo=UTC)
        db.commit()


def _items(claim_id: str) -> list[AccountClaimItem]:
    with SessionLocal() as db:
        return list(db.scalars(
            select(AccountClaimItem).where(AccountClaimItem.claim_id == claim_id)
        ).all())


def _lease_and_run(claim_id: str) -> None:
    """Mimic the worker loop: lease the claim, then run the Saga."""
    with SessionLocal() as db:
        leased = claim_next_account_claim(db)
        db.rollback()
    assert leased == claim_id, "the test claim must be the leased candidate"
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
        course = db.get(Course, course_id)
        assert course is not None and course.owner_id == target_id
        source = db.get(UserPrincipal, source_id)
        assert source is not None and source.status == "retired"

    items = _items(claim.id)
    assert items, "the worker must persist the manifest ledger before completing"
    assert {item.status for item in items} == {"transferred"}


def test_ledger_tracks_the_transferred_course() -> None:
    source_id, target_id = _seed_principals()
    course_id = new_id()
    with SessionLocal() as db:
        db.add(Course(id=course_id, name="Ledger guard course", owner_id=source_id))
        db.commit()

    claim = _record_claim(source_id, target_id)
    with SessionLocal() as db:
        freeze_account_claim(db, claim_id=claim.id)
    _lease_and_run(claim.id)

    items = _items(claim.id)
    assert any(
        item.resource_type == "courses" and item.resource_id == course_id
        and item.status == "transferred"
        for item in items
    ), "the transferred course must be tracked by the ledger"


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


def test_resuming_a_claim_reuses_the_existing_ledger() -> None:
    """A resume must keep the recorded manifest instead of re-deriving it.

    Resources that appeared after the manifest was frozen are not part of the
    claim; rebuilding the manifest here would report ``manifest_changed`` and
    strand the migration in manual review.
    """
    source_id, target_id = _seed_principals()
    course_id = new_id()
    with SessionLocal() as db:
        db.add(Course(id=course_id, name="Resume claim course", owner_id=source_id))
        db.commit()

    claim = _record_claim(source_id, target_id)
    with SessionLocal() as db:
        freeze_account_claim(db, claim_id=claim.id)

    # A resource created after the manifest snapshot must not join the claim.
    late_course_id = new_id()
    with SessionLocal() as db:
        db.add(Course(id=late_course_id, name="Created after the snapshot", owner_id=source_id))
        db.commit()

    # Simulate an interrupted batch: the ledger exists and one transfer is
    # still pending, with the claim already leased by this worker.
    with SessionLocal() as db:
        db.add(AccountClaimItem(
            claim_id=claim.id,
            resource_type="courses",
            resource_id=course_id,
            source_owner_id=source_id,
            target_owner_id=target_id,
            status="pending",
            expected_hash=claim.manifest_hash,
            created_at=datetime(2000, 1, 1, tzinfo=UTC),
            updated_at=datetime(2000, 1, 1, tzinfo=UTC),
        ))
        row = db.get(AccountClaim, claim.id)
        assert row is not None
        row.status = "transferring"
        row.lease_token = "resume-lease"
        row.lease_until = utc_now() + timedelta(seconds=120)
        db.commit()

    with SessionLocal() as db:
        resumed = execute_frozen_account_claim(
            db, claim_id=claim.id, lease_token="resume-lease",
        )
        db.rollback()
    assert resumed.status == "completed", resumed.error_code

    with SessionLocal() as db:
        transferred = db.get(Course, course_id)
        untouched = db.get(Course, late_course_id)
        source = db.get(UserPrincipal, source_id)
    assert transferred is not None and transferred.owner_id == target_id
    assert untouched is not None and untouched.owner_id == source_id
    assert source is not None and source.status == "retired"
    assert len(_items(claim.id)) == 1


def test_a_completed_claim_is_not_executed_twice() -> None:
    source_id, target_id = _seed_principals()
    claim = _record_claim(source_id, target_id)
    with SessionLocal() as db:
        freeze_account_claim(db, claim_id=claim.id)
    _lease_and_run(claim.id)

    with SessionLocal() as db:
        replay = execute_frozen_account_claim(
            db, claim_id=claim.id, lease_token="stale-lease-token",
        )
        db.rollback()
    assert replay.status == "completed"
