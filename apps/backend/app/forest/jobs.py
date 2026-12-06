"""Durable curriculum and Notebook-body relation jobs.

Legacy Note-based relation jobs remain historical records and are never claimed.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
import uuid

from pydantic import ValidationError
from sqlalchemy import select, update

from app.ai.deepseek import DeepSeekError
from app.db.database import SessionLocal
from app.db.forest_models import CurriculumImport, ForestJob
from app.document_processing.checkpoints import WorkPending
from app.forest.curriculum import CurriculumError, extract_curriculum
from app.forest.curriculum_processing import CurriculumProcessingError
from app.services.principal_registry import eligible_task_owner, principal_snapshot_is_current
from app.services.task_scheduler import reserve_task_slot
from app.services.worker_leases import maintain_task_lease

WORKER_LEASE_TIMEOUT_SECONDS = 120


def claim_next_forest_job() -> str | None:
    with SessionLocal() as db:
        blocked_owners: set[str] = set()
        while True:
            query = select(ForestJob.id, ForestJob.owner_id).where(
                ForestJob.status == "pending",
                eligible_task_owner(ForestJob),
                ForestJob.kind.in_(("curriculum_import", "notebook_relations")),
            )
            if blocked_owners:
                query = query.where(ForestJob.owner_id.not_in(blocked_owners))
            candidate = db.execute(query.order_by(ForestJob.updated_at, ForestJob.created_at, ForestJob.id)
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
        result = db.execute(update(ForestJob).where(
            ForestJob.id == job_id, ForestJob.status == "pending",
        ).values(status="processing", started_at=datetime.now(UTC),
                 heartbeat_at=datetime.now(UTC), attempt_count=ForestJob.attempt_count + 1,
                 lease_token=str(uuid.uuid4()), error_message=None, finished_at=None))
        db.commit()
        return job_id if result.rowcount == 1 else None


def mark_interrupted_forest_jobs(*, force: bool = False) -> int:
    with SessionLocal() as db:
        query = select(ForestJob).where(ForestJob.status == "processing")
        if not force:
            query = query.where(
                (ForestJob.heartbeat_at.is_(None))
                | (ForestJob.heartbeat_at < datetime.now(UTC) - timedelta(seconds=WORKER_LEASE_TIMEOUT_SECONDS))
            )
        query = query.with_for_update(skip_locked=True)
        jobs = list(db.scalars(query).all())
        recovered = len(jobs)
        for job in jobs:
            now = datetime.now(UTC)
            resumable = principal_snapshot_is_current(db, job.owner_id, job.principal_version)
            job.status = "pending" if resumable else "failed"
            job.error_message = "Worker 租约过期，任务正在重新排队" if resumable else "账户状态已变化，任务已停止"
            job.lease_token = None
            job.heartbeat_at = None
            job.updated_at = now
            job.finished_at = None if resumable else now
            if job.curriculum_import_id:
                record = db.get(CurriculumImport, job.curriculum_import_id)
                if record is not None and record.status not in {"confirmed", "reverted"}:
                    record.status = "pending" if resumable else "failed"
                    record.error_message = None if resumable else job.error_message
        db.commit()
        return recovered


def retry_job(db, job: ForestJob) -> ForestJob:
    if job.kind not in {"curriculum_import", "notebook_relations"}:
        raise CurriculumError("该森林任务类型已退役，请手动建立 Notebook 关系")
    if job.status not in {"failed", "pending"}:
        raise CurriculumError("只有失败的任务可以重试")
    if job.kind == "curriculum_import":
        record = db.get(CurriculumImport, job.curriculum_import_id)
        if record is None or record.status != "failed" or job.status != "failed":
            raise CurriculumError("只有失败且尚未确认的培养方案可以重试")
        changed = db.execute(update(ForestJob).where(
            ForestJob.id == job.id, ForestJob.status == "failed",
        ).values(status="pending", error_message=None, finished_at=None,
                 started_at=None, heartbeat_at=None, updated_at=datetime.now(UTC)))
        reset = db.execute(update(CurriculumImport).where(
            CurriculumImport.id == record.id, CurriculumImport.status == "failed",
        ).values(status="pending", error_message=None))
        if changed.rowcount != 1 or reset.rowcount != 1:
            db.rollback()
            raise CurriculumError("培养方案状态已变化，请刷新后重试")
        db.flush()
        return job
    job.status = "pending"
    job.error_message = None
    job.finished_at = None
    job.heartbeat_at = None
    job.updated_at = datetime.now(UTC)
    db.flush()
    return job


@maintain_task_lease(ForestJob)
def process_forest_job(job_id: str) -> None:
    with SessionLocal() as db:
        job = db.get(ForestJob, job_id)
        if job is None or job.status != "processing":
            return
        attempt = job.attempt_count
        lease_token = job.lease_token
        if not lease_token:
            return
        if job.kind == "notebook_relations":
            from app.forest.notebook_relations import process_notebook_relation_job

            db.close()
            process_notebook_relation_job(job_id)
            return
        try:
            if not principal_snapshot_is_current(db, job.owner_id, job.principal_version):
                db.execute(update(ForestJob).where(
                    ForestJob.id == job_id, ForestJob.status == "processing",
                    ForestJob.attempt_count == attempt, ForestJob.lease_token == lease_token,
                ).values(status="cancelled", error_message="账户状态已变化，任务已停止",
                         lease_token=None, finished_at=datetime.now(UTC), updated_at=datetime.now(UTC)))
                db.commit()
                return
            job.progress = max(job.progress, 5)
            job.heartbeat_at = datetime.now(UTC)
            if job.kind != "curriculum_import":
                raise CurriculumError("该森林任务类型已退役")
            record = db.get(CurriculumImport, job.curriculum_import_id)
            if record is None or record.status not in {"pending", "processing"}:
                raise CurriculumError("培养方案已确认或不存在")
            record.status = "processing"
            db.commit()
            extract_curriculum(db, record, max_new_steps=3)
            if not principal_snapshot_is_current(db, job.owner_id, job.principal_version):
                db.rollback()
                db.execute(update(ForestJob).where(
                    ForestJob.id == job_id, ForestJob.status == "processing",
                    ForestJob.attempt_count == attempt, ForestJob.lease_token == lease_token,
                ).values(status="cancelled", error_message="账户状态已变化，任务已停止",
                         lease_token=None, finished_at=datetime.now(UTC), updated_at=datetime.now(UTC)))
                db.commit()
                return
            guarded = db.execute(update(ForestJob).where(
                ForestJob.id == job_id, ForestJob.status == "processing",
                ForestJob.attempt_count == attempt, ForestJob.lease_token == lease_token,
            ).values(heartbeat_at=datetime.now(UTC), updated_at=datetime.now(UTC)))
            if guarded.rowcount != 1:
                db.rollback()
                return
            db.refresh(job)
            job.status = "completed"
            job.progress = 100
            job.error_message = None
            job.heartbeat_at = datetime.now(UTC)
            job.lease_token = None
            job.finished_at = datetime.now(UTC)
            db.commit()
        except WorkPending:
            now = datetime.now(UTC)
            yielded = db.execute(update(ForestJob).where(
                ForestJob.id == job_id, ForestJob.status == "processing",
                ForestJob.attempt_count == attempt, ForestJob.lease_token == lease_token,
            ).values(status="pending", lease_token=None, heartbeat_at=None,
                     updated_at=now, finished_at=None))
            if yielded.rowcount == 1:
                record.status = 'pending'
                db.commit()
            else:
                db.rollback()
        except Exception as exc:
            db.rollback()
            job = db.scalar(select(ForestJob).where(
                ForestJob.id == job_id, ForestJob.status == "processing",
                ForestJob.attempt_count == attempt, ForestJob.lease_token == lease_token,
            ).with_for_update())
            if job is None:
                return
            if isinstance(exc, (CurriculumError, CurriculumProcessingError)):
                message = str(exc)
            elif isinstance(exc, ValidationError):
                message = "AI 输出格式或来源校验失败，请重试并核对资料"
            elif isinstance(exc, DeepSeekError):
                message = "AI 服务调用失败，请检查模型配置或稍后重试"
            else:
                message = "森林任务处理失败；数据和原文件保留，请检查资料后重试"
            job.status = "failed"
            job.error_message = message
            job.lease_token = None
            job.heartbeat_at = datetime.now(UTC)
            job.finished_at = datetime.now(UTC)
            if job.curriculum_import_id:
                record = db.get(CurriculumImport, job.curriculum_import_id)
                if record is not None and record.status not in {"confirmed", "reverted", "preview"}:
                    record.status = "failed"
                    record.error_message = message
            db.commit()


__all__ = [
    "claim_next_forest_job",
    "mark_interrupted_forest_jobs",
    "process_forest_job",
    "retry_job",
]
