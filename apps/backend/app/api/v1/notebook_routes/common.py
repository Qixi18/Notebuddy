"""Notebook 路由共享的常量、小工具与导入。

拆分自 api/v1/notebook.py，供 notebook_routes/* 复用；不注册路由。
"""
from __future__ import annotations

from sqlalchemy import func, select
from sqlalchemy.orm import object_session

from app.db.models import Course, Material, Notebook, NotebookAsset, NotebookCourse


def _cover_url(book: Notebook) -> str | None:
    return f"/api/v1/notebooks/{book.id}/cover" if book.cover_filename else None


def _summary(book: Notebook) -> dict:
    db = object_session(book)
    course_ids: list[str] = []
    source_count = 0
    if db is not None:
        query = (
            select(NotebookCourse.course_id)
            .join(Course, Course.id == NotebookCourse.course_id)
            .where(NotebookCourse.notebook_id == book.id)
            .order_by(NotebookCourse.created_at, NotebookCourse.course_id)
        )
        if book.deleted_at is None:
            query = query.where(Course.deleted_at.is_(None))
        course_ids = list(db.scalars(query).all())
        asset_count = db.scalar(
            select(func.count(func.distinct(NotebookAsset.asset_id))).where(
                NotebookAsset.notebook_id == book.id,
                NotebookAsset.role == "source_material",
                NotebookAsset.detached_at.is_(None),
            )
        ) or 0
        if asset_count:
            source_count = int(asset_count)
        else:
            source_count = int(
                db.scalar(
                    select(func.count(Material.id)).where(
                        Material.notebook_id == book.id,
                        Material.deleted_at.is_(None),
                    )
                ) or 0
            )
    elif book.course_id:
        course_ids = [book.course_id]
    return {"id": book.id, "course_id": book.course_id, "course_ids": course_ids,
            "source_count": source_count, "title": book.title,
            "tree_slot": book.tree_slot, "display_order": book.display_order,
            "order_revision": book.order_revision, "is_default": book.is_default,
            "created_at": book.created_at, "updated_at": book.updated_at,
            "deleted_at": book.deleted_at,
            "cover_url": _cover_url(book)}
