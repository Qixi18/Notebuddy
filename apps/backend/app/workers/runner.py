"""Single local database-backed worker; the API never executes material jobs."""

from __future__ import annotations

import logging
import os
import signal
import time
import uuid
from contextlib import contextmanager, nullcontext
from datetime import UTC, datetime, timedelta
from pathlib import Path

from sqlalchemy import or_, select, update

from app.core.config import settings
from app.core.settings_store import DeepSeekWorkerSettings, SettingsWriteError
from app.db.database import SessionLocal
from app.db.migrate import migrate_database
from app.db.models import (
    Asset,
    AssetProcessingJob,
    Material,
    NotebookGenerationJob,
    ProcessingJob,
)
from app.db.pg_check import check_postgresql_database
from app.forest.jobs import (
    claim_next_forest_job,
    mark_interrupted_forest_jobs,
    process_forest_job,
)
from app.notes.assets import collect_detached_assets
from app.notes.attachments import (
    prune_deleted_notebook_directories,
    prune_stray_attachment_files,
    prune_unreferenced_attachments,
)
from app.services.account_claim import claim_next_account_claim, reconcile_account_claim
from app.services.account_deletion import (
    claim_next_account_deletion,
    expire_old_anonymous_accounts,
    process_account_deletion,
)
from app.services.image_assets import reconcile_staged_images
from app.services.notebook_generation_inputs import coordinate_generation_inputs
from app.services.principal_registry import eligible_task_owner, principal_snapshot_is_current
from app.services.task_scheduler import reserve_task_slot
from app.services.uploads import reconcile_staged_document_assets
from app.workers.asset_worker import claim_next_asset_job, process_asset_job
from app.workers.material_worker import process_material
from app.workers.notebook_generation_worker import (
    claim_next_generation_job,
    process_generation_job,
)

STOP = False
ATTACHMENT_CLEANUP_INTERVAL = 60 * 60
logger = logging.getLogger(__name__)
_material_jobs_since_forest = 0
_material_jobs_since_asset = 0
_jobs_since_generation = 0
FOREST_CHECK_INTERVAL = 3
GENERATION_COORDINATION_INTERVAL = 1.0
WORKER_LEASE_TIMEOUT_SECONDS = 120
_last_generation_coordination = 0.0


def _stop(*_: object) -> None:
    global STOP
    STOP = True


def prepare_worker_database() -> None:
    """Apply local SQLite migrations or fail closed on a stale PostgreSQL schema."""
    if settings.is_sqlite:
        migrate_database()
    else:
        check_postgresql_database()


def mark_interrupted_jobs(*, force: bool = False) -> int:
    """Requeue expired task leases, fencing the previous worker attempt."""
    with SessionLocal() as db:
        stale_before = datetime.now(UTC) - timedelta(seconds=WORKER_LEASE_TIMEOUT_SECONDS)
        query = select(ProcessingJob).where(ProcessingJob.status == "processing")
        if not force:
            query = query.where(or_(ProcessingJob.heartbeat_at.is_(None), ProcessingJob.heartbeat_at < stale_before))
        query = query.with_for_update(skip_locked=True)
        jobs = list(db.scalars(query).all())
        recovered = len(jobs)
        for job in jobs:
            now = datetime.now(UTC)
            resumable = principal_snapshot_is_current(db, job.owner_id, job.principal_version)
            job.status = "pending" if resumable else "cancelled"
            job.error_code = "lease_expired" if resumable else "principal_changed"
            job.error_message = "Worker 租约过期，任务正在重新排队" if resumable else "账户状态已变化，任务已停止"
            job.lease_token = None
            job.heartbeat_at = None
            job.updated_at = now
            job.finished_at = None if resumable else now
            material = db.get(Material, job.material_id)
            if material is not None and not resumable:
                material.status = "failed"
        image_query = select(AssetProcessingJob).where(AssetProcessingJob.status == "processing")
        if not force:
            image_query = image_query.where(AssetProcessingJob.updated_at < stale_before)
        image_query = image_query.with_for_update(skip_locked=True)
        image_jobs = db.scalars(image_query).all()
        recovered += len(image_jobs)
        for job in image_jobs:
            now = datetime.now(UTC)
            resumable = principal_snapshot_is_current(db, job.owner_id, job.principal_version)
            job.status = "pending" if resumable else "cancelled"
            job.error_code = "lease_expired" if resumable else "principal_changed"
            job.error_message = "Worker 租约过期，图片解析正在重新排队" if resumable else "账户状态已变化，图片任务已停止"
            job.lease_token = None
            job.updated_at = now
            job.finished_at = None if resumable else now
        generation_query = select(NotebookGenerationJob).where(
            NotebookGenerationJob.status.in_(("processing", "cancel_requested")),
        )
        if not force:
            generation_query = generation_query.where(NotebookGenerationJob.updated_at < stale_before)
        generation_query = generation_query.with_for_update(skip_locked=True)
        generation_jobs = db.scalars(generation_query).all()
        recovered += len(generation_jobs)
        for job in generation_jobs:
            cancelled = job.status == "cancel_requested"
            resumable = not cancelled and principal_snapshot_is_current(db, job.owner_id, job.principal_version)
            job.status = "pending" if resumable else "cancelled"
            job.error_code = "lease_expired" if resumable else ("cancelled" if cancelled else "principal_changed")
            job.error_message = "Worker 租约过期，生成任务正在重新排队" if resumable else (
                "生成已取消" if cancelled else "账户状态已变化，生成已停止"
            )
            job.lease_token = None
            job.updated_at = datetime.now(UTC)
            job.finished_at = None if resumable else job.updated_at
            if not resumable:
                from app.services.notebook_generation_inputs import cancel_generation_inputs

                cancel_generation_inputs(db, job.id)
        db.commit()
        return recovered


def claim_next_job() -> str | None:
    """Atomic status transition prevents two runners from taking one pending row."""
    with SessionLocal() as db:
        blocked_owners: set[str] = set()
        while True:
            query = select(ProcessingJob.id, ProcessingJob.owner_id).where(
                ProcessingJob.status == "pending",
                eligible_task_owner(ProcessingJob),
            ).join(Material, Material.id == ProcessingJob.material_id)
            if blocked_owners:
                query = query.where(ProcessingJob.owner_id.not_in(blocked_owners))
            candidate = db.execute(query.outerjoin(Asset, Asset.id == Material.asset_id)
              .where(or_(Material.asset_id.is_(None), Asset.state == "ready"))
              .order_by(ProcessingJob.updated_at, ProcessingJob.created_at, ProcessingJob.id)
              .with_for_update(of=ProcessingJob, skip_locked=True).limit(1)).first()
            if candidate is None:
                return None
            candidate_id, owner_id = candidate
            admission = reserve_task_slot(db, owner_id)
            if admission is None:
                db.rollback()
                return None
            if admission:
                break
            db.rollback()
            blocked_owners.add(owner_id)
        now = datetime.now(UTC)
        claimed = db.execute(
            update(ProcessingJob)
            .where(ProcessingJob.id == candidate_id, ProcessingJob.status == "pending")
            .values(
                status="processing", phase="parse", started_at=now,
                heartbeat_at=now, attempt_count=ProcessingJob.attempt_count + 1,
                lease_token=str(uuid.uuid4()),
                error_code=None, error_message=None, finished_at=None,
            )
        )
        db.commit()
        return candidate_id if claimed.rowcount == 1 else None


def run_once() -> bool:
    global _material_jobs_since_forest, _material_jobs_since_asset, _jobs_since_generation
    global _last_generation_coordination
    now = time.monotonic()
    with SessionLocal() as db:
        deletion_id = claim_next_account_deletion(db)
    if deletion_id is not None:
        process_account_deletion(deletion_id)
        return True
    with SessionLocal() as db:
        claim_id = claim_next_account_claim(db)
        db.rollback()
    if claim_id is not None:
        reconcile_account_claim(claim_id)
        return True
    if now - _last_generation_coordination >= GENERATION_COORDINATION_INTERVAL:
        try:
            with SessionLocal() as db:
                coordinate_generation_inputs(db)
        except Exception:
            logger.exception("Notebook generation input coordination failed")
        _last_generation_coordination = now
    if _jobs_since_generation >= 3:
        generation_id = claim_next_generation_job()
        if generation_id is not None:
            _jobs_since_generation = 0
            process_generation_job(generation_id)
            return True
    if _material_jobs_since_asset >= 3:
        asset_job_id = claim_next_asset_job()
        if asset_job_id is not None:
            _material_jobs_since_asset = 0
            process_asset_job(asset_job_id)
            return True
    # A steady material queue must not indefinitely delay forest work.
    if _material_jobs_since_forest >= FOREST_CHECK_INTERVAL:
        forest_job_id = claim_next_forest_job()
        if forest_job_id is not None:
            _material_jobs_since_forest = 0
            process_forest_job(forest_job_id)
            return True
    job_id = claim_next_job()
    if job_id is None:
        asset_job_id = claim_next_asset_job()
        if asset_job_id is not None:
            _material_jobs_since_asset = 0
            process_asset_job(asset_job_id)
            return True
        generation_id = claim_next_generation_job()
        if generation_id is not None:
            _jobs_since_generation = 0
            process_generation_job(generation_id)
            return True
        forest_job_id = claim_next_forest_job()
        if forest_job_id is None:
            return False
        _material_jobs_since_forest = 0
        process_forest_job(forest_job_id)
        return True
    _material_jobs_since_forest += 1
    _material_jobs_since_asset += 1
    _jobs_since_generation += 1
    process_material(job_id)
    return True


@contextmanager
def exclusive_runner_lock(path: Path):
    """An OS lock prevents a second runner from treating a live job as interrupted."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a+b") as handle:
        if handle.tell() == 0:
            handle.write(b"1")
            handle.flush()
        handle.seek(0)
        if os.name == "nt":
            import msvcrt

            try:
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            except OSError as exc:
                raise RuntimeError("Material worker is already running") from exc
            try:
                yield
            finally:
                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
        else:
            import fcntl

            try:
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError as exc:
                raise RuntimeError("Material worker is already running") from exc
            try:
                yield
            finally:
                fcntl.flock(handle, fcntl.LOCK_UN)


def main() -> None:
    provider_settings = DeepSeekWorkerSettings()
    prepare_worker_database()
    signal.signal(signal.SIGINT, _stop)
    signal.signal(signal.SIGTERM, _stop)
    # SQLite's file-backed worker mode is intentionally single-process. Shared
    # PostgreSQL workers coordinate through SKIP LOCKED leases in the task tables.
    runner_guard = exclusive_runner_lock(settings.data_dir / "worker.lock") if settings.is_sqlite else nullcontext()
    with runner_guard:
        mark_interrupted_jobs(force=settings.is_sqlite)
        mark_interrupted_forest_jobs(force=settings.is_sqlite)
        next_attachment_cleanup = 0.0
        next_anonymous_expiration = 0.0
        next_task_lease_recovery = time.monotonic() + 15.0
        while not STOP:
            if time.monotonic() >= next_task_lease_recovery:
                try:
                    mark_interrupted_jobs()
                    mark_interrupted_forest_jobs()
                except Exception:
                    logger.exception("Expired worker lease recovery failed")
                next_task_lease_recovery = time.monotonic() + 15.0
            if time.monotonic() >= next_anonymous_expiration:
                try:
                    with SessionLocal() as db:
                        expire_old_anonymous_accounts(db)
                except Exception:
                    logger.exception("Anonymous account retention cleanup failed")
                next_anonymous_expiration = time.monotonic() + 60 * 60
            if time.monotonic() >= next_attachment_cleanup:
                try:
                    with SessionLocal() as db:
                        reconcile_staged_images(db)
                        reconcile_staged_document_assets(db)
                        collect_detached_assets(db)
                        prune_unreferenced_attachments(db)
                        prune_deleted_notebook_directories(db)
                        prune_stray_attachment_files(db)
                except Exception:
                    logger.exception("Notebook attachment cleanup failed")
                next_attachment_cleanup = time.monotonic() + ATTACHMENT_CLEANUP_INTERVAL
            try:
                provider_settings.refresh()
            except (OSError, SettingsWriteError):
                logger.warning("Could not refresh the DeepSeek settings; retrying later")
            if not run_once():
                time.sleep(0.5)


if __name__ == "__main__":
    main()
