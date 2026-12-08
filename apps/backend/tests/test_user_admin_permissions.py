"""Administrator authority is reserved for registered accounts (stage 3).

The role column is shared by anonymous and registered principals, so the
guards are enforced in the service layer and at the role-assignment endpoint.
"""

from __future__ import annotations

import time

import pytest
from fastapi.testclient import TestClient

from app.core.identity import Principal, sign_principal
from app.db.database import SessionLocal
from app.db.identity_models import UserPrincipal
from app.db.migrate import migrate_database
from app.main import app
from app.services.errors import ApplicationError
from app.services.principal_registry import require_admin

SECRET = "test-secret-user-admin"
ADMIN_ID = "registered-admin"
REGISTERED_ID = "registered-plain"
ANON_ADMIN_ID = "anonymous-with-admin-role"
ANON_ID = "anonymous-plain"


@pytest.fixture(scope="module", autouse=True)
def _schema() -> None:
    migrate_database()


def _seed(principal_id: str, *, kind: str, role: str) -> None:
    with SessionLocal() as db:
        if db.get(UserPrincipal, principal_id) is None:
            db.add(UserPrincipal(
                id=principal_id, kind=kind, role=role, status="active", status_version=1,
            ))
            db.commit()


@pytest.fixture()
def client(monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setenv("NOTEBOOK_ENABLE_USER_ADMIN", "true")
    monkeypatch.setenv("GATEWAY_INTERNAL_SECRET", SECRET)
    monkeypatch.setenv("NOTEBOOK_REQUIRE_IDENTITY", "true")
    _seed(ADMIN_ID, kind="user", role="admin")
    _seed(REGISTERED_ID, kind="user", role="user")
    _seed(ANON_ADMIN_ID, kind="anonymous", role="admin")
    _seed(ANON_ID, kind="anonymous", role="user")
    return TestClient(app)


def _headers(principal_id: str, kind: str = "user") -> dict[str, str]:
    timestamp = str(int(time.time()))
    signature = sign_principal(SECRET, Principal(principal_id, kind), timestamp)
    return {
        "x-nb-internal-principal": principal_id,
        "x-nb-internal-kind": kind,
        "x-nb-internal-timestamp": timestamp,
        "x-nb-internal-signature": signature,
    }


def test_require_admin_rejects_an_anonymous_principal_with_the_role_column() -> None:
    _seed(ANON_ADMIN_ID, kind="anonymous", role="admin")
    with SessionLocal() as db, pytest.raises(ApplicationError) as denied:
        require_admin(db, ANON_ADMIN_ID)
    assert denied.value.status_code == 403


def test_require_admin_accepts_an_active_registered_administrator() -> None:
    _seed(ADMIN_ID, kind="user", role="admin")
    with SessionLocal() as db:
        assert require_admin(db, ADMIN_ID).id == ADMIN_ID


def test_anonymous_principal_cannot_use_the_administrator_api(client: TestClient) -> None:
    response = client.get(
        "/api/v1/admin/user-system/principals", headers=_headers(ANON_ADMIN_ID, "anonymous"),
    )
    assert response.status_code == 403


def test_administrator_role_cannot_be_granted_to_an_anonymous_principal(
    client: TestClient,
) -> None:
    response = client.put(
        f"/api/v1/admin/user-system/principals/{ANON_ID}/role",
        json={"role": "admin"},
        headers=_headers(ADMIN_ID),
    )
    assert response.status_code == 409
    with SessionLocal() as db:
        principal = db.get(UserPrincipal, ANON_ID)
        assert principal is not None and principal.role == "user"


def test_administrator_role_can_be_granted_to_a_registered_account(client: TestClient) -> None:
    response = client.put(
        f"/api/v1/admin/user-system/principals/{REGISTERED_ID}/role",
        json={"role": "admin"},
        headers=_headers(ADMIN_ID),
    )
    assert response.status_code == 204
    with SessionLocal() as db:
        principal = db.get(UserPrincipal, REGISTERED_ID)
        assert principal is not None and principal.role == "admin"


def test_administrator_cannot_remove_their_own_role(client: TestClient) -> None:
    response = client.put(
        f"/api/v1/admin/user-system/principals/{ADMIN_ID}/role",
        json={"role": "user"},
        headers=_headers(ADMIN_ID),
    )
    assert response.status_code == 409
