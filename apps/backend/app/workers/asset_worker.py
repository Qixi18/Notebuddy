"""Background processing for image Assets through the unified Document pipeline."""

from __future__ import annotations

from datetime import UTC, datetime
import uuid

from sqlalchemy import select, update

from app.db.database import SessionLocal
from app.db.models import Asset, AssetProcessingJob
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
from app.services.principal_registry import principal_snapshot_is_current
from app.services.task_scheduler import reserve_task_slot
from app.services.worker_leases import maintain_task_lease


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
        result = db.execute(update(AssetProcessingJob).where(
            AssetProcessingJob.id == job_id,
            AssetProcessingJob.status == "pending",
        ).values(status="processing", finished_at=None,
                 attempt_count=AssetProcessingJob.attempt_count + 1,
                 lease_token=str(uuid.uuid4()),
                 error_code=None, error_message=None,
                 updated_at=datetime.now(UTC)))
        db.commit()
        return job_id if result.rowcount == 1 else None


@maintain_task_lease(AssetProcessingJob)
def process_asset_job(job_id: str) -> None:
    with SessionLocal() as db:
        job = db.get(AssetProcessingJob, job_id)
        if job is None or job.status != "processing":
            return
        asset = db.get(Asset, job.asset_id)
        attempt = job.attempt_count
        run_id: str | None = None
        try:
            if asset is None or asset.state != "ready":
                raise DocumentProcessingError(
                    "原始图片资源当前不可用", code="asset_unavailable",
                )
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
                    db.refresh(job)
                    if job.status != 'processing' or job.attempt_count != attempt:
                        raise DocumentProcessingError('图片任务已停止', code='job_interrupted')
                    if not principal_snapshot_is_current(db, job.owner_id, job.principal_version):
                        raise DocumentProcessingError('账户状态已变化，图片任务已停止', code='principal_changed')
                    job.phase = 'ai_read'
                    job.completed_pages = done
                    job.total_pages = total
                    db.commit()
                outcome = execute_parse_run(db, run.id, source_path=source_path, progress=reading_progress)
                quality = outcome.ir.quality
            db.refresh(job)
            if job.status != "processing" or job.attempt_count != attempt:
                raise DocumentProcessingError("图片任务已停止", code="job_interrupted")
            if not principal_snapshot_is_current(db, job.owner_id, job.principal_version):
                raise DocumentProcessingError("账户状态已变化，图片任务已停止", code="principal_changed")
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
                job.error_message = quality.generation_block_reason or "图片没有可用内容"
            db.commit()
        except ReadingPending:
            db.refresh(job)
            if job.status == 'processing' and job.attempt_count == attempt:
                job.status = 'pending'
                db.commit()
        except Exception as exc:
            db.rollback()
            job = db.get(AssetProcessingJob, job_id)
            if job is None:
                return
            db.refresh(job)
            if job.status != 'processing' or job.attempt_count != attempt:
                return
            if not principal_snapshot_is_current(db, job.owner_id, job.principal_version):
                job.status = "cancelled"
                job.error_code = "principal_changed"
                job.error_message = "账户状态已变化，图片任务已停止"
                job.finished_at = datetime.now(UTC)
                db.commit()
                return
            code = exc.code if isinstance(exc, DocumentProcessingError) else "image_parse_failed"
            message = str(exc) or type(exc).__name__
            if run_id:
                try:
                    fail_parse_run(db, run_id, code=code, message=message)
                except Exception:  # pragma: no cover
                    db.rollback()
            job.status = "failed"
            job.error_code = code
            job.error_message = message[:2000]
            db.commit()
        finally:
            job = db.get(AssetProcessingJob, job_id)
            if job is not None and job.status in {
                "completed", "completed_with_warnings", "failed", "cancelled",
            }:
                job.finished_at = datetime.now(UTC)
                job.updated_at = job.finished_at
                db.commit()
            elif job is not None and job.status == "pending":
                job.finished_at = None
                job.updated_at = datetime.now(UTC)
                db.commit()
