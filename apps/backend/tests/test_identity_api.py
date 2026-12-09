"""主体登记接口与幂等性（ADR-0020 / 规划 §4.2）。"""

from __future__ import annotations

import time

import pytest
from fastapi.testclient import TestClient

from app.core.identity import Principal, sign_principal
from app.db.database import SessionLocal
from app.db.identity_models import UserPrincipal, UserSystemPolicy
from app.db.migrate import migrate_database
from app.main import app
from app.services.errors import ApplicationError
from app.services.principal_registry import transition_principal_status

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
    with SessionLocal() as db:
        db.merge(UserSystemPolicy(id=1, allow_anonymous=True))
        db.commit()
    response = client.get("/api/v1/identity", headers=_headers("anon-api", "anonymous"))
    assert response.status_code == 200
    assert response.json()["kind"] == "anonymous"


def test_anonymous_can_use_base_api_but_ai_is_denied_before_provider(client, monkeypatch) -> None:
    from app.db.models import Course

    with SessionLocal() as db:
        db.merge(UserSystemPolicy(id=1, allow_anonymous=True))
        db.add(UserPrincipal(id="anon-base-user", kind="anonymous"))
        db.flush()
        db.add(Course(id="anon-base-course", owner_id="anon-base-user", name="临时课程"))
        db.commit()
    monkeypatch.setenv("NOTEBOOK_ENABLE_DAILY_AI_LIMIT", "false")
    monkeypatch.setattr(
        "app.api.v1.assistant.run_answer",
        lambda *_args, **_kwargs: pytest.fail("anonymous AI request reached the model provider"),
    )

    headers = _headers("anon-base-user", "anonymous")
    base_response = client.get("/api/v1/courses", headers=headers)
    ai_response = client.post("/api/v1/courses/anon-base-course/assistant", json={
        "question": "synthetic question",
    }, headers=headers)

    assert base_response.status_code == 200
    assert ai_response.status_code == 403


def test_ai_route_recognition_uses_endpoint_metadata_not_url_tokens() -> None:
    from app.api.v1.agent import send_agent_message
    from app.api.v1.assistant import ask_assistant
    from app.api.v1.forest_imports import rank_relations
    from app.api.v1.generation import create_generation_job
    from app.api.v1.material_routes.processing import (
        reparse_material_route,
        retry_asset_parse_route,
        retry_material,
    )
    from app.api.v1.material_routes.uploads import (
        upload_material_route,
        upload_notebook_asset_route,
        upload_notebook_file_route,
    )
    from app.api.v1.notebook_routes.suggestions import create_selection_suggestion
    from app.core.identity import _AI_ENDPOINT_MARKER

    for endpoint in (
        send_agent_message,
        ask_assistant,
        rank_relations,
        create_generation_job,
        create_selection_suggestion,
        reparse_material_route,
        retry_asset_parse_route,
        retry_material,
        upload_material_route,
        upload_notebook_asset_route,
        upload_notebook_file_route,
    ):
        assert getattr(endpoint, _AI_ENDPOINT_MARKER, False)


def test_ai_endpoint_decorator_rejects_anonymous_before_running_endpoint() -> None:
    from fastapi.responses import JSONResponse

    from app.core.identity import _CURRENT_PRINCIPAL, Principal, ai_endpoint

    called = False

    @ai_endpoint
    def model_endpoint():
        nonlocal called
        called = True

    token = _CURRENT_PRINCIPAL.set(Principal("anonymous-ai-test", "anonymous"))
    try:
        response = model_endpoint()
    finally:
        _CURRENT_PRINCIPAL.reset(token)

    assert isinstance(response, JSONResponse)
    assert response.status_code == 403
    assert not called


def test_provider_guard_rejects_anonymous_even_from_unmarked_endpoint() -> None:
    from fastapi import HTTPException

    from app.core.identity import _CURRENT_PRINCIPAL, Principal, ensure_ai_provider_access

    token = _CURRENT_PRINCIPAL.set(Principal("anonymous-provider-test", "anonymous"))
    try:
        with pytest.raises(HTTPException) as caught:
            ensure_ai_provider_access()
    finally:
        _CURRENT_PRINCIPAL.reset(token)

    assert caught.value.status_code == 403


def test_ai_quota_switch_controls_only_registered_ai_endpoint_calls(monkeypatch) -> None:
    import json

    from app.core.identity import _CURRENT_PRINCIPAL, Principal, ai_endpoint

    quota_calls = []

    class FakeSession:
        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return None

    monkeypatch.setattr("app.db.database.SessionLocal", lambda: FakeSession())
    monkeypatch.setattr(
        "app.services.principal_registry.ensure_principal",
        lambda *_args, **_kwargs: object(),
    )

    def reserve(_db, _principal):
        quota_calls.append(True)
        return False, 4, 4

    monkeypatch.setattr("app.services.user_usage.reserve_ai_request", reserve)
    endpoint = ai_endpoint(lambda: "provider-called")
    token = _CURRENT_PRINCIPAL.set(Principal("registered-ai-test", "user"))
    try:
        monkeypatch.setenv("NOTEBOOK_ENABLE_DAILY_AI_LIMIT", "false")
        assert endpoint() == "provider-called"
        assert quota_calls == []

        monkeypatch.setenv("NOTEBOOK_ENABLE_DAILY_AI_LIMIT", "true")
        response = endpoint()
    finally:
        _CURRENT_PRINCIPAL.reset(token)

    assert response.status_code == 429
    assert json.loads(response.body) == {
        "detail": "daily AI request limit reached", "used": 4, "limit": 4,
    }
    assert quota_calls == [True]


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


def test_principal_lifecycle_transition_increments_version_and_checks_expected_version() -> None:
    with SessionLocal() as db:
        principal = UserPrincipal(id="lifecycle-version-user", kind="anonymous", status="active")
        db.add(principal)
        db.commit()

        frozen = transition_principal_status(
            db, principal.id, to_status="frozen", expected_version=1,
        )
        assert frozen.status == "frozen"
        assert frozen.status_version == 2
        from app.services.principal_registry import ensure_principal

        persisted = ensure_principal(db, principal_id=principal.id, kind="anonymous")
        assert persisted.status == "frozen"
        assert persisted.status_version == 2

        with pytest.raises(ApplicationError) as stale:
            transition_principal_status(
                db, principal.id, to_status="active", expected_version=1,
            )
        assert stale.value.status_code == 409

        resumed = transition_principal_status(
            db, principal.id, to_status="active", expected_version=2,
        )
        assert resumed.status == "active"
        assert resumed.status_version == 3

        retired = transition_principal_status(
            db, principal.id, to_status="frozen", expected_version=3,
        )
        retired = transition_principal_status(
            db, principal.id, to_status="retired", expected_version=retired.status_version,
        )
        assert retired.status == "retired"
        assert retired.status_version == 5
        with pytest.raises(ApplicationError) as terminal:
            transition_principal_status(
                db, principal.id, to_status="active", expected_version=5,
            )
        assert terminal.value.status_code == 409
