"""Concurrent Agent SSE requests keep per-user provider and credential isolation."""

from __future__ import annotations

import base64
import contextlib
import json
import threading
import time
from concurrent.futures import ThreadPoolExecutor

from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

from app.ai.deepseek import DeepSeekClient
from app.core.identity import Principal, sign_principal
from app.db.database import SessionLocal, engine, get_db
from app.db.identity_models import UserPrincipal
from app.db.models import Conversation, Course
from app.main import app
from app.services import agent_execution
from app.services.user_account_settings import save_user_provider

SECRET = "agent-sse-provider-test-secret-0123456789"


def _headers(owner_id: str) -> dict[str, str]:
    timestamp = str(int(time.time()))
    signature = sign_principal(SECRET, Principal(owner_id, "user"), timestamp)
    return {
        "x-nb-internal-principal": owner_id,
        "x-nb-internal-kind": "user",
        "x-nb-internal-timestamp": timestamp,
        "x-nb-internal-signature": signature,
    }


def test_concurrent_agent_sse_requests_do_not_cross_provider_or_key(monkeypatch):
    monkeypatch.setenv("GATEWAY_INTERNAL_SECRET", SECRET)
    monkeypatch.setenv("NOTEBOOK_REQUIRE_IDENTITY", "true")
    monkeypatch.setenv("NOTEBUDDY_USER_CREDENTIAL_ACTIVE_KEY_VERSION", "v1")
    monkeypatch.setenv(
        "NOTEBUDDY_USER_CREDENTIAL_ENCRYPTION_KEY_1", base64.b64encode(b"s" * 32).decode(),
    )
    factory = sessionmaker(bind=engine, expire_on_commit=False)

    def test_db():
        with factory() as db:
            yield db

    app.dependency_overrides[get_db] = test_db
    try:
        owners = {"agent-a": ("openai", "gpt-a", "synthetic-openai-a"),
                  "agent-b": ("deepseek", "deepseek-b", "synthetic-deepseek-b")}
        conversations: dict[str, str] = {}
        with SessionLocal() as db:
            for owner_id, (provider_type, model, api_key) in owners.items():
                db.add(UserPrincipal(
                    id=owner_id, kind="user", status="active", status_version=1,
                ))
                db.commit()
                save_user_provider(
                    db, owner_id, provider_type=provider_type, model=model,
                    api_key=api_key, make_default=True,
                )
                course = Course(name="课程", owner_id=owner_id)
                db.add(course)
                db.flush()
                conversation = Conversation(
                    course_id=course.id, title="会话", default_scope="course", scope="course",
                )
                db.add(conversation)
                db.commit()
                conversations[owner_id] = conversation.id

        calls: list[dict] = []
        calls_lock = threading.Lock()

        class Response:
            def __init__(self) -> None:
                self.headers: dict[str, str] = {}

            def raise_for_status(self) -> None:
                return None

            def iter_bytes(self):
                yield json.dumps({
                    "choices": [{"finish_reason": "stop", "message": {"content": "OK"}}],
                    "usage": {"prompt_tokens": 3, "completion_tokens": 1, "total_tokens": 4},
                }).encode()

        def fake_stream(method: str, url: str, **kwargs: object):
            with calls_lock:
                calls.append({
                    "method": method, "url": url,
                    "authorization": kwargs["headers"]["Authorization"],
                    "model": kwargs["json"]["model"],
                })
            return contextlib.nullcontext(Response())

        monkeypatch.setattr("app.ai.deepseek.httpx.stream", fake_stream)

        def fake_run_agent(*_args, **_kwargs):
            client = DeepSeekClient()
            assert client.configured
            client.complete([{"role": "user", "content": "provider check"}], max_tokens=8)
            yield {
                "type": "final", "answer": "已完成", "chunks": [],
                "web_results": [], "suggestions": [],
            }

        monkeypatch.setattr(agent_execution, "run_agent", fake_run_agent)
        barrier = threading.Barrier(2)

        def request(owner_id: str):
            barrier.wait(timeout=10)
            response = client.post(
                f"/api/v1/conversations/{conversations[owner_id]}/agent-messages",
                headers=_headers(owner_id),
                json={"question": "问题"},
            )
            return response.status_code, response.text

        with TestClient(app) as client, ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(request, owner_id) for owner_id in owners]
            results = [future.result() for future in futures]

        assert all(status == 200 for status, _text in results), results
        assert len(calls) == 2
        by_auth = {call["authorization"]: call for call in calls}
        assert set(by_auth) == {
            "Bearer synthetic-openai-a", "Bearer synthetic-deepseek-b",
        }
        assert by_auth["Bearer synthetic-openai-a"]["url"] == "https://api.openai.com/v1/chat/completions"
        assert by_auth["Bearer synthetic-openai-a"]["model"] == "gpt-a"
        assert by_auth["Bearer synthetic-deepseek-b"]["url"] == "https://api.deepseek.com/chat/completions"
        assert by_auth["Bearer synthetic-deepseek-b"]["model"] == "deepseek-b"
    finally:
        app.dependency_overrides.clear()
