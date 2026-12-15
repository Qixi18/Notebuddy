"""Background Notebook generation resolves the personal provider by task owner."""

from __future__ import annotations

import base64
import contextlib
import json

import pytest
from sqlalchemy.orm import sessionmaker

from app.db.identity_models import UserPrincipal
from app.db.model_utils import new_id
from app.db.models import NotebookGenerationJob
from app.services.user_account_settings import delete_user_provider, save_user_provider
from tests.test_generation_pipeline import _create_job, _run_worker, _setup

pytest_plugins = ["tests.notebook_fixtures"]


def _set_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("NOTEBUDDY_USER_CREDENTIAL_ACTIVE_KEY_VERSION", "v1")
    monkeypatch.setenv("NOTEBOOK_ENABLE_COST_ESTIMATES", "false")
    monkeypatch.setenv("NOTEBUDDY_USER_CREDENTIAL_ENCRYPTION_KEY_1", base64.b64encode(b"w" * 32).decode())


def _install_stream(monkeypatch, calls: list[dict]) -> None:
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
    _install_stream(monkeypatch, calls)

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


def test_generation_worker_never_reads_another_owners_provider(session, engine, monkeypatch):
    from app.core.config import settings

    _set_key(monkeypatch)
    monkeypatch.setattr(settings, "deepseek_api_key", "synthetic-system-key")
    other_owner = new_id()
    session.add(UserPrincipal(
        id=other_owner, kind="user", status="active", status_version=1,
    ))
    session.commit()
    save_user_provider(
        session, other_owner, provider_type="openai", model="gpt-other",
        api_key="synthetic-other-owner-key", make_default=True,
    )
    session.commit()
    calls: list[dict] = []
    _install_stream(monkeypatch, calls)

    _, book, asset = _setup(session)
    created = _create_job(session, book, asset, "other-owner-provider")
    job = session.get(NotebookGenerationJob, created["id"])
    job.generator = "deepseek"
    session.commit()
    _run_worker(monkeypatch, engine, created["id"])

    session.expire_all()
    job = session.get(NotebookGenerationJob, created["id"])
    assert job.status == "completed", job.error_message
    assert calls
    assert all(
        call["headers"]["Authorization"] == "Bearer synthetic-system-key"
        for call in calls
    )
    assert all("synthetic-other-owner-key" not in str(call) for call in calls)


def test_generation_worker_after_provider_deletion_uses_system_default(session, engine, monkeypatch):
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
    _install_stream(monkeypatch, calls)
    _, book, asset = _setup(session)
    created = _create_job(session, book, asset, "deleted-provider-worker")
    job = session.get(NotebookGenerationJob, created["id"])
    job.generator = "deepseek"
    session.commit()
    delete_user_provider(session, LOCAL_PRINCIPAL_ID, "openai")
    session.commit()

    _run_worker(monkeypatch, engine, created["id"])

    session.expire_all()
    job = session.get(NotebookGenerationJob, created["id"])
    assert job.status == "completed", job.error_message
    assert calls and all(
        call["headers"]["Authorization"] == "Bearer synthetic-system-key"
        for call in calls
    )


def test_generation_worker_fails_closed_when_personal_key_cannot_decrypt(session, engine, monkeypatch):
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
    _install_stream(monkeypatch, calls)
    _, book, asset = _setup(session)
    created = _create_job(session, book, asset, "unreadable-provider-worker")
    job = session.get(NotebookGenerationJob, created["id"])
    job.generator = "deepseek"
    session.commit()
    monkeypatch.delenv("NOTEBUDDY_USER_CREDENTIAL_ENCRYPTION_KEY_1", raising=False)

    _run_worker(monkeypatch, engine, created["id"])

    session.expire_all()
    job = session.get(NotebookGenerationJob, created["id"])
    assert job.status == "failed"
    assert calls == []


def test_generation_worker_does_not_claim_work_for_a_frozen_account(session, engine, monkeypatch):
    from app.core.config import settings
    from app.core.identity import LOCAL_PRINCIPAL_ID
    from app.workers import notebook_generation_worker as worker

    _set_key(monkeypatch)
    monkeypatch.setattr(settings, "deepseek_api_key", "synthetic-system-key")
    save_user_provider(
        session, LOCAL_PRINCIPAL_ID, provider_type="openai", model="gpt-personal",
        api_key="synthetic-personal-key", make_default=True,
    )
    session.commit()
    calls: list[dict] = []
    _install_stream(monkeypatch, calls)
    _, book, asset = _setup(session)
    created = _create_job(session, book, asset, "frozen-account-worker")
    job = session.get(NotebookGenerationJob, created["id"])
    job.generator = "deepseek"
    principal = session.get(UserPrincipal, LOCAL_PRINCIPAL_ID)
    principal.status = "frozen"
    principal.status_version = 2
    session.commit()
    monkeypatch.setattr(
        worker, "SessionLocal", sessionmaker(bind=engine, autoflush=False, expire_on_commit=False),
    )

    assert worker.claim_next_generation_job() is None
    assert calls == []


def test_relation_worker_uses_the_personal_provider_of_the_task_owner(session, engine, monkeypatch):
    from app.core.config import settings
    from app.core.identity import LOCAL_PRINCIPAL_ID
    from app.db.models import ForestJob
    from app.forest import jobs, notebook_relations
    from app.forest.notebook_relations import enqueue_notebook_relations
    from tests.notebook_fixtures import make_sessionmaker
    from tests.test_notebook_forest_jobs import _setup as setup_relations

    _set_key(monkeypatch)
    monkeypatch.setattr(settings, "deepseek_api_key", "synthetic-system-key")
    save_user_provider(
        session, LOCAL_PRINCIPAL_ID, provider_type="openai", model="gpt-relation",
        api_key="synthetic-relation-key", make_default=True,
    )
    session.commit()
    source, _target = setup_relations(session)
    task = enqueue_notebook_relations(session, source.course_id)
    assert task is not None
    session.commit()
    factory = make_sessionmaker(engine)
    monkeypatch.setattr(jobs, "SessionLocal", factory)
    monkeypatch.setattr(notebook_relations, "SessionLocal", factory)
    calls: list[dict] = []

    class Response:
        def __init__(self) -> None:
            self.headers: dict[str, str] = {}

        def raise_for_status(self) -> None:
            return None

        def iter_bytes(self):
            raise AssertionError("relation response must be built from the request")

    def fake_stream(method: str, url: str, **kwargs: object):
        payload = json.loads(kwargs["json"]["messages"][1]["content"])
        relation = {
            "source_key": payload["sources"][0]["key"],
            "target_key": payload["targets"][0]["key"],
            "relation_type": "application",
            "reason": "梯度下降应用了导数描述局部变化的概念。",
            "importance": 4,
        }
        calls.append({"method": method, "url": url, **kwargs})

        class RelationResponse(Response):
            def iter_bytes(self):
                yield json.dumps({
                    "choices": [{
                        "finish_reason": "stop",
                        "message": {"content": json.dumps({"relations": [relation]})},
                    }],
                    "usage": {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15},
                }).encode()

        return contextlib.nullcontext(RelationResponse())

    monkeypatch.setattr("app.ai.deepseek.httpx.stream", fake_stream)
    assert jobs.claim_next_forest_job() == task.id
    jobs.process_forest_job(task.id)

    session.expire_all()
    assert session.get(ForestJob, task.id).status == "completed"
    assert calls
    assert calls[0]["url"] == "https://api.openai.com/v1/chat/completions"
    assert calls[0]["headers"]["Authorization"] == "Bearer synthetic-relation-key"
    assert calls[0]["json"]["model"] == "gpt-relation"
