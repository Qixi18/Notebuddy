"""Account provider API ownership, credential and boundary checks."""

from __future__ import annotations

import base64
import gzip
import json
import time

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.core.identity import Principal, sign_principal
from app.db.database import SessionLocal
from app.db.identity_models import UserPrincipal, UserSystemPolicy
from app.db.user_account_models import UserAIProvider
from app.main import app

SECRET = "account-api-test-secret-0123456789"
_REAL_HTTPX_CLIENT = httpx.Client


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

    cross_test = client.post("/api/v1/account/ai-providers/openai/test", headers=headers_b)
    assert cross_test.status_code == 404
    assert cross_test.json()["detail"]["code"] == "provider_not_found"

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

        def iter_bytes(self, chunk_size=4096):
            yield b'{"choices":[{"message":{"role":"assistant","content":"OK"}}]}'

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


def test_provider_api_reports_system_provider_availability_without_echoing_key(
    client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.core.config import settings

    _add_principal("account-api-system-availability")
    headers = _headers("account-api-system-availability")
    monkeypatch.setattr(settings, "deepseek_api_key", None)
    unavailable = client.get("/api/v1/account/ai-providers", headers=headers)
    assert unavailable.status_code == 200
    assert unavailable.json()["system_provider_available"] is False

    monkeypatch.setattr(settings, "deepseek_api_key", "synthetic-system-key-must-not-leak")
    monkeypatch.setattr(settings, "deepseek_base_url", "https://api.deepseek.com")
    monkeypatch.setattr(settings, "deepseek_model", "deepseek-chat")
    available = client.get("/api/v1/account/ai-providers", headers=headers)
    assert available.status_code == 200
    assert available.json()["system_provider_available"] is True
    assert "synthetic-system-key-must-not-leak" not in available.text


def test_provider_api_validation_errors_do_not_echo_submitted_api_key(
    client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    _set_key(monkeypatch)
    _add_principal("account-api-validation")
    headers = _headers("account-api-validation")
    secret = "synthetic-validation-secret-value"

    invalid_field = client.put(
        "/api/v1/account/ai-providers/openai",
        headers=headers,
        json={"model": "gpt-4.1-mini", "api_key": {"value": secret}, "is_default": True},
    )
    assert invalid_field.status_code == 422
    assert secret not in invalid_field.text

    extra_field = client.put(
        "/api/v1/account/ai-providers/openai",
        headers=headers,
        json={
            "model": "gpt-4.1-mini", "api_key": secret, "is_default": True,
            "base_url": f"https://attacker.invalid/{secret}",
        },
    )
    assert extra_field.status_code == 422
    assert secret not in extra_field.text

    invalid_body = client.put(
        "/api/v1/account/ai-providers/openai",
        headers={**headers, "Content-Type": "application/json"},
        content=json.dumps(secret),
    )
    assert invalid_body.status_code == 422
    assert secret not in invalid_body.text


def _save_openai_provider(client: TestClient, principal_id: str) -> dict[str, str]:
    _add_principal(principal_id)
    headers = _headers(principal_id)
    saved = client.put(
        "/api/v1/account/ai-providers/openai",
        headers=headers,
        json={"model": "gpt-4.1-mini", "api_key": "synthetic-test-key", "is_default": True},
    )
    assert saved.status_code == 200, saved.text
    return headers


def _install_fake_provider_http(
    monkeypatch: pytest.MonkeyPatch, *, status: int, body: bytes, error: Exception | None = None,
) -> dict[str, object]:
    import app.services.user_account_settings as account_settings

    calls: dict[str, object] = {}

    class FakeResponse:
        status_code = status

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def iter_bytes(self, chunk_size=4096):
            yield body

    class FakeClient:
        def __init__(self, *_args, **kwargs):
            calls["client_kwargs"] = kwargs

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def stream(self, method, url, **kwargs):
            calls["stream"] = (method, url, kwargs)
            if error is not None:
                raise error
            return FakeResponse()

    monkeypatch.setattr(account_settings.httpx, "Client", FakeClient)
    return calls


@pytest.mark.parametrize(
    ("status", "body", "expected", "ok"),
    [
        (200, b'{"choices":[{"message":{"role":"assistant","content":"OK"}}]}', "connected", True),
        (
            200,
            b'{"choices":[{"message":{"role":"assistant","content":"","reasoning_content":"Thinking..."}}]}',
            "connected",
            True,
        ),
        (200, b'{"choices":[]}', "invalid_response", False),
        (200, b'{"choices":[{"message":{"content":""}}]}', "invalid_response", False),
        (200, b'{"choices":[{"oops":"synthetic-provider-private-body"}]}', "invalid_response", False),
        (200, b'not-json synthetic-provider-private-body', "invalid_response", False),
        (200, b'', "invalid_response", False),
        (200, b'{"padding":"' + b"x" * 20000 + b'"}', "invalid_response", False),
        (401, b'{"error":{"message":"synthetic-provider-private-body"}}', "invalid_key", False),
        (403, b'{"error":{"message":"synthetic-provider-private-body"}}', "invalid_key", False),
        (429, b'{"error":{"message":"synthetic-provider-private-body"}}', "rate_limited", False),
        (
            400, b'{"error":{"code":"model_not_found","message":"synthetic-provider-private-body"}}',
            "model_or_request_unsupported", False,
        ),
        (
            400, b'{"error":{"code":"unknown_error","message":"synthetic-provider-private-body"}}',
            "provider_error", False,
        ),
        (404, b'{"error":{"message":"synthetic-provider-private-body"}}', "model_or_request_unsupported", False),
        (500, b'{"error":{"message":"synthetic-provider-private-body"}}', "provider_error", False),
    ],
)
def test_provider_api_connection_test_validates_and_classifies_responses(
    client: TestClient, monkeypatch: pytest.MonkeyPatch,
    status: int, body: bytes, expected: str, ok: bool,
) -> None:
    _set_key(monkeypatch)
    headers = _save_openai_provider(client, "account-api-connection")
    calls = _install_fake_provider_http(monkeypatch, status=status, body=body)
    tested = client.post("/api/v1/account/ai-providers/openai/test", headers=headers)

    assert tested.status_code == 200
    assert tested.json() == {"ok": ok, "status": expected}
    assert "synthetic-provider-private-body" not in tested.text
    assert calls["stream"][0] == "POST"
    assert calls["stream"][1] == "https://api.openai.com/v1/chat/completions"
    assert calls["client_kwargs"]["follow_redirects"] is False
    assert calls["client_kwargs"]["trust_env"] is False
    assert calls["client_kwargs"]["verify"] is True


def test_provider_api_connection_test_maps_network_failures(
    client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    import httpx

    _set_key(monkeypatch)
    headers = _save_openai_provider(client, "account-api-network")
    _install_fake_provider_http(monkeypatch, status=200, body=b"", error=httpx.ReadTimeout("timeout"))
    tested = client.post("/api/v1/account/ai-providers/openai/test", headers=headers)
    assert tested.json() == {"ok": False, "status": "network_unavailable"}

    _advance_test_clock(monkeypatch)
    _install_fake_provider_http(monkeypatch, status=200, body=b"", error=httpx.ConnectError("refused"))
    retried = client.post("/api/v1/account/ai-providers/openai/test", headers=headers)
    assert retried.json() == {"ok": False, "status": "network_unavailable"}


def _advance_test_clock(monkeypatch):
    from datetime import timedelta

    from app.services import user_account_settings

    later = user_account_settings.utc_now() + timedelta(seconds=31)
    monkeypatch.setattr(user_account_settings, "utc_now", lambda: later)


def test_provider_api_connection_test_is_independently_rate_limited(
    client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    _set_key(monkeypatch)
    headers = _save_openai_provider(client, "account-api-rate-limit")
    _install_fake_provider_http(
        monkeypatch, status=200, body=b'{"choices":[{"message":{"content":"OK"}}]}',
    )
    first = client.post("/api/v1/account/ai-providers/openai/test", headers=headers)
    assert first.status_code == 200
    second = client.post("/api/v1/account/ai-providers/openai/test", headers=headers)
    assert second.status_code == 429
    assert second.json()["detail"]["code"] == "provider_test_rate_limited"
    path = "/api/v1/account/ai-providers/openai"
    changed = client.put(path, headers=headers, json={"model": "new-model", "api_key": "synthetic-replacement"})
    assert changed.json()["last_tested_at"] is None
    assert client.post(path + "/test", headers=headers).status_code == 429
    assert client.delete(path, headers=headers).status_code == 204
    assert client.put(path, headers=headers, json={"model": "new-model", "api_key": "synthetic-new"}).status_code == 200
    assert client.post(path + "/test", headers=headers).status_code == 429


def test_unreadable_key_cannot_replace_current_default(client, monkeypatch):
    _set_key(monkeypatch)
    owner = "account-api-unreadable"
    headers = _save_openai_provider(client, owner)
    path = "/api/v1/account/ai-providers"
    assert client.put(path + "/deepseek", headers=headers, json={
        "model": "test-model", "api_key": "synthetic-test", "is_default": False,
    }).status_code == 200
    with SessionLocal() as db:
        row = db.scalar(select(UserAIProvider).where(
            UserAIProvider.owner_id == owner, UserAIProvider.provider_type == "deepseek",
        ))
        row.key_version = "v99999"
        db.commit()
    for response in (
        client.patch(path + "/default", headers=headers, json={"provider_type": "deepseek"}),
        client.put(path + "/deepseek", headers=headers, json={"model": "test-model", "is_default": True}),
    ):
        assert response.status_code == 503
        assert response.json()["detail"]["code"] == "provider_credential_unavailable"
    providers = client.get(path, headers=headers).json()["providers"]
    assert [p["provider_type"] for p in providers if p["is_default"]] == ["openai"]


def _install_gzip_provider_http(
    monkeypatch: pytest.MonkeyPatch, *, body: bytes,
) -> dict[str, object]:
    import app.services.user_account_settings as account_settings

    calls: dict[str, object] = {}
    compressed = gzip.compress(body)

    def handler(request: httpx.Request) -> httpx.Response:
        calls["request"] = request
        return httpx.Response(
            200,
            headers={"Content-Encoding": "gzip", "Content-Type": "application/json"},
            content=compressed,
            request=request,
        )

    def factory(*_args, **kwargs):
        return _REAL_HTTPX_CLIENT(transport=httpx.MockTransport(handler), **kwargs)

    monkeypatch.setattr(account_settings.httpx, "Client", factory)
    return calls


def test_provider_api_connection_test_decodes_gzip_and_limits_decoded_bytes(
    client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    _set_key(monkeypatch)
    headers = _save_openai_provider(client, "account-api-gzip")
    valid_body = json.dumps({
        "choices": [{"finish_reason": "stop", "message": {"role": "assistant", "content": "OK"}}],
    }).encode()
    _install_gzip_provider_http(monkeypatch, body=valid_body)
    connected = client.post("/api/v1/account/ai-providers/openai/test", headers=headers)
    assert connected.status_code == 200
    assert connected.json() == {"ok": True, "status": "connected"}

    _advance_test_clock(monkeypatch)
    oversized = json.dumps({"padding": "x" * 20000}).encode()
    _install_gzip_provider_http(monkeypatch, body=oversized)
    rejected = client.post("/api/v1/account/ai-providers/openai/test", headers=headers)
    assert rejected.status_code == 200
    assert rejected.json() == {"ok": False, "status": "invalid_response"}
