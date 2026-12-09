"""Worker-path coverage for the account-claim Saga.

The claim is leased before the Saga runs, so ``claim.status`` is already
``transferring`` on the first execution. These tests pin the ordering: the
manifest ledger must be persisted by the worker itself, resources must actually
move, and only then may the claim complete and the source principal retire.

Each test starts with an empty global claim queue in the isolated run schema.
"""

from __future__ import annotations

from datetime import timedelta

import pytest
from sqlalchemy import select

from app.core.config import settings
from app.db.account_models import AccountClaim, AccountClaimItem
from app.db.database import SessionLocal
from app.db.identity_models import UserPrincipal, UserSystemPolicy
from app.db.migrate import migrate_database
from app.db.model_utils import new_id, utc_now
from app.db.models import Course, CurriculumImport
from app.services import account_claim as account_claim_service
from app.services.account_claim import (
    claim_next_account_claim,
    execute_frozen_account_claim,
    freeze_account_claim,
    reconcile_account_claim,
    record_verified_claim_event,
)
from app.services.account_claim_manifest import build_account_claim_manifest
from app.services.errors import ApplicationError
from app.services.user_usage import assert_storage_quota, storage_usage_bytes

pytestmark = pytest.mark.usefixtures("isolated_business_tables")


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
    return claim


def _items(claim_id: str) -> list[AccountClaimItem]:
    with SessionLocal() as db:
        return list(db.scalars(
            select(AccountClaimItem).where(AccountClaimItem.claim_id == claim_id)
        ).all())


def _lease_and_run(claim_id: str) -> None:
    """Mimic the worker loop: lease the claim, then run the Saga."""
    with SessionLocal() as db:
        leased = claim_next_account_claim(db)
    assert leased is not None and leased.claim_id == claim_id, "the test claim must be the leased candidate"
    reconcile_account_claim(leased.claim_id, leased.lease_token)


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
    leave the migration blocked.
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
    # still pending. The next worker must receive a fresh fencing token.
    with SessionLocal() as db:
        db.add(AccountClaimItem(
            claim_id=claim.id,
            resource_type="courses",
            resource_id=course_id,
            source_owner_id=source_id,
            target_owner_id=target_id,
            status="pending",
            expected_hash=claim.manifest_hash,
            created_at=utc_now(),
            updated_at=utc_now(),
        ))
        row = db.get(AccountClaim, claim.id)
        assert row is not None
        row.status = "transferring"
        row.lease_token = "expired-lease"
        row.lease_until = utc_now() - timedelta(seconds=1)
        db.commit()

    with SessionLocal() as db:
        leased = claim_next_account_claim(db)
    assert leased is not None and leased.claim_id == claim.id
    with SessionLocal() as db:
        resumed = execute_frozen_account_claim(db, claim_id=claim.id, lease_token=leased.lease_token)
        resumed_status = resumed.status
        resumed_error = resumed.error_code
        db.rollback()
    assert resumed_status == "completed", resumed_error

    with SessionLocal() as db:
        transferred = db.get(Course, course_id)
        untouched = db.get(Course, late_course_id)
        source = db.get(UserPrincipal, source_id)
    assert transferred is not None and transferred.owner_id == target_id
    assert untouched is not None and untouched.owner_id == source_id
    assert source is not None and source.status == "retired"
    assert len(_items(claim.id)) == 1


@pytest.fixture
def storage_policy(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "data_dir", tmp_path)
    settings.originals_dir.mkdir()
    with SessionLocal() as db:
        original_limit = db.get(UserSystemPolicy, 1).registered_storage_bytes

    def set_limit(limit):
        with SessionLocal() as db:
            db.get(UserSystemPolicy, 1).registered_storage_bytes = limit
            db.commit()

    yield set_limit
    set_limit(original_limit)


def _curriculum(db, owner_id: str, content: bytes) -> str:
    record_id = new_id()
    filename = f"curriculum-{record_id}.pdf"
    (settings.originals_dir / filename).write_bytes(content)
    db.add(CurriculumImport(id=record_id, owner_id=owner_id, stored_filename=filename,
                            principal_version=db.get(UserPrincipal, owner_id).status_version, status="confirmed"))
    return record_id


def _partial_curriculum_transfer(db, claim: AccountClaim, moved: str, pending: str) -> None:
    db.get(CurriculumImport, moved).owner_id = claim.target_owner_id
    db.add_all(AccountClaimItem(
        claim_id=claim.id, resource_type="curriculum_imports", resource_id=resource_id,
        source_owner_id=claim.source_owner_id, target_owner_id=claim.target_owner_id,
        status=status, expected_hash=claim.manifest_hash,
    ) for resource_id, status in ((moved, "transferred"), (pending, "pending")))


@pytest.mark.parametrize("resume", [False, True])
def test_claim_waits_until_target_has_space_for_all_originals(storage_policy, resume) -> None:
    source_id, target_id = _seed_principals()
    with SessionLocal() as db:
        first = _curriculum(db, source_id, b"abc")
        second = _curriculum(db, source_id, b"def")
        _curriculum(db, target_id, b"ghij")
        db.commit()
    storage_policy(9)
    claim_id = _record_claim(source_id, target_id).id
    with SessionLocal() as db:
        claim = freeze_account_claim(db, claim_id=claim_id)
        if resume:
            _partial_curriculum_transfer(db, claim, first, second)
            db.commit()

    _lease_and_run(claim_id)
    with SessionLocal() as db:
        claim = db.get(AccountClaim, claim_id)
        assert claim.status == "failed_retryable"
        assert claim.error_code == "storage_quota_exceeded"
        assert db.get(CurriculumImport, first).owner_id == (target_id if resume else source_id)
        assert db.get(CurriculumImport, second).owner_id == source_id
        assert storage_usage_bytes(db, target_id) == (7 if resume else 4)
        assert db.get(UserPrincipal, source_id).status == "frozen"
        claim.updated_at = utc_now() - timedelta(seconds=21)
        db.commit()

    storage_policy(10)
    _lease_and_run(claim_id)
    with SessionLocal() as db:
        claim = db.get(AccountClaim, claim_id)
        assert claim.status == "completed", claim.error_code
        assert db.get(CurriculumImport, first).owner_id == target_id
        assert db.get(CurriculumImport, second).owner_id == target_id
        assert storage_usage_bytes(db, target_id) == 10


def test_started_claim_reserves_remaining_space_from_other_claims_and_uploads(storage_policy) -> None:
    first_source, target_id = _seed_principals()
    second_source, _ = _seed_principals()
    with SessionLocal() as db:
        moved = _curriculum(db, first_source, b"ab")
        pending = _curriculum(db, first_source, b"cdef")
        competing = _curriculum(db, second_source, b"ghijk")
        db.commit()
    storage_policy(10)
    first_claim = _record_claim(first_source, target_id)
    second_claim = _record_claim(second_source, target_id)
    first_claim_id, second_claim_id = first_claim.id, second_claim.id
    with SessionLocal() as db:
        first_claim = freeze_account_claim(db, claim_id=first_claim_id)
        _partial_curriculum_transfer(db, first_claim, moved, pending)
        first_claim.status = "failed_retryable"
        db.commit()
        freeze_account_claim(db, claim_id=second_claim_id)

    with SessionLocal() as db, pytest.raises(ApplicationError) as rejected:
        assert_storage_quota(db, target_id, 5)
    assert rejected.value.status_code == 413

    _lease_and_run(second_claim_id)
    with SessionLocal() as db:
        assert db.get(AccountClaim, second_claim_id).error_code == "storage_quota_exceeded"
        assert db.get(CurriculumImport, competing).owner_id == second_source
        first_claim = db.get(AccountClaim, first_claim_id)
        first_claim.updated_at = utc_now() - timedelta(seconds=21)
        db.commit()

    _lease_and_run(first_claim_id)
    with SessionLocal() as db:
        assert db.get(AccountClaim, first_claim_id).status == "completed"
        assert storage_usage_bytes(db, target_id) == 6
        db.get(AccountClaim, second_claim_id).status = "cancelled"
        db.commit()


def test_a_completed_claim_is_not_executed_twice() -> None:
    source_id, target_id = _seed_principals()
    claim = _record_claim(source_id, target_id)
    with SessionLocal() as db:
        freeze_account_claim(db, claim_id=claim.id)
    _lease_and_run(claim.id)

    with SessionLocal() as db:
        from app.services.errors import ApplicationError
        with pytest.raises(ApplicationError):
            execute_frozen_account_claim(db, claim_id=claim.id, lease_token="stale-lease-token")


def test_stale_worker_token_cannot_run_after_claim_is_released() -> None:
    source_id, target_id = _seed_principals()
    claim = _record_claim(source_id, target_id)
    with SessionLocal() as db:
        freeze_account_claim(db, claim_id=claim.id)
        first = claim_next_account_claim(db)
    assert first is not None and first.claim_id == claim.id
    with SessionLocal() as db:
        row = db.get(AccountClaim, claim.id)
        assert row is not None
        row.lease_until = utc_now() - timedelta(seconds=1)
        db.commit()
    with SessionLocal() as db:
        second = claim_next_account_claim(db)
    assert second is not None and second.claim_id == claim.id
    assert second.lease_token != first.lease_token
    with SessionLocal() as db:
        from app.services.errors import ApplicationError
        with pytest.raises(ApplicationError):
            execute_frozen_account_claim(db, claim_id=claim.id, lease_token=first.lease_token)


def test_stale_worker_token_cannot_delete_claim_source_files() -> None:
    source_id, target_id = _seed_principals()
    claim = _record_claim(source_id, target_id)
    with SessionLocal() as db:
        freeze_account_claim(db, claim_id=claim.id)
        first = claim_next_account_claim(db)
    assert first is not None and first.claim_id == claim.id

    with SessionLocal() as db:
        row = db.get(AccountClaim, claim.id)
        assert row is not None
        row.lease_until = utc_now() - timedelta(seconds=1)
        db.commit()
        second = claim_next_account_claim(db)
    assert second is not None and second.claim_id == claim.id
    assert second.lease_token != first.lease_token

    before_ref = f"owners/{source_id}/assets/stale-test/original.bin"
    after_ref = f"owners/{target_id}/assets/stale-test/original.bin"
    source_path = settings.data_dir / before_ref
    source_path.parent.mkdir(parents=True, exist_ok=True)
    source_path.write_bytes(b"source asset")
    with SessionLocal() as db:
        db.add(AccountClaimItem(
            claim_id=claim.id,
            resource_type="assets",
            resource_id=new_id(),
            source_owner_id=source_id,
            target_owner_id=target_id,
            status="transferred",
            before_ref=before_ref,
            after_ref=after_ref,
        ))
        db.commit()

    with SessionLocal() as db, pytest.raises(ApplicationError):
        account_claim_service._cleanup_claim_asset_files(
            db, claim.id, first.lease_token,
        )

    assert source_path.read_bytes() == b"source asset"
