"""First-message naming + first-turn scope application for conversations.

覆盖：默认「新对话」在首条问题后被命名；范围（scope）仅在会话尚无
用户消息时落库，把自动建的空会话改写成用户实际选择；此后忽略 scope 变化。
"""

from __future__ import annotations

from collections.abc import Iterator

from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

from app.core.identity import LOCAL_PRINCIPAL_ID
from app.db.database import engine, get_db
from app.db.identity_models import UserPrincipal
from app.db.models import Conversation, Course
from app.main import app
from app.services import agent_execution, assistant_execution
from app.services.conversations import (
    DEFAULT_CONVERSATION_TITLE,
    _clean_ai_title,
    derive_conversation_title,
)


def _setup(title: str = DEFAULT_CONVERSATION_TITLE):
    factory = sessionmaker(bind=engine, expire_on_commit=False)

    def test_db():
        with factory() as db:
            yield db

    app.dependency_overrides[get_db] = test_db
    with factory() as db:
        db.add(UserPrincipal(id=LOCAL_PRINCIPAL_ID, kind="user", status="active", status_version=1))
        course = Course(name="测试课程", owner_id=LOCAL_PRINCIPAL_ID)
        db.add(course)
        db.flush()
        conversation = Conversation(course_id=course.id, title=title)
        db.add(conversation)
        db.commit()
        ids = (course.id, conversation.id)
    return TestClient(app), factory, ids


def _fake_answer() -> dict:
    return {
        "answer": "回答", "chunks": [], "web_results": [],
        "claims": [{"claim_key": "answer", "chunk_indexes": [], "web_indexes": []}],
        "model_version": "test-model",
    }


def test_derive_title_prefixes_only_special_scopes_and_truncates() -> None:
    # 整门课程最常见：不加前缀
    assert derive_conversation_title("什么是红黑树？", "course", None) == "什么是红黑树？"
    # 全局可查 / 锁定笔记加前缀，便于历史区分
    assert derive_conversation_title("问题", "global", None) == "全局可查 · 问题"
    assert derive_conversation_title("问题", "note", "红黑树笔记") == "红黑树笔记 · 问题"
    # 笔记标题缺失时退到「锁定笔记」
    assert derive_conversation_title("问题", "note", None) == "锁定笔记 · 问题"
    # 超长按前 18 字截断并加省略号
    long = "请详细解释一下红黑树的五个不变量分别是什么以及如何证明它们"
    derived = derive_conversation_title(long, "course", None)
    assert derived.endswith("…")
    assert len(derived) == 19  # 18 字 + 省略号
    # 压缩内部空白
    assert derive_conversation_title("  a   b  ", "course", None) == "a b"


def test_first_message_renames_and_applies_scope(monkeypatch) -> None:
    client, _factory, (course_id, conversation_id) = _setup()
    try:
        monkeypatch.setattr(assistant_execution, "run_answer", lambda *_a, **_k: _fake_answer())
        # 答疑页自动建的是「新对话」course 会话；首轮提问携带用户实际选择的范围
        response = client.post(f"/api/v1/conversations/{conversation_id}/messages", json={
            "question": "红黑树的五个不变量是什么",
            "scope": "note", "note_id": "n-1", "note_title": "红黑树的五个不变量",
        })
        assert response.status_code == 201, response.text
        assert response.json()["conversation_title"] == "红黑树的五个不变量 · 红黑树的五个不变量是什么"

        listed = client.get(f"/api/v1/courses/{course_id}/conversations").json()
        item = next(row for row in listed if row["id"] == conversation_id)
        assert item["title"] == "红黑树的五个不变量 · 红黑树的五个不变量是什么"
        assert item["scope"] == "note"
        assert item["note_id"] == "n-1"
        assert item["note_title"] == "红黑树的五个不变量"
    finally:
        app.dependency_overrides.clear()


def test_second_message_keeps_title_and_ignores_scope_change(monkeypatch) -> None:
    client, _factory, (course_id, conversation_id) = _setup()
    try:
        monkeypatch.setattr(assistant_execution, "run_answer", lambda *_a, **_k: _fake_answer())
        client.post(f"/api/v1/conversations/{conversation_id}/messages", json={"question": "第一问"})
        # 中途改范围 + 换问题：会话已有用户消息，scope 与标题都不应变
        second = client.post(f"/api/v1/conversations/{conversation_id}/messages", json={
            "question": "第二问完全不同的问题", "scope": "global",
        })
        assert second.status_code == 201
        assert second.json()["conversation_title"] == "第一问"

        item = next(row for row in client.get(f"/api/v1/courses/{course_id}/conversations").json()
                    if row["id"] == conversation_id)
        assert item["title"] == "第一问"
        assert item["scope"] == "course"
    finally:
        app.dependency_overrides.clear()


def test_agent_transport_renames_too(monkeypatch) -> None:
    client, _factory, (course_id, conversation_id) = _setup()
    try:
        def run_agent(*_a, **_k) -> Iterator[dict]:
            yield {"type": "final", **_fake_answer(), "mode": "agent", "suggestions": []}

        monkeypatch.setattr(agent_execution, "run_agent", run_agent)
        streamed = client.post(f"/api/v1/conversations/{conversation_id}/agent-messages", json={"question": "从桌宠问的一个问题"})
        assert streamed.status_code == 200, streamed.text
        assert '"conversation_title": "从桌宠问的一个问题"' in streamed.text
        item = next(row for row in client.get(f"/api/v1/courses/{course_id}/conversations").json()
                    if row["id"] == conversation_id)
        assert item["title"] == "从桌宠问的一个问题"
    finally:
        app.dependency_overrides.clear()


def test_clean_ai_title_normalizes_quotes_prefixes_and_punctuation() -> None:
    assert _clean_ai_title("主题：「随机梯度下降与动量法」。") == "随机梯度下降与动量法"
    assert _clean_ai_title("Title: Adam 自适应学习率！") == "Adam 自适应学习率"
    assert _clean_ai_title("新对话") is None
    assert _clean_ai_title("   ") is None


def test_agent_first_turn_uses_ai_generated_topic_title(monkeypatch) -> None:
    client, _factory, (course_id, conversation_id) = _setup()
    try:
        from dataclasses import replace

        from app.ai import deepseek as deepseek_mod

        class FakeDeepSeekClient:
            def __init__(self, provider_settings=None) -> None:
                from app.core.config import settings

                self.settings = provider_settings or replace(settings, deepseek_api_key="sk-test")

            @property
            def configured(self) -> bool:
                return True

            def complete(self, *_a, **_k) -> str:
                return "「动量法与 SGD 收敛对比」"

        def run_agent(*_a, **_k) -> Iterator[dict]:
            yield {
                "type": "final",
                "answer": "动量法通过引入历史梯度指数平均加速收敛。",
                "chunks": [],
                "web_results": [],
                "claims": [{"claim_key": "answer", "chunk_indexes": [], "web_indexes": []}],
                "model_version": "test-model",
                "mode": "agent",
                "suggestions": [],
            }

        monkeypatch.setattr(deepseek_mod, "DeepSeekClient", FakeDeepSeekClient)
        monkeypatch.setattr(agent_execution, "run_agent", run_agent)

        streamed = client.post(
            f"/api/v1/conversations/{conversation_id}/agent-messages",
            json={"question": "请帮我详细解释一下随机梯度下降和动量法的收敛速度有什么区别？"},
        )
        assert streamed.status_code == 200, streamed.text
        assert '"conversation_title": "动量法与 SGD 收敛对比"' in streamed.text
        item = next(row for row in client.get(f"/api/v1/courses/{course_id}/conversations").json()
                    if row["id"] == conversation_id)
        assert item["title"] == "动量法与 SGD 收敛对比"
    finally:
        app.dependency_overrides.clear()


def test_manual_auto_title_endpoint_summarizes_existing_conversation(monkeypatch) -> None:
    client, _factory, (_course_id, conversation_id) = _setup()
    try:
        from app.ai import deepseek as deepseek_mod

        empty_res = client.post(f"/api/v1/conversations/{conversation_id}/auto-title")
        assert empty_res.status_code == 400

        monkeypatch.setattr(assistant_execution, "run_answer", lambda *_a, **_k: _fake_answer())
        first = client.post(f"/api/v1/conversations/{conversation_id}/messages", json={"question": "hi"})
        assert first.status_code == 201
        second = client.post(
            f"/api/v1/conversations/{conversation_id}/messages",
            json={"question": "帮我梳理高斯牛顿法与非线性最小二乘的推导步骤"},
        )
        assert second.status_code == 201

        class FakeDeepSeekClient:
            def __init__(self, provider_settings=None) -> None:
                from dataclasses import replace

                from app.core.config import settings

                self.settings = provider_settings or replace(settings, deepseek_api_key="sk-test")

            @property
            def configured(self) -> bool:
                return True

            def complete(self, *_a, **_k) -> str:
                return "高斯牛顿法与非线性最小二乘。"

        monkeypatch.setattr(deepseek_mod, "DeepSeekClient", FakeDeepSeekClient)
        renamed = client.post(f"/api/v1/conversations/{conversation_id}/auto-title")
        assert renamed.status_code == 200, renamed.text
        assert renamed.json()["title"] == "高斯牛顿法与非线性最小二乘"
    finally:
        app.dependency_overrides.clear()


def test_auto_title_does_not_overwrite_a_concurrent_manual_rename(monkeypatch) -> None:
    from app.services import conversations

    client, factory, (_course_id, conversation_id) = _setup()
    try:
        monkeypatch.setattr(assistant_execution, "run_answer", lambda *_a, **_k: _fake_answer())
        assert client.post(f"/api/v1/conversations/{conversation_id}/messages", json={"question": "问题"}).status_code == 201

        def generate(*_args, **_kwargs):
            with factory() as other:
                conversation = other.get(Conversation, conversation_id)
                conversation.title = "用户手动标题"
                other.commit()
            return "AI 标题"

        monkeypatch.setattr(conversations, "generate_ai_conversation_title", generate)
        response = client.post(f"/api/v1/conversations/{conversation_id}/auto-title")
        assert response.status_code == 200
        assert response.json()["title"] == "用户手动标题"
    finally:
        app.dependency_overrides.clear()
