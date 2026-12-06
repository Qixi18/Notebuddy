"""Gateway-signed account-claim event intake API."""

from __future__ import annotations

import hashlib
import hmac
import json
import time

import pytest
from fastapi.testclient import TestClient

from app.core.identity import Principal, sign_principal
from app.db.database import SessionLocal
from app.db.identity_models import UserPrincipal
from app.db.migrate import migrate_database
from app.db.model_utils import new_id
from app.main import app

SECRET = "claim-api-test-secret-0123456789"
EVENT_PATH = "/api/v1/internal/account-claims/events"
PREVIEW_PATH = "/api/v1/internal/account-claims/preview"


@pytest.fixture(scope="module", autouse=True)
def _schema() -> None:
    migrate_database()


@pytest.fixture()
def client(monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setenv("GATEWAY_INTERNAL_SECRET", SECRET)
    monkeypatch.setenv("NOTEBOOK_REQUIRE_IDENTITY", "true")
    return TestClient(app)


def _seed_principals() -> tuple[str, str]:
    source_id, target_id = new_id(), new_id()
    with SessionLocal() as db:
        db.add_all([
            UserPrincipal(id=source_id, kind="anonymous", status="active", status_version=3),
            UserPrincipal(id=target_id, kind="user", status="active", status_version=2),
        ])
        db.commit()
    return source_id, target_id


def _headers(target_id: str, body: bytes, *, timestamp: str | None = None) -> dict[str, str]:
    timestamp = timestamp or str(int(time.time()))
    principal = Principal(target_id, "user")
    event_signature = hmac.new(
        SECRET.encode(), b"account-claim-v1." + timestamp.encode() + b"." + body,
        hashlib.sha256,
    ).hexdigest()
    return {
        "content-type": "application/json",
        "x-nb-internal-principal": target_id,
        "x-nb-internal-kind": "user",
        "x-nb-internal-timestamp": timestamp,
        "x-nb-internal-signature": sign_principal(SECRET, principal, timestamp),
        "x-nb-claim-timestamp": timestamp,
        "x-nb-claim-signature": event_signature,
    }


def _body(source_id: str, target_id: str, *, event_id: str | None = None) -> bytes:
    return json.dumps({
        "event_id": event_id or new_id(),
        "authorization_id": new_id(),
        "source_owner_id": source_id,
        "target_owner_id": target_id,
        "source_version": 3,
        "target_version": 2,
        "idempotency_key": "claim-api-test-request",
        "request_hash": "a" * 64,
        "manifest_version": 1,
        "manifest_hash": "b" * 64,
    }, separators=(",", ":")).encode()


def _preview_body(source_id: str, target_id: str) -> bytes:
    return json.dumps({
        "source_owner_id": source_id,
        "target_owner_id": target_id,
    }, separators=(",", ":")).encode()


def _preview_headers(target_id: str, body: bytes, *, timestamp: str | None = None) -> dict[str, str]:
    headers = _headers(target_id, body, timestamp=timestamp)
    timestamp = headers["x-nb-claim-timestamp"]
    headers["x-nb-claim-signature"] = hmac.new(
        SECRET.encode(), b"account-claim-preview-v1." + timestamp.encode() + b"." + body,
        hashlib.sha256,
    ).hexdigest()
    return headers


def test_signed_claim_event_creates_and_replays_the_same_claim(client: TestClient) -> None:
    source_id, target_id = _seed_principals()
    body = _body(source_id, target_id)
    headers = _headers(target_id, body)

    first = client.post(EVENT_PATH, content=body, headers=headers)
    replay = client.post(EVENT_PATH, content=body, headers=headers)

    assert first.status_code == 202
    assert replay.status_code == 202
    assert first.json() == replay.json()
    assert first.json()["status"] == "pending"


def test_claim_event_rejects_a_forged_payload_signature(client: TestClient) -> None:
    source_id, target_id = _seed_principals()
    body = _body(source_id, target_id)
    headers = _headers(target_id, body)
    headers["x-nb-claim-signature"] = "0" * 64

    response = client.post(EVENT_PATH, content=body, headers=headers)

    assert response.status_code == 401


def test_claim_event_target_must_match_the_authenticated_gateway_principal(
    client: TestClient,
) -> None:
    source_id, signed_target_id = _seed_principals()
    _, authenticated_target_id = _seed_principals()
    body = _body(source_id, signed_target_id)
    headers = _headers(authenticated_target_id, body)

    response = client.post(EVENT_PATH, content=body, headers=headers)

    assert response.status_code == 403


def test_signed_preview_returns_only_aggregate_manifest_and_lifecycle_versions(
    client: TestClient,
) -> None:
    source_id, target_id = _seed_principals()
    body = _preview_body(source_id, target_id)

    response = client.post(PREVIEW_PATH, content=body, headers=_preview_headers(target_id, body))

    assert response.status_code == 200
    payload = response.json()
    assert payload["source_owner_id"] == source_id
    assert payload["target_owner_id"] == target_id
    assert payload["source_version"] == 3
    assert payload["target_version"] == 2
    assert payload["ready"] is True
    assert "resource_counts" in payload
    assert "private" not in response.text


def test_signed_preview_rejects_a_target_not_bound_to_gateway_identity(client: TestClient) -> None:
    source_id, signed_target_id = _seed_principals()
    _, authenticated_target_id = _seed_principals()
    body = _preview_body(source_id, signed_target_id)

    response = client.post(
        PREVIEW_PATH,
        content=body,
        headers=_preview_headers(authenticated_target_id, body),
    )

    assert response.status_code == 403


def test_signed_preview_rejects_a_tampered_body(client: TestClient) -> None:
    source_id, target_id = _seed_principals()
    body = _preview_body(source_id, target_id)
    headers = _preview_headers(target_id, body)

    response = client.post(
        PREVIEW_PATH,
        content=body.replace(target_id.encode(), new_id().encode()),
        headers=headers,
    )

    assert response.status_code == 401
