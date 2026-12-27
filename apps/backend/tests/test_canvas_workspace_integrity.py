"""Regression coverage for concurrent canvas writes and active workspace scope."""

from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest
from sqlalchemy import event, func, select

from app.db.ai_canvas_models import AiCanvas
from app.db.database import SessionLocal
from app.db.model_utils import new_id, utc_now
from app.db.models import (
    Asset,
    CourseAsset,
    NotebookBlockAnnotation,
    NotebookCourse,
    NotebookRelation,
)
from app.forest.notebook_relations import _validate_endpoints, _validate_ratings
from app.forest.relation_candidates import candidate_snapshots
from app.forest.relation_importance import rating_candidates
from app.forest.service import list_forest_courses
from app.notes.store import body_fingerprint, write_document
from app.services.ai_canvas import CanvasConflictError, create_canvas, delete_canvas, update_canvas
from app.services.deletion import permanently_delete_notebook
from app.services.errors import ApplicationError
from app.services.forest_reads import get_relations, search_forest
from app.services.notebook_annotations import create_annotation, update_annotation
from app.services.notebook_relations import create_forest_relation
from app.services.resource_library import (
    create_folder,
    link_assets_to_notebook_batch,
    list_course_resources,
    set_asset_tags,
    update_course_resource_meta,
)
from tests.notebook_fixtures import make_asset, make_course, make_material, make_notebook

pytest_plugins = ["tests.notebook_fixtures"]


def test_concurrent_canvas_create_returns_one_record(session):
    owner = make_course(session).owner_id
    session.commit()
    key = new_id()
    barrier = Barrier(2)

    def create(_):
        with SessionLocal() as db:
            barrier.wait(timeout=10)
            return create_canvas(db, owner, {"clientCreateId": key, "title": "first"}).id

    with ThreadPoolExecutor(max_workers=2) as pool:
        ids = list(pool.map(create, range(2)))
    assert ids[0] == ids[1]
    assert session.scalar(select(func.count()).select_from(AiCanvas).where(AiCanvas.client_create_id == key)) == 1
    assert create_canvas(session, owner, {"clientCreateId": key, "title": "retry"}).title == "first"


def test_canvas_write_acknowledges_own_revision_even_after_another_commit(session):
    owner = make_course(session).owner_id
    cid = create_canvas(session, owner, {}).id

    def after_commit(_):
        with SessionLocal() as other:
            update_canvas(other, owner, cid, {"expectedRevision": 2, "title": "second"})

    with SessionLocal() as db:
        event.listen(db, "after_commit", after_commit, once=True)
        result = update_canvas(db, owner, cid, {"expectedRevision": 1, "title": "first"})
        assert (result.revision, result.title) == (2, "first")
    with pytest.raises(CanvasConflictError) as conflict:
        update_canvas(session, owner, cid, {"expectedRevision": 2, "title": "stale"})
    assert conflict.value.current_revision == 3
    with pytest.raises(CanvasConflictError):
        delete_canvas(session, owner, cid, 2)
    with pytest.raises(LookupError):
        update_canvas(session, new_id(), cid, {"title": "foreign"})
    assert update_canvas(session, owner, cid, {"title": "legacy"}).revision == 4
    delete_canvas(session, owner, cid)


def test_deleted_targets_and_foreign_parent_are_rejected(session):
    course = make_course(session)
    other = make_course(session)
    parent = create_folder(session, other.id, name="other")
    with pytest.raises(ApplicationError) as error:
        create_folder(session, course.id, name="invalid", parent_id=parent["id"])
    assert error.value.status_code == 404
    book = make_notebook(session, course)
    asset = make_asset(session, book)
    asset.deleted_at = utc_now()
    session.commit()
    with pytest.raises(ApplicationError, match="资料资产不存在"):
        update_course_resource_meta(session, course.id, asset.id, display_name="updated")
    with pytest.raises(ApplicationError, match="资料资产不存在"):
        set_asset_tags(session, course.id, asset.id, [])
    book.deleted_at = course.deleted_at = utc_now()
    session.commit()
    with pytest.raises(ApplicationError, match="课程不存在"):
        list_course_resources(session, course.id)
    with pytest.raises(ApplicationError, match="笔记不存在"):
        link_assets_to_notebook_batch(session, book.id, [asset.id])
    with pytest.raises(ApplicationError, match="笔记不存在"):
        create_annotation(session, book.id, block_id="p", body_markdown="note")


def _body(text):
    return {"type": "doc", "content": [
        {"type": "paragraph", "attrs": {"blockId": "p"}, "content": [{"type": "text", "text": text}]},
    ]}


def test_annotation_requires_current_anchor_and_rebases_on_move(session):
    book = make_notebook(session, None)
    with pytest.raises(ApplicationError):
        create_annotation(session, book.id, block_id="missing", body_markdown="note")
    write_document(session, book, _body("first"), expected_revision=0)
    note = create_annotation(session, book.id, block_id="p", body_markdown="note", anchor_quote="first")
    body = _body("second")
    body["content"][0]["attrs"]["blockId"] = "new"
    _, stored = write_document(session, book, body, expected_revision=1)
    session.commit()
    with pytest.raises(ApplicationError):
        update_annotation(session, book.id, note["id"], block_id="missing")
    moved = update_annotation(session, book.id, note["id"], block_id="new")
    assert moved["base_document_revision"] == 2
    assert moved["status"] == "active"
    assert not moved["anchor_quote"]
    row = session.get(NotebookBlockAnnotation, note["id"])
    assert row.block_fingerprint == body_fingerprint(stored["content"][0])


def test_purge_retains_course_referenced_asset(session):
    course = make_course(session)
    book = make_notebook(session, course)
    asset = make_asset(session, book)
    session.add(CourseAsset(course_id=course.id, asset_id=asset.id))
    book.deleted_at = utc_now()
    session.commit()
    permanently_delete_notebook(session, book)
    session.expire_all()
    assert session.get(Asset, asset.id) is not None


def test_secondary_forest_membership_counts_search_and_candidate_scope(session):
    first, second = make_course(session), make_course(session)
    book = make_notebook(session, first, "multi-placement")
    session.add(NotebookCourse(notebook_id=book.id, course_id=second.id, tree_slot=0))
    make_material(session, book, make_asset(session, book))
    write_document(session, book, _body("shared section"), expected_revision=0)
    session.commit()
    courses = {r["course_id"]: r for r in list_forest_courses(session, book.owner_id)}
    for cid in [first.id, second.id]:
        assert courses[cid]["notebook_count"] == courses[cid]["material_count"] == 1
    hits = search_forest(session, "multi-placement", owner_id=book.owner_id)
    assert {r["course_id"] for r in hits if r["notebook_id"] == book.id} == {first.id, second.id}
    snapshot = candidate_snapshots(session, second.id, owner_id=book.owner_id, notebook_id=book.id)
    assert snapshot["sources"] and all(r["course_id"] == second.id for r in snapshot["sources"])
    assert all(r["notebook_id"] != book.id for r in snapshot["targets"])
    _validate_endpoints(session, book.owner_id, snapshot["sources"], lock=True)
    session.delete(session.get(NotebookCourse, (book.id, second.id)))
    session.flush()
    with pytest.raises(ValueError, match="归属已变化"):
        _validate_endpoints(session, book.owner_id, snapshot["sources"])


def test_forest_ratings_use_requested_memberships_and_reject_removed_or_foreign_links(session):
    primary = make_course(session, "primary")
    secondary = make_course(session, "secondary")
    other = make_course(session, "other")
    foreign = make_course(session, "foreign", owner_id="another-owner")
    source = make_notebook(session, primary, "shared")
    target = make_notebook(session, other)
    for course in [secondary, foreign]:
        session.add(NotebookCourse(notebook_id=source.id, course_id=course.id, tree_slot=0))
    session.add(NotebookRelation(
        source_notebook_id=source.id, target_notebook_id=target.id, description="shared concepts",
    ))
    session.commit()
    pair = [secondary.id, other.id]
    owner = source.owner_id
    assert not search_forest(session, "shared", owner_id=foreign.owner_id)
    assert not list(rating_candidates(session, [foreign.id, other.id], owner_id=owner))
    assert [r["source_course_id"] for r in get_relations(session, owner)] == [primary.id]
    rows = [row for _, row in rating_candidates(session, pair, owner_id=owner)]
    assert len(rows) == 1 and rows[0]["evidence"]["source"]["course"] == "secondary"
    snapshot = {"course_ids": pair, "rows": rows}
    _validate_ratings(session, owner, snapshot, lock=True)
    primary.deleted_at = utc_now()
    session.flush()
    assert [r["source_course_id"] for r in get_relations(session, owner)] == [secondary.id]
    session.delete(session.get(NotebookCourse, (source.id, secondary.id)))
    session.flush()
    assert not get_relations(session, owner)
    with pytest.raises(ValueError, match="归属已变化"):
        _validate_ratings(session, owner, snapshot)


def test_manual_forest_relation_can_use_secondary_placement(session):
    first, second = make_course(session), make_course(session)
    source = make_notebook(session, first)
    target = make_notebook(session, None)
    target.course_id, target.tree_slot, target.is_default = first.id, 1, False
    session.add(NotebookCourse(notebook_id=target.id, course_id=first.id, tree_slot=1))
    session.commit()

    def create():
        return create_forest_relation(
            session, source_id=source.id, target_id=target.id, relation_type="related",
            reason="shared evidence", source_block_id=None, target_block_id=None,
        )

    with pytest.raises(ApplicationError) as error:
        create()
    assert error.value.status_code == 422
    session.add(NotebookCourse(notebook_id=target.id, course_id=second.id, tree_slot=0))
    session.commit()
    row = create()
    assert (row["source_course_id"], row["target_course_id"]) == (first.id, second.id)
