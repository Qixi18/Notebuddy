"""Durable Notebook upload grouping and per-Asset generation orchestration."""

from __future__ import annotations

import hashlib
import json
from datetime import UTC, datetime, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.model_utils import new_id
from app.db.models import (
    Asset,
    AssetProcessingJob,
    ForestJob,
    Material,
    Notebook,
    NotebookAsset,
    NotebookGenerationInput,
    NotebookGenerationJob,
    NotebookUploadBatch,
    ProcessingJob,
)
from app.document_processing.checkpoints import get_step, put_step
from app.document_processing.config import SOURCE_ROUTE
from app.services.errors import ApplicationError
from app.services.job_progress import asset_job_progress, generation_job_progress_detail
from app.services.resource_scopes import require_notebook

BATCH_IDLE_CLOSE = timedelta(minutes=2)
_BATCH_OPTIONS_STAGE = "upload_batch_options"
_BATCH_OPTIONS_KEY = "options"
_BATCH_OPTIONS_FP = "v1"


def _batch_options(db: Session, batch_id: str) -> dict:
    stored = get_step(db, batch_id, _BATCH_OPTIONS_STAGE, _BATCH_OPTIONS_KEY, _BATCH_OPTIONS_FP)
    if isinstance(stored, dict):
        return {
            "auto_generate": stored.get("auto_generate", True) is not False,
            "style": stored.get("style"),
            "custom_instruction": stored.get("custom_instruction"),
        }
    return {"auto_generate": True, "style": None, "custom_instruction": None}


def _save_batch_options(
    db: Session,
    batch_id: str,
    *,
    auto_generate: bool = True,
    style: str | None = None,
    custom_instruction: str | None = None,
) -> None:
    cleaned_instruction = (
        " ".join(custom_instruction.split())[:500]
        if isinstance(custom_instruction, str) and custom_instruction.strip()
        else None
    )
    cleaned_style = style if style in {"detailed", "concise", "exam"} else None
    if auto_generate and cleaned_style is None and cleaned_instruction is None:
        return
    put_step(
        db,
        batch_id,
        _BATCH_OPTIONS_STAGE,
        _BATCH_OPTIONS_KEY,
        _BATCH_OPTIONS_FP,
        {
            "auto_generate": bool(auto_generate),
            "style": cleaned_style,
            "custom_instruction": cleaned_instruction,
        },
    )


def cancel_generation_inputs(db: Session, job_id: str) -> None:
    """Keep upload status and the cancelled generation task in agreement."""

    db.query(NotebookGenerationInput).filter(
        NotebookGenerationInput.generation_job_id == job_id,
        NotebookGenerationInput.status == "generating",
    ).update({
        NotebookGenerationInput.status: "generation_failed",
        NotebookGenerationInput.error_code: "cancelled",
        NotebookGenerationInput.error_message: "生成已取消；已有正文保持不变，可重新尝试",
        NotebookGenerationInput.updated_at: datetime.now(UTC),
    }, synchronize_session=False)


def ensure_upload_batch(
    db: Session, notebook_id: str, batch_id: str | None, *, close_if_new: bool = False,
) -> NotebookUploadBatch:
    now = datetime.now(UTC)
    identity = (batch_id or new_id()).strip()
    if not identity or len(identity) > 36:
        raise ApplicationError(422, "上传批次编号不合法")
    batch = db.get(NotebookUploadBatch, identity)
    if batch is not None:
        if batch.notebook_id != notebook_id:
            raise ApplicationError(409, "上传批次不属于当前笔记")
        if batch.closed_at is not None:
            raise ApplicationError(409, "上传批次已关闭")
        batch.updated_at = now
        return batch
    batch = NotebookUploadBatch(
        id=identity, notebook_id=notebook_id, created_at=now, updated_at=now,
        closed_at=now if close_if_new else None,
        processing_route=SOURCE_ROUTE,
    )
    db.add(batch)
    db.flush()
    return batch


def register_generation_input(
    db: Session, *, notebook_id: str, asset_id: str, batch_id: str,
    parse_kind: str, parse_job_id: str | None,
) -> NotebookGenerationInput:
    row = db.scalar(select(NotebookGenerationInput).where(
        NotebookGenerationInput.asset_id == asset_id,
    ))
    now = datetime.now(UTC)
    batch = db.get(NotebookUploadBatch, batch_id)
    if batch is None or batch.notebook_id != notebook_id:
        raise ApplicationError(409, "上传批次不存在或不属于当前笔记")
    batch.updated_at = now
    if row is None:
        row = NotebookGenerationInput(
            id=new_id(), notebook_id=notebook_id, asset_id=asset_id, batch_id=batch_id,
            parse_kind=parse_kind, parse_job_id=parse_job_id, status="waiting_parse",
            created_at=now, updated_at=now,
        )
        db.add(row)
    elif row.status not in {"completed", "generating", "generation_failed"}:
        row.batch_id = batch_id
        row.parse_kind = parse_kind
        row.parse_job_id = parse_job_id
        row.parse_result_fingerprint = None
        row.status = "waiting_parse"
        row.error_code = row.error_message = None
        row.finished_at = None
        row.updated_at = now
    return row


def close_upload_batch(db: Session, notebook_id: str, batch_id: str) -> NotebookUploadBatch:
    require_notebook(db, notebook_id)
    batch = db.get(NotebookUploadBatch, batch_id)
    if batch is None or batch.notebook_id != notebook_id:
        raise ApplicationError(404, "上传批次不存在")
    batch.closed_at = batch.closed_at or datetime.now(UTC)
    batch.updated_at = datetime.now(UTC)
    db.commit()
    db.refresh(batch)
    return batch


def _batch_parse_progress(db: Session, row: NotebookGenerationInput) -> dict:
    model = ProcessingJob if row.parse_kind == "material" else AssetProcessingJob
    task = db.get(model, row.parse_job_id) if row.parse_job_id else None
    label = percent = None
    if task is not None:
        label, percent = asset_job_progress(
            task.status, task.phase, task.completed_pages, task.total_pages,
        )
        if isinstance(task, ProcessingJob) and task.status == "processing":
            percent = max(0, min(99, task.progress))
    return {
        "material_id": task.material_id if isinstance(task, ProcessingJob) else None,
        "can_retry_local_pdf": (
            isinstance(task, ProcessingJob) and task.status == "failed"
            and task.material is not None and task.material.status == "failed"
            and task.material.original_filename.lower().endswith(".pdf")
        ),
        "phase": getattr(task, "phase", None),
        "completed_pages": getattr(task, "completed_pages", 0),
        "total_pages": getattr(task, "total_pages", 0),
        "stage_label": label,
        "progress_percent": percent,
    }


def batch_status(db: Session, batch: NotebookUploadBatch) -> dict:
    options = _batch_options(db, batch.id)
    auto_generate = options["auto_generate"]
    rows = db.scalars(select(NotebookGenerationInput).where(
        NotebookGenerationInput.batch_id == batch.id,
    ).order_by(NotebookGenerationInput.created_at, NotebookGenerationInput.asset_id)).all()
    if any(row.status in {"waiting_parse", "parsing"} for row in rows):
        status = "parsing"
    elif (auto_generate and any(row.status in {"ready", "generating"} for row in rows)) or (
        not auto_generate and any(row.status == "generating" for row in rows)
    ):
        status = "generating"
    elif rows and all(row.status == "completed" or (not auto_generate and row.status == "ready") for row in rows):
        status = "completed"
    elif any(row.status in {"parse_failed", "generation_failed"} for row in rows):
        status = "partial_failure"
    else:
        status = "open" if batch.closed_at is None else "waiting_parse"
    jobs = db.scalars(select(NotebookGenerationJob).where(
        NotebookGenerationJob.notebook_id == batch.notebook_id,
        NotebookGenerationJob.id.in_([row.generation_job_id for row in rows if row.generation_job_id]),
    )).all() if any(row.generation_job_id for row in rows) else []
    relation_jobs = [db.get(ForestJob, job.relation_job_id) for job in jobs if job.relation_job_id]
    generation_jobs = []
    for job in jobs:
        label, percent = generation_job_progress_detail(db, job)
        plan = None
        if job.knowledge_plan_json:
            try:
                raw_plan = json.loads(job.knowledge_plan_json)
                plan = {
                    "new_count": raw_plan.get("new_count"),
                    "extend_count": raw_plan.get("extend_count"),
                    "skip_count": raw_plan.get("skip_count"),
                    "batches": len(raw_plan.get("batches") or []),
                }
            except (TypeError, ValueError):
                plan = None
        generation_jobs.append({
            "id": job.id, "status": job.status, "stage_label": label,
            "progress_percent": percent, "plan": plan,
        })

    return {
        "id": batch.id, "notebook_id": batch.notebook_id, "status": status,
        "created_at": batch.created_at, "updated_at": batch.updated_at,
        "closed_at": batch.closed_at,
        "processing_route": batch.processing_route,
        "auto_generate": auto_generate,
        "inputs": [{
            "asset_id": row.asset_id, "parse_job_id": row.parse_job_id,
            "parse_result_fingerprint": row.parse_result_fingerprint,
            "generation_job_id": row.generation_job_id, "status": row.status,
            "error_code": row.error_code, "error_message": row.error_message,
            "retry_count": row.retry_count,
            "processing_route": db.get(Asset, row.asset_id).processing_route,
            **_batch_parse_progress(db, row),
        } for row in rows],
        "generation_jobs": generation_jobs,
        "relation_jobs": [{'id': job.id, 'status': job.status, 'error_message': job.error_message}
                          for job in relation_jobs if job],
    }


def complete_upload_batch(
    db: Session,
    notebook_id: str,
    batch_id: str,
    *,
    auto_generate: bool = True,
    style: str | None = None,
    custom_instruction: str | None = None,
) -> dict:
    batch = close_upload_batch(db, notebook_id, batch_id)
    _save_batch_options(
        db,
        batch.id,
        auto_generate=auto_generate,
        style=style,
        custom_instruction=custom_instruction,
    )
    return batch_status(db, batch)


def get_upload_batch_status(db: Session, notebook_id: str, batch_id: str) -> dict:
    require_notebook(db, notebook_id)
    batch = db.get(NotebookUploadBatch, batch_id)
    if batch is None or batch.notebook_id != notebook_id:
        raise ApplicationError(404, "上传批次不存在")
    return batch_status(db, batch)


def list_upload_batch_statuses(db: Session, notebook_id: str) -> list[dict]:
    require_notebook(db, notebook_id)
    batches = db.scalars(select(NotebookUploadBatch).where(
        NotebookUploadBatch.notebook_id == notebook_id,
    ).order_by(NotebookUploadBatch.created_at.desc()).limit(30)).all()
    return [batch_status(db, batch) for batch in batches]


def _parse_state(db: Session, asset_id: str) -> tuple[str | None, str | None, str | None]:
    """Return (fingerprint, error_code, error_message) from the Document IR.

    Generation readiness is never inferred from ``Material.course_id`` or from
    leftover page rows; the current ParseRun quality is authoritative.
    """

    from app.document_processing.ir import QualityReport
    from app.document_processing.service import current_run, latest_run

    run = current_run(db, asset_id)
    if run is None:
        latest = latest_run(db, asset_id)
        if latest is not None and latest.status == "failed":
            return None, (latest.error_code or "parse_failed"), (latest.error_message or "资料解析失败")
        return None, "parse_incomplete", "解析尚未完成"
    if run.status != "completed":
        return None, (run.error_code or "parse_failed"), (run.error_message or "资料解析失败")
    try:
        quality = QualityReport.from_dict(json.loads(run.quality_json or "{}"))
    except (TypeError, ValueError):
        quality = QualityReport()
    if not quality.generation_allowed:
        return None, "parse_quality_insufficient", (
            quality.generation_block_reason or "解析质量不足，未生成正文"
        )
    return run.fingerprint, None, None


def _reconcile_missing_inputs(db: Session) -> None:
    assets = db.scalars(select(Asset).join(NotebookAsset, NotebookAsset.asset_id == Asset.id).where(
        Asset.upload_batch_id.is_not(None),
        NotebookAsset.role == "source_material",
        NotebookAsset.is_owner.is_(True),
        NotebookAsset.detached_at.is_(None),
    )).all()
    for asset in assets:
        if db.scalar(select(NotebookGenerationInput.id).where(
            NotebookGenerationInput.asset_id == asset.id,
        )) is not None:
            continue
        batch = db.get(NotebookUploadBatch, asset.upload_batch_id)
        owner = db.scalar(select(NotebookAsset).where(
            NotebookAsset.asset_id == asset.id, NotebookAsset.is_owner.is_(True),
            NotebookAsset.detached_at.is_(None),
        ))
        if batch is None or owner is None:
            continue
        if asset.media_type == "image":
            job = db.scalar(select(AssetProcessingJob).where(
                AssetProcessingJob.asset_id == asset.id,
            ).order_by(AssetProcessingJob.created_at.desc(), AssetProcessingJob.id.desc()).limit(1))
            kind = "image"
        else:
            material = db.scalar(select(Material).where(Material.asset_id == asset.id))
            job = db.scalar(select(ProcessingJob).where(
                ProcessingJob.material_id == (material.id if material else ""),
            ).order_by(ProcessingJob.created_at.desc(), ProcessingJob.id.desc()).limit(1))
            kind = "material"
        if job is not None:
            register_generation_input(
                db, notebook_id=batch.notebook_id, asset_id=asset.id, batch_id=batch.id,
                parse_kind=kind, parse_job_id=job.id,
            )


def coordinate_generation_inputs(db: Session) -> int:
    """Recover parse outcomes and enqueue ready closed batches from durable rows."""
    now = datetime.now(UTC)
    _reconcile_missing_inputs(db)
    db.query(NotebookUploadBatch).filter(
        NotebookUploadBatch.closed_at.is_(None),
        NotebookUploadBatch.updated_at < now - BATCH_IDLE_CLOSE,
    ).update({NotebookUploadBatch.closed_at: now}, synchronize_session=False)

    rows = db.scalars(select(NotebookGenerationInput).where(
        NotebookGenerationInput.status.in_(("waiting_parse", "parsing")),
    ).order_by(NotebookGenerationInput.updated_at.desc())).all()
    for row in rows:
        if row.status == "completed":
            continue
        if row.parse_kind == "material":
            material = db.scalar(select(Material).where(Material.asset_id == row.asset_id))
            job = db.get(ProcessingJob, row.parse_job_id) if row.parse_job_id else None
            if material is not None:
                latest = db.scalar(select(ProcessingJob).where(
                    ProcessingJob.material_id == material.id,
                ).order_by(ProcessingJob.created_at.desc(), ProcessingJob.id.desc()).limit(1))
                if latest is not None and (job is None or latest.created_at >= job.created_at):
                    job = latest
                    row.parse_job_id = latest.id
            if job is not None and job.status in {"pending", "processing"}:
                row.status = "waiting_parse" if job.status == "pending" else "parsing"
            elif job is not None and job.status == "failed":
                row.status = "parse_failed"
                row.error_code = job.error_code or "parse_failed"
                row.error_message = job.error_message or "资料解析失败"
            else:
                fingerprint, code, message = _parse_state(db, row.asset_id)
                row.parse_result_fingerprint = fingerprint
                row.status = "ready" if fingerprint else "parse_failed"
                row.error_code = code
                row.error_message = message
        else:
            job = db.get(AssetProcessingJob, row.parse_job_id) if row.parse_job_id else None
            latest = db.scalar(select(AssetProcessingJob).where(
                AssetProcessingJob.asset_id == row.asset_id,
            ).order_by(AssetProcessingJob.created_at.desc(), AssetProcessingJob.id.desc()).limit(1))
            if latest is not None and (job is None or latest.created_at >= job.created_at):
                job = latest
                row.parse_job_id = latest.id
            if job is not None and job.status in {"pending", "processing"}:
                row.status = "waiting_parse" if job.status == "pending" else "parsing"
            elif job is not None and job.status == "failed":
                row.status = "parse_failed"
                row.error_code = job.error_code or "parse_failed"
                row.error_message = job.error_message or "图片解析失败"
            else:
                fingerprint, code, message = _parse_state(db, row.asset_id)
                row.parse_result_fingerprint = fingerprint
                row.status = "ready" if fingerprint else "parse_failed"
                row.error_code = code
                row.error_message = message
        row.updated_at = now

    db.commit()
    batches = db.scalars(select(NotebookUploadBatch).where(
        NotebookUploadBatch.closed_at.is_not(None),
        select(NotebookGenerationInput.id).where(
            NotebookGenerationInput.batch_id == NotebookUploadBatch.id,
            NotebookGenerationInput.status == "ready",
        ).exists(),
    ).order_by(NotebookUploadBatch.created_at)).all()
    enqueued = 0
    for batch in batches:
        options = _batch_options(db, batch.id)
        if not options["auto_generate"]:
            continue
        pending_parse = db.scalar(select(NotebookGenerationInput.id).where(
            NotebookGenerationInput.batch_id == batch.id,
            NotebookGenerationInput.status.in_(("waiting_parse", "parsing")),
        ).limit(1))
        if pending_parse is not None:
            continue
        ready = db.scalars(select(NotebookGenerationInput).where(
            NotebookGenerationInput.batch_id == batch.id,
            NotebookGenerationInput.status == "ready",
        ).order_by(NotebookGenerationInput.created_at, NotebookGenerationInput.asset_id)).all()
        if not ready:
            continue
        # Cross-route synthesis is supported; enqueue the batch together as one job.
        enqueued += _enqueue_ready_group(db, batch, list(ready), now, options=options)
    db.commit()
    return enqueued


def _enqueue_ready_group(db, batch, ready, now, *, options: dict | None = None) -> int:
    """A switched input keeps its upload history but gets a route-homogeneous job."""
    options = options or {}
    asset_ids = [row.asset_id for row in ready]
    fingerprint = hashlib.sha256('|'.join(
        f'{row.asset_id}:{row.parse_result_fingerprint}' for row in ready
    ).encode()).hexdigest()
    key = f'batch-{batch.id[:20]}-{fingerprint[:48]}'
    input_ids = [row.id for row in ready]
    try:
        from app.services.generation_jobs import create_generation_job
        notebook = db.get(Notebook, batch.notebook_id, populate_existing=True)
        snapshots = set()
        for row in ready:
            model = ProcessingJob if row.parse_kind == "material" else AssetProcessingJob
            parse_job = db.get(model, row.parse_job_id, populate_existing=True) if row.parse_job_id else None
            if model is ProcessingJob and parse_job is not None:
                material = db.get(Material, parse_job.material_id, populate_existing=True)
                matches = material is not None and material.asset_id == row.asset_id and material.notebook_id == batch.notebook_id
            else:
                matches = parse_job is not None and parse_job.asset_id == row.asset_id and parse_job.notebook_id == batch.notebook_id
            if (not matches or notebook is None or parse_job.owner_id != notebook.owner_id
                    or parse_job.status not in {"completed", "completed_with_warnings"}):
                raise ApplicationError(409, "解析任务的归属已变化，无法启动生成")
            snapshots.add((parse_job.owner_id, parse_job.principal_version))
        if len(snapshots) != 1:
            raise ApplicationError(409, "解析任务的账户版本不一致，无法启动生成")
        response = create_generation_job(
            db, batch.notebook_id, asset_ids, key,
            execution_principal=snapshots.pop(),
            style=options.get("style"),
            custom_instruction=options.get("custom_instruction"),
        )
        task_id = response['id']
        task = db.get(NotebookGenerationJob, task_id, populate_existing=True, with_for_update=True)
        claimed_inputs = db.scalars(select(NotebookGenerationInput).where(
            NotebookGenerationInput.id.in_(input_ids), NotebookGenerationInput.status == "ready",
        ).with_for_update().execution_options(populate_existing=True)).all()
        for row in claimed_inputs:
            if task and task.status in {'failed', 'conflict', 'cancelled', 'cancel_requested'}:
                row.status = 'generation_failed'
                row.error_code = task.error_code or task.status
                row.error_message = task.error_message or '生成任务未完成，请重试'
            else:
                row.status = 'completed' if task and task.status == 'completed' else 'generating'
                row.error_code = row.error_message = None
            row.generation_job_id = task_id
            row.retry_count += 1
            row.updated_at = now
            if row.status == 'completed':
                row.finished_at = now
        db.commit()
        return 1
    except ApplicationError as exc:
        db.rollback()
        failed = db.scalars(select(NotebookGenerationInput).where(
            NotebookGenerationInput.id.in_(input_ids), NotebookGenerationInput.status == 'ready',
        ).with_for_update()).all()
        for row in failed:
            row.status = 'generation_failed'
            row.error_code = 'generation_input_rejected'
            row.error_message = str(exc.detail)[:1000]
            row.updated_at = now
        db.commit()
        return 0
