"""Legacy NotebookEditSuggestion review compatibility and deletion integrity.

架构约束（不可放宽）：
- 正文唯一真源是 ``Notebook.document_json``，版本由 ``document_revision`` 守护；
- 当前 Agent 不再创建建议；既有 ``NotebookEditSuggestion`` 数据仍须经用户确认才写入；
- 未确认（提案、拒绝、失效、跨课程、已删除）时正文与 revision 必须一字不动。

本文件补的是交接文档点名的缺口：拒绝确认、批量合并（apply-all 此前没有任何
覆盖）、跨课程拒绝、失效建议、重复编号、已处理建议，以及删除/恢复。
"""

from __future__ import annotations

import json

import pytest
from sqlalchemy import select

from app.api.v1.notebook import (
    apply_course_edit_suggestions,
    delete_course_notebook,
    get_notebook_document,
    list_deleted_notebooks,
    put_notebook_document,
    restore_deleted_notebook,
    review_edit_suggestion,
)
from app.api.v1.notebook_routes.suggestions import (
    apply_course_edit_suggestions as apply_course_edit_suggestions_route,
)
from app.api.v1.notebook_routes.suggestions import (
    review_edit_suggestion as review_edit_suggestion_route,
)
from app.core.config import settings
from app.db.forest_models import ForestJob
from app.db.models import NotebookEditSuggestion
from app.notes.document import dump_document, load_document, normalize_document
from app.notes.edits import apply_edits
from app.notes.store import write_document
from app.schemas.notebook import (
    NotebookDocumentUpdate,
    NotebookEditSuggestionBatchReview,
    NotebookEditSuggestionReview,
    NotebookRestoreDeletedRequest,
)
from app.services.errors import ApplicationError
from tests.notebook_fixtures import (
    make_asset,
    make_course,
    make_notebook,
    persist_ir,
)

pytest_plugins = ["tests.notebook_fixtures"]


@pytest.fixture
def checkpoint_ready(tmp_path, monkeypatch):
    """删除路径使用临时文件，并跳过此纯 schema 测试不覆盖的物理备份。"""
    monkeypatch.setattr(settings, "data_dir", tmp_path)
    monkeypatch.setattr("app.services.notebook_lifecycle._checkpoint", lambda: None)
    return tmp_path


def _setup(session):
    """一门课、一本有正文的 Notebook（revision=1），用于历史数据兼容测试。"""
    course = make_course(session)
    book = make_notebook(session, course)
    asset = make_asset(session, book)
    persist_ir(session, book, asset)
    body = normalize_document({
        "type": "doc",
        "content": [
            {"type": "heading", "attrs": {"level": 1, "blockId": "h-1"},
             "content": [{"type": "text", "text": "第一章 极限"}]},
            {"type": "paragraph", "attrs": {"blockId": "p-1"},
             "content": [{"type": "text", "text": "极限描述函数在一点附近的变化趋势。"}]},
        ],
    })
    write_document(session, book, body, expected_revision=0, origin="autosave")
    session.commit()
    return course, book


def _propose(session, course, book, content: str) -> str:
    """Seed a historical suggestion row for backwards-compatibility review tests."""
    edits = [{"op": "append", "content": content}]
    proposed = apply_edits(load_document(book.document_json).content, edits)
    suggestion = NotebookEditSuggestion(
        notebook_id=book.id,
        base_revision=book.document_revision,
        rationale="历史兼容测试",
        ops_json=json.dumps(edits, ensure_ascii=False),
        proposed_document_json=dump_document(proposed),
        status="pending",
    )
    session.add(suggestion)
    session.commit()
    return suggestion.id


def _body(session, book) -> tuple[str, int]:
    session.refresh(book)
    return book.document_json, book.document_revision


def test_rejecting_suggestion_leaves_body_and_revision_untouched(session):
    course, book = _setup(session)
    suggestion_id = _propose(session, course, book, "不该被写进正文的补充。")
    before_json, before_revision = _body(session, book)

    result = review_edit_suggestion(
        book.id, suggestion_id,
        NotebookEditSuggestionReview(decision="reject", expected_revision=before_revision),
        session,
    )

    assert result["revision"] == before_revision
    assert "不该被写进正文的补充" not in json.dumps(result["content"], ensure_ascii=False)
    assert _body(session, book) == (before_json, before_revision)
    assert session.get(NotebookEditSuggestion, suggestion_id).status == "rejected"


def test_accept_with_wrong_expected_revision_is_rejected_without_writing(session):
    course, book = _setup(session)
    suggestion_id = _propose(session, course, book, "版本不符时不应写入。")
    before_json, before_revision = _body(session, book)

    with pytest.raises(ApplicationError) as captured:
        review_edit_suggestion(
            book.id, suggestion_id,
            # base_revision 与当前一致，但调用方拿的 expected_revision 过期
            NotebookEditSuggestionReview(decision="accept", expected_revision=before_revision + 1),
            session,
        )

    assert captured.value.status_code == 409
    assert _body(session, book) == (before_json, before_revision)
    # 建议本身仍是 pending，用户可以刷新后重试，而不是被误标失效
    assert session.get(NotebookEditSuggestion, suggestion_id).status == "pending"


def test_reviewing_same_suggestion_twice_is_refused(session):
    course, book = _setup(session)
    suggestion_id = _propose(session, course, book, "只能确认一次。")
    revision = book.document_revision
    review_edit_suggestion(
        book.id, suggestion_id,
        NotebookEditSuggestionReview(decision="accept", expected_revision=revision),
        session,
    )

    with pytest.raises(ApplicationError) as captured:
        review_edit_suggestion(
            book.id, suggestion_id,
            NotebookEditSuggestionReview(decision="accept", expected_revision=revision + 1),
            session,
        )
    assert captured.value.status_code == 409
    session.refresh(book)
    assert book.document_revision == revision + 1


def test_batch_apply_merges_multiple_suggestions_into_one_revision(session):
    course, book = _setup(session)
    first = _propose(session, course, book, "补充一：四则运算法则。")
    second = _propose(session, course, book, "补充二：夹逼定理的适用条件。")
    before_revision = book.document_revision

    result = apply_course_edit_suggestions(
        course.id, NotebookEditSuggestionBatchReview(suggestion_ids=[first, second]), session,
    )

    assert result["updated"] == 2
    assert len(result["notebooks"]) == 1
    # 同一本 Notebook 的两条建议只产生一次版本推进
    assert result["notebooks"][0]["revision"] == before_revision + 1
    content = json.dumps(
        load_document(_body(session, book)[0]).content, ensure_ascii=False,
    )
    assert "四则运算法则" in content
    assert "夹逼定理的适用条件" in content
    assert session.get(NotebookEditSuggestion, first).status == "accepted"
    assert session.get(NotebookEditSuggestion, second).status == "accepted"


def test_batch_apply_refuses_duplicate_ids(session):
    course, book = _setup(session)
    suggestion_id = _propose(session, course, book, "重复编号。")
    before = _body(session, book)

    with pytest.raises(ApplicationError) as captured:
        apply_course_edit_suggestions(
            course.id,
            NotebookEditSuggestionBatchReview(suggestion_ids=[suggestion_id, suggestion_id]),
            session,
        )

    assert captured.value.status_code == 422
    assert _body(session, book) == before


def test_batch_apply_refuses_foreign_course_suggestion(session):
    course, book = _setup(session)
    suggestion_id = _propose(session, course, book, "跨课程不应被合并。")
    other_course = make_course(session, "另一门课")
    before = _body(session, book)

    with pytest.raises(ApplicationError) as captured:
        apply_course_edit_suggestions(
            other_course.id,
            NotebookEditSuggestionBatchReview(suggestion_ids=[suggestion_id]),
            session,
        )

    assert captured.value.status_code == 404
    assert _body(session, book) == before
    assert session.get(NotebookEditSuggestion, suggestion_id).status == "pending"


def test_batch_apply_marks_stale_when_user_edited_after_proposal(session):
    course, book = _setup(session)
    suggestion_id = _propose(session, course, book, "基于旧版本的建议。")
    base_revision = book.document_revision

    # 用户在提案之后自己改了正文
    updated = load_document(book.document_json).content
    updated["content"].append({
        "type": "paragraph", "attrs": {"blockId": "user-2"},
        "content": [{"type": "text", "text": "用户自己写的内容"}],
    })
    write_document(session, book, updated, expected_revision=base_revision, origin="autosave")
    session.commit()
    after_user_edit = _body(session, book)

    with pytest.raises(ApplicationError) as captured:
        apply_course_edit_suggestions(
            course.id, NotebookEditSuggestionBatchReview(suggestion_ids=[suggestion_id]), session,
        )

    assert captured.value.status_code == 409
    assert session.get(NotebookEditSuggestion, suggestion_id).status == "stale"
    # 用户正文必须原样保留
    assert _body(session, book) == after_user_edit
    assert "基于旧版本的建议" not in after_user_edit[0]


def test_batch_apply_refuses_already_reviewed_suggestion(session):
    course, book = _setup(session)
    suggestion_id = _propose(session, course, book, "已拒绝的建议。")
    review_edit_suggestion(
        book.id, suggestion_id,
        NotebookEditSuggestionReview(decision="reject", expected_revision=book.document_revision),
        session,
    )
    before = _body(session, book)

    with pytest.raises(ApplicationError) as captured:
        apply_course_edit_suggestions(
            course.id, NotebookEditSuggestionBatchReview(suggestion_ids=[suggestion_id]), session,
        )

    assert captured.value.status_code == 409
    assert _body(session, book) == before


def test_batch_apply_ignores_suggestions_of_deleted_notebook(session, checkpoint_ready):
    course, book = _setup(session)
    suggestion_id = _propose(session, course, book, "笔记已删除。")
    delete_course_notebook(course.id, book.id, session)
    session.commit()
    before = _body(session, book)

    with pytest.raises(ApplicationError) as captured:
        apply_course_edit_suggestions(
            course.id, NotebookEditSuggestionBatchReview(suggestion_ids=[suggestion_id]), session,
        )

    assert captured.value.status_code == 404
    assert _body(session, book) == before
    assert session.get(NotebookEditSuggestion, suggestion_id).status == "pending"


def test_deleted_notebook_keeps_body_and_restores_into_course(session, checkpoint_ready):
    course, book = _setup(session)
    document_json, revision = _body(session, book)

    delete_course_notebook(course.id, book.id, session)
    session.commit()

    # 软删除：行还在，正文与版本不动，只是不可见
    assert _body(session, book) == (document_json, revision)
    assert book.deleted_at is not None
    assert [row["id"] for row in list_deleted_notebooks(session)] == [book.id]

    # 删除后不能按课程读取或写入
    with pytest.raises(ApplicationError) as read_error:
        get_notebook_document(course.id, book.id, session)
    assert read_error.value.status_code == 404
    with pytest.raises(ApplicationError) as write_error:
        put_notebook_document(
            course.id, book.id,
            NotebookDocumentUpdate(
                content=load_document(document_json).content, expected_revision=revision,
            ),
            session,
        )
    assert write_error.value.status_code == 404

    restored = restore_deleted_notebook(
        book.id, NotebookRestoreDeletedRequest(course_id=course.id), session,
    )
    assert restored["id"] == book.id
    session.refresh(book)
    assert book.deleted_at is None
    assert book.course_id == course.id
    # 恢复后正文与版本必须还是原样，不能因为删除/恢复而重写
    assert _body(session, book) == (document_json, revision)


def test_restored_notebook_can_still_reject_its_pending_suggestion(session, checkpoint_ready):
    course, book = _setup(session)
    suggestion_id = _propose(session, course, book, "删除再恢复后仍然可选。")
    delete_course_notebook(course.id, book.id, session)
    session.commit()
    restore_deleted_notebook(book.id, NotebookRestoreDeletedRequest(course_id=course.id), session)
    session.commit()
    before_json, before_revision = _body(session, book)

    result = review_edit_suggestion(
        book.id, suggestion_id,
        NotebookEditSuggestionReview(decision="reject", expected_revision=before_revision),
        session,
    )

    assert result["revision"] == before_revision
    assert _body(session, book) == (before_json, before_revision)
    assert session.get(NotebookEditSuggestion, suggestion_id).status == "rejected"


def test_suggestion_route_adapters_preserve_service_contract(session):
    course, book = _setup(session)
    suggestion_id = _propose(session, course, book, "经 API 适配器审核。")
    result = review_edit_suggestion_route(
        book.id, suggestion_id,
        NotebookEditSuggestionReview(decision="accept", expected_revision=book.document_revision),
        session,
    )
    assert result["revision"] == book.document_revision
    assert "经 API 适配器审核" in json.dumps(result["content"], ensure_ascii=False)

    first = _propose(session, course, book, "批量一。")
    second = _propose(session, course, book, "批量二。")
    batch = apply_course_edit_suggestions_route(
        course.id, NotebookEditSuggestionBatchReview(suggestion_ids=[first, second]), session,
    )
    assert batch["updated"] == 2


def test_suggestion_service_rejects_foreign_notebook_before_review(session, monkeypatch):
    from app.services import notebook_suggestions, resource_scopes
    from app.services.errors import ApplicationError

    _course, book = _setup(session)
    suggestion_id = _propose(session, _course, book, "私人建议")
    before = _body(session, book)
    monkeypatch.setattr(resource_scopes, "current_owner_id", lambda: "other-owner")
    with pytest.raises(ApplicationError) as error:
        notebook_suggestions.review_edit_suggestion(
            session, book.id, suggestion_id,
            notebook_suggestions.SuggestionReview("accept", before[1]),
        )
    assert error.value.status_code == 404
    assert _body(session, book) == before
    assert session.get(NotebookEditSuggestion, suggestion_id).status == "pending"


def _other_course_with_body(session, name: str = "另一门课"):
    """森林关系候选需要「别的课程」的正文才有 targets，否则作业不会入队。"""
    course = make_course(session, name)
    book = make_notebook(session, course)
    body = normalize_document({
        "type": "doc",
        "content": [
            {"type": "heading", "attrs": {"level": 1, "blockId": "h-1"},
             "content": [{"type": "text", "text": f"第 1 章 {name}"}]},
            {"type": "paragraph", "attrs": {"blockId": "p-1"},
             "content": [{"type": "text", "text": "跨课程关系候选的正文。"}]},
        ],
    })
    write_document(session, book, body, expected_revision=0, origin="autosave")
    session.commit()
    return course, book


def _relation_jobs(session):
    session.expire_all()
    return list(session.scalars(select(ForestJob).where(ForestJob.kind == "notebook_relations")).all())


def _clear_jobs(session) -> None:
    for job in session.scalars(select(ForestJob)).all():
        session.delete(job)
    session.commit()


def test_batch_apply_refreshes_forest_relation_job(session):
    """批量采纳改了正文，就必须重建森林关系候选（回归 apply-all 漏传 refresh_relations）。"""
    course, book = _setup(session)
    _other_course_with_body(session)
    _clear_jobs(session)
    assert _relation_jobs(session) == []

    suggestion_id = _propose(session, course, book, "批量采纳后应当重建森林关系。")
    before_revision = book.document_revision

    apply_course_edit_suggestions(
        course.id, NotebookEditSuggestionBatchReview(suggestion_ids=[suggestion_id]), session,
    )

    session.refresh(book)
    assert book.document_revision == before_revision + 1
    assert "批量采纳后应当重建森林关系" in json.dumps(
        load_document(book.document_json).content, ensure_ascii=False,
    )

    jobs = _relation_jobs(session)
    assert len(jobs) == 1, "批量采纳后必须入队恰好一个森林关系刷新作业"
    job = jobs[0]
    assert job.course_id == course.id
    assert job.status == "pending"
    snapshot = json.loads(job.source_snapshot_json)
    assert snapshot["sources"], snapshot
    assert {row["notebook_id"] for row in snapshot["sources"]} == {book.id}
    assert snapshot["targets"], snapshot


def test_relation_refresh_skipped_when_body_unchanged(session):
    """正文没变就不该刷关系：同一份正文重复保存只能留下一个作业。"""
    _course, book = _setup(session)
    _other_course_with_body(session)
    _clear_jobs(session)

    content = load_document(book.document_json).content
    revision = book.document_revision
    revision, _ = write_document(
        session, book, content, expected_revision=revision, origin="autosave",
        refresh_relations=True,
    )
    session.commit()
    assert _relation_jobs(session) == [], "内容未变时不应入队关系作业"

    # 真的改了内容，才应该入队
    edited = json.loads(json.dumps(content, ensure_ascii=False))
    edited["content"].append({
        "type": "paragraph", "attrs": {"blockId": "p-new"},
        "content": [{"type": "text", "text": "新增段落触发关系刷新。"}],
    })
    write_document(
        session, book, edited, expected_revision=revision, origin="autosave",
        refresh_relations=True,
    )
    session.commit()
    assert len(_relation_jobs(session)) == 1
