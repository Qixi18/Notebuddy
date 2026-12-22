"""Application use cases for source Material parse lifecycle."""

from __future__ import annotations

import json
from datetime import UTC, datetime

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.ownership import current_owner_id
from app.db.models import (
    Asset,
    AssetProcessingJob,
    Material,
    Notebook,
    NotebookAsset,
    NotebookGenerationInput,
    ProcessingJob,
)
from app.document_processing.config import (
    DIRECT_FILE_POLICY,
    SOURCE_ROUTE,
    asset_config,
    provider_snapshot,
    uses_official_flash,
)
from app.notes.assets import AssetUnavailable, assert_notebook_asset
from app.services.document_reads import ensure_asset_access
from app.services.errors import ApplicationError
from app.services.principal_registry import principal_execution_snapshot
from app.services.processing_budget import budget_read


def list_notebook_asset_processing_jobs(
    db: Session, notebook_id: str, asset_id: str,
) -> list[AssetProcessingJob]:
    try:
        assert_notebook_asset(db, asset_id, notebook_id)
    except AssetUnavailable as exc:
        raise ApplicationError(404, str(exc)) from exc
    return list(db.scalars(select(AssetProcessingJob).where(
        AssetProcessingJob.asset_id == asset_id,
        AssetProcessingJob.notebook_id == notebook_id,
    ).order_by(AssetProcessingJob.created_at.desc())).all())


def read_asset_processing_budget(
    db: Session, asset_id: str, notebook_id: str | None = None,
) -> dict:
    ensure_asset_access(db, asset_id, notebook_id)
    from app.core.feature_flags import pricing_enabled

    if not pricing_enabled():
        raise ApplicationError(404, "processing cost estimates are disabled")
    return budget_read(asset_id) or {
        "asset_id": asset_id, "currency": "CNY", "limit_fen": None, "limit_enforced": False,
        "settled_fen": 0, "reserved_fen": 0, "remaining_fen": None,
        "status": "active", "reservations": [],
    }


def _material(db: Session, material_id: str) -> Material:
    material = db.get(Material, material_id)
    if material is None or material.deleted_at is not None:
        raise ApplicationError(404, "资料不存在")
    owner_id = current_owner_id()
    if owner_id is not None:
        from app.core.ownership import material_owner_id

        if material_owner_id(db, material) != owner_id:
            raise ApplicationError(404, "资料不存在")
    return material


def _source_exists(material: Material) -> None:
    if not (settings.originals_dir / material.stored_filename).is_file():
        raise ApplicationError(410, "原始课件文件不存在，请重新上传")


def _use_direct_reading(asset: Asset) -> None:
    provider = asset_config(asset)
    if provider.get('direct_file') != DIRECT_FILE_POLICY or not uses_official_flash(provider):
        asset.processing_config_json = json.dumps(provider_snapshot(for_source=True))
    asset.processing_route = SOURCE_ROUTE


def _queue_parse(db: Session, material: Material, kind: str) -> ProcessingJob:
    asset = db.get(Asset, material.asset_id or material.id)
    if asset is not None and json.loads(asset.processing_config_json or "{}").get("parser_strategy") != "local":
        _use_direct_reading(asset)
        material.processing_route = SOURCE_ROUTE
    material.status = "pending"
    owner_id, principal_version = principal_execution_snapshot(db)
    job = ProcessingJob(
        material_id=material.id, kind=kind, owner_id=owner_id,
        principal_version=principal_version,
    )
    db.add(job)
    db.flush()
    if material.asset_id:
        row = db.scalar(select(NotebookGenerationInput).where(
            NotebookGenerationInput.asset_id == material.asset_id,
        ))
        if row is not None and row.status not in {"completed", "generating"}:
            row.parse_job_id = job.id
            row.status = "waiting_parse"
            row.error_code = row.error_message = None
            row.finished_at = None
            row.retry_count += 1
            row.updated_at = datetime.now(UTC)
    db.commit()
    db.refresh(job)
    return job


def retry_material_parse(db: Session, material_id: str, *, local_parse: bool = False) -> ProcessingJob:
    material = _material(db, material_id)
    db.refresh(material, with_for_update=True)
    if material.deleted_at is not None:
        raise ApplicationError(404, "资料不存在")
    if material.status != "failed":
        raise ApplicationError(409, "只有解析失败的资料可以重试")
    _source_exists(material)
    if local_parse:
        from app.services.uploads import UploadRejected, _validate_container

        asset = db.get(Asset, material.asset_id or material.id)
        if not asset or asset.state != "ready" or (asset.extension or "").lower() != ".pdf":
            raise ApplicationError(409, "仅可对可读取的 PDF 原件使用本地重试")
        try:
            _validate_container(settings.originals_dir / material.stored_filename, ".pdf")
        except UploadRejected as exc:
            raise ApplicationError(exc.status_code, str(exc)) from exc
        asset.processing_config_json = json.dumps({"parser_strategy": "local"})
        asset.processing_route = material.processing_route = "standard"
    return _queue_parse(db, material, "reparse_material")


def reparse_material(db: Session, material_id: str) -> ProcessingJob:
    material = _material(db, material_id)
    active = db.scalar(select(ProcessingJob).where(
        ProcessingJob.material_id == material_id,
        ProcessingJob.status.in_(("pending", "processing")),
    ).limit(1))
    if active is not None:
        raise ApplicationError(409, "资料已有正在处理的任务")
    _source_exists(material)
    return _queue_parse(db, material, "reparse_material")


def cancel_asset_processing(db: Session, asset_id: str) -> dict[str, bool]:
    asset = db.get(Asset, asset_id)
    if asset is None:
        raise ApplicationError(404, "资源不存在")
    owner_id = current_owner_id()
    if owner_id is not None:
        from app.services.resource_ownership import asset_visible_to

        if not asset_visible_to(db, asset_id, owner_id):
            raise ApplicationError(404, "资源不存在")
    material = db.scalar(select(Material).where(Material.asset_id == asset_id))
    model = ProcessingJob if material else AssetProcessingJob
    condition = model.material_id == material.id if material else model.asset_id == asset_id
    active = db.scalars(select(model).where(
        condition, model.status.in_(("pending", "processing")),
    )).all()
    if not active:
        raise ApplicationError(409, "没有可取消的读取任务")
    now = datetime.now(UTC)
    for job in active:
        job.status = "failed"
        job.error_code = "cancelled"
        job.error_message = "读取已取消，可重试"
        job.attempt_count += 1
        job.finished_at = now
    if material:
        material.status = "failed"
    input_row = db.scalar(select(NotebookGenerationInput).where(
        NotebookGenerationInput.asset_id == asset_id,
    ))
    if input_row is not None and input_row.status not in {"completed", "generating"}:
        input_row.status = "parse_failed"
        input_row.error_code = "cancelled"
        input_row.error_message = "读取已取消，可重试"
        input_row.finished_at = now
        input_row.updated_at = now
    db.commit()
    return {"cancelled": True}


def retry_asset_parse(db: Session, asset_id: str) -> AssetProcessingJob:
    owner_query = select(NotebookAsset).where(
        NotebookAsset.asset_id == asset_id,
        NotebookAsset.is_owner.is_(True),
        NotebookAsset.detached_at.is_(None),
    )
    owner_id = current_owner_id()
    if owner_id is not None:
        owner_query = owner_query.join(Notebook).where(Notebook.owner_id == owner_id)
    owner = db.scalar(owner_query)
    asset = db.get(Asset, asset_id)
    owner_id = current_owner_id()
    if owner_id is not None:
        from app.services.resource_ownership import asset_visible_to

        if not asset_visible_to(db, asset_id, owner_id):
            raise ApplicationError(404, "可重试的原始图片不存在")
    if owner is None or asset is None or asset.state != "ready" or asset.media_type != "image":
        raise ApplicationError(404, "可重试的原始图片不存在")
    attempts = db.scalar(select(func.count(AssetProcessingJob.id)).where(
        AssetProcessingJob.asset_id == asset_id,
    )) or 0
    provider = asset_config(asset)
    if attempts >= 5 and provider.get('direct_file') == DIRECT_FILE_POLICY and uses_official_flash(provider):
        raise ApplicationError(409, "图片读取最多尝试 5 次；请检查 DeepSeek 配置或更换图片")
    active = db.scalar(select(AssetProcessingJob.id).where(
        AssetProcessingJob.asset_id == asset_id,
        AssetProcessingJob.status.in_(("pending", "processing")),
    ))
    if active:
        raise ApplicationError(409, "图片解析任务已在队列中")
    _use_direct_reading(asset)
    owner_id, principal_version = principal_execution_snapshot(db)
    job = AssetProcessingJob(
        asset_id=asset_id, notebook_id=owner.notebook_id, owner_link_id=owner.id,
        owner_id=owner_id, principal_version=principal_version,
        kind="image_reparse", status="pending", attempt_count=0,
    )
    db.add(job)
    db.flush()
    input_row = db.scalar(select(NotebookGenerationInput).where(
        NotebookGenerationInput.asset_id == asset_id,
    ))
    if input_row is not None and input_row.status != "completed":
        input_row.parse_job_id = job.id
        input_row.status = "waiting_parse"
        input_row.retry_count += 1
        input_row.updated_at = datetime.now(UTC)
    db.commit()
    db.refresh(job)
    return job
