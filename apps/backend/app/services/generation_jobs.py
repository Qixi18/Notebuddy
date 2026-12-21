from __future__ import annotations

import hashlib
import json
import uuid
from datetime import UTC, datetime

from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import settings
from app.db.model_utils import new_id
from app.db.models import Notebook, NotebookAsset, NotebookGenerationInput, NotebookGenerationJob
from app.generation.context import GenerationInputError, build_snapshot
from app.generation.markdown_review import REVIEWED_MARKDOWN_VERSION
from app.services.errors import ApplicationError
from app.services.job_progress import generation_job_progress_detail
from app.services.principal_registry import active_principal, principal_execution_snapshot
from app.workers.notebook_generation_worker import PROMPT_VERSION


def _normalize_generation_preferences(
    style: str | None = None,
    custom_instruction: str | None = None,
) -> dict[str, str] | None:
    preferences: dict[str, str] = {}
    if style in {"detailed", "concise", "exam"}:
        preferences["style"] = style
    if isinstance(custom_instruction, str):
        cleaned = " ".join(custom_instruction.split())[:500]
        if cleaned:
            preferences["custom_instruction"] = cleaned
    return preferences or None


def _job_read(db: Session, job: NotebookGenerationJob) -> dict:
    plan = None
    if job.knowledge_plan_json:
        try:
            raw = json.loads(job.knowledge_plan_json)
            plan = {
                "new_count": raw.get("new_count"),
                "extend_count": raw.get("extend_count"),
                "skip_count": raw.get("skip_count"),
                "batches": len(raw.get("batches") or []),
            }
        except (TypeError, ValueError):
            plan = None
    try:
        parse_run_ids = json.loads(job.parse_run_ids_json or "[]")
    except (TypeError, ValueError):
        parse_run_ids = []
    try:
        snapshot = json.loads(job.input_snapshot_json or "{}")
    except (TypeError, ValueError):
        snapshot = {}
    stage_label, progress_percent = generation_job_progress_detail(db, job)
    return {
        "id": job.id, "notebook_id": job.notebook_id, "status": job.status,
        "base_document_revision": job.base_document_revision, "model": job.model,
        "prompt_version": job.prompt_version, "attempt_count": job.attempt_count,
        "error_code": job.error_code, "error_message": job.error_message,
        "created_at": job.created_at, "updated_at": job.updated_at,
        "finished_at": job.finished_at, "generator": job.generator,
        "parse_run_ids": parse_run_ids, "plan": plan,
        "generation_preferences": snapshot.get("generation_preferences"),
        "stage_label": stage_label, "progress_percent": progress_percent,
        "processing_route": snapshot.get('processing_route', 'standard'),
    }


def _same_generation_request(
    job: NotebookGenerationJob,
    *,
    notebook_id: str,
    asset_ids: list[str],
) -> bool:
    if job.notebook_id != notebook_id:
        return False
    try:
        snapshot = json.loads(job.input_snapshot_json)
        stored_ids = [source["asset_id"] for source in snapshot["sources"]]
    except (KeyError, TypeError, ValueError):
        return False
    return stored_ids == asset_ids


def create_generation_job(
    db: Session,
    notebook_id: str,
    asset_ids: list[str] | None,
    idempotency_key: str | None = None,
    *,
    source_configs: list[dict] | None = None,
    organization_mode: str | None = None,
    include_blocks: list[str] | None = None,
    execution_principal: tuple[str, int] | None = None,
    style: str | None = None,
    custom_instruction: str | None = None,
):
    owner_id, principal_version = execution_principal or principal_execution_snapshot(db)
    principal = active_principal(db, owner_id, principal_version, lock=True)
    if principal is None or principal.kind != "user":
        raise ApplicationError(403, "principal is unavailable for new work")
    notebook = db.get(Notebook, notebook_id, populate_existing=True, with_for_update=True)
    if notebook is None or notebook.deleted_at is not None:
        raise ApplicationError(404, "笔记不存在")
    if notebook.owner_id != owner_id:
        raise ApplicationError(404, "笔记不存在")
    key = (idempotency_key or str(uuid.uuid4())).strip()[:100]
    if not key:
        raise ApplicationError(422, "幂等键不能为空")
    requested = asset_ids or []
    if requested:
        if len(set(requested)) != len(requested):
            raise ApplicationError(422, "资料资源不能重复选择")
        asset_ids = requested
    else:
        asset_ids = list(db.scalars(select(NotebookAsset.asset_id).where(
            NotebookAsset.notebook_id == notebook_id,
            NotebookAsset.role == "source_material",
            NotebookAsset.detached_at.is_(None),
        ).order_by(NotebookAsset.created_at, NotebookAsset.id)).all())
    if not asset_ids:
        raise ApplicationError(409, "没有可用于生成的资料")

    selection = {"source_configs": source_configs or [], "organization_mode": organization_mode,
                 "include_blocks": include_blocks or []}
    existing = db.scalar(select(NotebookGenerationJob).where(
        NotebookGenerationJob.notebook_id == notebook_id,
        NotebookGenerationJob.idempotency_key == key,
    ))
    if existing is not None:
        if not _same_generation_request(existing, notebook_id=notebook_id, asset_ids=asset_ids):
            raise ApplicationError(409, "幂等键已用于不同的资料")
        previous = json.loads(existing.input_snapshot_json or "{}").get("selection")
        if (previous or any(selection.values())) and previous != selection:
            raise ApplicationError(409, "幂等键已用于不同的生成配置")
        result = _job_read(db, existing)
        # A replay finishes the request transaction just like a new enqueue.
        # Release the principal and Notebook locks before a worker can run.
        db.commit()
        return result

    for asset_id in asset_ids:
        owner = db.scalar(select(NotebookAsset).where(
            NotebookAsset.notebook_id == notebook_id,
            NotebookAsset.asset_id == asset_id,
            NotebookAsset.role == "source_material",
            NotebookAsset.detached_at.is_(None),
        ))
        if owner is None:
            raise ApplicationError(422, f"输入资源不可用或不属于当前笔记：{asset_id}")

    try:
        snapshot = build_snapshot(db, notebook, asset_ids, source_configs=source_configs)
        if any(selection.values()):
            snapshot["selection"] = selection
    except GenerationInputError as exc:
        raise ApplicationError(409, {
            "code": exc.code,
            "message": str(exc),
            "details": exc.details,
        }) from exc

    preferences = _normalize_generation_preferences(style, custom_instruction)
    if preferences is not None:
        snapshot["generation_preferences"] = preferences

    fingerprint_payload = {
        "notebook_id": notebook_id,
        "base_document_revision": notebook.document_revision,
        "current_document_sha256": hashlib.sha256(
            json.dumps(snapshot["current_document"], ensure_ascii=False, sort_keys=True,
                       separators=(",", ":")).encode("utf-8")
        ).hexdigest(),
        "sources": [{
            "asset_id": source["asset_id"],
            "parse_run_id": source["parse_run_id"],
            "ir_fingerprint": source["ir_fingerprint"],
            "quality": source["quality"]["status"],
        } for source in snapshot["sources"]],
    }
    if preferences is not None:
        fingerprint_payload["generation_preferences"] = preferences
    if any(selection.values()):
        fingerprint_payload["selection"] = selection
    request_fingerprint = hashlib.sha256(json.dumps(
        fingerprint_payload, ensure_ascii=False, sort_keys=True, separators=(",", ":")
    ).encode("utf-8")).hexdigest()

    now = datetime.now(UTC)
    generator = 'deepseek' if snapshot.get('processing_route') == 'llm' else settings.notebook_generator
    prompt_version = PROMPT_VERSION
    if generator == 'deepseek':
        prompt_version = REVIEWED_MARKDOWN_VERSION
        snapshot.update(generator=generator, generation_workflow=prompt_version)
    job = NotebookGenerationJob(
        id=new_id(), notebook_id=notebook_id, idempotency_key=key,
        owner_id=owner_id, principal_version=principal_version,
        request_fingerprint=request_fingerprint,
        status="pending", base_document_revision=notebook.document_revision,
        input_snapshot_json=json.dumps(snapshot, ensure_ascii=False),
        model=(snapshot.get('provider', {}).get('model') or settings.deepseek_model) if generator == "deepseek" else generator,
        prompt_version=prompt_version, schema_version=2, attempt_count=0,
        generator=generator, generator_version="1",
        parse_run_ids_json=json.dumps(
            [source["parse_run_id"] for source in snapshot["sources"]], ensure_ascii=False),
        ir_fingerprints_json=json.dumps(
            {source["asset_id"]: source["ir_fingerprint"] for source in snapshot["sources"]},
            ensure_ascii=False),
        created_at=now, updated_at=now,
    )
    db.add(job)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        duplicate = db.scalar(select(NotebookGenerationJob).where(
            NotebookGenerationJob.notebook_id == notebook_id,
            NotebookGenerationJob.idempotency_key == key,
        ))
        if duplicate is not None and _same_generation_request(
            duplicate, notebook_id=notebook_id, asset_ids=asset_ids,
        ):
            return _job_read(db, duplicate)
        raise ApplicationError(409, "生成任务创建冲突") from exc
    db.refresh(job)
    return _job_read(db, job)


def retry_generation_job(db: Session, notebook_id: str, job_id: str) -> dict:
    job = db.scalar(select(NotebookGenerationJob).where(
        NotebookGenerationJob.id == job_id,
        NotebookGenerationJob.notebook_id == notebook_id,
    ))
    if job is None:
        raise ApplicationError(404, "生成任务不存在")
    if job.status not in {"failed", "conflict", "cancelled"}:
        raise ApplicationError(409, "任务当前不可重试")
    notebook = db.get(Notebook, notebook_id)
    if notebook is None or notebook.deleted_at is not None:
        raise ApplicationError(404, "笔记不存在")
    snapshot = json.loads(job.input_snapshot_json)
    try:
        plan = json.loads(job.knowledge_plan_json or 'null')
        units = plan['units']
        unit_ids = {unit['unit_id'] for unit in units}
        batched_ids = [unit_id for batch in plan['batches'] for unit_id in batch]
        source_blocks = {
            (source['asset_id'], source['parse_run_id'], section['section_id']):
                {block['block_id'] for block in section['blocks']}
            for source in snapshot['sources'] for section in source['sections']
        }
        # A persisted valid plan is also part of successful compose identities.
        # Retain it and its immutable snapshot so retry only pays for missing
        # batches. The worker rechecks source ownership and appends via CAS.
        preserve_plan = (
            isinstance(units, list) and bool(units) and len(unit_ids) == len(units)
            and isinstance(plan['batches'], list)
            and all(isinstance(batch, list) and batch and set(batch) <= unit_ids
                    for batch in plan['batches'])
            and len(batched_ids) == len(set(batched_ids))
            and set(batched_ids) == {unit['unit_id'] for unit in units if unit['intent'] != 'skip'}
            and all(unit['intent'] in {'new', 'extend', 'skip'} for unit in units)
            and all(
                isinstance(unit['block_ids'], list) and unit['block_ids']
                and set(unit['block_ids']) <= (
                    set().union(*(ids for (asset_id, run_id, _), ids in source_blocks.items()
                                  if asset_id == unit['source_asset_id'] and run_id == unit['parse_run_id']))
                    if unit['section_id'] == '__all__' else source_blocks.get(
                        (unit['source_asset_id'], unit['parse_run_id'], unit['section_id']), set())
                ) for unit in units
            )
        )
    except (KeyError, TypeError, ValueError):
        preserve_plan = False
    from app.generation.context import current_outline
    from app.notes.document import load_document

    if not preserve_plan:
        snapshot["base_document_revision"] = notebook.document_revision
        snapshot["current_document"] = load_document(notebook.document_json).content
        snapshot["current_outline"] = current_outline(snapshot["current_document"])
    now = datetime.now(UTC)
    retried = db.execute(update(NotebookGenerationJob).where(
        NotebookGenerationJob.id == job.id,
        NotebookGenerationJob.status.in_(("failed", "conflict", "cancelled")),
        NotebookGenerationJob.attempt_count == job.attempt_count,
    ).values(
        input_snapshot_json=(job.input_snapshot_json if preserve_plan else json.dumps(snapshot, ensure_ascii=False)),
        base_document_revision=(job.base_document_revision if preserve_plan else notebook.document_revision), status="pending",
        error_code=None, error_message=None,
        knowledge_plan_json=job.knowledge_plan_json if preserve_plan else None,
        source_map_json=None, finished_at=None, updated_at=now,
    ).execution_options(synchronize_session=False))
    if not retried.rowcount:
        db.rollback()
        raise ApplicationError(409, "任务状态已更新，请刷新后重试")
    db.query(NotebookGenerationInput).filter(
        NotebookGenerationInput.generation_job_id == job.id,
        NotebookGenerationInput.status == "generation_failed",
    ).update({
        NotebookGenerationInput.status: "generating",
        NotebookGenerationInput.error_code: None,
        NotebookGenerationInput.error_message: None,
        NotebookGenerationInput.updated_at: now,
    }, synchronize_session=False)
    db.commit()
    db.refresh(job)
    return _job_read(db, job)


def cancel_generation_job(db: Session, notebook_id: str, job_id: str) -> dict:
    job = db.scalar(select(NotebookGenerationJob).where(
        NotebookGenerationJob.id == job_id,
        NotebookGenerationJob.notebook_id == notebook_id,
    ))
    if job is None:
        raise ApplicationError(404, "生成任务不存在")
    now = datetime.now(UTC)
    cancelled = db.execute(update(NotebookGenerationJob).where(
        NotebookGenerationJob.id == job.id,
        NotebookGenerationJob.status == "pending",
    ).values(status="cancelled", finished_at=now, updated_at=now)
      .execution_options(synchronize_session=False))
    if cancelled.rowcount:
        from app.services.notebook_generation_inputs import cancel_generation_inputs

        cancel_generation_inputs(db, job.id)
    else:
        requested = db.execute(update(NotebookGenerationJob).where(
            NotebookGenerationJob.id == job.id,
            NotebookGenerationJob.status == "processing",
        ).values(status="cancel_requested", updated_at=now)
          .execution_options(synchronize_session=False))
        if not requested.rowcount:
            db.rollback()
            raise ApplicationError(409, "任务已进入不可取消状态")
    db.commit()
    db.refresh(job)
    return _job_read(db, job)
