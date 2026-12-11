"""Material parse worker: one Document Processing pipeline, no legacy body writes.

The worker no longer performs course-scoped knowledge extraction, web-search
annotations or legacy retrieval indexing.  It creates a versioned ParseRun,
stores Document IR evidence and quality, and leaves generation to the Notebook
generation worker (which reads the current ParseRun).
"""

from __future__ import annotations

from datetime import UTC, datetime

from sqlalchemy import select

from app.db.database import SessionLocal
from app.db.models import Asset, Course, Material, Notebook, NotebookAsset, ProcessingJob
from app.document_processing.llm_reader import ReadingPending
from app.document_processing.service import (
    DocumentProcessingError,
    create_parse_run,
    execute_parse_run,
    fail_parse_run,
    load_ir,
)
from app.notes.assets import AssetUnavailable, storage_path
from app.services.worker_leases import (
    active_task_principal,
    maintain_task_lease,
    refresh_task_attempt,
)


def _check_material_scope(db, job, material, asset=None):
    if active_task_principal(db, job, lock=True) is None:
        raise DocumentProcessingError("任务租约或账户状态已变化", code="principal_changed")
    if material is None:
        raise DocumentProcessingError("资料不存在", code="material_unavailable")
    db.refresh(material, with_for_update=True)
    notebook = db.get(Notebook, material.notebook_id, populate_existing=True, with_for_update=True) if material.notebook_id else None
    course = db.get(Course, material.course_id, populate_existing=True, with_for_update=True) if material.course_id else None
    if (
        material.deleted_at is not None
        or (notebook is not None and (notebook.deleted_at is not None or notebook.owner_id != job.owner_id))
        or (course is not None and (course.deleted_at is not None or course.owner_id != job.owner_id))
        or (notebook is None and course is None)
    ):
        raise DocumentProcessingError("资料归属已变化", code="resource_owner_changed")
    if asset is not None:
        # A detached or reassigned Asset cannot publish a new current ParseRun.
        if material.asset_id and material.asset_id != asset.id:
            raise DocumentProcessingError("资料资源已变化", code="resource_owner_changed")
        if notebook is not None and db.scalar(select(NotebookAsset.id).where(
            NotebookAsset.asset_id == asset.id, NotebookAsset.notebook_id == notebook.id,
            NotebookAsset.is_owner.is_(True), NotebookAsset.detached_at.is_(None),
        ).with_for_update()) is None:
            raise DocumentProcessingError("资料资源归属已变化", code="resource_owner_changed")


@maintain_task_lease(ProcessingJob)
def process_material(job_id: str) -> None:
    with SessionLocal() as db:
        job = db.get(ProcessingJob, job_id)
        if job is None or not refresh_task_attempt(db, job):
            return
        material = job.material
        run_id = None
        asset = None
        try:
            _check_material_scope(db, job, material)
            asset = _resolve_asset(db, material)
            if asset is None:
                raise DocumentProcessingError("资料缺少统一资源记录（Asset），请重新上传该文件", code="asset_missing")
            _check_material_scope(db, job, material, asset)
            if asset.state != "ready":
                raise DocumentProcessingError(f"原始文件当前不可读（{asset.state}）", code="asset_unavailable")
            try:
                source_path = storage_path(asset)
            except AssetUnavailable as exc:
                raise DocumentProcessingError(str(exc), code="asset_missing") from exc

            reparse = job.kind in {"reparse_material", "ocr_material"}
            run = create_parse_run(db, asset=asset, reparse=reparse)
            job.phase = "parse"
            job.web_search_status = "unavailable"
            job.progress = 10
            job.heartbeat_at = datetime.now(UTC)
            material.status = "processing"
            db.commit()

            def before_publish():
                _check_material_scope(db, job, material, asset)

            if run.status == "completed":
                quality = load_ir(db, run).quality
            else:
                run_id = run.id

                def reading_progress(done, total):
                    before_publish()
                    job.phase = "ai_read"
                    job.completed_pages = done
                    job.total_pages = total
                    job.progress = 10 + int(85 * done / max(1, total))
                    job.heartbeat_at = datetime.now(UTC)

                outcome = execute_parse_run(
                    db, run.id, source_path=source_path, progress=reading_progress, before_publish=before_publish,
                )
                quality = outcome.ir.quality

            before_publish()
            material.parser_version = run.parser_version
            material.page_count = run.page_count
            material.document_warning = _quality_warning(quality)
            material.status = "completed"

            job.status = "completed"
            job.phase = "completed"
            job.progress = 100
            job.error_code = None if quality.generation_allowed else "parse_quality_insufficient"
            job.error_message = None if quality.generation_allowed else quality.generation_block_reason
            job.finished_at = datetime.now(UTC)
            job.heartbeat_at = job.finished_at
            job.lease_token = None
            db.commit()
        except ReadingPending:
            db.rollback()
            if active_task_principal(db, job, lock=True) is not None:
                job.status = "pending"
                job.lease_token = None
                job.phase = "ai_read"
                job.updated_at = datetime.now(UTC)
                db.commit()
        except Exception as exc:
            db.rollback()
            try:
                _check_material_scope(db, job, material, asset)
            except DocumentProcessingError as scope_error:
                if refresh_task_attempt(db, job, lock=True):
                    job.status = "cancelled"
                    job.lease_token = None
                    job.error_code = scope_error.code
                    job.error_message = str(scope_error)
                    job.finished_at = datetime.now(UTC)
                    db.commit()
                return
            code = exc.code if isinstance(exc, DocumentProcessingError) else "processing_failed"
            message = str(exc) or type(exc).__name__
            if run_id:
                fail_parse_run(db, run_id, code=code, message=message)
            job.status = "failed"
            job.phase = "failed"
            job.lease_token = None
            job.error_code = code
            job.error_message = message[:2000]
            job.progress = 0
            job.finished_at = datetime.now(UTC)
            job.heartbeat_at = job.finished_at
            material.status = "failed"
            material.document_warning = message[:2000]
            db.commit()


def _resolve_asset(db, material: Material) -> Asset | None:
    if material.asset_id:
        asset = db.get(Asset, material.asset_id)
        if asset is not None:
            return asset
    asset = db.get(Asset, material.id)
    if asset is not None:
        return asset
    if material.stored_filename:
        return db.scalar(select(Asset).where(
            Asset.storage_key == f"originals/{material.stored_filename}",
        ))
    return None


def _quality_warning(quality) -> str | None:
    if quality.generation_allowed and quality.status == "complete":
        return None
    parts = [issue.message for issue in quality.issues if issue.severity in {"blocking", "warning"}]
    reason = quality.generation_block_reason
    if reason:
        parts.insert(0, reason)
    return "；".join(dict.fromkeys(part for part in parts if part))[:2000] or None
