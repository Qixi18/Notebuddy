"""Shared concurrency admission for the durable user-task queues."""

from __future__ import annotations

from sqlalchemy import func, select, union_all
from sqlalchemy.orm import Session

from app.core.config import settings
from app.db.identity_models import UserSystemPolicy

ACTIVE_TASK_STATES = ("processing", "cancel_requested")


def reserve_task_slot(db: Session, owner_id: str | None) -> bool | None:
    """Reserve capacity inside the claim transaction shared by all task types.

    Locking the singleton policy row serializes admission across PostgreSQL
    queues. The task row and its transition to ``processing`` remain in the
    same transaction, so another worker cannot observe a free slot after an
    admission has succeeded but before the task becomes active.
    """
    if settings.is_sqlite:
        # Local SQLite preserves the documented anonymous/legacy single-user
        # flow; its process lock already limits execution to one worker.
        return True
    if not owner_id:
        return False
    policy = db.scalar(select(UserSystemPolicy).where(
        UserSystemPolicy.id == 1,
    ).with_for_update())
    if policy is None:
        return False

    from app.db.forest_models import ForestJob
    from app.db.models import AssetProcessingJob, NotebookGenerationJob, ProcessingJob

    task_models = (ProcessingJob, AssetProcessingJob, NotebookGenerationJob, ForestJob)
    active_rows = union_all(*(
        select(model.owner_id.label("owner_id"))
        .where(model.status.in_(ACTIVE_TASK_STATES))
        for model in task_models
    )).subquery()
    global_active = int(db.scalar(select(func.count()).select_from(active_rows)) or 0)
    principal_active = int(db.scalar(select(func.count()).select_from(active_rows).where(
        active_rows.c.owner_id == owner_id,
    )) or 0)
    if global_active >= policy.global_worker_concurrency:
        return None
    return principal_active < policy.per_principal_worker_concurrency
