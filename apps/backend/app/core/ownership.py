"""业务归属判定（ADR-0021）。

统一入口：所有私人资源的 owner 校验都从这里走，避免各路由各写一套。
规则：
- 主体存在时必须匹配归属，否则与"不存在"同样返回 404（不泄露存在性）。
- 主体不存在（单机开发、未启用身份）时不做过滤，保持改造前行为。
- Notebook 的归属：自身 `owner_id` 优先；缺失时继承所属课程的 `owner_id`。
"""

from __future__ import annotations

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.core.identity import current_principal
from app.db.models import Course, Notebook

NOT_FOUND_DETAIL = "resource not found"


def current_owner_id() -> str | None:
    """当前主体 id；未启用身份时返回 None。"""
    principal = current_principal()
    return principal.id if principal else None


def _reject() -> HTTPException:
    return HTTPException(status_code=404, detail=NOT_FOUND_DETAIL)


def owned_course(db: Session, course_id: str, owner_id: str | None) -> Course:
    course = db.get(Course, course_id)
    if course is None or (owner_id is not None and course.owner_id != owner_id):
        raise _reject()
    return course


def notebook_owner_id(db: Session, book: Notebook) -> str | None:
    """Notebook 的有效归属：自身优先，其次继承课程。"""
    if book.owner_id is not None:
        return book.owner_id
    if book.course_id is None:
        return None
    course = db.get(Course, book.course_id)
    return course.owner_id if course is not None else None


def owned_notebook(db: Session, notebook_id: str, owner_id: str | None) -> Notebook:
    book = db.get(Notebook, notebook_id)
    if book is None or (owner_id is not None and notebook_owner_id(db, book) != owner_id):
        raise _reject()
    return book
