"""Account provider API ownership, credential and boundary checks."""

from __future__ import annotations

import base64
import time

import pytest
from fastapi.testclient import TestClient

from app.core.identity import Principal, sign_principal
from app.db.database import SessionLocal
from app.db.identity_models import UserPrincipal, UserSystemPolicy
from app.main import app

SECRET = "account-api-test-secret-0123456789"


def _headers(principal_id: str, kind: str = "user") -> dict[str, str]:
    timestamp = str(int(time.time()))
    signature = sign_principal(SECRET, Principal(principal_id, kind), timestamp)
    return {
        "x-nb-internal-principal": principal_id,
        "x-nb-internal-kind": kind,
        "x-nb-internal-timestamp": timestamp,
        "x-nb-internal-signature": signature,
    }


def _set_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("NOTEBUDDY_USER_CREDENTIAL_ACTIVE_KEY_VERSION", "v1")
    monkeypatch.setenv("NOTEBUDDY_USER_CREDENTIAL_ENCRYPTION_KEY_1", base64.b64encode(b"z" * 32).decode())


def _add_principal(principal_id: str, kind: str = "user") -> None:
    with SessionLocal() as db:
        db.add(UserPrincipal(id=principal_id, kind=kind, status="active", status_version=1))
        db.commit()


@pytest.fixture()
def client(monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setenv("GATEWAY_INTERNAL_SECRET", SECRET)
    monkeypatch.setenv("NOTEBOOK_REQUIRE_IDENTITY", "true")
    return TestClient(app)


def test_provider_api_hides_keys_and_enforces_owner_isolation(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    _set_key(monkeypatch)
    _add_principal("account-api-user-a")
    _add_principal("account-api-user-b")
    headers_a, headers_b = _headers("account-api-user-a"), _headers("account-api-user-b")

    saved = client.put(
        "/api/v1/account/ai-providers/openai",
        headers=headers_a,
        json={"model": "gpt-4.1-mini", "api_key": "synthetic-owner-a-key", "is_default": True},
    )
    assert saved.status_code == 200, saved.text
    assert "synthetic-owner-a-key" not in saved.text
    assert saved.json()["key_configured"] is True

    listed_a = client.get("/api/v1/account/ai-providers", headers=headers_a)
    assert listed_a.status_code == 200
    assert "synthetic-owner-a-key" not in listed_a.text
    assert [item["provider_type"] for item in listed_a.json()["providers"]] == ["openai"]

    listed_b = client.get("/api/v1/account/ai-providers", headers=headers_b)
    assert listed_b.status_code == 200
    assert listed_b.json()["providers"] == []

    cross_default = client.patch(
        "/api/v1/account/ai-providers/default", headers=headers_b, json={"provider_type": "openai"},
    )
    assert cross_default.status_code == 404
    assert cross_default.json()["detail"]["code"] == "provider_not_found"

    cross_delete = client.delete("/api/v1/account/ai-providers/openai", headers=headers_b)
    assert cross_delete.status_code == 204
    still_there = client.get("/api/v1/account/ai-providers", headers=headers_a)
    assert [item["provider_type"] for item in still_there.json()["providers"]] == ["openai"]

    second = client.put(
        "/api/v1/account/ai-providers/deepseek",
        headers=headers_a,
        json={"model": "deepseek-chat", "api_key": "synthetic-owner-a-key-2", "is_default": False},
    )
    assert second.status_code == 200, second.text
    switched = client.patch(
        "/api/v1/account/ai-providers/default", headers=headers_a, json={"provider_type": "deepseek"},
    )
    assert switched.status_code == 200
    defaults = {
        item["provider_type"]: item["is_default"]
        for item in client.get("/api/v1/account/ai-providers", headers=headers_a).json()["providers"]
    }
    assert defaults == {"openai": False, "deepseek": True}

    deleted = client.delete("/api/v1/account/ai-providers/deepseek", headers=headers_a)
    assert deleted.status_code == 204
    remaining = client.get("/api/v1/account/ai-providers", headers=headers_a).json()["providers"]
    assert [item["provider_type"] for item in remaining] == ["openai"]
    assert remaining[0]["is_default"] is False


def test_provider_api_rejects_anonymous_accounts(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    _set_key(monkeypatch)
    with SessionLocal() as db:
        db.merge(UserSystemPolicy(id=1, allow_anonymous=True))
        db.commit()

    anonymous = client.get("/api/v1/account/ai-providers", headers=_headers("account-api-anon", "anonymous"))
    assert anonymous.status_code == 403
    assert anonymous.json()["detail"]["code"] == "registered_account_required"

    unauthenticated = client.get("/api/v1/account/ai-providers")
    assert unauthenticated.status_code == 401


def test_provider_api_requires_encryption_and_rejects_unknown_providers_or_urls(
    client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    _add_principal("account-api-user-c")
    headers = _headers("account-api-user-c")
    monkeypatch.delenv("NOTEBUDDY_USER_CREDENTIAL_ENCRYPTION_KEY_1", raising=False)
    monkeypatch.setenv("NOTEBUDDY_USER_CREDENTIAL_ACTIVE_KEY_VERSION", "v1")

    unavailable = client.put(
        "/api/v1/account/ai-providers/openai",
        headers=headers,
        json={"model": "gpt-4.1-mini", "api_key": "synthetic-key", "is_default": True},
    )
    assert unavailable.status_code == 503
    assert unavailable.json()["detail"]["code"] == "credential_storage_unavailable"

    _set_key(monkeypatch)
    unsupported = client.put(
        "/api/v1/account/ai-providers/anthropic",
        headers=headers,
        json={"model": "claude", "api_key": "synthetic-key", "is_default": True},
    )
    assert unsupported.status_code == 422
    assert unsupported.json()["detail"]["code"] == "provider_not_supported"

    custom_url = client.put(
        "/api/v1/account/ai-providers/openai",
        headers=headers,
        json={"model": "gpt-4.1-mini", "api_key": "synthetic-key", "is_default": True,
              "base_url": "https://attacker.invalid/v1"},
    )
    assert custom_url.status_code == 422


def test_provider_api_connection_test_uses_saved_encrypted_credential(
    client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    import app.services.user_account_settings as account_settings

    _set_key(monkeypatch)
    _add_principal("account-api-user-test")
    headers = _headers("account-api-user-test")
    saved = client.put(
        "/api/v1/account/ai-providers/openai",
        headers=headers,
        json={"model": "gpt-4.1-mini", "api_key": "synthetic-test-key", "is_default": True},
    )
    assert saved.status_code == 200, saved.text

    class FakeResponse:
        status_code = 200

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def iter_raw(self, chunk_size=4096):
            yield b'{"ok":true}'

    class FakeClient:
        def __init__(self, *_args, **_kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def stream(self, *_args, **_kwargs):
            return FakeResponse()

    monkeypatch.setattr(account_settings.httpx, "Client", FakeClient)
    tested = client.post("/api/v1/account/ai-providers/openai/test", headers=headers)
    assert tested.status_code == 200
    assert tested.json() == {"ok": True, "status": "connected"}
