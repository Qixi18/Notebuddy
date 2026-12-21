"""Deletion and recovery with a scoped impact preview."""

from __future__ import annotations

from datetime import UTC, datetime

from sqlalchemy import and_, func, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.db.models import (
    Asset,
    AssetProcessingJob,
    Course,
    CourseAsset,
    DocumentBlock,
    DocumentPage,
    DocumentParseRun,
    ForestJob,
    Material,
    Note,
    Notebook,
    NotebookAsset,
    NotebookAttachment,
    NotebookBlockSource,
    NotebookCourse,
    NotebookGenerationJob,
    NotebookRevisionAsset,
    NotebookSection,
    ProcessingJob,
)
from app.notes.assets import AssetUnavailable, storage_path
from app.notes.attachments import AttachmentRejected, attachment_path
from app.notes.notebook import bump_order_revision
from app.services.course_scope import (
    direct_materials_for_course,
    material_course_id,
    notebook_ids_for_course,
)
from app.services.errors import ApplicationError


class DeletionConflict(ApplicationError):
    def __init__(self, detail: str):
        super().__init__(409, detail)


def restore_material(db: Session, material_id: str) -> Material:
    material = db.get(Material, material_id)
    if material is None or material.deleted_at is None:
        raise ApplicationError(404, "待恢复资料不存在")
    course_id = material_course_id(db, material)
    if course_id is not None:
        course = db.get(Course, course_id)
        if course is None or course.deleted_at is not None:
            raise ApplicationError(404, "课程不存在")
    material.deleted_at = None
    bump_order_revision(db, course_id, material.notebook_id)
    try:
        db.commit()
    except Exception:
        db.rollback()
        raise
    db.refresh(material)
    return material


def _material_ids(db: Session, course_id: str) -> list[str]:
    return [item.id for item in direct_materials_for_course(db, course_id)]


def impact_preview(db: Session, *, course_id: str | None, material_id: str | None = None) -> dict:
    material_ids = [material_id] if material_id else (_material_ids(db, course_id) if course_id else [])
    materials = list(db.scalars(select(Material).where(Material.id.in_(material_ids))).all()) if material_ids else []
    asset_ids = [item.asset_id or item.id for item in materials]
    run_ids = list(db.scalars(select(DocumentParseRun.id).where(
        DocumentParseRun.asset_id.in_(asset_ids),
        DocumentParseRun.is_current.is_(True),
    )).all()) if asset_ids else []
    pages = db.scalar(select(func.count(DocumentPage.id)).where(
        DocumentPage.parse_run_id.in_(run_ids),
    )) if run_ids else 0
    blocks = db.scalar(select(func.count(DocumentBlock.id)).where(
        DocumentBlock.parse_run_id.in_(run_ids),
    )) if run_ids else 0
    citations = db.scalar(select(func.count(NotebookBlockSource.id)).where(
        NotebookBlockSource.parse_run_id.in_(run_ids),
    )) if run_ids else 0
    active = db.scalar(select(func.count(ProcessingJob.id)).where(
        ProcessingJob.material_id.in_(material_ids),
        ProcessingJob.status.in_(["pending", "processing", "cancel_requested"])
    )) if material_ids else 0
    image_active = db.scalar(select(func.count(AssetProcessingJob.id)).where(
        AssetProcessingJob.asset_id.in_(asset_ids),
        AssetProcessingJob.status.in_(["pending", "processing", "cancel_requested"]),
    )) if asset_ids else 0
    generation_active = db.scalar(select(func.count(NotebookGenerationJob.id)).where(
        NotebookGenerationJob.notebook_id.in_([item.notebook_id for item in materials if item.notebook_id]),
        NotebookGenerationJob.status.in_(["pending", "processing", "cancel_requested"]),
    )) if materials else 0
    # A running relation job may be reading evidence from any target course.
    # Pending jobs only pin their source course; completed/failed jobs never pin it.
    forest_active = db.scalar(select(func.count(ForestJob.id)).where(
        ForestJob.kind.in_(["cross_course_relations", "validate_legacy_relations"]),
        or_(
            and_(ForestJob.course_id == course_id,
                 ForestJob.status.in_(["pending", "processing"])),
            ForestJob.status == "processing",
        ),
    )) or 0
    total_notebooks = 0
    notebooks_becoming_unbound = 0
    exclusive_materials = 0
    if course_id is not None and material_id is None:
        course_notebook_ids = notebook_ids_for_course(db, course_id, include_deleted=False)
        total_notebooks = len(course_notebook_ids)
        for nb_id in course_notebook_ids:
            other_active = db.scalar(
                select(func.count(NotebookCourse.course_id))
                .join(Course, Course.id == NotebookCourse.course_id)
                .where(
                    NotebookCourse.notebook_id == nb_id,
                    NotebookCourse.course_id != course_id,
                    Course.deleted_at.is_(None),
                )
            ) or 0
            if other_active == 0:
                notebooks_becoming_unbound += 1
        for item in materials:
            ref_asset_id = item.asset_id or item.id
            nb_refs = db.scalar(
                select(func.count(NotebookAsset.notebook_id)).where(
                    NotebookAsset.asset_id == ref_asset_id,
                    NotebookAsset.detached_at.is_(None),
                )
            ) or 0
            if nb_refs == 0:
                exclusive_materials += 1
    return {
        "course_id": course_id, "material_id": material_id,
        "materials": len(materials), "pages": pages or 0,
        "source_refs": citations or 0,
        "document_blocks": blocks or 0,
        "knowledge_nodes_touched": 0,
        "user_notes_protected": total_notebooks,
        "original_bytes": sum(item.size_bytes for item in materials),
        "active_jobs": (active or 0) + (image_active or 0) + (generation_active or 0) + forest_active,
        "action": "soft_delete",
        "total_notebooks": total_notebooks,
        "notebooks_becoming_unbound": notebooks_becoming_unbound,
        "exclusive_materials": exclusive_materials,
    }


def remove_material_from_course(
    db: Session,
    course_id: str,
    material: Material,
    *,
    unlink_notebooks: bool = False,
) -> dict:
    """Remove a material from a course without deleting shared assets or other notebooks."""
    asset_id = material.asset_id or material.id
    now = datetime.now(UTC)
    course_links = list(db.scalars(select(CourseAsset).where(
        CourseAsset.course_id == course_id,
        CourseAsset.asset_id == asset_id,
        CourseAsset.detached_at.is_(None),
    )).all())
    for link in course_links:
        link.detached_at = now

    unlinked_notebook_ids: list[str] = []
    if unlink_notebooks:
        nb_ids = notebook_ids_for_course(db, course_id, include_deleted=False)
        if nb_ids:
            nb_links = list(db.scalars(select(NotebookAsset).where(
                NotebookAsset.notebook_id.in_(nb_ids),
                NotebookAsset.asset_id == asset_id,
                NotebookAsset.detached_at.is_(None),
            )).all())
            for link in nb_links:
                link.detached_at = now
                unlinked_notebook_ids.append(link.notebook_id)

    # Clear legacy direct course placement if it pointed to this course.
    if material.course_id == course_id and material.notebook_id is None:
        other_nb_refs = db.scalar(select(func.count(NotebookAsset.id)).where(
            NotebookAsset.asset_id == asset_id,
            NotebookAsset.detached_at.is_(None),
        )) or 0
        other_course_refs = db.scalar(select(func.count(CourseAsset.id)).where(
            CourseAsset.asset_id == asset_id,
            CourseAsset.course_id != course_id,
            CourseAsset.detached_at.is_(None),
        )) or 0
        material.course_id = None
        if other_nb_refs == 0 and other_course_refs == 0:
            material.deleted_at = now

    bump_order_revision(db, course_id, material.notebook_id)
    db.commit()
    return {
        "course_id": course_id,
        "material_id": material.id,
        "asset_id": asset_id,
        "removed_from_course": True,
        "unlinked_notebooks": unlinked_notebook_ids,
    }


def soft_delete_material(db: Session, material: Material) -> dict:
    course_id = material_course_id(db, material)
    preview = impact_preview(db, course_id=course_id, material_id=material.id)
    if preview["active_jobs"]:
        raise DeletionConflict("资料仍有处理任务；完成或取消后再删除")
    material.deleted_at = datetime.now(UTC)
    bump_order_revision(db, course_id, material.notebook_id)
    db.commit()
    return preview


def soft_delete_course(db: Session, course: Course) -> dict:
    preview = impact_preview(db, course_id=course.id)
    if preview["active_jobs"]:
        raise DeletionConflict("课程仍有处理任务；完成或取消后再删除")
    notebook_ids = notebook_ids_for_course(db, course.id, include_deleted=True)
    if notebook_ids:
        for notebook_id in notebook_ids:
            book = db.get(Notebook, notebook_id)
            if book is None:
                continue
            remaining = db.scalar(
                select(NotebookCourse)
                .join(Course, Course.id == NotebookCourse.course_id)
                .where(
                    NotebookCourse.notebook_id == notebook_id,
                    NotebookCourse.course_id != course.id,
                    Course.deleted_at.is_(None),
                )
                .order_by(NotebookCourse.display_order, NotebookCourse.course_id)
                .limit(1)
            )
            if remaining is None:
                book.course_id = None
                book.tree_slot = book.display_order = book.order_revision = 0
                book.is_default = False
            else:
                book.course_id = remaining.course_id
                book.tree_slot = remaining.tree_slot
                book.display_order = remaining.display_order
                book.order_revision = remaining.order_revision
                book.is_default = remaining.is_default
            db.execute(update(NotebookSection).where(
                NotebookSection.notebook_id == notebook_id,
            ).values(course_id=book.course_id))
    course.deleted_at = datetime.now(UTC)
    db.commit()
    return preview


def restore_course_notebook_placements(db: Session, course: Course) -> None:
    """Restore legacy primary placement only for notebooks without another active placement."""
    for notebook in db.scalars(
        select(Notebook).join(NotebookCourse, NotebookCourse.notebook_id == Notebook.id)
        .where(NotebookCourse.course_id == course.id, Notebook.deleted_at.is_(None))
    ).all():
        if notebook.course_id is not None:
            continue
        link = db.get(NotebookCourse, (notebook.id, course.id))
        if link is None:
            continue
        notebook.course_id = course.id
        notebook.tree_slot = link.tree_slot
        notebook.display_order = link.display_order
        notebook.order_revision = link.order_revision
        notebook.is_default = link.is_default
        db.execute(update(NotebookSection).where(
            NotebookSection.notebook_id == notebook.id,
        ).values(course_id=course.id))


def permanently_delete_course(db: Session, course: Course) -> None:
    """Purge a deleted course; its soft-deleted notebooks were already detached."""
    if course.deleted_at is None:
        raise DeletionConflict("只能彻底删除回收站中的课程")
    if impact_preview(db, course_id=course.id)["active_jobs"]:
        raise DeletionConflict("课程仍有运行中的任务")
    try:
        db.delete(course)
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise DeletionConflict("课程仍被其他数据引用，暂时无法彻底删除") from exc


def permanently_delete_notebook(db: Session, notebook: Notebook) -> None:
    """Purge a deleted notebook and files belonging exclusively to it."""
    if notebook.deleted_at is None:
        raise DeletionConflict("只能彻底删除回收站中的笔记")
    active = db.scalar(select(func.count(NotebookGenerationJob.id)).where(
        NotebookGenerationJob.notebook_id == notebook.id,
        NotebookGenerationJob.status.in_(("pending", "processing", "cancel_requested")),
    )) or 0
    asset_ids = set(db.scalars(select(NotebookAsset.asset_id).where(
        NotebookAsset.notebook_id == notebook.id,
    )).all())
    asset_ids.update(db.scalars(select(Material.asset_id).where(
        Material.notebook_id == notebook.id, Material.asset_id.is_not(None),
    )).all())
    asset_ids.update(db.scalars(select(NotebookAttachment.asset_id).where(
        NotebookAttachment.notebook_id == notebook.id,
        NotebookAttachment.asset_id.is_not(None),
    )).all())
    material_ids = list(db.scalars(select(Material.id).where(Material.notebook_id == notebook.id)).all())
    processing_active = db.scalar(select(func.count(ProcessingJob.id)).where(
        ProcessingJob.material_id.in_(material_ids),
        ProcessingJob.status.in_(("pending", "processing", "cancel_requested")),
    )) if material_ids else 0
    if active or processing_active or (asset_ids and db.scalar(select(func.count(AssetProcessingJob.id)).where(
        AssetProcessingJob.asset_id.in_(asset_ids),
        AssetProcessingJob.status.in_(("pending", "processing", "cancel_requested")),
    ))):
        raise DeletionConflict("笔记仍有运行中的任务")
    # The legacy Note table has a nullable notebook FK without ON DELETE.
    db.execute(update(Note).where(Note.notebook_id == notebook.id).values(notebook_id=None))
    try:
        files = []
        for attachment in db.scalars(select(NotebookAttachment).where(
            NotebookAttachment.notebook_id == notebook.id,
        )).all():
            if attachment.asset_id is None:
                try:
                    files.append(attachment_path(attachment))
                except AttachmentRejected:
                    pass
        # Revision pins use RESTRICT against owner links, so remove them first.
        for pin in db.scalars(select(NotebookRevisionAsset).where(
            NotebookRevisionAsset.notebook_id == notebook.id,
        )).all():
            db.delete(pin)
        db.flush()
        for material in db.scalars(select(Material).where(Material.notebook_id == notebook.id)).all():
            db.delete(material)
        db.flush()
        db.delete(notebook)
        db.flush()
        for asset_id in asset_ids:
            if db.scalar(select(NotebookAsset.id).where(NotebookAsset.asset_id == asset_id).limit(1)):
                continue
            if db.scalar(select(Material.id).where(Material.asset_id == asset_id).limit(1)):
                continue
            if db.scalar(select(NotebookAttachment.id).where(
                NotebookAttachment.asset_id == asset_id,
            ).limit(1)):
                continue
            asset = db.get(Asset, asset_id)
            if asset is None:
                continue
            try:
                files.append(storage_path(asset))
            except AssetUnavailable:
                pass
            db.delete(asset)
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise DeletionConflict("笔记仍被其他数据引用，暂时无法彻底删除") from exc
    for path in files:
        path.unlink(missing_ok=True)
