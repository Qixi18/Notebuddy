"""User-owned provider resolution, request metadata and streaming admission."""

from __future__ import annotations

import base64
import contextlib
import json
from types import SimpleNamespace

import pytest
from sqlalchemy import select

from app.ai.deepseek import (
    DeepSeekClient,
    DeepSeekError,
    model_generation_client,
)
from app.core.config import settings
from app.core.identity import (
    Principal,
    admitted_ai_stream,
    ai_request_is_admitted,
    background_ai_access,
    current_principal,
    user_provider_owner_id,
)
from app.db.database import SessionLocal
from app.db.identity_models import UserPrincipal
from app.db.model_utils import new_id
from app.db.user_account_models import UserAIProvider
from app.document_processing.config import provider_client
from app.services.conversations import generate_ai_conversation_title
from app.services.user_account_settings import (
    list_user_providers,
    resolve_user_provider,
    save_user_provider,
)


def _set_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("NOTEBUDDY_USER_CREDENTIAL_ACTIVE_KEY_VERSION", "v1")
    monkeypatch.setenv("NOTEBUDDY_USER_CREDENTIAL_ENCRYPTION_KEY_1", base64.b64encode(b"k" * 32).decode())


def _add_principal(owner_id: str) -> None:
    with SessionLocal() as db:
        db.add(UserPrincipal(id=owner_id, kind="user", status="active", status_version=1))
        db.commit()


def _save_provider(
    monkeypatch: pytest.MonkeyPatch,
    *,
    provider_type: str,
    model: str,
    api_key: str,
) -> str:
    _set_key(monkeypatch)
    owner_id = new_id()
    _add_principal(owner_id)
    with SessionLocal() as db:
        save_user_provider(
            db, owner_id, provider_type=provider_type, model=model,
            api_key=api_key, make_default=True,
        )
    return owner_id


class _FakeResponse:
    status_code = 200

    def __init__(self) -> None:
        self.headers: dict[str, str] = {}

    def raise_for_status(self) -> None:
        return None

    def iter_bytes(self):
        yield json.dumps({
            "choices": [{"finish_reason": "stop", "message": {"content": "OK"}}],
            "usage": {"prompt_tokens": 5, "completion_tokens": 2, "total_tokens": 7},
        }).encode()


def _capture_stream(monkeypatch: pytest.MonkeyPatch) -> list[dict]:
    calls: list[dict] = []

    def fake_stream(method: str, url: str, **kwargs: object):
        calls.append({"method": method, "url": url, **kwargs})
        return contextlib.nullcontext(_FakeResponse())

    monkeypatch.setattr("app.ai.deepseek.httpx.stream", fake_stream)
    return calls


def _call_complete(client: DeepSeekClient, **kwargs) -> str:
    return client.complete([{"role": "user", "content": "hi"}], **kwargs)


def test_personal_openai_uses_official_endpoint_model_key_without_deepseek_params(monkeypatch):
    monkeypatch.setenv("NOTEBOOK_ENABLE_COST_ESTIMATES", "true")
    monkeypatch.setattr(settings, "deepseek_input_cost_per_million", 1.0)
    monkeypatch.setattr(settings, "deepseek_output_cost_per_million", 1.0)
    owner_id = _save_provider(
        monkeypatch, provider_type="openai", model="gpt-personal", api_key="synthetic-openai-key",
    )
    monkeypatch.setattr(settings, "deepseek_api_key", "synthetic-system-key")
    calls = _capture_stream(monkeypatch)

    with background_ai_access(lambda: None, principal_id=owner_id, check_on_enter=False):
        client = DeepSeekClient()
        assert _call_complete(client, thinking=True, timeout_seconds=2.5) == "OK"
        assert client.provider_type == "openai"
        assert client.billing_source == "byok"
        assert client.model == "gpt-personal"
        assert client.estimated_platform_cost(client.last_usage) is None

    call = calls[0]
    assert call["method"] == "POST"
    assert call["url"] == "https://api.openai.com/v1/chat/completions"
    assert call["headers"]["Authorization"] == "Bearer synthetic-openai-key"
    assert call["json"]["model"] == "gpt-personal"
    assert "thinking" not in call["json"]
    assert call["timeout"] == 2.5
    assert call["trust_env"] is False
    assert call["follow_redirects"] is False
    assert call["verify"] is True


def test_personal_deepseek_uses_official_endpoint_and_thinking_parameter(monkeypatch):
    owner_id = _save_provider(
        monkeypatch, provider_type="deepseek", model="deepseek-personal",
        api_key="synthetic-deepseek-key",
    )
    calls = _capture_stream(monkeypatch)

    with background_ai_access(lambda: None, principal_id=owner_id, check_on_enter=False):
        client = DeepSeekClient()
        assert _call_complete(client, thinking=True) == "OK"

    call = calls[0]
    assert call["url"] == "https://api.deepseek.com/chat/completions"
    assert call["headers"]["Authorization"] == "Bearer synthetic-deepseek-key"
    assert call["json"]["model"] == "deepseek-personal"
    assert call["json"]["thinking"] == {"type": "enabled"}


def test_invalid_personal_credential_fails_closed_without_system_fallback(monkeypatch):
    owner_id = _save_provider(
        monkeypatch, provider_type="openai", model="gpt-personal", api_key="synthetic-openai-key",
    )
    monkeypatch.setattr(settings, "deepseek_api_key", "synthetic-system-key")
    monkeypatch.delenv("NOTEBUDDY_USER_CREDENTIAL_ENCRYPTION_KEY_1", raising=False)
    calls = _capture_stream(monkeypatch)

    with background_ai_access(lambda: None, principal_id=owner_id, check_on_enter=False):
        client = DeepSeekClient()
        with pytest.raises(DeepSeekError) as captured:
            _call_complete(client)

    assert captured.value.code == "provider_credential_unavailable"
    assert calls == []


def test_without_personal_default_the_system_provider_is_used(monkeypatch):
    monkeypatch.setenv("NOTEBOOK_ENABLE_COST_ESTIMATES", "true")
    monkeypatch.setattr(settings, "deepseek_input_cost_per_million", 1.0)
    monkeypatch.setattr(settings, "deepseek_output_cost_per_million", 1.0)
    _set_key(monkeypatch)
    owner_id = new_id()
    _add_principal(owner_id)
    monkeypatch.setattr(settings, "deepseek_api_key", "synthetic-system-key")
    monkeypatch.setattr(settings, "deepseek_base_url", "https://api.deepseek.com")
    monkeypatch.setattr(settings, "deepseek_model", "system-model")
    calls = _capture_stream(monkeypatch)

    with background_ai_access(lambda: None, principal_id=owner_id, check_on_enter=False):
        client = DeepSeekClient()
        assert _call_complete(client) == "OK"
        assert client.billing_source == "system"
        assert client.provider_type == "deepseek"
        assert client.estimated_platform_cost(client.last_usage) is not None

    call = calls[0]
    assert call["url"] == "https://api.deepseek.com/chat/completions"
    assert call["headers"]["Authorization"] == "Bearer synthetic-system-key"
    assert call["json"]["model"] == "system-model"


def test_generation_prefers_personal_provider_while_source_snapshot_stays_system(monkeypatch):
    owner_id = _save_provider(
        monkeypatch, provider_type="openai", model="gpt-personal", api_key="synthetic-openai-key",
    )
    monkeypatch.setattr(settings, "deepseek_api_key", "synthetic-system-key")
    calls = _capture_stream(monkeypatch)
    snapshot_provider = {"model": "snapshot-system-model", "base_url": "https://api.deepseek.com"}

    with background_ai_access(lambda: None, principal_id=owner_id, check_on_enter=False):
        generation = model_generation_client(
            system_snapshot=snapshot_provider, client=DeepSeekClient(),
        )
        assert generation.billing_source == "byok"
        assert _call_complete(generation) == "OK"

        source_client = provider_client(snapshot_provider)
        assert source_client.billing_source == "system"
        assert _call_complete(source_client) == "OK"

    generation_call, source_call = calls
    assert generation_call["url"] == "https://api.openai.com/v1/chat/completions"
    assert generation_call["headers"]["Authorization"] == "Bearer synthetic-openai-key"
    assert generation_call["json"]["model"] == "gpt-personal"
    assert source_call["headers"]["Authorization"] == "Bearer synthetic-system-key"
    assert source_call["json"]["model"] == "snapshot-system-model"


def test_generation_without_personal_default_keeps_the_frozen_system_snapshot(monkeypatch):
    _set_key(monkeypatch)
    owner_id = new_id()
    _add_principal(owner_id)
    monkeypatch.setattr(settings, "deepseek_api_key", "synthetic-system-key")
    monkeypatch.setattr(settings, "deepseek_model", "current-system-model")
    calls = _capture_stream(monkeypatch)

    with background_ai_access(lambda: None, principal_id=owner_id, check_on_enter=False):
        client = model_generation_client(
            system_snapshot={"model": "snapshot-system-model", "base_url": "https://api.deepseek.com"},
            client=DeepSeekClient(),
        )
        assert _call_complete(client) == "OK"

    assert calls[0]["json"]["model"] == "snapshot-system-model"
    assert calls[0]["headers"]["Authorization"] == "Bearer synthetic-system-key"


def test_conversation_title_uses_request_timeout_and_keeps_the_same_client(monkeypatch):
    from app.ai import deepseek as deepseek_module
    from app.services import conversations

    instances: list[object] = []

    class RecordingClient:
        configured = True

        def __init__(self) -> None:
            self.settings = SimpleNamespace(deepseek_timeout_seconds=99.0)
            self.provider_type = "openai"
            self.billing_source = "byok"
            self.calls: list[dict] = []
            instances.append(self)

        def complete(self, _messages, **kwargs):
            self.calls.append(kwargs)
            return "标题"

    monkeypatch.setattr(deepseek_module, "DeepSeekClient", RecordingClient)

    result = generate_ai_conversation_title(
        [("user", "什么是梯度下降")], scope=None, note_title=None,
    )

    assert result == "标题"
    assert len(instances) == 1
    client = instances[0]
    assert client.provider_type == "openai"
    assert client.billing_source == "byok"
    assert client.calls == [
        {
            "max_tokens": 48, "temperature": 0.2, "thinking": False,
            "timeout_seconds": conversations._AI_TITLE_TIMEOUT_SECONDS,
        },
    ]


def test_conversation_title_failure_returns_none_without_fallback(monkeypatch):
    from app.ai import deepseek as deepseek_module

    instances: list[object] = []

    class FailingClient:
        configured = True
        provider_type = "openai"
        billing_source = "byok"
        settings = SimpleNamespace(deepseek_timeout_seconds=99.0)

        def __init__(self) -> None:
            instances.append(self)

        def complete(self, _messages, **_kwargs):
            raise DeepSeekError("个人凭据不可用", code="provider_credential_unavailable")

    monkeypatch.setattr(deepseek_module, "DeepSeekClient", FailingClient)
    assert generate_ai_conversation_title(
        [("user", "问题")], scope=None, note_title=None,
    ) is None
    assert len(instances) == 1


def test_admitted_stream_rebinds_principal_admission_and_provider_owner():
    principal = Principal("stream-owner", "user")
    assert current_principal() is None
    assert not ai_request_is_admitted()
    assert user_provider_owner_id() is None

    with admitted_ai_stream(principal):
        assert current_principal() == principal
        assert ai_request_is_admitted()
        assert user_provider_owner_id() == "stream-owner"

    assert current_principal() is None
    assert not ai_request_is_admitted()
    assert user_provider_owner_id() is None


def test_agent_sse_generator_binds_provider_context_for_each_slice(monkeypatch):
    from fastapi.testclient import TestClient
    from sqlalchemy.orm import sessionmaker

    from app.core.identity import LOCAL_PRINCIPAL_ID
    from app.db.database import engine, get_db
    from app.db.models import Conversation, Course
    from app.main import app
    from app.services import agent_execution

    factory = sessionmaker(bind=engine, expire_on_commit=False)

    def test_db():
        with factory() as db:
            yield db

    app.dependency_overrides[get_db] = test_db
    try:
        with factory() as db:
            db.add(UserPrincipal(
                id=LOCAL_PRINCIPAL_ID, kind="user", status="active", status_version=1,
            ))
            course = Course(name="课程", owner_id=LOCAL_PRINCIPAL_ID)
            db.add(course)
            db.flush()
            conversation = Conversation(
                course_id=course.id, title="会话", default_scope="course", scope="course",
            )
            db.add(conversation)
            db.commit()
            conversation_id = conversation.id

        observed = []

        def fake_run_agent(*_args, **_kwargs):
            observed.append((
                current_principal(), ai_request_is_admitted(), user_provider_owner_id(),
            ))
            yield {"type": "delta", "text": "部分"}
            observed.append((
                current_principal(), ai_request_is_admitted(), user_provider_owner_id(),
            ))
            yield {
                "type": "final", "answer": "最终回答", "chunks": [],
                "web_results": [], "suggestions": [],
            }

        monkeypatch.setattr(agent_execution, "run_agent", fake_run_agent)
        with TestClient(app) as client:
            response = client.post(
                f"/api/v1/conversations/{conversation_id}/agent-messages",
                json={"question": "问题"},
            )
        assert response.status_code == 200, response.text
        assert len(observed) == 2
        assert all(
            principal == Principal(LOCAL_PRINCIPAL_ID, "user")
            and admitted
            and owner_id == LOCAL_PRINCIPAL_ID
            for principal, admitted, owner_id in observed
        )
    finally:
        app.dependency_overrides.clear()


def test_saved_provider_default_switch_updates_model_test_state(monkeypatch):
    _set_key(monkeypatch)
    owner_id = new_id()
    _add_principal(owner_id)
    with SessionLocal() as db:
        save_user_provider(
            db, owner_id, provider_type="openai", model="gpt-4.1-mini",
            api_key="synthetic-openai-key", make_default=True,
        )
    with SessionLocal() as db:
        row = db.scalar(select(UserAIProvider).where(UserAIProvider.owner_id == owner_id))
        assert row is not None
        from app.db.model_utils import utc_now

        row.last_tested_at = utc_now()
        db.commit()
        unchanged = save_user_provider(
            db, owner_id, provider_type="openai", model="gpt-4.1-mini",
            api_key=None, make_default=True,
        )
        assert unchanged["last_tested_at"] is not None
        changed = save_user_provider(
            db, owner_id, provider_type="openai", model="gpt-4.1-turbo",
            api_key=None, make_default=True,
        )
        assert changed["last_tested_at"] is None


def test_blank_key_keeps_the_saved_ciphertext_and_new_key_replaces_it(monkeypatch):
    _set_key(monkeypatch)
    owner_id = new_id()
    _add_principal(owner_id)
    with SessionLocal() as db:
        save_user_provider(
            db, owner_id, provider_type="openai", model="gpt-4.1-mini",
            api_key="synthetic-original-key", make_default=True,
        )
    with SessionLocal() as db:
        save_user_provider(
            db, owner_id, provider_type="openai", model="gpt-4.1-mini",
            api_key=None, make_default=True,
        )
        kept = resolve_user_provider(db, owner_id)
        assert kept is not None and kept.api_key == "synthetic-original-key"
    with SessionLocal() as db:
        save_user_provider(
            db, owner_id, provider_type="openai", model="gpt-4.1-mini",
            api_key="synthetic-replacement-key", make_default=True,
        )
        replaced = resolve_user_provider(db, owner_id)
        assert replaced is not None and replaced.api_key == "synthetic-replacement-key"


def test_switching_between_two_configured_providers_changes_the_resolved_provider(monkeypatch):
    from app.services.user_account_settings import set_user_provider_default

    _set_key(monkeypatch)
    owner_id = new_id()
    _add_principal(owner_id)
    with SessionLocal() as db:
        save_user_provider(
            db, owner_id, provider_type="openai", model="gpt-personal",
            api_key="synthetic-openai-key", make_default=True,
        )
        save_user_provider(
            db, owner_id, provider_type="deepseek", model="deepseek-personal",
            api_key="synthetic-deepseek-key", make_default=False,
        )
        assert resolve_user_provider(db, owner_id).provider_type == "openai"
        set_user_provider_default(db, owner_id, "deepseek")
        resolved = resolve_user_provider(db, owner_id)
        assert resolved is not None
        assert (resolved.provider_type, resolved.model) == ("deepseek", "deepseek-personal")
        set_user_provider_default(db, owner_id, "openai")
        resolved = resolve_user_provider(db, owner_id)
        assert resolved is not None and resolved.provider_type == "openai"


def test_deleting_the_default_personal_provider_restores_system_default(monkeypatch):
    from app.services.user_account_settings import delete_user_provider

    _set_key(monkeypatch)
    owner_id = new_id()
    _add_principal(owner_id)
    with SessionLocal() as db:
        save_user_provider(
            db, owner_id, provider_type="openai", model="gpt-personal",
            api_key="synthetic-openai-key", make_default=False,
        )
        save_user_provider(
            db, owner_id, provider_type="deepseek", model="deepseek-personal",
            api_key="synthetic-deepseek-key", make_default=True,
        )
        delete_user_provider(db, owner_id, "deepseek")
        assert resolve_user_provider(db, owner_id) is None
        remaining = list_user_providers(db, owner_id)
        assert [(item["provider_type"], item["is_default"]) for item in remaining] == [
            ("openai", False),
        ]


def test_deleting_a_non_default_personal_provider_keeps_the_default(monkeypatch):
    from app.services.user_account_settings import delete_user_provider

    _set_key(monkeypatch)
    owner_id = new_id()
    _add_principal(owner_id)
    with SessionLocal() as db:
        save_user_provider(
            db, owner_id, provider_type="openai", model="gpt-personal",
            api_key="synthetic-openai-key", make_default=True,
        )
        save_user_provider(
            db, owner_id, provider_type="deepseek", model="deepseek-personal",
            api_key="synthetic-deepseek-key", make_default=False,
        )
        delete_user_provider(db, owner_id, "deepseek")
        resolved = resolve_user_provider(db, owner_id)
        assert resolved is not None and resolved.provider_type == "openai"


def test_personal_authentication_failure_never_falls_back_to_the_system_key(monkeypatch):
    import httpx

    owner_id = _save_provider(
        monkeypatch, provider_type="openai", model="gpt-personal", api_key="synthetic-openai-key",
    )
    monkeypatch.setattr(settings, "deepseek_api_key", "synthetic-system-key")
    calls: list[dict] = []

    def unauthorized_stream(method: str, url: str, **kwargs: object):
        calls.append({"method": method, "url": url, **kwargs})
        request = httpx.Request(method, url)

        def raise_status() -> None:
            raise httpx.HTTPStatusError(
                "unauthorized", request=request, response=httpx.Response(401, request=request),
            )

        class UnauthorizedResponse:
            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

            def raise_for_status(self) -> None:
                raise_status()

        return UnauthorizedResponse()

    monkeypatch.setattr("app.ai.deepseek.httpx.stream", unauthorized_stream)
    with (
        background_ai_access(lambda: None, principal_id=owner_id, check_on_enter=False),
        pytest.raises(DeepSeekError) as captured,
    ):
        _call_complete(DeepSeekClient())

    assert captured.value.status_code == 401
    assert str(captured.value).startswith("OpenAI 认证失败")
    assert "DeepSeek" not in str(captured.value)
    assert "synthetic-openai-key" not in str(captured.value)
    assert "synthetic-system-key" not in str(captured.value)
    assert len(calls) == 1
    assert calls[0]["url"] == "https://api.openai.com/v1/chat/completions"
