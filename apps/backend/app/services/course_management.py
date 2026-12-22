"""Course lifecycle transactions and aggregated course overview queries."""
from __future__ import annotations

import json

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.ownership import require_owner_id
from app.db.models import (
    Asset,
    Course,
    Notebook,
    NotebookAsset,
    NotebookGenerationJob,
    NotebookSection,
    utc_now,
)
from app.document_processing.ir import QualityReport
from app.document_processing.service import current_run, latest_run
from app.forest.service import ensure_profile, prepare_course_restore
from app.services.course_scope import materials_for_course, notebooks_for_course
from app.services.deletion import (
    impact_preview,
    permanently_delete_course,
    restore_course_notebook_placements,
    soft_delete_course,
)
from app.services.errors import ApplicationError
from app.services.principal_registry import principal_execution_snapshot
from app.services.resource_scopes import require_course


def visit_course(db: Session, course_id: str) -> dict:
    course = require_course(db, course_id)
    course.last_opened_at = utc_now()
    db.commit()
    return {"last_opened_at": course.last_opened_at}


def create_course(
    db: Session, *, name: str, description: str | None, owner_id: str | None = None,
    icon_key: str = "book", color_key: str = "sage",
) -> Course:
    verified_owner, _ = principal_execution_snapshot(db)
    if verified_owner is not None:
        owner_id = verified_owner
    if not name.strip():
        raise ApplicationError(422, "课程名称不能为空")
    course = Course(name=name, description=description, owner_id=owner_id,
                    icon_key=icon_key, color_key=color_key)
    db.add(course)
    db.flush()
    ensure_profile(db, course, owner_id=course.owner_id, auto_home=True)
    db.commit()
    db.refresh(course)
    return course


def rename_course(
    db: Session, course_id: str, name: str, *, icon_key: str | None = None,
    color_key: str | None = None,
) -> Course:
    course = require_course(db, course_id)
    if not name:
        raise ApplicationError(400, "课程名称不能为空")
    course.name = name
    if icon_key is not None:
        course.icon_key = icon_key
    if color_key is not None:
        course.color_key = color_key
    db.commit()
    db.refresh(course)
    return course


def course_overview(db: Session, course_id: str) -> dict:
    course = require_course(db, course_id)
    notebooks = notebooks_for_course(db, course_id)
    section_counts = dict(db.execute(
        select(NotebookSection.notebook_id, func.count())
        .where(NotebookSection.notebook_id.in_([book.id for book in notebooks]))
        .group_by(NotebookSection.notebook_id)
    ).all()) if notebooks else {}
    materials = materials_for_course(db, course_id)
    material_rows, needs_attention = [], 0
    materials_ready, materials_processing, materials_failed = 0, 0, 0
    for material in materials:
        asset = db.get(Asset, material.asset_id) if material.asset_id else db.get(Asset, material.id)
        run = current_run(db, asset.id) if asset is not None else None
        latest = run or (latest_run(db, asset.id) if asset is not None else None)
        quality = QualityReport.from_dict(json.loads(run.quality_json or "{}")) if run else None
        is_failed = material.status == "failed" or (quality is not None and not quality.generation_allowed)
        if is_failed:
            needs_attention += 1
            materials_failed += 1
        elif material.status in {"pending", "processing"}:
            materials_processing += 1
        else:
            materials_ready += 1
        ref_asset_id = asset.id if asset else material.id
        linked_rows = db.execute(
            select(Notebook.id, Notebook.title)
            .join(NotebookAsset, NotebookAsset.notebook_id == Notebook.id)
            .where(
                NotebookAsset.asset_id == ref_asset_id,
                NotebookAsset.detached_at.is_(None),
                Notebook.deleted_at.is_(None),
            )
            .order_by(Notebook.updated_at.desc())
        ).all()
        material_rows.append({
            "id": material.id, "title": material.lecture_title,
            "filename": material.original_filename, "status": material.status,
            "size_bytes": material.size_bytes, "created_at": material.created_at,
            "download_url": f"/api/v1/materials/{material.id}/download",
            "linked_notebooks": [{"id": row.id, "title": row.title} for row in linked_rows],
            "page_count": material.page_count, "asset_id": asset.id if asset else None,
            "parse_run_id": run.id if run else (latest.id if latest else None),
            "quality_status": run.quality_status if run else None,
            "generation_allowed": quality.generation_allowed if quality else False,
            "quality_reason": (
                material.document_warning or (latest.error_message if latest and latest.status == "failed" else None)
                if material.status == "failed" else quality.generation_block_reason if quality else None
            ),
            "deleted_at": material.deleted_at,
        })
    jobs = db.scalars(select(NotebookGenerationJob).where(
        NotebookGenerationJob.notebook_id.in_([book.id for book in notebooks]),
    ).order_by(NotebookGenerationJob.created_at.desc()).limit(10)).all() if notebooks else []
    job_rows = [{
        "id": job.id, "notebook_id": job.notebook_id, "status": job.status,
        "error_code": job.error_code, "error_message": job.error_message,
        "generator": job.generator, "created_at": job.created_at,
        "finished_at": job.finished_at,
    } for job in jobs]
    last_opened_notebook = None
    if notebooks:
        recent = max(notebooks, key=lambda b: b.updated_at)
        last_opened_notebook = {
            "id": recent.id,
            "title": recent.title,
            "updated_at": recent.updated_at,
        }
    return {
        "course_id": course.id, "name": course.name,
        "counts": {
            "notebooks": len(notebooks), "sections": sum(section_counts.values()),
            "materials": sum(item.deleted_at is None for item in materials),
            "materials_ready": materials_ready,
            "materials_processing": materials_processing,
            "materials_failed": materials_failed,
            "materials_needing_attention": needs_attention,
            "generation_running": sum(row["status"] in {"pending", "processing"} for row in job_rows),
            "generation_failed": sum(row["status"] == "failed" for row in job_rows),
        },
        "last_opened_notebook": last_opened_notebook,
        "notebooks": [{"id": book.id, "title": book.title,
                       "revision": book.document_revision,
                       "sections": int(section_counts.get(book.id, 0)),
                       "updated_at": book.updated_at} for book in notebooks],
        "materials": material_rows, "generation_jobs": job_rows,
    }


def preview_course_deletion(db: Session, course_id: str) -> dict:
    require_course(db, course_id)
    return impact_preview(db, course_id=course_id)


def delete_course(db: Session, course_id: str) -> dict:
    course = require_course(db, course_id)
    return soft_delete_course(db, course)


def restore_course(db: Session, course_id: str) -> Course:
    owner_id = require_owner_id()
    course = db.scalar(select(Course).where(Course.id == course_id, Course.owner_id == owner_id))
    if course is None or course.deleted_at is None:
        raise ApplicationError(404, "待恢复课程不存在")
    prepare_course_restore(db, course, owner_id=course.owner_id)
    course.deleted_at = None
    restore_course_notebook_placements(db, course)
    db.commit()
    db.refresh(course)
    return course


def permanently_delete_course_by_id(db: Session, course_id: str) -> None:
    course = db.get(Course, course_id)
    if course is None or course.deleted_at is None:
        raise ApplicationError(404, "回收站中没有这门课程")
    permanently_delete_course(db, course)
