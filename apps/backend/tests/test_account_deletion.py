"""Account deletion request lifecycle (stage 4)."""

from __future__ import annotations

import pytest

from app.db.account_models import AccountDeletion
from app.db.database import SessionLocal
from app.db.identity_models import UserPrincipal
from app.db.migrate import migrate_database
from app.db.model_utils import new_id
from app.services.account_deletion import request_account_deletion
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
