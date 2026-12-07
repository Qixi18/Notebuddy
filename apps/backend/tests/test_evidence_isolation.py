"""请求体资源 id 的归属校验（ADR-0021 决定 2）。

会话本身已归属本人，但 `material_id`、`notebook_context.notebook_id` 由客户端提供，
必须逐一核对；否则检索会把别人的资料送进提示词。
"""

from __future__ import annotations

import time
from datetime import UTC, datetime

import pytest
from fastapi.testclient import TestClient

from app.core.identity import Principal, sign_principal
from app.core.ownership import require_owned_resource_ids
from app.db.database import SessionLocal
from app.db.migrate import migrate_database
from app.db.model_utils import new_id
from app.db.models import Asset, Course, Material, Notebook, NotebookAsset
from app.services.principal_registry import ensure_principal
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


def _seed_notebook_with_material(owner_id: str) -> tuple[str, str, str]:
    """直接建库：课程 + Notebook + 资产 + 资料，返回 (course, notebook, material)。"""
    now = datetime.now(UTC).replace(tzinfo=None)
    with SessionLocal() as db:
        ensure_principal(db, principal_id=owner_id, kind="user")
        course = Course(id=new_id(), name=f"{owner_id} 课程", owner_id=owner_id)
        book = Notebook(
            id=new_id(), course_id=course.id, title=f"{owner_id} 笔记", tree_slot=0,
            is_default=True, owner_id=owner_id,
        )
        asset = Asset(
            id=new_id(), source_type="user_upload", media_type="document",
            mime_type="application/pdf", extension=".pdf", original_name="资料.pdf",
            storage_key=f"originals/{new_id()}.pdf", byte_size=10, sha256=new_id(),
            state="ready", created_at=now,
        )
        link = NotebookAsset(
            notebook_id=book.id, asset_id=asset.id, role="source_material",
            is_owner=True, created_at=now,
        )
        material = Material(
            id=new_id(), asset_id=asset.id, notebook_id=book.id, course_id=None,
            lecture_title="第 1 讲", original_filename="资料.pdf",
            stored_filename=f"{new_id()}.pdf", size_bytes=10, status="completed",
            page_count=1,
        )
        db.add_all([course, book])
        db.commit()
        db.add(asset)
        db.commit()
        db.add_all([link, material])
        db.commit()
        return course.id, book.id, material.id


def _conversation(client: TestClient, course_id: str, principal: str) -> str:
    response = client.post(
        f"/api/v1/courses/{course_id}/conversations",
        json={"title": "会话", "default_scope": "course"},
        headers=_headers(principal),
    )
    assert response.status_code == 201, response.text
    return response.json()["id"]


def test_foreign_material_id_is_rejected(client: TestClient) -> None:
    a_course, _, a_material = _seed_notebook_with_material("evidence-a")
    _, _, b_material = _seed_notebook_with_material("evidence-b")
    conversation_id = _conversation(client, a_course, "evidence-a")
    headers = _headers("evidence-a")

    hostile = client.post(
        f"/api/v1/conversations/{conversation_id}/messages",
        json={"question": "看别人的资料", "material_id": b_material},
        headers=headers,
    )
    assert hostile.status_code == 404, hostile.text

    # 自己的资料不应被归属校验拒绝（后续可能因语料不足报错，但不会是 404）。
    own = client.post(
        f"/api/v1/conversations/{conversation_id}/messages",
        json={"question": "看自己的资料", "material_id": a_material},
        headers=headers,
    )
    assert own.status_code != 404, own.text


def test_foreign_notebook_context_is_rejected(client: TestClient) -> None:
    a_course, _, _ = _seed_notebook_with_material("ctx-a")
    _, b_notebook, _ = _seed_notebook_with_material("ctx-b")
    conversation_id = _conversation(client, a_course, "ctx-a")

    response = client.post(
        f"/api/v1/conversations/{conversation_id}/messages",
        json={
            "question": "看别人的笔记",
            "notebook_context": {"notebook_id": b_notebook},
        },
        headers=_headers("ctx-a"),
    )
    assert response.status_code == 404, response.text


def test_agent_stream_rejects_foreign_material(client: TestClient) -> None:
    a_course, _, _ = _seed_notebook_with_material("stream-a")
    _, _, b_material = _seed_notebook_with_material("stream-b")
    conversation_id = _conversation(client, a_course, "stream-a")

    response = client.post(
        f"/api/v1/conversations/{conversation_id}/agent-messages",
        json={"question": "流式看别人的资料", "material_id": b_material},
        headers=_headers("stream-a"),
    )
    assert response.status_code == 404, response.text


def test_require_owned_resource_ids_helper() -> None:
    _, _, a_material = _seed_notebook_with_material("helper-a")
    _, _, b_material = _seed_notebook_with_material("helper-b")
    with SessionLocal() as db:
        # 自己的资料通过；别人的抛 404；单机模式（owner=None）直接放行。
        require_owned_resource_ids(db, "helper-a", material_id=a_material)
        with pytest.raises(Exception) as excinfo:
            require_owned_resource_ids(db, "helper-a", material_id=b_material)
        assert getattr(excinfo.value, "status_code", None) == 404
        require_owned_resource_ids(db, None, material_id=b_material)
