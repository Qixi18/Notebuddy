from __future__ import annotations

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.core.identity import _CURRENT_PRINCIPAL, LOCAL_PRINCIPAL_ID, Principal
from app.db.database import get_db
from app.db.models import (
    AssetProcessingJob,
    Notebook,
    NotebookAsset,
    NotebookCourse,
    NotebookGenerationJob,
    ProcessingJob,
)
from app.main import app
from tests.notebook_fixtures import make_course, make_notebook

pytest_plugins = ["tests.notebook_fixtures"]


def _placed_book(**kwargs):
    book = Notebook(**kwargs)
    book.course_links.append(NotebookCourse(
        course_id=book.course_id, tree_slot=book.tree_slot,
        display_order=book.display_order, is_default=book.is_default,
    ))
    return book


@pytest.mark.parametrize("action", ["create", "bind", "move", "bulk", "restore"])
def test_course_notebook_allows_a_fourth_active_book(session, action):
    from datetime import UTC, datetime

    from app.services.notebook_lifecycle import (
        bind_notebook,
        bulk_manage_notebooks,
        create_course_notebook,
        create_unbound_notebook,
        move_notebook,
        restore_deleted_notebook,
    )

    course = make_course(session, "目标课程")
    ids = [create_course_notebook(session, course.id, f"笔记{number}").id for number in range(3)]
    other = create_unbound_notebook(session, "待加入")
    if action == "restore":
        other.deleted_at = datetime.now(UTC)
        session.commit()
    operations = {
        "create": lambda: create_course_notebook(session, course.id, "额外笔记"),
        "bind": lambda: bind_notebook(session, other.id, course.id),
        "move": lambda: move_notebook(session, other.id, course.id),
        "bulk": lambda: bulk_manage_notebooks(session, [ids[0], other.id], action="move", course_id=course.id),
        "restore": lambda: restore_deleted_notebook(session, other.id, course.id),
    }

    result = operations[action]()
    added_id = result.id if action == "create" else other.id
    books = list(session.scalars(select(Notebook).where(
        Notebook.course_id == course.id, Notebook.deleted_at.is_(None),
    )))
    assert {book.id for book in books} == {*ids, added_id}
    assert len({book.tree_slot for book in books}) == 4
    assert [book.id for book in books if book.is_default] == [ids[0]]


def test_create_notebook_route_lists_all_books(session):
    course = make_course(session, "容量验收")
    session.commit()
    path = f"/api/v1/courses/{course.id}/notebooks"
    app.dependency_overrides[get_db] = lambda: session
    try:
        client = TestClient(app)
        for index in range(12):
            created = client.post(path, json={"title": f"笔记 {index + 1}"})
            assert created.status_code == 201
        assert len(client.get(path).json()) == 12
    finally:
        app.dependency_overrides.pop(get_db, None)


def test_course_notebook_rename_requires_active_course(session):
    course = make_course(session, "有效课程")
    book = make_notebook(session, course, "原名")
    session.commit()
    app.dependency_overrides[get_db] = lambda: session
    try:
        client = TestClient(app)
        ok = client.patch(
            f"/api/v1/courses/{course.id}/notebooks/{book.id}", json={"title": "新名"},
        )
        assert ok.status_code == 200
        course.deleted_at = __import__("datetime").datetime.now(__import__("datetime").UTC)
        session.commit()
        deleted = client.patch(
            f"/api/v1/courses/{course.id}/notebooks/{book.id}", json={"title": "不应修改"},
        )
        missing = client.patch(
            "/api/v1/courses/not-a-course/notebooks/not-a-book", json={"title": "无效"},
        )
        assert deleted.status_code == 404
        assert missing.status_code == 404
        session.refresh(book)
        assert book.title == "新名"
    finally:
        app.dependency_overrides.pop(get_db, None)


def test_deleted_books_keep_their_historical_slots(session, monkeypatch):
    from app.services.notebook_lifecycle import (
        bulk_manage_notebooks,
        create_course_notebook,
        create_unbound_notebook,
        delete_course_notebook,
    )

    monkeypatch.setattr(
        "app.db.checkpoint.pg_dump_custom", lambda *_a, **_kw: pytest.fail("Tenant deletion called pg_dump"),
    )
    course = make_course(session, "目标课程")
    books = [create_course_notebook(session, course.id, f"笔记{number}") for number in range(3)]
    last_slot = books[-1].tree_slot
    delete_course_notebook(session, course.id, books[-1].id)
    other = create_unbound_notebook(session, "待加入")

    result = bulk_manage_notebooks(session, [books[0].id, other.id], action="move", course_id=course.id)

    assert result["affected"] == 1
    assert other.tree_slot > last_slot


def test_concurrent_create_requests_allocate_distinct_slots():
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    from sqlalchemy import create_engine
    from sqlalchemy.orm import Session

    from app.db.database import engine as business_engine
    from app.services.notebook_lifecycle import create_course_notebook, get_course_notebooks

    engine = create_engine(business_engine.url)
    try:
        with Session(engine) as db:
            course_id = make_course(db, "同一门课").id
            token = _CURRENT_PRINCIPAL.set(Principal(LOCAL_PRINCIPAL_ID, "user"))
            try:
                create_course_notebook(db, course_id, "第一本")
                create_course_notebook(db, course_id, "第二本")
            finally:
                _CURRENT_PRINCIPAL.reset(token)
        gate = Barrier(2, timeout=5)

        def compete(title):
            with Session(engine) as db:
                gate.wait()
                token = _CURRENT_PRINCIPAL.set(Principal(LOCAL_PRINCIPAL_ID, "user"))
                try:
                    create_course_notebook(db, course_id, title)
                finally:
                    _CURRENT_PRINCIPAL.reset(token)

        with ThreadPoolExecutor(max_workers=2) as pool:
            list(pool.map(compete, ["尝试 A", "尝试 B"]))
        with Session(engine) as db:
            books = get_course_notebooks(db, course_id)
            assert len(books) == len({book.tree_slot for book in books}) == 4
            assert sum(book.is_default for book in books) == 1
    finally:
        engine.dispose()


def test_delete_default_notebook_selects_stable_replacement(session):
    from app.services.notebook_lifecycle import delete_course_notebook

    course = make_course(session, "课程")
    first = make_notebook(session, course, "默认")
    second = _placed_book(course_id=course.id, owner_id=course.owner_id, title="第二", tree_slot=1, display_order=2, is_default=False)
    third = _placed_book(course_id=course.id, owner_id=course.owner_id, title="第三", tree_slot=2, display_order=1, is_default=False)
    session.add_all([second, third])
    session.commit()

    with pytest.MonkeyPatch.context() as monkeypatch:
        monkeypatch.setattr("app.services.notebook_lifecycle._active_course", lambda _db, _id: course)
        delete_course_notebook(session, course.id, first.id)
    session.refresh(second)
    session.refresh(third)
    assert third.is_default is True
    assert second.is_default is False


def test_delete_non_default_keeps_existing_default(session):
    from app.services.notebook_lifecycle import delete_course_notebook

    course = make_course(session, "课程")
    default = make_notebook(session, course, "默认")
    session.flush()
    default.is_default = True
    session.flush()
    other = _placed_book(course_id=course.id, owner_id=course.owner_id, title="其他", tree_slot=1, display_order=1, is_default=False)
    session.add(other)
    session.commit()
    delete_course_notebook(session, course.id, other.id)
    session.refresh(default)
    assert default.is_default is True


def test_deleted_course_rejects_notebook_delete_without_side_effect(session):
    from datetime import UTC, datetime

    course = make_course(session, "已删除课程")
    book = make_notebook(session, course, "笔记")
    course.deleted_at = datetime.now(UTC)
    session.commit()
    app.dependency_overrides[get_db] = lambda: session
    try:
        response = TestClient(app).delete(
            f"/api/v1/courses/{course.id}/notebooks/{book.id}"
        )
        assert response.status_code == 404
        session.refresh(book)
        assert book.deleted_at is None
    finally:
        app.dependency_overrides.pop(get_db, None)


def test_unbound_notebook_lifecycle_remains_available(session):
    from app.services.notebook_lifecycle import create_unbound_notebook, rename_notebook

    book = create_unbound_notebook(session, "未绑定")
    updated = rename_notebook(session, book.id, "仍未绑定")
    assert updated.course_id is None
    assert updated.title == "仍未绑定"


@pytest.mark.parametrize(
    ("job_kind", "status"),
    [
        (kind, status)
        for kind in ("material", "image", "generation")
        for status in ("pending", "processing", "cancel_requested")
    ],
)
def test_each_active_job_kind_blocks_course_notebook_delete(session, job_kind, status):
    from app.services.errors import ApplicationError
    from app.services.notebook_lifecycle import delete_course_notebook
    from tests.notebook_fixtures import make_asset, make_course, make_material

    course = make_course(session, "课程")
    book = make_notebook(session, course, "默认笔记")
    asset = make_asset(
        session, book,
        media_type="image" if job_kind == "image" else "document",
        extension=".png" if job_kind == "image" else ".pdf",
    )
    material = make_material(session, book, asset)
    session.flush()

    if job_kind == "material":
        job = ProcessingJob(material_id=material.id, owner_id=book.owner_id, principal_version=1, kind="parse_material", status=status)
    elif job_kind == "image":
        owner = session.scalar(select(NotebookAsset).where(
            NotebookAsset.asset_id == asset.id,
            NotebookAsset.is_owner.is_(True),
        ))
        job = AssetProcessingJob(
            asset_id=asset.id, notebook_id=book.id, owner_link_id=owner.id,
            owner_id=book.owner_id, principal_version=1, kind="image_parse", status=status,
        )
    else:
        job = NotebookGenerationJob(
            notebook_id=book.id, owner_id=book.owner_id, principal_version=1, idempotency_key=f"active-{status}",
            request_fingerprint="f" * 64, status=status, base_document_revision=0,
            input_snapshot_json="{}", model="test", prompt_version="test",
        )
    session.add(job)
    session.commit()

    with pytest.raises(ApplicationError) as error:
        delete_course_notebook(session, course.id, book.id)

    assert error.value.status_code == 409
    session.refresh(book)
    assert book.deleted_at is None
    assert book.is_default is True


def test_bulk_delete_is_atomic_when_one_notebook_has_an_active_job(session):
    from app.services.errors import ApplicationError
    from app.services.notebook_lifecycle import bulk_manage_notebooks
    from tests.notebook_fixtures import make_asset, make_course, make_material

    course = make_course(session, "课程")
    first = make_notebook(session, course, "默认笔记")
    second = _placed_book(
        course_id=course.id, owner_id=course.owner_id, title="第二本", tree_slot=1, display_order=1,
        is_default=False,
    )
    session.add(second)
    session.flush()
    asset = make_asset(session, second)
    material = make_material(session, second, asset)
    session.add(ProcessingJob(material_id=material.id, owner_id=second.owner_id, principal_version=1, kind="parse_material", status="processing"))
    session.commit()

    with pytest.raises(ApplicationError):
        bulk_manage_notebooks(
            session, [first.id, second.id], action="delete", course_id=None,
        )

    session.refresh(first)
    session.refresh(second)
    assert first.deleted_at is None and second.deleted_at is None
    assert first.is_default is True and second.is_default is False


def test_bulk_delete_promotes_first_remaining_notebook_deterministically(session, monkeypatch):
    from app.services.notebook_lifecycle import bulk_manage_notebooks
    from tests.notebook_fixtures import make_course

    course = make_course(session, "课程")
    first = make_notebook(session, course, "默认笔记")
    second = _placed_book(
        course_id=course.id, owner_id=course.owner_id, title="第二本", tree_slot=1, display_order=3,
        is_default=False,
    )
    third = _placed_book(
        course_id=course.id, owner_id=course.owner_id, title="第三本", tree_slot=2, display_order=1,
        is_default=False,
    )
    session.add_all([second, third])
    session.commit()
    monkeypatch.setattr(
        "app.db.checkpoint.pg_dump_custom", lambda *_a, **_kw: pytest.fail("Tenant bulk deletion called pg_dump"),
    )

    result = bulk_manage_notebooks(
        session, [first.id, second.id], action="delete", course_id=None,
    )

    assert result["affected"] == 2
    session.refresh(third)
    assert third.is_default is True


def test_moving_or_unbinding_default_promotes_source_replacement(session, monkeypatch):
    from app.services.notebook_lifecycle import move_notebook
    from tests.notebook_fixtures import make_course

    source = make_course(session, "来源课程")
    target = make_course(session, "目标课程")
    moving = make_notebook(session, source, "待移动")
    replacement = _placed_book(
        course_id=source.id, owner_id=source.owner_id, title="留在来源课程", tree_slot=1,
        display_order=2, is_default=False,
    )
    session.add(replacement)
    session.commit()
    monkeypatch.setattr("app.forest.notebook_relations.enqueue_notebook_relations", lambda *_a, **_k: None)

    move_notebook(session, moving.id, target.id)
    session.refresh(replacement)
    assert replacement.is_default is True


@pytest.mark.parametrize("job_kind", ["material", "image", "generation"])
def test_permanent_notebook_delete_rejects_cancel_requested_jobs_before_cleanup(
    session, monkeypatch, job_kind,
):
    from datetime import UTC, datetime

    from app.services.deletion import DeletionConflict, permanently_delete_notebook
    from tests.notebook_fixtures import make_asset, make_material

    course = make_course(session, "回收站课程")
    book = make_notebook(session, course, "回收站笔记")
    book.deleted_at = datetime.now(UTC).replace(tzinfo=None)
    asset = make_asset(
        session, book,
        media_type="image" if job_kind == "image" else "document",
        extension=".png" if job_kind == "image" else ".pdf",
    )
    material = make_material(session, book, asset)
    session.flush()

    if job_kind == "material":
        job = ProcessingJob(material_id=material.id, owner_id=book.owner_id, principal_version=1, kind="parse_material", status="cancel_requested")
    elif job_kind == "image":
        owner = session.scalar(select(NotebookAsset).where(
            NotebookAsset.asset_id == asset.id,
            NotebookAsset.is_owner.is_(True),
        ))
        job = AssetProcessingJob(
            asset_id=asset.id, notebook_id=book.id, owner_link_id=owner.id,
            owner_id=book.owner_id, principal_version=1, kind="image_parse", status="cancel_requested",
        )
    else:
        job = NotebookGenerationJob(
            notebook_id=book.id, owner_id=book.owner_id, principal_version=1, idempotency_key="cancel-purge",
            request_fingerprint="f" * 64, status="cancel_requested",
            base_document_revision=0, input_snapshot_json="{}", model="test",
            prompt_version="test",
        )
    session.add(job)
    session.commit()
    monkeypatch.setattr(
        "app.db.checkpoint.pg_dump_custom", lambda *_a, **_kw: pytest.fail("Tenant permanent deletion called pg_dump"),
    )

    with pytest.raises(DeletionConflict):
        permanently_delete_notebook(session, book)

    assert session.get(Notebook, book.id) is not None
    assert session.get(type(job), job.id) is not None


def test_shared_notebook_membership_and_history(session):
    from app.services.deletion import soft_delete_course
    from app.services.notebook_document import list_notebook_revisions
    from app.services.notebook_lifecycle import (
        create_unbound_notebook,
        list_unbound_notebooks,
        set_notebook_associations,
    )
    from app.services.resource_scopes import require_notebook

    a, b = make_course(session, "A"), make_course(session, "B")
    book = create_unbound_notebook(session, "共享", course_ids=[a.id, b.id])
    assert require_notebook(session, book.id, course_id=b.id) is book
    assert list_notebook_revisions(session, book.id) == []
    set_notebook_associations(session, book.id, [b.id])
    assert book.course_id == b.id
    soft_delete_course(session, b)
    assert book in list_unbound_notebooks(session)
    assert session.get(NotebookCourse, (book.id, b.id)) is not None
