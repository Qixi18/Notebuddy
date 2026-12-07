"""Durable, idempotent account-claim event intake."""

from __future__ import annotations

import pytest
from sqlalchemy import inspect

from app.db.account_models import AccountClaim
from app.db.database import SessionLocal, engine
from app.db.identity_models import UserPrincipal
from app.db.migrate import migrate_database
from app.db.model_utils import new_id
from app.services import account_claim as account_claim_service
from app.services.account_claim import record_verified_claim_event
from app.services.errors import ApplicationError
from app.services.principal_registry import transition_principal_status


@pytest.fixture(scope="module", autouse=True)
def _schema() -> None:
    migrate_database()


def _seed_principals(source_status: str = "active") -> tuple[str, str]:
    source_id, target_id = new_id(), new_id()
    with SessionLocal() as db:
        db.add_all([
            UserPrincipal(
                id=source_id, kind="anonymous", status=source_status, status_version=3,
            ),
            UserPrincipal(id=target_id, kind="user", status="active", status_version=2),
        ])
        db.commit()
    return source_id, target_id


def _record(source_id: str, target_id: str, event_id: str | None = None, *,
            request_hash: str = "a" * 64, payload_hash: str = "b" * 64,
            authorization_id: str | None = None, idempotency_key: str = "claim-request-1"):
    event_id = event_id or new_id()
    authorization_id = authorization_id or new_id()
    with SessionLocal() as db:
        return record_verified_claim_event(
            db,
            event_id=event_id,
            authorization_id=authorization_id,
            payload_hash=payload_hash,
            source_owner_id=source_id,
            target_owner_id=target_id,
            source_version=3,
            target_version=2,
            idempotency_key=idempotency_key,
            request_hash=request_hash,
            manifest_version=1,
            manifest_hash="c" * 64,
        )


def test_verified_event_creates_claim_and_duplicate_delivery_returns_same_claim() -> None:
    source_id, target_id = _seed_principals()

    event_id, authorization_id = new_id(), new_id()
    first = _record(source_id, target_id, event_id, authorization_id=authorization_id)
    replay = _record(source_id, target_id, event_id, authorization_id=authorization_id)

    assert first.id == replay.id
    assert first.status == "pending"
    assert first.source_version == 3
    assert first.target_version == 2


def test_same_event_id_with_different_payload_is_rejected() -> None:
    source_id, target_id = _seed_principals()
    event_id, authorization_id = new_id(), new_id()
    _record(source_id, target_id, event_id, authorization_id=authorization_id)

    with pytest.raises(ApplicationError) as conflict:
        _record(source_id, target_id, event_id, authorization_id=authorization_id, payload_hash="d" * 64)
    assert conflict.value.status_code == 409


def test_idempotency_key_cannot_be_reused_for_a_different_request() -> None:
    source_id, target_id = _seed_principals()
    _record(source_id, target_id)

    with pytest.raises(ApplicationError) as conflict:
        _record(source_id, target_id, request_hash="e" * 64)
    assert conflict.value.status_code == 409


def test_same_request_with_a_new_authorization_resolves_to_existing_claim() -> None:
    source_id, target_id = _seed_principals()
    first = _record(source_id, target_id)
    second = _record(
        source_id, target_id, event_id=new_id(), authorization_id=new_id(),
    )

    assert first.id == second.id


def test_source_cannot_have_two_nonterminal_claims() -> None:
    source_id, target_id = _seed_principals()
    _record(source_id, target_id)

    with pytest.raises(ApplicationError) as conflict:
        _record(
            source_id, target_id, event_id=new_id(), authorization_id=new_id(),
            request_hash="f" * 64, idempotency_key="claim-request-2",
        )
    assert conflict.value.status_code == 409


def test_source_must_be_an_active_anonymous_principal() -> None:
    source_id, target_id = _seed_principals(source_status="frozen")

    with pytest.raises(ApplicationError) as conflict:
        _record(source_id, target_id)
    assert conflict.value.status_code == 409


def test_freezing_claim_updates_source_fence_and_claim_atomically() -> None:
    source_id, target_id = _seed_principals()
    claim = _record(source_id, target_id)

    with SessionLocal() as db:
        freeze = getattr(account_claim_service, "freeze_account_claim", None)
        assert callable(freeze), "account-claim freeze operation is missing"
        frozen = freeze(db, claim_id=claim.id)
        assert frozen.status == "frozen"
        assert frozen.source_version == 4

    with SessionLocal() as db:
        source = db.get(UserPrincipal, source_id)
        persisted_claim = db.get(AccountClaim, claim.id)
        assert source is not None and source.status == "frozen"
        assert source.status_version == 4
        assert persisted_claim is not None and persisted_claim.status == "frozen"
        assert persisted_claim.source_version == source.status_version


def test_freezing_claim_is_idempotent_after_the_source_was_fenced() -> None:
    source_id, target_id = _seed_principals()
    claim = _record(source_id, target_id)

    with SessionLocal() as db:
        freeze = getattr(account_claim_service, "freeze_account_claim", None)
        assert callable(freeze), "account-claim freeze operation is missing"
        first = freeze(db, claim_id=claim.id)
    with SessionLocal() as db:
        replay = account_claim_service.freeze_account_claim(db, claim_id=claim.id)

    assert replay.id == first.id
    assert replay.status == "frozen"
    assert replay.source_version == first.source_version


def test_freezing_claim_rejects_a_stale_target_without_freezing_the_source() -> None:
    source_id, target_id = _seed_principals()
    claim = _record(source_id, target_id)
    with SessionLocal() as db:
        transition_principal_status(
            db, target_id, to_status="frozen", expected_version=2,
        )

    with SessionLocal() as db, pytest.raises(ApplicationError) as conflict:
        account_claim_service.freeze_account_claim(db, claim_id=claim.id)
    assert conflict.value.status_code == 409

    with SessionLocal() as db:
        source = db.get(UserPrincipal, source_id)
        persisted_claim = db.get(AccountClaim, claim.id)
        assert source is not None and source.status == "active"
        assert source.status_version == 3
        assert persisted_claim is not None and persisted_claim.status == "pending"


def test_ledger_schema_has_a_partial_unique_index_for_nonterminal_claims() -> None:
    inspector = inspect(engine)
    tables = set(inspector.get_table_names())
    assert {"account_claims", "account_claim_items", "auth_inbox"} <= tables

    index = next(
        item for item in inspector.get_indexes("account_claims")
        if item["name"] == "uq_account_claims_one_nonterminal_per_source"
    )
    predicate = index.get("dialect_options", {}).get("postgresql_where")
    assert predicate is not None
    assert "completed" in str(predicate)
    assert "cancelled" in str(predicate)
