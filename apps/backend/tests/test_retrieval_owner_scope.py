"""检索候选的归属裁剪（ADR-0021 决定 2、规划 §5.1）。

关键回归点：`retrieve(course_id=None)`（global 范围）在主体存在时**不得**扫全库。
"""

from __future__ import annotations

from datetime import UTC, datetime

import pytest

from app.core.identity import _CURRENT_PRINCIPAL, Principal
from app.db.database import SessionLocal
from app.db.identity_models import UserPrincipal
from app.db.migrate import migrate_database
from app.db.model_utils import new_id
from app.db.models import Course, Notebook, NotebookSection
from app.retrieval.service import retrieve


@pytest.fixture(scope="module", autouse=True)
def _schema() -> None:
    migrate_database()


def _ensure_principal(principal_id: str) -> None:
    """``courses.owner_id`` is guarded by a real FK to ``user_principals``."""
    with SessionLocal() as db:
        if db.get(UserPrincipal, principal_id) is None:
            db.add(UserPrincipal(
                id=principal_id, kind="user", status="active", status_version=1,
            ))
            db.commit()


def _seed_notebook_with_section(owner_id: str, token: str) -> str:
    _ensure_principal(owner_id)
    now = datetime.now(UTC).replace(tzinfo=None)
    with SessionLocal() as db:
        course = Course(id=new_id(), name=f"{owner_id} 课程", owner_id=owner_id)
        db.add(course)
        db.commit()
        book = Notebook(
            id=new_id(), course_id=course.id, title=f"{owner_id} 笔记", tree_slot=0,
            is_default=True, owner_id=owner_id,
            document_json='{"schema_version":2,"doc":{"type":"doc","content":[]}}',
            document_revision=0,
        )
        db.add(book)
        db.commit()
        db.add(NotebookSection(
            id=new_id(), notebook_id=book.id, course_id=course.id, block_id=new_id(),
            heading=f"{token} 小节", text=f"{token} 正文内容", order=0, revision=0,
            created_at=now,
        ))
        db.commit()
        return book.id


def test_global_scope_does_not_cross_principals() -> None:
    _seed_notebook_with_section("scope-a", "alphaunique")
    _seed_notebook_with_section("scope-b", "betaunique")

    token = _CURRENT_PRINCIPAL.set(Principal("scope-a", "user"))
    try:
        with SessionLocal() as db:
            own = retrieve(db, course_id=None, question="alphaunique", limit=10)
            foreign = retrieve(db, course_id=None, question="betaunique", limit=10)
    finally:
        _CURRENT_PRINCIPAL.reset(token)

    assert any("alphaunique" in chunk.text for chunk in own)
    assert not any("betaunique" in chunk.text for chunk in foreign)
    assert all(chunk.notebook_id for chunk in own)


def test_no_principal_keeps_single_user_behavior() -> None:
    _seed_notebook_with_section("scope-c", "gammaunique")

    token = _CURRENT_PRINCIPAL.set(None)
    try:
        with SessionLocal() as db:
            results = retrieve(db, course_id=None, question="gammaunique", limit=10)
    finally:
        _CURRENT_PRINCIPAL.reset(token)

    # 单机模式（无主体）不做归属裁剪，行为与改造前一致。
    assert any("gammaunique" in chunk.text for chunk in results)


def _seed_mismatched_owner_notebook(notebook_owner: str, course_owner: str, token: str) -> str:
    """Notebook owned by one principal inside a course owned by another."""
    _ensure_principal(notebook_owner)
    _ensure_principal(course_owner)
    now = datetime.now(UTC).replace(tzinfo=None)
    with SessionLocal() as db:
        course = Course(id=new_id(), name=f"{course_owner} 课程", owner_id=course_owner)
        db.add(course)
        db.commit()
        book = Notebook(
            id=new_id(), course_id=course.id, title=f"{notebook_owner} 笔记", tree_slot=0,
            is_default=True, owner_id=notebook_owner,
            document_json='{"schema_version":2,"doc":{"type":"doc","content":[]}}',
            document_revision=0,
        )
        db.add(book)
        db.commit()
        db.add(NotebookSection(
            id=new_id(), notebook_id=book.id, course_id=course.id, block_id=new_id(),
            heading=f"{token} 小节", text=f"{token} 正文内容", order=0, revision=0,
            created_at=now,
        ))
        db.commit()
        return book.id


def test_notebook_owner_takes_precedence_over_the_course_owner() -> None:
    """Effective ownership is the Notebook owner, falling back to the course.

    A union (``course.owner OR notebook.owner``) would expose a notebook owned by
    one account inside another account's course to both principals.
    """
    _seed_mismatched_owner_notebook("scope-d", "scope-e", "deltaunique")

    notebook_owner = _CURRENT_PRINCIPAL.set(Principal("scope-d", "user"))
    try:
        with SessionLocal() as db:
            allowed = retrieve(db, course_id=None, question="deltaunique", limit=10)
    finally:
        _CURRENT_PRINCIPAL.reset(notebook_owner)

    course_owner = _CURRENT_PRINCIPAL.set(Principal("scope-e", "user"))
    try:
        with SessionLocal() as db:
            denied = retrieve(db, course_id=None, question="deltaunique", limit=10)
    finally:
        _CURRENT_PRINCIPAL.reset(course_owner)

    assert any("deltaunique" in chunk.text for chunk in allowed)
    assert not any("deltaunique" in chunk.text for chunk in denied)
