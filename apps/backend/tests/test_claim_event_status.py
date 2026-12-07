"""Event-level claim status: only the two parties may read an event."""

from __future__ import annotations

import time

import pytest
from fastapi.testclient import TestClient

from app.core.identity import Principal, sign_principal
from app.db.account_models import AccountClaim
from app.db.database import SessionLocal
from app.db.identity_models import UserPrincipal, UserSystemPolicy
from app.db.migrate import migrate_database
from app.db.model_utils import new_id
from app.main import app
from app.services.account_claim import record_verified_claim_event

SECRET = "test-secret-claim-events"


@pytest.fixture(scope="module", autouse=True)
def _schema() -> None:
    migrate_database()


@pytest.fixture()
def client(monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setenv("GATEWAY_INTERNAL_SECRET", SECRET)
    monkeypatch.setenv("NOTEBOOK_REQUIRE_IDENTITY", "true")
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


def _seed_claim() -> tuple[str, str, AccountClaim, str]:
    source_id, target_id = new_id(), new_id()
    event_id = new_id()
    with SessionLocal() as db:
        db.add_all([
            UserPrincipal(id=source_id, kind="anonymous", status="active", status_version=1),
            UserPrincipal(id=target_id, kind="user", status="active", status_version=1),
        ])
        policy = db.get(UserSystemPolicy, 1)
        if policy is not None:
            # The anonymous source must be able to poll its own claim event.
            policy.allow_anonymous = True
        db.commit()
        claim = record_verified_claim_event(
            db,
            event_id=event_id,
            authorization_id=new_id(),
            payload_hash="b" * 64,
            source_owner_id=source_id,
            target_owner_id=target_id,
            source_version=1,
            target_version=1,
            idempotency_key=new_id(),
            request_hash="a" * 64,
            manifest_version=1,
            manifest_hash="c" * 64,
        )
    return source_id, target_id, claim, event_id


def test_target_account_reads_its_claim_event(client: TestClient) -> None:
    _, target_id, claim, event_id = _seed_claim()
    response = client.get(
        f"/api/v1/identity/claim-events/{event_id}", headers=_headers(target_id),
    )
    assert response.status_code == 200
    body = response.json()
    assert body["event_id"] == event_id
    assert body["claim_id"] == claim.id
    assert body["claim_status"] == "pending"
    assert body["error_code"] is None


def test_source_account_reads_its_claim_event(client: TestClient) -> None:
    source_id, _, _, event_id = _seed_claim()
    response = client.get(
        f"/api/v1/identity/claim-events/{event_id}", headers=_headers(source_id, "anonymous"),
    )
    assert response.status_code == 200


def test_unrelated_account_cannot_read_the_event(client: TestClient) -> None:
    _, _, _, event_id = _seed_claim()
    response = client.get(
        f"/api/v1/identity/claim-events/{event_id}", headers=_headers(new_id()),
    )
    # A foreign event must be indistinguishable from a missing one.
    assert response.status_code == 404


def test_unknown_event_is_not_found(client: TestClient) -> None:
    response = client.get(
        f"/api/v1/identity/claim-events/{new_id()}", headers=_headers(new_id()),
    )
    assert response.status_code == 404
