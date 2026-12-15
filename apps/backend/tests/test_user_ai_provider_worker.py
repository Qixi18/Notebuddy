"""Background Notebook generation resolves the personal provider by task owner."""

from __future__ import annotations

import base64
import contextlib
import json

import pytest

from app.db.models import NotebookGenerationJob
from app.services.user_account_settings import save_user_provider
from tests.test_generation_pipeline import _create_job, _run_worker, _setup

pytest_plugins = ["tests.notebook_fixtures"]


def _set_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("NOTEBUDDY_USER_CREDENTIAL_ACTIVE_KEY_VERSION", "v1")
    monkeypatch.setenv("NOTEBOOK_ENABLE_COST_ESTIMATES", "false")
    monkeypatch.setenv("NOTEBUDDY_USER_CREDENTIAL_ENCRYPTION_KEY_1", base64.b64encode(b"w" * 32).decode())


def test_generation_worker_uses_the_personal_provider_of_the_task_owner(session, engine, monkeypatch):
    from app.core.config import settings
    from app.core.identity import LOCAL_PRINCIPAL_ID

    _set_key(monkeypatch)
    monkeypatch.setattr(settings, "deepseek_api_key", "synthetic-system-key")
    save_user_provider(
        session, LOCAL_PRINCIPAL_ID, provider_type="openai", model="gpt-personal",
        api_key="synthetic-personal-key", make_default=True,
    )
    session.commit()

    calls: list[dict] = []

    class Response:
        def __init__(self) -> None:
            self.headers: dict[str, str] = {}

        def raise_for_status(self) -> None:
            return None

        def iter_bytes(self):
            yield json.dumps({
                "choices": [{
                    "finish_reason": "stop",
                    "message": {"content": "根据资料整理的正文。\n\n根据资料整理的补充说明。"},
                }],
                "usage": {"prompt_tokens": 20, "completion_tokens": 10, "total_tokens": 30},
            }).encode()

    def fake_stream(method: str, url: str, **kwargs: object):
        calls.append({"method": method, "url": url, **kwargs})
        return contextlib.nullcontext(Response())

    monkeypatch.setattr("app.ai.deepseek.httpx.stream", fake_stream)

    _, book, asset = _setup(session)
    created = _create_job(session, book, asset, "personal-provider-worker")
    job = session.get(NotebookGenerationJob, created["id"])
    job.generator = "deepseek"
    session.commit()

    _run_worker(monkeypatch, engine, created["id"])

    session.expire_all()
    job = session.get(NotebookGenerationJob, created["id"])
    assert job.status == "completed", job.error_message
    assert calls, "生成任务必须通过模型服务完成"
    assert all(call["method"] == "POST" for call in calls)
    assert calls[0]["url"] == "https://api.openai.com/v1/chat/completions"
    assert calls[0]["headers"]["Authorization"] == "Bearer synthetic-personal-key"
    assert calls[0]["json"]["model"] == "gpt-personal"
