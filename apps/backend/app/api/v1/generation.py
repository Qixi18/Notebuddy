from __future__ import annotations

from fastapi import APIRouter, Depends, Header, HTTPException, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.identity import ai_endpoint
from app.core.ownership import current_owner_id, owned_notebook
from app.db.database import get_db
from app.db.models import NotebookGenerationJob
from app.schemas.generation import NotebookGenerationCreate, NotebookGenerationJobRead
from app.services.generation_jobs import _job_read
from app.services.generation_jobs import cancel_generation_job as _cancel_generation_job
from app.services.generation_jobs import create_generation_job as _create_generation_job
from app.services.generation_jobs import retry_generation_job as _retry_generation_job
from app.services.resource_ownership import require_visible_assets


def _set_private_cache_headers(response: Response) -> None:
    response.headers["Cache-Control"] = "private, no-store"


router = APIRouter(dependencies=[Depends(_set_private_cache_headers)])


@router.post("/notebooks/{notebook_id}/generation-jobs", response_model=NotebookGenerationJobRead,
             status_code=202)
@ai_endpoint
def create_generation_job(
    notebook_id: str,
    payload: NotebookGenerationCreate,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    db: Session = Depends(get_db),
):
    owned_notebook(db, notebook_id, current_owner_id())
    # 请求体里的 asset_ids 由客户端提供，必须逐个校验归属。
    require_visible_assets(db, list(payload.asset_ids), current_owner_id())
    return _create_generation_job(
        db,
        notebook_id,
        payload.asset_ids,
        idempotency_key,
        style=payload.style,
        custom_instruction=payload.custom_instruction,
    )


@router.get("/notebooks/{notebook_id}/generation-jobs", response_model=list[NotebookGenerationJobRead])
def list_generation_jobs(notebook_id: str, db: Session = Depends(get_db)):
    owned_notebook(db, notebook_id, current_owner_id())
    jobs = db.scalars(select(NotebookGenerationJob).where(
        NotebookGenerationJob.notebook_id == notebook_id,
    ).order_by(NotebookGenerationJob.created_at.desc()).limit(100)).all()
    return [_job_read(db, job) for job in jobs]


@router.get("/notebooks/{notebook_id}/generation-jobs/{job_id}", response_model=NotebookGenerationJobRead)
def get_generation_job(notebook_id: str, job_id: str, db: Session = Depends(get_db)):
    owned_notebook(db, notebook_id, current_owner_id())
    job = db.scalar(select(NotebookGenerationJob).where(
        NotebookGenerationJob.id == job_id,
        NotebookGenerationJob.notebook_id == notebook_id,
    ))
    if job is None:
        raise HTTPException(404, "生成任务不存在")
    return _job_read(db, job)


@router.post("/notebooks/{notebook_id}/generation-jobs/{job_id}/retry",
             response_model=NotebookGenerationJobRead, status_code=202)
@ai_endpoint
def retry_generation_job(notebook_id: str, job_id: str, db: Session = Depends(get_db)):
    owned_notebook(db, notebook_id, current_owner_id())
    return _retry_generation_job(db, notebook_id, job_id)


@router.post("/notebooks/{notebook_id}/generation-jobs/{job_id}/cancel",
             response_model=NotebookGenerationJobRead)
def cancel_generation_job(notebook_id: str, job_id: str, db: Session = Depends(get_db)):
    owned_notebook(db, notebook_id, current_owner_id())
    return _cancel_generation_job(db, notebook_id, job_id)
