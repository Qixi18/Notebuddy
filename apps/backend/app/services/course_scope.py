"""Shared course scope queries for notebooks and their material references.

``Material.course_id`` is a legacy column.  It is never written by new flows and
must not decide whether a resource can be parsed, generated, searched or opened.
``NotebookCourse`` is authoritative for notebook membership. ``Notebook.course_id``
remains a compatibility primary placement only.
"""

from __future__ import annotations

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.db.models import (
    Asset,
    Course,
    CourseAsset,
    Material,
    Notebook,
    NotebookAsset,
    NotebookCourse,
    utc_now,
)


def notebook_course_id(db: Session, notebook_id: str | None) -> str | None:
    if not notebook_id:
        return None
    return db.scalar(select(NotebookCourse.course_id).join(Notebook, NotebookCourse.notebook_id == Notebook.id).where(NotebookCourse.notebook_id == notebook_id, Notebook.deleted_at.is_(None)).order_by(NotebookCourse.display_order).limit(1))


def material_course_id(db: Session, material: Material | None) -> str | None:
    if material is None:
        return None
    if material.notebook_id:
        course_id = notebook_course_id(db, material.notebook_id)
        if course_id is not None:
            return course_id
    # Legacy unbound row: keep reading its historical course for display only.
    return material.course_id


def material_in_course(db: Session, material: Material | None, course_id: str) -> bool:
    return material is not None and material_course_id(db, material) == course_id


def asset_course_id(db: Session, asset_id: str) -> str | None:
    owner = db.scalar(select(NotebookAsset).where(
        NotebookAsset.asset_id == asset_id,
        NotebookAsset.is_owner.is_(True),
        NotebookAsset.detached_at.is_(None),
    ))
    if owner is not None:
        return notebook_course_id(db, owner.notebook_id)
    material = db.scalar(select(Material).where(Material.asset_id == asset_id))
    return material_course_id(db, material)


def ensure_course_asset(
    db: Session,
    course_id: str,
    asset_id: str,
    *,
    display_name: str | None = None,
    folder_id: str | None = None,
) -> CourseAsset:
    """Idempotently link an Asset into a Course resource library."""
    existing = db.scalar(
        select(CourseAsset).where(
            CourseAsset.course_id == course_id,
            CourseAsset.asset_id == asset_id,
            CourseAsset.detached_at.is_(None),
        )
    )
    if existing is not None:
        if display_name and not existing.display_name:
            existing.display_name = display_name
        if folder_id is not None and existing.folder_id is None:
            existing.folder_id = folder_id
        return existing
    link = CourseAsset(
        course_id=course_id,
        asset_id=asset_id,
        display_name=display_name,
        folder_id=folder_id,
        created_at=utc_now(),
    )
    db.add(link)
    return link


def materials_for_course(
    db: Session, course_id: str, *, include_deleted: bool = False,
) -> list[Material]:
    course = db.get(Course, course_id)
    if course is None:
        return []
    course_asset_ids = select(CourseAsset.asset_id).where(
        CourseAsset.course_id == course_id,
        CourseAsset.detached_at.is_(None),
    )
    query = (
        select(Material)
        .outerjoin(Notebook, Notebook.id == Material.notebook_id)
        .outerjoin(NotebookCourse, NotebookCourse.notebook_id == Notebook.id)
        .where(or_(
            NotebookCourse.course_id == course_id,
            (Material.notebook_id.is_(None) & (Material.course_id == course_id)),
            Material.asset_id.in_(course_asset_ids),
            Material.id.in_(course_asset_ids),
        ))
    )
    if not include_deleted:
        query = query.where(
            Material.deleted_at.is_(None),
            or_(Notebook.id.is_(None), Notebook.deleted_at.is_(None)),
        )
    rows = db.scalars(query.order_by(
        Material.chapter_order, Material.created_at, Material.id,
    )).all()
    from app.core.ownership import material_owner_id

    excluded = set(db.scalars(select(CourseAsset.asset_id).where(
        CourseAsset.course_id == course_id, CourseAsset.detached_at.is_not(None),
        CourseAsset.asset_id.not_in(course_asset_ids),
    )))
    seen: set[str] = set()
    result: list[Material] = []
    for row in rows:
        if row.id in seen or (row.asset_id or row.id) in excluded:
            continue
        if material_owner_id(db, row) == course.owner_id:
            seen.add(row.id)
            result.append(row)
    return result


def direct_materials_for_course(
    db: Session, course_id: str, *, include_deleted: bool = False,
) -> list[Material]:
    """Materials directly collected by a course, excluding notebook sources."""
    course = db.get(Course, course_id)
    if course is None:
        return []
    query = select(Material).where(
        Material.course_id == course_id, Material.notebook_id.is_(None),
    )
    if not include_deleted:
        query = query.where(Material.deleted_at.is_(None))
    rows = list(db.scalars(query.order_by(Material.created_at, Material.id)).all())
    from app.core.ownership import material_owner_id
    return [row for row in rows if material_owner_id(db, row) == course.owner_id]


def notebook_ids_for_course(db: Session, course_id: str, *, include_deleted: bool = False) -> list[str]:
    return [
        row.id for row in notebooks_for_course(db, course_id, include_deleted=include_deleted)
    ]


def notebooks_for_course(
    db: Session, course_id: str, *, include_deleted: bool = False,
) -> list[Notebook]:
    course = db.get(Course, course_id)
    if course is None:
        return []
    query = select(Notebook).join(NotebookCourse, NotebookCourse.notebook_id == Notebook.id).where(NotebookCourse.course_id == course_id)
    if not include_deleted:
        query = query.where(Notebook.deleted_at.is_(None))
    rows = db.scalars(query.order_by(
        NotebookCourse.display_order, Notebook.created_at, Notebook.id,
    )).all()
    from app.core.ownership import notebook_owner_id

    return [row for row in rows if notebook_owner_id(db, row) == course.owner_id]


def assets_for_notebook(db: Session, notebook_id: str) -> list[Asset]:
    return list(db.scalars(
        select(Asset)
        .join(NotebookAsset, NotebookAsset.asset_id == Asset.id)
        .where(
            NotebookAsset.notebook_id == notebook_id,
            NotebookAsset.detached_at.is_(None),
        )
        .order_by(NotebookAsset.created_at, Asset.id)
    ).all())


def notebook_in_course(db: Session, notebook_id: str, course_id: str) -> bool:
    return db.scalar(select(NotebookCourse.notebook_id).join(Notebook, NotebookCourse.notebook_id == Notebook.id).where(NotebookCourse.notebook_id == notebook_id, NotebookCourse.course_id == course_id, Notebook.deleted_at.is_(None)).limit(1)) is not None


def assert_notebook_scope(db: Session, notebook_id: str, course_id: str) -> Notebook:
    notebook = db.get(Notebook, notebook_id)
    if notebook is None or notebook.deleted_at is not None or not notebook_in_course(db, notebook_id, course_id):
        raise LookupError("该课程中的笔记本不存在")
    return notebook


def owned_notebook_ids(db: Session, course_id: str) -> set[str]:
    return set(notebook_ids_for_course(db, course_id))
