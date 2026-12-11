"""Account deletion lifecycle: request, worker execution and recovery."""

from __future__ import annotations

from datetime import timedelta

import pytest
from sqlalchemy import delete, select, update

from app.core.config import settings
from app.db.account_models import AccountClaim, AccountDeletion
from app.db.database import SessionLocal
from app.db.identity_models import UserDailyUsage, UserPrincipal, UserSystemPolicy
from app.db.migrate import migrate_database
from app.db.model_utils import new_id, utc_now
from app.db.models import Course, CurriculumImport, Material
from app.services.account_deletion import (
    claim_next_account_deletion,
    expire_old_anonymous_accounts,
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


@pytest.fixture()
def deletion_factory():
    """Create deletions owned by the current test and remove them afterwards.

    The worker claims the oldest global row, so a deletion left behind by an
    earlier test would be leased first. Each test therefore cleans up only the
    rows it created; no test rewrites another test's data.
    """
    created: list[str] = []

    def create(principal_id: str) -> AccountDeletion:
        with SessionLocal() as db:
            row = request_account_deletion(db, principal_id)
        created.append(row.id)
        return row

    yield create

    if created:
        with SessionLocal() as db:
            db.execute(delete(AccountDeletion).where(AccountDeletion.id.in_(created)))
            db.commit()


def _claim_deletion(deletion_id: str):
    with SessionLocal() as db:
        claimed = claim_next_account_deletion(db)
    assert claimed is not None and claimed.deletion_id == deletion_id, "the test deletion must be the leased candidate"
    return claimed


def test_requesting_deletion_freezes_the_principal_and_is_idempotent(
    deletion_factory,
) -> None:
    principal_id = _seed()
    first = deletion_factory(principal_id)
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


def test_worker_completes_the_deletion_and_retires_the_principal(deletion_factory) -> None:
    principal_id = _seed()
    deletion = deletion_factory(principal_id)
    lease = _claim_deletion(deletion.id)

    process_account_deletion(lease.deletion_id, lease.lease_token)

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


def test_deletion_is_not_reprocessed_after_completion(deletion_factory) -> None:
    principal_id = _seed()
    deletion = deletion_factory(principal_id)
    lease = _claim_deletion(deletion.id)
    process_account_deletion(lease.deletion_id, lease.lease_token)

    # A duplicate worker pickup must be a no-op, not a second retirement.
    process_account_deletion(lease.deletion_id, lease.lease_token)
    with SessionLocal() as db:
        row = db.get(AccountDeletion, deletion.id)
        principal = db.get(UserPrincipal, principal_id)
    assert row is not None and row.status == "completed"
    assert principal is not None and principal.status == "retired"
    assert principal.status_version == 3


def test_interrupted_deletion_is_reclaimed_after_its_lease_expires(deletion_factory) -> None:
    principal_id = _seed()
    deletion = deletion_factory(principal_id)
    lease = _claim_deletion(deletion.id)

    # Simulate a worker crash after claiming: the lease is stale and no one
    # refreshed it.
    with SessionLocal() as db:
        db.execute(update(AccountDeletion).where(
            AccountDeletion.id == deletion.id,
        ).values(
            status="processing",
            updated_at=utc_now() - timedelta(minutes=5),
            lease_until=utc_now() - timedelta(minutes=5),
        ))
        db.commit()

    lease = _claim_deletion(deletion.id)
    process_account_deletion(lease.deletion_id, lease.lease_token)

    with SessionLocal() as db:
        row = db.get(AccountDeletion, deletion.id)
        principal = db.get(UserPrincipal, principal_id)
    assert row is not None and row.status == "completed"
    assert principal is not None and principal.status == "retired"


def test_a_second_worker_cannot_claim_a_live_deletion(deletion_factory) -> None:
    principal_id = _seed()
    deletion = deletion_factory(principal_id)
    lease = _claim_deletion(deletion.id)

    # The first worker still holds an unexpired lease.
    with SessionLocal() as db:
        stolen = claim_next_account_deletion(db)
    assert stolen is None

    process_account_deletion(lease.deletion_id, lease.lease_token)
    with SessionLocal() as db:
        row = db.get(AccountDeletion, deletion.id)
        principal = db.get(UserPrincipal, principal_id)
    assert row is not None and row.status == "completed"
    assert principal is not None and principal.status == "retired"


def test_stale_deletion_token_cannot_run_after_reclaim(deletion_factory) -> None:
    principal_id = _seed()
    deletion = deletion_factory(principal_id)
    first = _claim_deletion(deletion.id)
    with SessionLocal() as db:
        db.execute(update(AccountDeletion).where(
            AccountDeletion.id == deletion.id,
        ).values(lease_until=utc_now() - timedelta(seconds=1)))
        db.commit()
    second = _claim_deletion(deletion.id)
    assert second.lease_token != first.lease_token
    process_account_deletion(first.deletion_id, first.lease_token)
    with SessionLocal() as db:
        row = db.get(AccountDeletion, deletion.id)
        principal = db.get(UserPrincipal, principal_id)
    assert row is not None and row.status == "processing"
    assert row.lease_token == second.lease_token
    assert principal is not None and principal.status == "frozen"
    process_account_deletion(second.deletion_id, second.lease_token)


@pytest.mark.parametrize(("claim_status", "expected_status", "expected_error"), [
    ("pending", "retryable", "active_account_claim"),
    ("blocked", "blocked", "blocked_account_claim"),
])
def test_an_active_claim_blocks_deletion_without_retiring_account(
    deletion_factory, claim_status: str, expected_status: str, expected_error: str,
) -> None:
    target_id = _seed()
    source_id = _seed(kind="anonymous")
    with SessionLocal() as db:
        db.add(AccountClaim(
            id=new_id(),
            source_owner_id=source_id,
            target_owner_id=target_id,
            source_version=1,
            target_version=1,
            status=claim_status,
            authorization_id=new_id(),
            idempotency_key=new_id(),
            request_hash="a" * 64,
            manifest_version=1,
            manifest_hash="b" * 64,
            created_at=utc_now(),
            updated_at=utc_now(),
        ))
        db.commit()

    deletion = deletion_factory(target_id)
    lease = _claim_deletion(deletion.id)
    process_account_deletion(lease.deletion_id, lease.lease_token)

    with SessionLocal() as db:
        row = db.get(AccountDeletion, deletion.id)
        principal = db.get(UserPrincipal, target_id)
    assert row is not None
    assert row.status == expected_status
    assert row.error_code == expected_error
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


def test_expiration_rechecks_activity_before_freezing(monkeypatch) -> None:
    refreshed_id = _seed(kind="anonymous")
    expired_id = _seed(kind="anonymous")
    now = utc_now()
    with SessionLocal() as db:
        policy = db.get(UserSystemPolicy, 1)
        db.execute(update(UserPrincipal).where(UserPrincipal.id.in_((refreshed_id, expired_id))).values(
            last_seen_at=now - timedelta(days=policy.anonymous_retention_days + 1),
        ))
        db.commit()

    with SessionLocal() as db:
        scan = db.scalars

        def refresh_after_scan(*args, **kwargs):
            rows = scan(*args, **kwargs)
            with SessionLocal() as activity:
                activity.execute(update(UserPrincipal).where(UserPrincipal.id == refreshed_id).values(last_seen_at=now))
                activity.commit()
            return rows

        monkeypatch.setattr(db, "scalars", refresh_after_scan)
        assert expire_old_anonymous_accounts(db, now=now) == 1

    with SessionLocal() as db:
        assert db.get(UserPrincipal, refreshed_id).status == "active"
        assert db.get(UserPrincipal, expired_id).status == "frozen"
        assert db.scalar(select(AccountDeletion).where(AccountDeletion.principal_id == refreshed_id)) is None
        db.execute(delete(AccountDeletion).where(AccountDeletion.principal_id == expired_id))
        db.commit()


def test_deletion_removes_owned_originals_and_preserves_other_files(deletion_factory, tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(settings, "data_dir", tmp_path)
    settings.originals_dir.mkdir()
    owner_id, other_id = _seed(), _seed()
    originals = {name: settings.originals_dir / name for name in ("curriculum.pdf", "legacy.pdf", "shared.pdf")}
    for path in originals.values():
        path.write_bytes(b"account deletion test")
    unrelated = tmp_path / "unrelated.pdf"
    unrelated.write_bytes(b"unrelated")

    course_id = new_id()
    with SessionLocal() as db:
        db.add(Course(id=course_id, owner_id=owner_id, name="Legacy course"))
        db.flush()
        db.add(Material(course_id=course_id, lecture_title="Legacy material", original_filename="legacy.pdf",
                        stored_filename="legacy.pdf", size_bytes=20, status="completed"))
        db.add_all(CurriculumImport(owner_id=principal, principal_version=1, stored_filename=name, status="confirmed")
                   for principal, name in ((owner_id, "curriculum.pdf"), (owner_id, "shared.pdf"),
                                           (other_id, "shared.pdf"), (owner_id, "../unrelated.pdf")))
        db.commit()

    deletion = deletion_factory(owner_id)
    lease = _claim_deletion(deletion.id)
    process_account_deletion(lease.deletion_id, lease.lease_token)

    with SessionLocal() as db:
        assert db.get(AccountDeletion, deletion.id).status == "completed"
        assert db.scalar(select(CurriculumImport).where(CurriculumImport.owner_id == owner_id)) is None
        assert db.scalar(select(CurriculumImport).where(CurriculumImport.owner_id == other_id)) is not None
    assert not originals["curriculum.pdf"].exists()
    assert not originals["legacy.pdf"].exists()
    assert originals["shared.pdf"].read_bytes() == b"account deletion test"
    assert unrelated.read_bytes() == b"unrelated"
