"""内部主体校验与默认拒绝中间件（ADR-0020）。"""

from __future__ import annotations

import hashlib
import hmac
import time

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.core.identity import (
    LOCAL_PRINCIPAL_ID,
    IdentityMiddleware,
    Principal,
    current_principal,
    enforce_identity_configuration,
    sign_principal,
    verify_principal,
)
from app.db.database import SessionLocal
from app.db.identity_models import UserPrincipal
from app.main import app as backend_app

SECRET = "test-secret-0123456789"


def _headers(
    *,
    secret: str = SECRET,
    principal_id: str = "user-a",
    kind: str = "user",
    timestamp: int | None = None,
    signature: str | None = None,
) -> dict[str, str]:
    ts = str(int(time.time()) if timestamp is None else timestamp)
    sig = signature if signature is not None else sign_principal(secret, Principal(principal_id, kind), ts)
    return {
        "x-nb-internal-principal": principal_id,
        "x-nb-internal-kind": kind,
        "x-nb-internal-timestamp": ts,
        "x-nb-internal-signature": sig,
    }


def _app() -> FastAPI:
    app = FastAPI()
    app.add_middleware(IdentityMiddleware)

    @app.get("/api/v1/private")
    def private() -> dict[str, bool]:
        return {"ok": True}

    @app.get("/api/v1/private/{item}")
    def private_item(item: str) -> dict[str, str]:
        return {"item": item}

    @app.get("/api/v1/health")
    def health() -> dict[str, str]:
        return {"status": "ok"}

    @app.get("/api/v1/principal")
    def principal() -> dict[str, str | None]:
        value = current_principal()
        return {"id": value.id if value else None, "kind": value.kind if value else None}

    return app


def test_accepts_valid_signature() -> None:
    assert verify_principal(SECRET, _headers()) == Principal("user-a", "user")


def test_accepts_anonymous_kind() -> None:
    assert verify_principal(SECRET, _headers(kind="anonymous")) == Principal("user-a", "anonymous")


def test_rejects_tampered_subject() -> None:
    headers = _headers()
    headers["x-nb-internal-principal"] = "user-b"
    assert verify_principal(SECRET, headers) is None


def test_rejects_expired_timestamp() -> None:
    assert verify_principal(SECRET, _headers(timestamp=int(time.time()) - 120)) is None


def test_rejects_future_timestamp_beyond_skew() -> None:
    assert verify_principal(SECRET, _headers(timestamp=int(time.time()) + 120)) is None


def test_rejects_missing_headers() -> None:
    assert verify_principal(SECRET, {}) is None


def test_rejects_unconfigured_secret() -> None:
    assert verify_principal("", _headers()) is None


def test_rejects_unknown_kind() -> None:
    headers = {**_headers(), "x-nb-internal-kind": "admin"}
    assert verify_principal(SECRET, headers) is None


def test_rejects_non_numeric_timestamp() -> None:
    headers = _headers()
    headers["x-nb-internal-timestamp"] = "abc"
    assert verify_principal(SECRET, headers) is None


def test_requires_identity_when_enabled(monkeypatch) -> None:
    monkeypatch.setenv("GATEWAY_INTERNAL_SECRET", SECRET)
    monkeypatch.setenv("NOTEBOOK_REQUIRE_IDENTITY", "true")
    client = TestClient(_app())
    assert client.get("/api/v1/private").status_code == 401
    assert client.get("/api/v1/private", headers=_headers()).status_code == 200


@pytest.fixture
def request_signature_client(monkeypatch) -> TestClient:
    monkeypatch.setenv("GATEWAY_INTERNAL_SECRET", SECRET)
    monkeypatch.setenv("NOTEBOOK_REQUIRE_IDENTITY", "true")
    monkeypatch.delenv("NOTEBOOK_REQUIRE_REQUEST_SIGNATURE", raising=False)
    monkeypatch.setattr(IdentityMiddleware, "_principal_status", staticmethod(lambda _: ("active", True)))
    return TestClient(_app())


def _request_signature_headers() -> dict[str, str]:
    headers = _headers()
    timestamp = headers["x-nb-internal-timestamp"]
    payload = f"internal-req-v2.GET./api/v1/private.user-a.user.{timestamp}".encode()
    headers["x-nb-internal-request-signature"] = hmac.new(
        SECRET.encode(), payload, hashlib.sha256,
    ).hexdigest()
    return headers


def test_accepts_valid_request_signature_without_signing_query(request_signature_client) -> None:
    from app.core.identity import REQUEST_SIGNATURE_HEADER, sign_internal_request

    headers = _request_signature_headers()
    assert sign_internal_request(
        SECRET, Principal("user-a", "user"), headers["x-nb-internal-timestamp"],
        "get", "/api/v1/private",
    ) == headers[REQUEST_SIGNATURE_HEADER]
    response = request_signature_client.get("/api/v1/private?view=compact", headers=headers)
    assert response.status_code == 200


def test_request_signature_binds_encoded_transport_path(request_signature_client, monkeypatch) -> None:
    monkeypatch.setenv("NOTEBOOK_REQUIRE_REQUEST_SIGNATURE", "true")
    headers = _headers()
    timestamp = headers["x-nb-internal-timestamp"]
    path = "/api/v1/private/%E6%A3%AE%E6%9E%97"
    payload = f"internal-req-v2.GET.{path}.user-a.user.{timestamp}".encode()
    headers["x-nb-internal-request-signature"] = hmac.new(SECRET.encode(), payload, hashlib.sha256).hexdigest()
    response = request_signature_client.get(f"{path}?view=compact", headers=headers)
    assert response.status_code == 200
    assert response.json() == {"item": "森林"}


@pytest.mark.parametrize(("method", "path"), [
    ("POST", "/api/v1/private"),
    ("GET", "/api/v1/principal"),
    ("GET", "/api/v1/health"),
])
def test_rejects_request_signature_bound_to_different_method_or_path(
    request_signature_client, method, path,
) -> None:
    response = request_signature_client.request(method, path, headers=_request_signature_headers())
    assert response.status_code == 401


@pytest.mark.parametrize("enabled", ["true", "1"])
def test_required_request_signature_rejects_legacy_headers(
    request_signature_client, monkeypatch, enabled,
) -> None:
    monkeypatch.setenv("NOTEBOOK_REQUIRE_REQUEST_SIGNATURE", enabled)
    assert request_signature_client.get("/api/v1/private", headers=_headers()).status_code == 401
    assert request_signature_client.get("/api/v1/health").status_code == 200


def test_rejects_forged_signature_through_middleware(monkeypatch) -> None:
    monkeypatch.setenv("GATEWAY_INTERNAL_SECRET", SECRET)
    monkeypatch.setenv("NOTEBOOK_REQUIRE_IDENTITY", "true")
    client = TestClient(_app())
    forged = _headers(signature="0" * 64)
    assert client.get("/api/v1/private", headers=forged).status_code == 401


def test_public_health_path_is_exempt(monkeypatch) -> None:
    monkeypatch.setenv("GATEWAY_INTERNAL_SECRET", SECRET)
    monkeypatch.setenv("NOTEBOOK_REQUIRE_IDENTITY", "true")
    client = TestClient(_app())
    assert client.get("/api/v1/health").status_code == 200


def test_shared_mode_requires_identity_and_internal_secret(monkeypatch) -> None:
    monkeypatch.setenv("DATABASE_URL", "postgresql+psycopg://user:pass@localhost/notebuddy")
    monkeypatch.setenv("NOTEBOOK_DEPLOYMENT_MODE", "shared")
    monkeypatch.delenv("NOTEBOOK_REQUIRE_IDENTITY", raising=False)
    monkeypatch.delenv("GATEWAY_INTERNAL_SECRET", raising=False)
    with pytest.raises(RuntimeError, match="NOTEBOOK_REQUIRE_IDENTITY"):
        enforce_identity_configuration()
    monkeypatch.setenv("NOTEBOOK_REQUIRE_IDENTITY", "true")
    with pytest.raises(RuntimeError, match="GATEWAY_INTERNAL_SECRET"):
        enforce_identity_configuration()
    monkeypatch.setenv("GATEWAY_INTERNAL_SECRET", SECRET)
    enforce_identity_configuration()


def test_preflight_is_not_blocked(monkeypatch) -> None:
    monkeypatch.setenv("GATEWAY_INTERNAL_SECRET", SECRET)
    monkeypatch.setenv("NOTEBOOK_REQUIRE_IDENTITY", "true")
    client = TestClient(_app())
    response = client.options("/api/v1/private")
    assert response.status_code != 401


def test_local_direct_mode_registers_fixed_single_user_principal(monkeypatch) -> None:
    monkeypatch.setenv("NOTEBOOK_DEPLOYMENT_MODE", "local")
    monkeypatch.delenv("GATEWAY_INTERNAL_SECRET", raising=False)
    monkeypatch.setenv("NOTEBOOK_REQUIRE_IDENTITY", "false")
    client = TestClient(_app())
    response = client.get("/api/v1/principal")
    assert response.status_code == 200
    assert response.json() == {"id": LOCAL_PRINCIPAL_ID, "kind": "user"}
    with SessionLocal() as db:
        principal = db.get(UserPrincipal, LOCAL_PRINCIPAL_ID)
    assert principal is not None and principal.kind == "user" and principal.status == "active"


def test_configured_internal_secret_disables_local_fallback(monkeypatch) -> None:
    monkeypatch.setenv("NOTEBOOK_DEPLOYMENT_MODE", "local")
    monkeypatch.setenv("GATEWAY_INTERNAL_SECRET", SECRET)
    monkeypatch.delenv("NOTEBOOK_REQUIRE_IDENTITY", raising=False)
    client = TestClient(_app())
    assert client.get("/api/v1/private").status_code == 401
    forged = _headers(signature="0" * 64)
    assert client.get("/api/v1/private", headers=forged).status_code == 401


def test_regular_principal_cannot_read_operator_settings(monkeypatch) -> None:
    monkeypatch.setenv("GATEWAY_INTERNAL_SECRET", SECRET)
    monkeypatch.setenv("NOTEBOOK_REQUIRE_IDENTITY", "true")
    response = TestClient(backend_app).get("/api/v1/settings", headers=_headers())
    assert response.status_code == 403
