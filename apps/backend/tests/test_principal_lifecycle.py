"""Principal lifecycle transitions and fencing (stages 3-4)."""

from __future__ import annotations

import time

import pytest
from fastapi.testclient import TestClient

from app.core.identity import Principal, sign_principal
from app.db.database import SessionLocal
from app.db.identity_models import UserPrincipal
from app.db.migrate import migrate_database
from app.db.model_utils import new_id
from app.main import app
from app.services.errors import ApplicationError
from app.services.principal_registry import transition_principal_status

SECRET = "test-secret-principal-lifecycle"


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


def test_freeze_and_restore_increment_the_fencing_version() -> None:
    principal_id = _seed()
    with SessionLocal() as db:
        frozen = transition_principal_status(
            db, principal_id, to_status="frozen", expected_version=1,
        )
    assert frozen.status == "frozen"
    assert frozen.status_version == 2

    with SessionLocal() as db:
        restored = transition_principal_status(
            db, principal_id, to_status="active", expected_version=2,
        )
    assert restored.status == "active"
    assert restored.status_version == 3


def test_retiring_requires_a_frozen_principal() -> None:
    principal_id = _seed()
    with SessionLocal() as db, pytest.raises(ApplicationError) as denied:
        transition_principal_status(db, principal_id, to_status="retired", expected_version=1)
    assert denied.value.status_code == 409

    with SessionLocal() as db:
        principal = db.get(UserPrincipal, principal_id)
        assert principal is not None and principal.status == "active"


def test_stale_lifecycle_version_is_rejected() -> None:
    principal_id = _seed()
    with SessionLocal() as db:
        transition_principal_status(db, principal_id, to_status="frozen", expected_version=1)
    with SessionLocal() as db, pytest.raises(ApplicationError) as conflict:
        transition_principal_status(db, principal_id, to_status="active", expected_version=1)
    assert conflict.value.status_code == 409


def test_retired_principal_cannot_use_the_api(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GATEWAY_INTERNAL_SECRET", SECRET)
    monkeypatch.setenv("NOTEBOOK_REQUIRE_IDENTITY", "true")
    principal_id = _seed()
    with SessionLocal() as db:
        transition_principal_status(db, principal_id, to_status="frozen", expected_version=1)
    with SessionLocal() as db:
        transition_principal_status(db, principal_id, to_status="retired", expected_version=2)

    timestamp = str(int(time.time()))
    signature = sign_principal(SECRET, Principal(principal_id, "user"), timestamp)
    response = TestClient(app).get("/api/v1/identity", headers={
        "x-nb-internal-principal": principal_id,
        "x-nb-internal-kind": "user",
        "x-nb-internal-timestamp": timestamp,
        "x-nb-internal-signature": signature,
    })
    assert response.status_code == 403
