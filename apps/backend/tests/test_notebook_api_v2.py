"""Notebook body outline, reading position, course tree and forest relations."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.db.database import get_db
from app.db.models import NotebookSection
from app.main import app
from app.notes.document import normalize_document
from app.notes.store import write_document
from tests.notebook_fixtures import (
    make_asset,
    make_course,
    make_material,
    make_notebook,
    persist_ir,
)

pytest_plugins = ["tests.notebook_fixtures"]


@pytest.fixture()
def client(session):
    app.dependency_overrides[get_db] = lambda: session
    yield TestClient(app)
    app.dependency_overrides.pop(get_db, None)


def _document(*headings: str) -> dict:
    content = []
    for index, heading in enumerate(headings, start=1):
        content.append({
            "type": "heading", "attrs": {"level": 1, "blockId": f"h-{index}"},
            "content": [{"type": "text", "text": heading}],
        })
        content.append({
            "type": "paragraph", "attrs": {"blockId": f"p-{index}"},
            "content": [{"type": "text", "text": f"{heading} 的正文内容，用于检索与目录。"}],
        })
    return normalize_document({"type": "doc", "content": content})


def _ready_book(session, *, title="笔记", course_name="数学"):
    course = make_course(session, course_name)
    book = make_notebook(session, course, title)
    asset = make_asset(session, book)
    make_material(session, book, asset)
    persist_ir(session, book, asset)
    write_document(session, book, _document("第一章 极限", "第二章 连续"),
                   expected_revision=0, origin="autosave")
    session.commit()
    return course, book


def test_rank_relations_endpoint_returns_the_pair_job(client, session):
    first, source = _ready_book(session, course_name="微积分")
    second, target = _ready_book(session, course_name="最优化")
    create = client.post("/api/v1/forest/relations", json={
        "source_notebook_id": source.id, "target_notebook_id": target.id,
        "reason": "导数描述了目标函数的局部变化。",
    })
    assert create.status_code == 201
    assert create.json()["importance"] is None
    path = f"/api/v1/forest/courses/{first.id}/rank-relations"
    assert client.post(path, json={"target_course_id": first.id}).status_code == 422
    response = client.post(path, json={"target_course_id": second.id})
    assert response.status_code == 200
    task = response.json()
    assert task["kind"] == "notebook_relations" and task["status"] == "pending"
    owner = min(first.id, second.id)
    assert client.get(f"/api/v1/forest/courses/{owner}/latest-job").json()["id"] == task["id"]


def test_outline_is_built_from_document_headings(client, session):
    course, book = _ready_book(session)
    outline = client.get(f"/api/v1/courses/{course.id}/notebooks/{book.id}")
    assert outline.status_code == 200
    body = outline.json()
    assert [chapter["title"] for chapter in body["chapters"]] == ["第一章 极限", "第二章 连续"]
    assert body["chapters"][0]["sections"][0]["title"] == "第一章 极限"
    assert body["historical_sections"] == []
    sections = client.get(f"/api/v1/courses/{course.id}/notebooks/{book.id}/sections")
    assert sections.status_code == 200
    assert {row["heading"] for row in sections.json()} == {"第一章 极限", "第二章 连续"}


def test_leaf_preview_falls_back_to_content_within_its_heading_branch(client, session):
    course = make_course(session)
    book = make_notebook(session, course)

    def text_node(text: str, level: int | None = None) -> dict:
        return {
            "type": "paragraph" if level is None else "heading",
            "attrs": {} if level is None else {"level": level},
            "content": [{"type": "text", "text": text}],
        }

    content = normalize_document({"type": "doc", "content": [
        text_node("第一章", 1),
        text_node("第一节", 2),
        text_node("推导", 3),
        text_node("推导正文。"),
        text_node("空小节", 2),
        text_node("第二节", 2),
        text_node("第二节正文。"),
        text_node("空章", 1),
        text_node("下一章", 1),
        text_node("下一章正文。"),
        text_node("例子", 2),
        text_node("例子正文。"),
    ]})
    write_document(session, book, content, expected_revision=0, origin="autosave")
    session.commit()

    response = client.get(f"/api/v1/courses/{course.id}/notebooks/{book.id}/sections")
    assert response.status_code == 200, response.text
    assert {row["heading"]: row["excerpt"] for row in response.json()} == {
        "第一章": "推导正文。",
        "第一节": "推导正文。",
        "推导": "推导正文。",
        "空小节": "",
        "第二节": "第二节正文。",
        "空章": "",
        "下一章": "下一章正文。",
        "例子": "例子正文。",
    }


@pytest.mark.parametrize("kind", ["inlineMath", "blockMath"])
def test_leaf_preview_excerpt_preserves_a_formula_at_the_cutoff(client, session, kind):
    course = make_course(session)
    book = make_notebook(session, course)
    latex = r"\frac{a_1+a_2+\cdots+a_n}{n}"
    intro = "说明" * 145
    formula = {"type": kind, "attrs": {"latex": latex}}
    paragraph = {"type": "paragraph", "content": [{"type": "text", "text": intro}]}
    blocks = [paragraph]
    if kind == "inlineMath":
        paragraph["content"].append(formula)
        expected = intro + "$" + latex + "$"
    else:
        blocks.append(formula)
        expected = f"{intro}\n\n$$\n{latex}\n$$"
    heading = {"type": "heading", "attrs": {"level": 1}, "content": [{"type": "text", "text": "平均数"}]}
    extra = {"type": "paragraph", "content": [{"type": "text", "text": "此处已超出预览范围。"}]}
    write_document(session, book, normalize_document({"type": "doc", "content": [heading, *blocks, extra]}),
                   expected_revision=0, origin="autosave")
    session.commit()

    response = client.get(f"/api/v1/courses/{course.id}/notebooks/{book.id}/sections")

    assert response.status_code == 200, response.text
    assert response.json()[0]["excerpt"].strip() == expected


def test_editor_placeholder_does_not_become_an_empty_forest_leaf(client, session):
    course = make_course(session)
    book = make_notebook(session, course)
    content = _document("凸集")
    content["content"].insert(0, {"type": "paragraph", "attrs": {"blockId": "placeholder"}})
    write_document(session, book, content, expected_revision=0, origin="autosave")
    session.commit()

    base = f"/api/v1/courses/{course.id}/notebooks/{book.id}"
    outline = client.get(base).json()
    excerpts = client.get(f"{base}/sections").json()

    assert [section["block_id"] for chapter in outline["chapters"] for section in chapter["sections"]] == ["h-1"]
    assert [section["block_id"] for section in excerpts] == ["h-1"]


def test_reading_position_uses_block_id(client, session):
    course, book = _ready_book(session)
    url = f"/api/v1/courses/{course.id}/notebooks/{book.id}/reading-position"
    saved = client.put(url, json={
        "mode": "book", "section_offset": 0.2, "expected_revision": 0,
        "block_id": "h-2",
    })
    assert saved.status_code == 200, saved.text
    assert saved.json()["block_id"] == "h-2"
    duplicate_initial = client.put(url, json={
        "mode": "book", "section_offset": 0.3, "expected_revision": 0,
        "block_id": "h-1",
    })
    assert duplicate_initial.status_code == 409
    missing = client.put(url, json={
        "mode": "book", "section_offset": 0.2, "expected_revision": 1,
        "block_id": "missing-block",
    })
    assert missing.status_code == 404
    updated = client.put(url, json={
        "mode": "book", "section_offset": 0.4, "expected_revision": 1,
        "block_id": "h-1",
    })
    assert updated.status_code == 200, updated.text
    assert updated.json()["revision"] == 2
    stale = client.put(url, json={
        "mode": "book", "section_offset": 0.5, "expected_revision": 1,
        "block_id": "h-2",
    })
    assert stale.status_code == 409


def test_notebook_chapter_order_uses_expected_revision(client, session):
    course = make_course(session, "排序课程")
    book = make_notebook(session, course, "排序笔记")
    materials = []
    for title in ("第一讲", "第二讲"):
        asset = make_asset(session, book)
        materials.append(make_material(session, book, asset, title=title))
    session.commit()
    url = f"/api/v1/courses/{course.id}/notebooks/{book.id}/order"
    initial_revision = book.order_revision

    reordered = client.patch(url, json={
        "material_ids": [materials[1].id, materials[0].id],
        "expected_order_revision": initial_revision,
    })
    assert reordered.status_code == 200, reordered.text
    assert reordered.json()["order_revision"] == initial_revision + 1

    stale = client.patch(url, json={
        "material_ids": [materials[0].id, materials[1].id],
        "expected_order_revision": initial_revision,
    })
    assert stale.status_code == 409

    invalid = client.patch(url, json={
        "material_ids": [materials[1].id, materials[1].id],
        "expected_order_revision": initial_revision + 1,
    })
    assert invalid.status_code == 422


def test_course_tree_and_overview_use_body(client, session):
    course, _book = _ready_book(session)
    tree = client.get(f"/api/v1/forest/courses/{course.id}/tree")
    assert tree.status_code == 200
    assert tree.json()["notebooks"][0]["chapters"][0]["title"] == "第一章 极限"
    overview = client.get(f"/api/v1/courses/{course.id}/overview")
    assert overview.status_code == 200
    assert overview.json()["counts"]["notebooks"] == 1
    assert overview.json()["counts"]["sections"] == 2
    assert overview.json()["materials"][0]["generation_allowed"] is True


def test_knowledge_graph_tracks_document_edits_and_history_restore(client, session):
    course, book = _ready_book(session)
    graph_url = f"/api/v1/courses/{course.id}/knowledge-graph"
    graph = client.get(graph_url)
    assert graph.status_code == 200
    assert {node["name"] for node in graph.json()["nodes"]} == {"第一章 极限", "第二章 连续"}

    changed = client.put(
        f"/api/v1/courses/{course.id}/notebooks/{book.id}/document",
        json={"content": _document("第三章 导数"), "expected_revision": 1},
    )
    assert changed.status_code == 200, changed.text
    edited_graph = client.get(graph_url).json()
    assert [node["name"] for node in edited_graph["nodes"]] == ["第三章 导数"]
    assert [node["id"] for node in edited_graph["nodes"]] == ["h-1"]

    restored = client.post(
        f"/api/v1/courses/{course.id}/notebooks/{book.id}/revisions/1/restore",
        json={"expected_revision": 2},
    )
    assert restored.status_code == 200, restored.text
    restored_graph = client.get(graph_url).json()
    assert [node["name"] for node in restored_graph["nodes"]] == ["第一章 极限", "第二章 连续"]
    assert {node["revision"] for node in restored_graph["nodes"]} == {3}


def test_forest_relations_between_notebooks(client, session):
    _course_a, book_a = _ready_book(session, title="A 笔记", course_name="课程 A")
    _course_b, book_b = _ready_book(session, title="B 笔记", course_name="课程 B")
    created = client.post("/api/v1/forest/relations", json={
        "source_notebook_id": book_a.id, "target_notebook_id": book_b.id,
        "relation_type": "prerequisite", "reason": "先学极限再学连续",
    })
    assert created.status_code == 201, created.text
    relation = created.json()
    assert relation["source_title"] == "A 笔记"
    assert relation["source_section_title"] is None
    assert relation["target_section_title"] is None
    assert relation["target_course_name"] == "课程 B"
    duplicate = client.post("/api/v1/forest/relations", json={
        "source_notebook_id": book_a.id, "target_notebook_id": book_b.id,
        "relation_type": "prerequisite", "reason": "重复",
    })
    assert duplicate.status_code == 409
    same_course = client.post("/api/v1/forest/relations", json={
        "source_notebook_id": book_a.id, "target_notebook_id": book_a.id,
        "relation_type": "related", "reason": "自连",
    })
    assert same_course.status_code == 422
    listed = client.get("/api/v1/forest/relations")
    assert [row["id"] for row in listed.json()] == [relation["id"]]
    deleted = client.delete(f"/api/v1/forest/relations/{relation['id']}")
    assert deleted.status_code == 200
    from app.db.models import NotebookRelation, NotebookRelationSuppression
    from app.forest.suppressions import pair_key

    suppression_key = pair_key(book_a.id, None, book_b.id, None, "prerequisite")
    assert session.get(NotebookRelation, relation["id"]) is None
    assert session.get(NotebookRelationSuppression, suppression_key) is not None


def test_forest_labels_use_current_section_titles_and_hide_temporary_model_keys(client, session):
    from app.db.models import NotebookRelation

    _, source = _ready_book(session, title="算法笔记", course_name="算法课")
    _, target = _ready_book(session, title="理论笔记", course_name="理论课")
    response = client.post("/api/v1/forest/relations", json={
        "source_notebook_id": source.id, "target_notebook_id": target.id,
        "source_block_id": "h-2", "target_block_id": "h-1", "relation_type": "related",
        "reason": "`s0` 中的例子复用了 t22 的定义，如 $s0$。",
    })
    assert response.status_code == 201, response.text
    created = response.json()
    assert created["reason"].startswith("`s0`")  # user-authored description
    row = session.get(NotebookRelation, created["id"])
    row.origin = "ai"
    session.commit()

    listed = client.get("/api/v1/forest/relations").json()[0]
    assert listed["source_title"] == "算法笔记"
    assert listed["source_section_title"] == "第二章 连续"
    assert listed["target_section_title"] == "第一章 极限"
    assert listed["reason"] == "来源小节 中的例子复用了 目标小节 的定义，如 $s0$。"
    assert listed["stale"] is False

    write_document(session, source, _document("仍然存在的第一节"), expected_revision=1)
    session.commit()
    stale = client.get("/api/v1/forest/relations").json()[0]
    assert stale["source_section_title"] is None
    assert stale["stale"] is True


def test_explicit_notebook_relations_share_validation_and_suppression(client, session):
    from app.db.models import NotebookRelation, NotebookRelationSuppression
    from app.forest.suppressions import pair_key

    _course_a, book_a = _ready_book(session, title="普通关系 A", course_name="课程 A")
    _course_b, book_b = _ready_book(session, title="普通关系 B", course_name="课程 B")
    url = f"/api/v1/notebooks/{book_a.id}/relations"
    payload = {
        "target_notebook_id": book_b.id,
        "relation_type": "related",
        "description": "关联说明",
    }

    created = client.post(url, json=payload)
    assert created.status_code == 201, created.text
    assert client.post(url, json=payload).status_code == 409
    self_link = client.post(url, json={**payload, "target_notebook_id": book_a.id})
    assert self_link.status_code == 422

    relation_id = created.json()["id"]
    assert client.delete(f"{url}/{relation_id}").status_code == 204
    key = pair_key(book_a.id, None, book_b.id, None, "related")
    assert session.get(NotebookRelation, relation_id) is None
    assert session.get(NotebookRelationSuppression, key) is not None


def test_notebook_relations_reject_cross_owner_and_hide_legacy_links(client, session, monkeypatch):
    import time

    from app.core.identity import Principal, sign_principal
    from app.db.models import NotebookRelation

    course_a, book_a = _ready_book(session, title="主体 A", course_name="A")
    course_b, book_b = _ready_book(session, title="主体 B", course_name="B")
    from app.db.identity_models import UserPrincipal

    session.add_all([UserPrincipal(id="owner-a"), UserPrincipal(id="owner-b")])
    session.flush()
    course_a.owner_id, book_a.owner_id = "owner-a", "owner-a"
    course_b.owner_id, book_b.owner_id = "owner-b", "owner-b"
    session.commit()
    secret = "test-secret-0123456789"
    timestamp = str(int(time.time()))
    headers = {
        "x-nb-internal-principal": "owner-a", "x-nb-internal-kind": "user",
        "x-nb-internal-timestamp": timestamp,
        "x-nb-internal-signature": sign_principal(secret, Principal("owner-a", "user"), timestamp),
    }
    monkeypatch.setenv("GATEWAY_INTERNAL_SECRET", secret)
    monkeypatch.setenv("NOTEBOOK_REQUIRE_IDENTITY", "true")
    monkeypatch.setattr("app.core.identity.IdentityMiddleware._principal_status",
                        staticmethod(lambda principal: ("active", True)))
    from app.services.principal_registry import ensure_principal
    ensure_principal(session, principal_id="owner-a", kind="user")
    ensure_principal(session, principal_id="owner-b", kind="user")
    url = f"/api/v1/notebooks/{book_a.id}/relations"
    payload = {"target_notebook_id": book_b.id, "relation_type": "related"}
    assert client.post(url, json=payload, headers=headers).status_code == 404
    relation = NotebookRelation(source_notebook_id=book_a.id, target_notebook_id=book_b.id,
                                relation_type="related", origin="manual")
    session.add(relation)
    session.commit()
    assert client.get(url, headers=headers).json() == []
    assert client.delete(f"{url}/{relation.id}", headers=headers).status_code == 404
    assert session.get(NotebookRelation, relation.id) is not None


def test_forest_search_finds_body_text(client, session):
    _course, book = _ready_book(session, title="极限笔记")
    search = client.get("/api/v1/forest/search", params={"q": "正文内容"})
    assert search.status_code == 200
    assert any(item["notebook_id"] == book.id for item in search.json())


def test_bind_and_move_update_section_course_scope(client, session):
    course_a = make_course(session, "课程 A")
    course_b = make_course(session, "课程 B")
    book = make_notebook(session, None, "未分类")
    asset = make_asset(session, book)
    make_material(session, book, asset)
    persist_ir(session, book, asset)
    write_document(session, book, _document("第一章 极限"), expected_revision=0,
                   origin="autosave")
    session.commit()
    bound = client.post(f"/api/v1/notebooks/{book.id}/bind", json={"course_id": course_a.id})
    assert bound.status_code == 200, bound.text
    session.expire_all()
    assert all(row.course_id == course_a.id for row in session.query(NotebookSection).all())
    moved = client.post(f"/api/v1/notebooks/{book.id}/move", json={"course_id": course_b.id})
    assert moved.status_code == 200, moved.text
    session.expire_all()
    assert all(row.course_id == course_b.id for row in session.query(NotebookSection).all())
    tree = client.get(f"/api/v1/courses/{course_b.id}/notebooks")
    assert [row["id"] for row in tree.json()] == [book.id]


def test_course_tree_tracks_generation_without_fake_body_chapters(client, session):
    from app.api.v1.generation import create_generation_job
    from app.db.models import NotebookGenerationJob
    from app.schemas.generation import NotebookGenerationCreate

    course = make_course(session)
    book = make_notebook(session, course)
    asset = make_asset(session, book)
    persist_ir(session, book, asset)
    created = create_generation_job(book.id, NotebookGenerationCreate(asset_ids=[asset.id]),
                                    "tree-pending", session)
    tree = client.get(f"/api/v1/forest/courses/{course.id}/tree").json()
    assert tree["notebooks"][0]["processing"] is True
    assert tree["notebooks"][0]["chapters"] == []
    job = session.get(NotebookGenerationJob, created["id"])
    job.status = "failed"
    session.commit()
    tree = client.get(f"/api/v1/forest/courses/{course.id}/tree").json()
    assert tree["notebooks"][0]["processing"] is False


def test_forest_counts_only_sections_of_live_notebooks(client, session):
    from app.db.models import utc_now

    course, book = _ready_book(session)
    forest = client.get("/api/v1/forest").json()
    assert next(row for row in forest["courses"] if row["course_id"] == course.id)["section_count"] == 2
    book.deleted_at = utc_now()
    session.commit()
    forest = client.get("/api/v1/forest").json()
    row = next(row for row in forest["courses"] if row["course_id"] == course.id)
    assert row["section_count"] == row["note_count"] == row["notebook_count"] == 0


def test_section_relations_use_scoped_anchors_and_require_reconfirmation(client, session):
    from app.db.models import Notebook

    _, book_a = _ready_book(session, title="A 笔记", course_name="课程 A")
    _, book_b = _ready_book(session, title="B 笔记", course_name="课程 B")
    payload = {
        "source_notebook_id": book_a.id, "target_notebook_id": book_b.id,
        "source_block_id": "h-1", "target_block_id": "h-2",
        "relation_type": "prerequisite", "reason": "先理解极限再学习连续",
    }
    response = client.post("/api/v1/forest/relations", json=payload)
    assert response.status_code == 201, response.text
    relation = response.json()
    assert relation["source_block_id"] == "h-1"
    assert relation["target_block_id"] == "h-2"
    assert relation["stale"] is False
    # The same notebooks may contain several different section-level links.
    another = client.post("/api/v1/forest/relations", json={**payload, "target_block_id": "h-1"})
    assert another.status_code == 201, another.text
    assert client.post("/api/v1/forest/relations", json=payload).status_code == 409
    invalid = client.post("/api/v1/forest/relations", json={**payload, "source_block_id": "foreign"})
    assert invalid.status_code == 422

    write_document(session, session.get(Notebook, book_a.id), _document("第一章 极限的修订", "第二章 连续"),
                   expected_revision=1, origin="autosave")
    session.commit()
    rows = client.get("/api/v1/forest/relations").json()
    assert next(row for row in rows if row["id"] == relation["id"])["stale"] is True
    refreshed = client.post(f"/api/v1/forest/relations/{relation['id']}/refresh")
    assert refreshed.status_code == 200
    assert refreshed.json()["stale"] is False
    # Removing the anchor cannot silently reconnect a relation to another block.
    write_document(session, book_a, {"type": "doc", "content": []}, expected_revision=2)
    session.commit()
    assert client.post(f"/api/v1/forest/relations/{relation['id']}/refresh").status_code == 422
