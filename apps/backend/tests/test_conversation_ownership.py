"""AI 会话与 SSE 的归属校验（ADR-0021）。

会话内容包含提问、回答与资料证据，跨主体泄露风险最高。
"""

from __future__ import annotations

import time

import pytest
from fastapi.testclient import TestClient

from app.core.identity import Principal, sign_principal
from app.db.migrate import migrate_database
from app.main import app

SECRET = "test-secret-0123456789"


@pytest.fixture(scope="module", autouse=True)
def _schema() -> None:
    migrate_database()


@pytest.fixture()
def client(monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setenv("GATEWAY_INTERNAL_SECRET", SECRET)
    monkeypatch.setenv("NOTEBOOK_REQUIRE_IDENTITY", "true")
    return TestClient(app)


def _headers(principal_id: str) -> dict[str, str]:
    timestamp = str(int(time.time()))
    signature = sign_principal(SECRET, Principal(principal_id, "user"), timestamp)
    return {
        "x-nb-internal-principal": principal_id,
        "x-nb-internal-kind": "user",
        "x-nb-internal-timestamp": timestamp,
        "x-nb-internal-signature": signature,
    }


def _course_with_conversation(client: TestClient, principal: str) -> tuple[str, str]:
    headers = _headers(principal)
    course = client.post(
        "/api/v1/courses", json={"name": f"{principal} 课程", "description": None}, headers=headers
    )
    assert course.status_code == 201, course.text
    course_id = course.json()["id"]
    conversation = client.post(
        f"/api/v1/courses/{course_id}/conversations",
        json={"title": "会话", "default_scope": "course"},
        headers=headers,
    )
    assert conversation.status_code == 201, conversation.text
    return course_id, conversation.json()["id"]


def test_cross_principal_cannot_list_or_read_conversations(client: TestClient) -> None:
    course_id, conversation_id = _course_with_conversation(client, "conv-a")
    hostile = _headers("conv-b")

    assert client.get(f"/api/v1/courses/{course_id}/conversations", headers=hostile).status_code == 404
    assert client.get(
        f"/api/v1/courses/{course_id}/conversations/search?q=x", headers=hostile
    ).status_code == 404
    assert client.get(
        f"/api/v1/conversations/{conversation_id}/messages", headers=hostile
    ).status_code == 404
    assert client.patch(
        f"/api/v1/conversations/{conversation_id}", json={"title": "劫持"}, headers=hostile
    ).status_code == 404
    assert client.delete(
        f"/api/v1/conversations/{conversation_id}", headers=hostile
    ).status_code == 404


def test_cross_principal_cannot_send_message_or_stream(client: TestClient) -> None:
    _, conversation_id = _course_with_conversation(client, "msg-a")
    hostile = _headers("msg-b")

    assert client.post(
        f"/api/v1/conversations/{conversation_id}/messages",
        json={"question": "偷看"},
        headers=hostile,
    ).status_code == 404
    assert client.post(
        f"/api/v1/conversations/{conversation_id}/agent-messages",
        json={"question": "流式偷看"},
        headers=hostile,
    ).status_code == 404


def test_owner_can_use_conversation(client: TestClient) -> None:
    course_id, conversation_id = _course_with_conversation(client, "conv-owner")
    owner = _headers("conv-owner")

    listed = client.get(f"/api/v1/courses/{course_id}/conversations", headers=owner)
    assert listed.status_code == 200
    assert [c["id"] for c in listed.json()] == [conversation_id]
    assert client.get(
        f"/api/v1/conversations/{conversation_id}/messages", headers=owner
    ).status_code == 200
    assert client.patch(
        f"/api/v1/conversations/{conversation_id}", json={"title": "改名"}, headers=owner
    ).status_code == 200


def test_notebook_scoped_conversation_is_scoped(client: TestClient) -> None:
    owner = _headers("nb-conv-a")
    notebook = client.post(
        "/api/v1/notebooks/unbound", json={"title": "会话语义笔记"}, headers=owner
    )
    notebook_id = notebook.json()["id"]
    created = client.post(
        f"/api/v1/notebooks/{notebook_id}/conversations",
        json={"title": "笔记会话", "default_scope": "course"},
        headers=owner,
    )
    assert created.status_code == 201, created.text

    hostile = _headers("nb-conv-b")
    assert client.get(
        f"/api/v1/notebooks/{notebook_id}/conversations", headers=hostile
    ).status_code == 404
    assert client.post(
        f"/api/v1/notebooks/{notebook_id}/conversations",
        json={"title": "越权建会话"},
        headers=hostile,
    ).status_code == 404


def test_legacy_behavior_when_identity_disabled(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("NOTEBOOK_REQUIRE_IDENTITY", raising=False)
    monkeypatch.setenv("GATEWAY_INTERNAL_SECRET", SECRET)
    client = TestClient(app)
    course_id, conversation_id = _course_with_conversation(client, "legacy-conv")
    # A configured Gateway secret still requires a signed principal.
    assert client.get(f"/api/v1/courses/{course_id}/conversations").status_code == 401
    assert client.get(f"/api/v1/conversations/{conversation_id}/messages").status_code == 401
