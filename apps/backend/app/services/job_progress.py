"""User-visible progress derived from durable parsing and generation jobs."""

from __future__ import annotations

import json
from typing import TYPE_CHECKING

from sqlalchemy import func, select

if TYPE_CHECKING:
    from sqlalchemy.orm import Session

    from app.db.models import NotebookGenerationJob

_ASSET_JOB_STAGES = {
    "pending": ("等待处理", 0),
    "completed": ("资料处理完成", 100),
    "completed_with_warnings": ("处理完成（有提醒）", 100),
    "failed": ("资料处理失败", None),
    "cancel_requested": ("正在取消", None),
    "cancelled": ("已取消", None),
}
_ASSET_PROCESSING_LABELS = {"parse": "正在解析资料", "ai_read": "AI 正在读取资料"}
_GENERATION_JOB_STAGES = {
    "pending": ("等待生成", 0),
    "processing": ("正在生成笔记", None),
    "completed": ("笔记生成完成", 100),
    "failed": ("笔记生成失败", None),
    "conflict": ("笔记已更新，等待重新生成", None),
    "cancel_requested": ("正在取消", None),
    "cancelled": ("已取消", None),
}


def asset_job_progress(
    status: str, phase: str, completed_pages: int, total_pages: int,
) -> tuple[str | None, int | None]:
    if status != "processing":
        return _ASSET_JOB_STAGES.get(status, (None, None))
    label = _ASSET_PROCESSING_LABELS.get(phase, "正在处理资料")
    percent = min(99, max(0, completed_pages * 100 // total_pages)) if total_pages > 0 else None
    return label, percent


def generation_job_progress(status: str) -> tuple[str | None, int | None]:
    return _GENERATION_JOB_STAGES.get(status, (None, None))


def generation_job_progress_detail(
    db: Session, job: NotebookGenerationJob,
) -> tuple[str | None, int | None]:
    """Derive fine-grained stage label and percentage from persisted plan & compose steps."""
    if job.status != "processing":
        return generation_job_progress(job.status)
    if not job.knowledge_plan_json:
        return "正在规划笔记结构", 10
    try:
        plan = json.loads(job.knowledge_plan_json)
    except (TypeError, ValueError):
        return generation_job_progress(job.status)
    batches = plan.get("batches") or []
    total_batches = len(batches)
    if total_batches <= 0:
        return "正在整理并写入笔记", 90
    from app.db.models import ProcessingStep

    completed_batches = int(db.scalar(select(func.count(ProcessingStep.id)).where(
        ProcessingStep.scope == job.id,
        ProcessingStep.stage == "compose",
    )) or 0)
    if completed_batches >= total_batches:
        return "正在校验并写入笔记正文", 95
    units = {unit.get("unit_id"): unit for unit in (plan.get("units") or []) if isinstance(unit, dict)}
    current_batch = batches[completed_batches] if completed_batches < total_batches else []
    first_title = ""
    if current_batch and isinstance(current_batch, list):
        unit = units.get(current_batch[0])
        if unit and isinstance(unit.get("title"), str):
            first_title = unit["title"].strip()[:22]
    percent = min(92, 15 + int(completed_batches * 75 / total_batches))
    if total_batches == 1:
        label = f"正在编写与审读 · {first_title}" if first_title else "正在编写与审读笔记"
    else:
        suffix = f" · {first_title}" if first_title else ""
        label = f"正在编写第 {completed_batches + 1}/{total_batches} 批{suffix}"
    return label, percent
