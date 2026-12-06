"""主体登记接口与幂等性（ADR-0020 / 规划 §4.2）。"""

from __future__ import annotations

import time

import pytest
from fastapi.testclient import TestClient

from app.core.identity import Principal, sign_principal
from app.db.database import SessionLocal
from app.db.identity_models import UserPrincipal
from app.db.migrate import migrate_database
from app.main import app

SECRET = "test-secret-0123456789"


@pytest.fixture(scope="module", autouse=True)
def _schema() -> None:
    """把测试库升到 head，确保 user_principals 由迁移创建而不是手工建表。"""
    migrate_database()


@pytest.fixture()
def client(monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setenv("GATEWAY_INTERNAL_SECRET", SECRET)
    monkeypatch.setenv("NOTEBOOK_REQUIRE_IDENTITY", "true")
    return TestClient(app)


def _headers(principal_id: str = "user-api", kind: str = "user") -> dict[str, str]:
    timestamp = str(int(time.time()))
    signature = sign_principal(SECRET, Principal(principal_id, kind), timestamp)
    return {
        "x-nb-internal-principal": principal_id,
        "x-nb-internal-kind": kind,
        "x-nb-internal-timestamp": timestamp,
        "x-nb-internal-signature": signature,
    }


def test_identity_requires_authentication(client: TestClient) -> None:
    assert client.get("/api/v1/identity").status_code == 401


def test_identity_returns_principal(client: TestClient) -> None:
    response = client.get("/api/v1/identity", headers=_headers())
    assert response.status_code == 200
    body = response.json()
    assert body["id"] == "user-api"
    assert body["kind"] == "user"
    assert body["status"] == "active"
    assert body["display_name"] is None


def test_identity_registration_is_idempotent(client: TestClient) -> None:
    assert client.get("/api/v1/identity", headers=_headers()).status_code == 200
    assert client.get("/api/v1/identity", headers=_headers()).status_code == 200
    with SessionLocal() as db:
        rows = db.query(UserPrincipal).filter(UserPrincipal.id == "user-api").all()
    assert len(rows) == 1


def test_first_signed_business_request_registers_principal(client: TestClient) -> None:
    response = client.get("/api/v1/courses", headers=_headers("first-request-user"))
    assert response.status_code == 200
    with SessionLocal() as db:
        row = db.get(UserPrincipal, "first-request-user")
    assert row is not None and row.status == "active"


def test_frozen_principal_cannot_access_business_requests(client: TestClient) -> None:
    with SessionLocal() as db:
        db.add(UserPrincipal(id="frozen-user", kind="user", status="frozen"))
        db.commit()
    response = client.get("/api/v1/courses", headers=_headers("frozen-user"))
    assert response.status_code == 403
    assert response.json()["detail"] == "account is frozen"


def test_identity_preserves_anonymous_kind(client: TestClient) -> None:
    response = client.get("/api/v1/identity", headers=_headers("anon-api", "anonymous"))
    assert response.status_code == 200
    assert response.json()["kind"] == "anonymous"


def test_identity_rejects_forged_signature(client: TestClient) -> None:
    headers = _headers("forged-user")
    headers["x-nb-internal-signature"] = "0" * 64
    assert client.get("/api/v1/identity", headers=headers).status_code == 401


def test_identity_rejected_when_enforcement_enabled_without_headers(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("GATEWAY_INTERNAL_SECRET", SECRET)
    monkeypatch.setenv("NOTEBOOK_REQUIRE_IDENTITY", "true")
    response = TestClient(app).get("/api/v1/identity")
    assert response.status_code == 401
