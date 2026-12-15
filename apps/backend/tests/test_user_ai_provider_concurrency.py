"""Concurrent per-owner provider writes stay serialized on the isolated database."""

from __future__ import annotations

import base64
from concurrent.futures import ThreadPoolExecutor

import pytest
from sqlalchemy import select

from app.db.database import SessionLocal
from app.db.identity_models import UserPrincipal
from app.db.model_utils import new_id
from app.db.user_account_models import UserAIProvider
from app.services.user_account_settings import (
    save_user_provider,
    set_user_provider_default,
)


def _set_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("NOTEBUDDY_USER_CREDENTIAL_ACTIVE_KEY_VERSION", "v1")
    monkeypatch.setenv("NOTEBUDDY_USER_CREDENTIAL_ENCRYPTION_KEY_1", base64.b64encode(b"c" * 32).decode())


def _add_principal(owner_id: str) -> None:
    with SessionLocal() as db:
        db.add(UserPrincipal(id=owner_id, kind="user", status="active", status_version=1))
        db.commit()


def _save(owner_id: str, provider_type: str, *, make_default: bool) -> None:
    with SessionLocal() as db:
        save_user_provider(
            db, owner_id, provider_type=provider_type,
            model="gpt-4.1-mini" if provider_type == "openai" else "deepseek-chat",
            api_key=f"synthetic-{provider_type}-key", make_default=make_default,
        )


def _defaults(owner_id: str) -> dict[str, bool]:
    with SessionLocal() as db:
        rows = db.scalars(select(UserAIProvider).where(UserAIProvider.owner_id == owner_id)).all()
        return {row.provider_type: row.is_default for row in rows}


def test_concurrent_first_creates_cannot_produce_two_defaults(monkeypatch):
    _set_key(monkeypatch)
    owner_id = new_id()
    _add_principal(owner_id)

    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = [
            pool.submit(_save, owner_id, provider, make_default=True)
            for provider in ("openai", "deepseek")
        ]
        for future in futures:
            future.result()

    defaults = _defaults(owner_id)
    assert set(defaults) == {"openai", "deepseek"}
    assert list(defaults.values()).count(True) == 1


def test_concurrent_default_switches_leave_exactly_one_default(monkeypatch):
    _set_key(monkeypatch)
    owner_id = new_id()
    _add_principal(owner_id)
    _save(owner_id, "openai", make_default=True)
    _save(owner_id, "deepseek", make_default=False)

    def switch(provider_type: str) -> None:
        with SessionLocal() as db:
            set_user_provider_default(db, owner_id, provider_type)

    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = [pool.submit(switch, provider) for provider in ("openai", "deepseek")]
        for future in futures:
            future.result()

    defaults = _defaults(owner_id)
    assert set(defaults) == {"openai", "deepseek"}
    assert list(defaults.values()).count(True) == 1


def test_concurrent_same_provider_creates_leave_one_row(monkeypatch):
    _set_key(monkeypatch)
    owner_id = new_id()
    _add_principal(owner_id)

    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = [pool.submit(_save, owner_id, "openai", make_default=True) for _ in range(2)]
        for future in futures:
            future.result()

    defaults = _defaults(owner_id)
    assert defaults == {"openai": True}
