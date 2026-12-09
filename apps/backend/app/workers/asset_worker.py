"""Background processing for image Assets through the unified Document pipeline."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

from sqlalchemy import select, update

from app.db.database import SessionLocal
from app.db.models import Asset, AssetProcessingJob, Notebook, NotebookAsset
from app.document_processing.llm_reader import ReadingPending
from app.document_processing.service import (
    DocumentProcessingError,
    create_parse_run,
    execute_parse_run,
    fail_parse_run,
    load_ir,
)
from app.notes.assets import AssetUnavailable, storage_path
from app.services.principal_registry import eligible_task_owner
from app.services.task_scheduler import reserve_task_slot
from app.services.worker_leases import (
    ClaimedTaskId,
    active_task_principal,
    maintain_task_lease,
    refresh_task_attempt,
)


def claim_next_asset_job() -> str | None:
    with SessionLocal() as db:
        blocked_owners: set[str] = set()
        while True:
            query = select(AssetProcessingJob.id, AssetProcessingJob.owner_id).where(
                AssetProcessingJob.status == "pending",
                eligible_task_owner(AssetProcessingJob),
            )
            if blocked_owners:
                query = query.where(AssetProcessingJob.owner_id.not_in(blocked_owners))
            candidate = db.execute(query.order_by(AssetProcessingJob.created_at, AssetProcessingJob.id)
              .with_for_update(skip_locked=True).limit(1)).first()
            if candidate is None:
                return None
            job_id, owner_id = candidate
            admission = reserve_task_slot(db, owner_id)
            if admission is None:
                db.rollback()
                return None
            if admission:
                break
            db.rollback()
            blocked_owners.add(owner_id)
        lease_token = str(uuid.uuid4())
        result = db.execute(update(AssetProcessingJob).where(
            AssetProcessingJob.id == job_id,
            AssetProcessingJob.status == "pending",
        ).values(status="processing", finished_at=None,
                 attempt_count=AssetProcessingJob.attempt_count + 1,
                 lease_token=lease_token,
                 error_code=None, error_message=None,
                 updated_at=datetime.now(UTC)))
        db.commit()
        return ClaimedTaskId(job_id, lease_token) if result.rowcount == 1 else None


def _check_asset_scope(db, job):
    if active_task_principal(db, job, lock=True) is None:
        raise DocumentProcessingError("任务租约或账户状态已变化", code="principal_changed")
    owned = db.scalar(select(NotebookAsset.id).join(Notebook, Notebook.id == NotebookAsset.notebook_id).where(
        NotebookAsset.id == job.owner_link_id, NotebookAsset.notebook_id == job.notebook_id,
        NotebookAsset.asset_id == job.asset_id, NotebookAsset.is_owner.is_(True),
        NotebookAsset.detached_at.is_(None), Notebook.owner_id == job.owner_id, Notebook.deleted_at.is_(None),
    ).with_for_update(of=(Notebook, NotebookAsset)))
    if owned is None:
        raise DocumentProcessingError("图片资源归属已变化", code="resource_owner_changed")


@maintain_task_lease(AssetProcessingJob)
def process_asset_job(job_id: str) -> None:
    with SessionLocal() as db:
        job = db.get(AssetProcessingJob, job_id)
        if job is None or not refresh_task_attempt(db, job):
            return
        run_id = None
        try:
            def before_publish():
                _check_asset_scope(db, job)

            before_publish()
            asset = db.get(Asset, job.asset_id, populate_existing=True)
            if asset is None or asset.state != "ready":
                raise DocumentProcessingError("原始图片资源当前不可用", code="asset_unavailable")
            try:
                source_path = storage_path(asset)
            except AssetUnavailable as exc:
                raise DocumentProcessingError(str(exc), code="asset_missing") from exc

            run = create_parse_run(db, asset=asset, reparse=job.kind == "image_reparse")
            db.commit()
            if run.status == "completed":
                quality = load_ir(db, run).quality
            else:
                run_id = run.id

                def reading_progress(done, total):
                    before_publish()
                    job.phase = "ai_read"
                    job.completed_pages = done
                    job.total_pages = total

                outcome = execute_parse_run(
                    db, run.id, source_path=source_path, progress=reading_progress, before_publish=before_publish,
                )
                quality = outcome.ir.quality

            before_publish()
            job.error_code = None
            job.error_message = None
            if quality.status in {"complete", "partial"} and quality.generation_allowed:
                job.status = "completed"
            elif quality.status in {"needs_ocr", "needs_vision", "partial"}:
                job.status = "completed_with_warnings"
                job.error_code = (
                    "ocr_unavailable" if quality.status == "needs_ocr"
                    else "vision_unavailable" if quality.status == "needs_vision"
                    else "parse_quality_partial"
                )
                job.error_message = quality.generation_block_reason or "图片解析不完整，可人工核对"
            else:
                job.status = "failed"
                job.error_code = "parse_quality_insufficient"
                job.error_message = "图片没有可用内容"
            job.lease_token = None
            job.finished_at = job.updated_at = datetime.now(UTC)
            db.commit()
        except ReadingPending:
            db.rollback()
            if active_task_principal(db, job, lock=True) is not None:
                job.status = "pending"
                job.lease_token = None
                job.finished_at = None
                job.updated_at = datetime.now(UTC)
                db.commit()
        except Exception as exc:
            db.rollback()
            try:
                _check_asset_scope(db, job)
            except DocumentProcessingError as scope_error:
                if refresh_task_attempt(db, job, lock=True):
                    job.status = "cancelled"
                    job.lease_token = None
                    job.error_code = scope_error.code
                    job.error_message = str(scope_error)
                    job.finished_at = job.updated_at = datetime.now(UTC)
                    db.commit()
                return
            code = exc.code if isinstance(exc, DocumentProcessingError) else "image_parse_failed"
            message = str(exc) or type(exc).__name__
            if run_id:
                fail_parse_run(db, run_id, code=code, message=message)
            job.status = "failed"
            job.lease_token = None
            job.error_code = code
            job.error_message = message[:2000]
            job.finished_at = job.updated_at = datetime.now(UTC)
            db.commit()
