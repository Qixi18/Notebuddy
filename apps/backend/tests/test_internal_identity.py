"""内部主体校验与默认拒绝中间件（ADR-0020）。"""

from __future__ import annotations

import time

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.core.identity import (
    IdentityMiddleware,
    Principal,
    enforce_identity_configuration,
    sign_principal,
    verify_principal,
)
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

    @app.get("/api/v1/health")
    def health() -> dict[str, str]:
        return {"status": "ok"}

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


def test_disabled_by_default_preserves_local_development(monkeypatch) -> None:
    monkeypatch.setenv("GATEWAY_INTERNAL_SECRET", SECRET)
    monkeypatch.delenv("NOTEBOOK_REQUIRE_IDENTITY", raising=False)
    client = TestClient(_app())
    assert client.get("/api/v1/private").status_code == 200


def test_regular_principal_cannot_read_operator_settings(monkeypatch) -> None:
    monkeypatch.setenv("GATEWAY_INTERNAL_SECRET", SECRET)
    monkeypatch.setenv("NOTEBOOK_REQUIRE_IDENTITY", "true")
    response = TestClient(backend_app).get("/api/v1/settings", headers=_headers())
    assert response.status_code == 403


