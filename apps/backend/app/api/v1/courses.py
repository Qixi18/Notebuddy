from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.identity import current_principal
from app.db.database import get_db
from app.db.models import Course
from app.schemas.api import (
    CourseCreate,
    CourseRead,
    CourseUpdate,
    DeletionPreview,
)
from app.services.course_management import (
    course_overview as read_course_overview,
)
from app.services.course_management import (
    create_course as create_course_use_case,
)
from app.services.course_management import (
    delete_course as delete_course_use_case,
)
from app.services.course_management import (
    permanently_delete_course_by_id,
)
from app.services.course_management import (
    preview_course_deletion as preview_course_deletion_use_case,
)
from app.services.course_management import (
    rename_course as rename_course_use_case,
)
from app.services.course_management import (
    restore_course as restore_course_use_case,
)
from app.services.course_management import (
    visit_course as visit_course_use_case,
)

router = APIRouter()


def _owner_id() -> str | None:
    """当前主体 id；未启用身份时返回 None（单机开发行为不变，ADR-0021 决定 4）。

    主体经 contextvar 传递，路由函数签名保持原样，便于内部用例直接调用。
    """
    principal = current_principal()
    return principal.id if principal else None


def _owned_course(db: Session, course_id: str, owner_id: str | None) -> Course:
    """按主体校验课程归属；跨主体一律 404，不泄露存在性（ADR-0021 决定 3）。"""
    course = db.get(Course, course_id)
    if course is None or (owner_id is not None and course.owner_id != owner_id):
        raise HTTPException(status_code=404, detail="course not found")
    return course


@router.post("/courses/{course_id}/visit")
def visit_course(course_id: str, db: Session = Depends(get_db)) -> dict:
    _owned_course(db, course_id, _owner_id())
    return visit_course_use_case(db, course_id)


@router.post("/courses", response_model=CourseRead, status_code=201)
def create_course(payload: CourseCreate, db: Session = Depends(get_db)) -> Course:
    return create_course_use_case(
        db,
        name=payload.name.strip(),
        description=payload.description,
        owner_id=_owner_id(),
    )


@router.get("/courses", response_model=list[CourseRead])
def list_courses(db: Session = Depends(get_db)) -> list[Course]:
    statement = select(Course).where(Course.deleted_at.is_(None))
    owner_id = _owner_id()
    if owner_id is not None:
        statement = statement.where(Course.owner_id == owner_id)
    return list(db.scalars(statement.order_by(Course.created_at.desc())).all())


@router.patch("/courses/{course_id}", response_model=CourseRead)
def rename_course(course_id: str, payload: CourseUpdate, db: Session = Depends(get_db)) -> Course:
    _owned_course(db, course_id, _owner_id())
    return rename_course_use_case(db, course_id, payload.name.strip())


@router.get("/courses/deleted", response_model=list[CourseRead])
def list_deleted_courses(db: Session = Depends(get_db)) -> list[Course]:
    statement = select(Course).where(Course.deleted_at.is_not(None))
    owner_id = _owner_id()
    if owner_id is not None:
        statement = statement.where(Course.owner_id == owner_id)
    return list(db.scalars(statement.order_by(Course.deleted_at.desc())).all())


@router.get("/courses/{course_id}/overview")
def course_overview(course_id: str, db: Session = Depends(get_db)) -> dict:
    """Course page data from Notebook body and Document IR quality."""
    _owned_course(db, course_id, _owner_id())
    return read_course_overview(db, course_id)


@router.get("/courses/{course_id}/deletion-preview", response_model=DeletionPreview)
def preview_course_deletion(course_id: str, db: Session = Depends(get_db)) -> dict:
    _owned_course(db, course_id, _owner_id())
    return preview_course_deletion_use_case(db, course_id)


@router.delete("/courses/{course_id}", response_model=DeletionPreview)
def delete_course(course_id: str, db: Session = Depends(get_db)) -> dict:
    _owned_course(db, course_id, _owner_id())
    return delete_course_use_case(db, course_id)


@router.post("/courses/{course_id}/restore", response_model=CourseRead)
def restore_course(course_id: str, db: Session = Depends(get_db)) -> Course:
    _owned_course(db, course_id, _owner_id())
    return restore_course_use_case(db, course_id)


@router.delete("/courses/{course_id}/permanent", status_code=204)
def purge_deleted_course(course_id: str, db: Session = Depends(get_db)) -> None:
    _owned_course(db, course_id, _owner_id())
    permanently_delete_course_by_id(db, course_id)
