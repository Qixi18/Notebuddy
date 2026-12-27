"""AI Canvas endpoints bind and isolate personal BYOK providers across sync and SSE flows."""

from __future__ import annotations

import base64
import contextlib
import json
import threading
import time
from concurrent.futures import ThreadPoolExecutor

from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

from app.core.identity import Principal, sign_principal
from app.db.ai_canvas_models import AiCanvas
from app.db.database import SessionLocal, engine, get_db
from app.db.identity_models import UserPrincipal
from app.db.model_utils import new_id, utc_now
from app.main import app
from app.services.user_account_settings import save_user_provider

SECRET = "ai-canvas-provider-test-secret-0123456789"


def _headers(owner_id: str) -> dict[str, str]:
    timestamp = str(int(time.time()))
    signature = sign_principal(SECRET, Principal(owner_id, "user"), timestamp)
    return {
        "x-nb-internal-principal": owner_id,
        "x-nb-internal-kind": "user",
        "x-nb-internal-timestamp": timestamp,
        "x-nb-internal-signature": signature,
    }


def _configure_env(monkeypatch) -> None:
    monkeypatch.setenv("GATEWAY_INTERNAL_SECRET", SECRET)
    monkeypatch.setenv("NOTEBOOK_REQUIRE_IDENTITY", "true")
    monkeypatch.setenv("NOTEBUDDY_USER_CREDENTIAL_ACTIVE_KEY_VERSION", "v1")
    monkeypatch.setenv(
        "NOTEBUDDY_USER_CREDENTIAL_ENCRYPTION_KEY_1", base64.b64encode(b"c" * 32).decode(),
    )


def _seed_owner(owner_id: str, provider_type: str, model: str, api_key: str) -> str:
    canvas_id = new_id()
    now = utc_now()
    with SessionLocal() as db:
        db.add(UserPrincipal(id=owner_id, kind="user", status="active", status_version=1))
        db.commit()
        save_user_provider(
            db, owner_id, provider_type=provider_type, model=model,
            api_key=api_key, make_default=True,
        )
        db.add(AiCanvas(
            id=canvas_id,
            owner_id=owner_id,
            title="测试画布",
            revision=1,
            data_json={"nodes": {}},
            created_at=now,
            updated_at=now,
        ))
        db.commit()
    return canvas_id


def test_ai_canvas_endpoints_use_personal_byok_provider(monkeypatch):
    _configure_env(monkeypatch)
    factory = sessionmaker(bind=engine, expire_on_commit=False)

    def test_db():
        with factory() as db:
            yield db

    app.dependency_overrides[get_db] = test_db
    try:
        owner_id = f"canvas-user-{new_id()[:8]}"
        canvas_id = _seed_owner(owner_id, "deepseek", "deepseek-flash", "synthetic-canvas-key")
        calls: list[dict] = []

        class SyncResponse:
            def __init__(self, content: str) -> None:
                self.headers: dict[str, str] = {}
                self._content = content

            def raise_for_status(self) -> None:
                return None

            def iter_bytes(self):
                yield json.dumps({
                    "choices": [{"finish_reason": "stop", "message": {"content": self._content}}],
                    "usage": {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15},
                }).encode()

        def fake_stream(method: str, url: str, **kwargs: object):
            payload = kwargs["json"]
            calls.append({
                "method": method,
                "url": url,
                "authorization": kwargs["headers"]["Authorization"],
                "model": payload["model"],
                "stream": payload.get("stream"),
            })
            prompt_text = "\n".join(str(msg.get("content") or "") for msg in payload["messages"])
            if "请提炼层级结构树" in prompt_text:
                body = json.dumps({
                    "tree": [{"title": "逻辑门", "label": {"text": "概念", "color": "forest"}, "children": []}],
                })
            elif "语义归属明显不对" in prompt_text:
                body = json.dumps({"change": None})
            elif "请生成知识导图 JSON" in prompt_text:
                body = json.dumps({
                    "overview": "总览说明",
                    "nodes": [
                        {"id": "n1", "title": "与门", "label": "概念", "explanation": "全1出1"},
                        {"id": "n2", "title": "或门", "label": "概念", "explanation": "有1出1"},
                    ],
                    "edges": [{"source": "n1", "target": "n2", "type": "对比", "reason": "基础逻辑门"}],
                })
            else:
                body = "画布回答正文"
            return contextlib.nullcontext(SyncResponse(body))

        monkeypatch.setattr("app.ai.deepseek.httpx.stream", fake_stream)
        headers = _headers(owner_id)
        sample_nodes = {"n1": {"id": "n1", "title": "与门", "parent": None, "summary": "逻辑门"}}

        with TestClient(app) as client:
            assert client.post(
                "/api/v1/ai-canvas/ask",
                headers=headers,
                json={"canvasId": canvas_id, "nodeId": "n1", "question": "什么是与门？"},
            ).status_code == 200
            assert client.post(
                "/api/v1/ai-canvas/suggest-nodes",
                headers=headers,
                json={"canvasId": canvas_id, "rootTitle": "数字逻辑", "nodes": sample_nodes},
            ).status_code == 200
            assert client.post(
                "/api/v1/ai-canvas/suggest-hierarchy",
                headers=headers,
                json={"nodes": sample_nodes},
            ).status_code == 200
            assert client.post(
                "/api/v1/ai-canvas/note",
                headers=headers,
                json={"canvasId": canvas_id, "rootTitle": "数字逻辑", "nodes": sample_nodes, "chats": {}},
            ).status_code == 200
            assert client.post(
                "/api/v1/ai-canvas/mindmap",
                headers=headers,
                json={"canvasId": canvas_id, "rootTitle": "数字逻辑", "nodes": sample_nodes, "chats": {}},
            ).status_code == 200

        assert len(calls) == 5
        assert all(call["url"] == "https://api.deepseek.com/chat/completions" for call in calls)
        assert all(call["authorization"] == "Bearer synthetic-canvas-key" for call in calls)
        assert all(call["model"] == "deepseek-flash" for call in calls)
    finally:
        app.dependency_overrides.clear()


def test_concurrent_ai_canvas_ask_stream_isolates_personal_providers(monkeypatch):
    _configure_env(monkeypatch)
    factory = sessionmaker(bind=engine, expire_on_commit=False)

    def test_db():
        with factory() as db:
            yield db

    app.dependency_overrides[get_db] = test_db
    try:
        owner_a = f"canvas-a-{new_id()[:8]}"
        owner_b = f"canvas-b-{new_id()[:8]}"
        canvases = {
            owner_a: _seed_owner(owner_a, "openai", "gpt-canvas-a", "synthetic-canvas-openai-a"),
            owner_b: _seed_owner(owner_b, "deepseek", "deepseek-flash", "synthetic-canvas-deepseek-b"),
        }
        calls: list[dict] = []
        calls_lock = threading.Lock()

        class StreamResponse:
            def __init__(self, model: str) -> None:
                self._model = model
                self.headers: dict[str, str] = {}

            def raise_for_status(self) -> None:
                return None

            def iter_lines(self):
                yield "data: " + json.dumps({
                    "choices": [{"delta": {"content": f"reply-{self._model}"}}],
                })
                yield "data: [DONE]"

        def fake_stream(method: str, url: str, **kwargs: object):
            payload = kwargs["json"]
            with calls_lock:
                calls.append({
                    "method": method,
                    "url": url,
                    "authorization": kwargs["headers"]["Authorization"],
                    "model": payload["model"],
                })
            return contextlib.nullcontext(StreamResponse(payload["model"]))

        monkeypatch.setattr("app.ai.deepseek.httpx.stream", fake_stream)
        barrier = threading.Barrier(2)

        def send(owner_id: str):
            barrier.wait(timeout=10)
            response = client.post(
                "/api/v1/ai-canvas/ask-stream",
                headers=_headers(owner_id),
                json={"canvasId": canvases[owner_id], "nodeId": "n1", "question": "解释一下"},
            )
            return response.status_code, response.text

        with TestClient(app) as client, ThreadPoolExecutor(max_workers=2) as pool:
            futures = {owner_id: pool.submit(send, owner_id) for owner_id in canvases}
            results = {owner_id: future.result() for owner_id, future in futures.items()}

        assert results[owner_a][0] == 200 and '"type": "done"' in results[owner_a][1]
        assert "reply-gpt-canvas-a" in results[owner_a][1]
        assert "reply-deepseek-flash" not in results[owner_a][1]
        assert results[owner_b][0] == 200 and '"type": "done"' in results[owner_b][1]
        assert "reply-deepseek-flash" in results[owner_b][1]
        assert "reply-gpt-canvas-a" not in results[owner_b][1]
        assert len(calls) == 2
        by_auth = {call["authorization"]: call for call in calls}
        assert set(by_auth) == {
            "Bearer synthetic-canvas-openai-a",
            "Bearer synthetic-canvas-deepseek-b",
        }
        assert by_auth["Bearer synthetic-canvas-openai-a"]["url"] == "https://api.openai.com/v1/chat/completions"
        assert by_auth["Bearer synthetic-canvas-openai-a"]["model"] == "gpt-canvas-a"
        assert by_auth["Bearer synthetic-canvas-deepseek-b"]["url"] == "https://api.deepseek.com/chat/completions"
        assert by_auth["Bearer synthetic-canvas-deepseek-b"]["model"] == "deepseek-flash"
    finally:
        app.dependency_overrides.clear()
