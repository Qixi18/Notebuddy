"""HTTP adapters for source uploads and Notebook upload batches."""

from __future__ import annotations

from pathlib import Path

from fastapi import APIRouter, Body, Depends, File, Form, Header, UploadFile
from sqlalchemy.orm import Session

from app.api.v1.material_routes.common import asset_read
from app.core.config import settings
from app.core.identity import ai_endpoint
from app.core.ownership import current_owner_id, owned_course, owned_notebook
from app.db.database import get_db
from app.schemas.api import UploadMaterialResponse
from app.schemas.assets import AssetUploadRead
from app.schemas.generation import NotebookUploadBatchComplete
from app.services.asset_uploads import (
    upload_course_material,
    upload_notebook_asset,
    upload_notebook_file,
)
from app.services.notebook_generation_inputs import (
    complete_upload_batch,
    get_upload_batch_status,
    list_upload_batch_statuses,
)

router = APIRouter()


def _guard_notebook(db: Session, notebook_id: str) -> None:
    owned_notebook(db, notebook_id, current_owner_id())


def _guard_course(db: Session, course_id: str) -> None:
    owned_course(db, course_id, current_owner_id())


@router.post("/notebooks/{notebook_id}/assets", response_model=AssetUploadRead, status_code=201)
@ai_endpoint
async def upload_notebook_asset_route(
    notebook_id: str,
    file: UploadFile = File(...),
    upload_batch_id: str | None = Header(default=None, alias="X-Upload-Batch-ID"),
    db: Session = Depends(get_db),
):
    filename = file.filename or "upload"
    _guard_notebook(db, notebook_id)
    is_document = Path(filename).suffix.lower() in settings.allowed_extensions
    image_data = None if is_document else await file.read(20 * 1024 * 1024 + 1)
    result = upload_notebook_asset(
        db, notebook_id=notebook_id, filename=filename, source=file.file,
        image_data=image_data, media_type=file.content_type,
        upload_batch_id=upload_batch_id,
    )
    job = result.job
    return {
        "asset": asset_read(result.asset, "source_material", notebook_id),
        "upload_batch_id": result.upload_batch_id,
        "processing_job": ({
            "id": job.id, "asset_id": job.asset_id, "status": job.status,
            "attempt_count": job.attempt_count, "error_code": job.error_code,
            "error_message": job.error_message, "created_at": job.created_at,
            "finished_at": job.finished_at,
        } if job else None),
    }


@router.post("/notebooks/{notebook_id}/upload-batches/{batch_id}/complete")
def complete_notebook_upload_batch(
    notebook_id: str,
    batch_id: str,
    payload: NotebookUploadBatchComplete | None = Body(default=None),
    db: Session = Depends(get_db),
):
    _guard_notebook(db, notebook_id)
    if payload is None:
        return complete_upload_batch(db, notebook_id, batch_id)
    return complete_upload_batch(
        db,
        notebook_id,
        batch_id,
        auto_generate=payload.auto_generate,
        style=payload.style,
        custom_instruction=payload.custom_instruction,
    )


@router.get("/notebooks/{notebook_id}/upload-batches/{batch_id}")
def get_notebook_upload_batch(
    notebook_id: str, batch_id: str, db: Session = Depends(get_db),
):
    _guard_notebook(db, notebook_id)
    return get_upload_batch_status(db, notebook_id, batch_id)


@router.get("/notebooks/{notebook_id}/upload-batches")
def list_notebook_upload_batches(notebook_id: str, db: Session = Depends(get_db)):
    _guard_notebook(db, notebook_id)
    return list_upload_batch_statuses(db, notebook_id)


@router.post("/courses/{course_id}/materials", response_model=UploadMaterialResponse, status_code=201)
@ai_endpoint
def upload_material_route(
    course_id: str,
    file: UploadFile = File(...),
    lecture_title: str = Form(...),
    topic_title: str = Form(default=""),
    local_parse: bool = Form(default=False),
    allow_duplicate: bool = Form(default=False),
    notebook_id: str | None = Form(default=None),
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    upload_batch_id: str | None = Header(default=None, alias="X-Upload-Batch-ID"),
    db: Session = Depends(get_db),
) -> UploadMaterialResponse:
    _guard_course(db, course_id)
    if notebook_id is not None:
        # 课程上传允许指定 Notebook；该 Notebook 也必须属于同一主体。
        _guard_notebook(db, notebook_id)
    result = upload_course_material(
            db, course_id=course_id, source=file.file,
            filename=file.filename or "upload", lecture_title=lecture_title,
            topic_title=topic_title, media_type=file.content_type,
            notebook_id=notebook_id, allow_duplicate=allow_duplicate, local_parse=local_parse,
            idempotency_key=idempotency_key, upload_batch_id=upload_batch_id,
        )
    return UploadMaterialResponse(
        material=result.material, job=result.job,
        upload_batch_id=result.upload_batch_id,
    )


@router.post(
    "/notebooks/{notebook_id}/files",
    response_model=UploadMaterialResponse,
    status_code=201,
)
@ai_endpoint
def upload_notebook_file_route(
    notebook_id: str,
    file: UploadFile = File(...),
    lecture_title: str = Form(default=""),
    topic_title: str = Form(default=""),
    local_parse: bool = Form(default=False),
    allow_duplicate: bool = Form(default=False),
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    upload_batch_id: str | None = Header(default=None, alias="X-Upload-Batch-ID"),
    db: Session = Depends(get_db),
) -> UploadMaterialResponse:
    filename = file.filename or "upload"
    _guard_notebook(db, notebook_id)
    result = upload_notebook_file(
            db, notebook_id=notebook_id, source=file.file, filename=filename,
            lecture_title=lecture_title or filename or "资料", topic_title=topic_title,
            media_type=file.content_type, allow_duplicate=allow_duplicate, local_parse=local_parse,
            idempotency_key=idempotency_key, upload_batch_id=upload_batch_id,
        )
    return UploadMaterialResponse(
        material=result.material, job=result.job,
        upload_batch_id=result.upload_batch_id,
    )
