import json
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from app.ai.deepseek import DeepSeekClient
from app.db.database import get_db
from app.main import app
from app.notes.store import write_document
from tests.notebook_fixtures import make_course, make_notebook

pytest_plugins = ["tests.notebook_fixtures"]


@pytest.fixture()
def revision_client(session, monkeypatch):
    monkeypatch.setattr(DeepSeekClient, "configured", property(lambda _: True))
    app.dependency_overrides[get_db] = lambda: session
    try:
        yield TestClient(app)
    finally:
        app.dependency_overrides.pop(get_db, None)


def _write(session, book, text="前缀😀 原句，后缀。"):
    content = {"type": "doc", "content": [
        {"type": "paragraph", "attrs": {"blockId": "anchor"}, "content": [
            {"type": "text", "text": text, "marks": [{"type": "bold"}]},
        ]},
        {"type": "paragraph", "attrs": {"blockId": "neighbor"},
         "content": [{"type": "text", "text": "其他内容"}]},
    ]}
    revision, _ = write_document(session, book, content, expected_revision=book.document_revision)
    session.commit()
    return revision


def _request(revision, **changes):
    return {"expected_revision": revision, "block_id": "anchor", "start": 5, "end": 7,
            "intent": "clarify", "instruction": "", "request_id": str(uuid4()), **changes}


def _mock_model(monkeypatch, *, evidence_ids=None, replacement="新句 $x=1$"):
    calls = []

    def complete(self, messages, **_kwargs):
        calls.append(json.loads(messages[1]["content"]))
        self.last_finish_reason = "stop"
        return {"replacement": replacement, "rationale": "已生成修订。",
                "evidence_ids": evidence_ids or []}

    monkeypatch.setattr(DeepSeekClient, "complete_json", complete)
    return calls


def test_review_saves_highlighting_with_existing_formatting(session, revision_client, monkeypatch):
    book = make_notebook(session, None)
    revision = _write(session, book)
    _mock_model(monkeypatch, replacement="==**原句**==")
    base = f"/api/v1/notebooks/{book.id}/edit-suggestions"
    preview = revision_client.post(f"{base}/selection", json=_request(
        revision, intent="custom", instruction="使用 ==重点== 标注，仅增加高亮。",
    ))
    assert preview.status_code == 201, preview.text
    assert book.document_revision == revision
    result = revision_client.post(f"{base}/{preview.json()['id']}/review", json={
        "decision": "accept", "expected_revision": revision,
    })
    assert result.status_code == 200, result.text
    edited = result.json()["content"]["content"][0]["content"]
    assert [node["text"] for node in edited] == ["前缀😀 ", "原句", "，后缀。"]
    assert edited[1]["marks"] == [{"type": "bold"}, {"type": "highlight"}]


def test_preview_is_persistent_and_confirmation_replaces_only_the_selected_text(
    session, revision_client, monkeypatch,
):
    book = make_notebook(session, None)
    revision = _write(session, book)
    calls = _mock_model(monkeypatch)
    base = f"/api/v1/notebooks/{book.id}/edit-suggestions"
    request = _request(revision)
    response = revision_client.post(f"{base}/selection", json=request)
    assert response.status_code == 201, response.text
    draft = response.json()
    assert draft["operations"][0]["before"] == "**原句**"
    assert calls[0]["selection"] == "**原句**"
    assert book.document_revision == revision
    assert revision_client.post(f"{base}/selection", json=request).json()["id"] == draft["id"]
    assert len(calls) == 1
    assert [item["id"] for item in revision_client.get(base).json()] == [draft["id"]]

    result = revision_client.post(f"{base}/{draft['id']}/review", json={
        "decision": "accept", "expected_revision": revision,
    })
    assert result.status_code == 200, result.text
    assert result.json()["revision"] == revision + 1
    [edited, neighbor] = result.json()["content"]["content"]
    assert edited["attrs"]["blockId"] == "anchor"
    assert [(node["type"], node.get("text")) for node in edited["content"]] == [
        ("text", "前缀😀 "), ("text", "新句 "), ("inlineMath", None), ("text", "，后缀。"),
    ]
    assert edited["content"][0]["marks"] == edited["content"][-1]["marks"] == [{"type": "bold"}]
    assert neighbor["content"][0]["text"] == "其他内容"


def test_stale_document_and_unknown_source_cannot_apply_or_create_a_draft(
    session, revision_client, monkeypatch,
):
    book = make_notebook(session, make_course(session))
    revision = _write(session, book)
    base = f"/api/v1/notebooks/{book.id}/edit-suggestions"
    calls = _mock_model(monkeypatch, evidence_ids=["invented"])
    assert revision_client.post(f"{base}/selection", json=_request(revision)).status_code == 502
    assert revision_client.get(base).json() == []
    assert revision_client.post(f"{base}/selection", json=_request(
        revision, intent="correct")).status_code == 422
    assert len(calls) == 1

    _mock_model(monkeypatch)
    draft = revision_client.post(f"{base}/selection", json=_request(revision)).json()
    _write(session, book, "手工更新的正文。")
    assert revision_client.post(f"{base}/{draft['id']}/review", json={
        "decision": "accept", "expected_revision": revision,
    }).status_code == 409
    assert "手工更新的正文" in book.document_json


def test_revision_inside_list_preserves_structure_and_other_items(session, revision_client, monkeypatch):
    book = make_notebook(session, None)

    def item(text):
        return {"type": "listItem", "content": [
            {"type": "paragraph", "content": [{"type": "text", "text": text}]},
        ]}

    listing = {"type": "bulletList", "attrs": {"blockId": "list"},
               "content": [item("第一项"), item("第二项原句")]}
    revision, _ = write_document(session, book, {"type": "doc", "content": [listing]}, expected_revision=0)
    session.commit()
    calls = _mock_model(monkeypatch)
    base = f"/api/v1/notebooks/{book.id}/edit-suggestions"
    preview = revision_client.post(f"{base}/selection", json=_request(
        revision, block_id="list", path=[1, 0], start=3, end=5,
    ))
    assert preview.status_code == 201, preview.text
    assert calls[0]["selection"] == "原句"
    result = revision_client.post(f"{base}/{preview.json()['id']}/review", json={
        "decision": "accept", "expected_revision": revision,
    })
    assert result.status_code == 200, result.text
    [node] = result.json()["content"]["content"]
    assert node["attrs"]["blockId"] == "list"
    assert node["type"] == "bulletList"
    assert node["content"][0] == listing["content"][0]
    children = node["content"][1]["content"][0]["content"]
    assert "".join(child.get("text", "") for child in children) == "第二项新句 "
    assert children[-1]["attrs"]["latex"] == "x=1"
