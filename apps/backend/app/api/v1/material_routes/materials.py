"""Material HTTP adapters; queries and compatibility projections live in services."""
from __future__ import annotations

from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.v1.shared import ensure_material
from app.core.config import settings
from app.core.ownership import (
    current_owner_id,
    owned_course,
    owned_material,
    owned_notebook,
)
from app.db.database import get_db
from app.db.models import Material, NotebookAsset, WebSource, utc_now
from app.schemas.api import (
    CoverageRead,
    DeletionPreview,
    JobRead,
    MaterialRead,
    PageEvidenceRead,
    PageRead,
    WebSourceRead,
)
from app.services.coverage import material_coverage
from app.services.deletion import (
    remove_material_from_course as remove_material_from_course_service,
)
from app.services.deletion import restore_material as restore_material_service
from app.services.deletion import soft_delete_material
from app.services.document_reads import (
    get_legacy_material_page_evidence,
    get_legacy_material_pages,
)
from app.services.material_reads import (
    get_latest_material_job as get_latest_material_job_service,
)
from app.services.material_reads import (
    list_course_materials,
    list_notebook_materials,
)
from app.services.material_reads import (
    list_course_notebook_files as list_course_notebook_files_service,
)
from app.services.material_reads import (
    list_course_web_sources as list_course_web_sources_service,
)
from app.services.material_reads import (
    list_deleted_materials as list_deleted_materials_service,
)
from app.services.material_reads import (
    list_material_web_sources as list_material_web_sources_service,
)
from app.services.material_reads import (
    preview_material_deletion as preview_material_deletion_service,
)

router = APIRouter()


def _guard_course(db: Session, course_id: str) -> None:
    owned_course(db, course_id, current_owner_id())


def _guard_notebook(db: Session, notebook_id: str) -> None:
    owned_notebook(db, notebook_id, current_owner_id())


def _guard_material(db: Session, material_id: str) -> None:
    owned_material(db, material_id, current_owner_id())


class CourseNotebookFileRead(BaseModel):
    id: str
    notebook_id: str | None
    notebook_title: str | None
    original_filename: str
    media_type: str
    size_bytes: int
    created_at: datetime
    status: str


class CourseNotebookFilesRead(BaseModel):
    course_id: str
    file_count: int
    total_size_bytes: int
    files: list[CourseNotebookFileRead]


@router.get("/courses/{course_id}/materials", response_model=list[MaterialRead])
def list_materials(course_id: str, db: Session = Depends(get_db)) -> list[Material]:
    _guard_course(db, course_id)
    return list_course_materials(db, course_id)


@router.get("/courses/{course_id}/notebook-files", response_model=CourseNotebookFilesRead)
def list_course_notebook_files(course_id: str, db: Session = Depends(get_db)) -> dict:
    _guard_course(db, course_id)
    return list_course_notebook_files_service(db, course_id)


@router.get("/courses/{course_id}/deleted-materials", response_model=list[MaterialRead])
def list_deleted_materials(course_id: str, db: Session = Depends(get_db)) -> list[Material]:
    _guard_course(db, course_id)
    return list_deleted_materials_service(db, course_id)


@router.get("/materials/{material_id}/deletion-preview", response_model=DeletionPreview)
def preview_material_deletion(material_id: str, db: Session = Depends(get_db)) -> dict:
    _guard_material(db, material_id)
    return preview_material_deletion_service(db, material_id)


@router.delete("/materials/{material_id}", response_model=DeletionPreview)
def delete_material(material_id: str, db: Session = Depends(get_db)) -> dict:
    _guard_material(db, material_id)
    return soft_delete_material(db, ensure_material(db, material_id))


@router.post("/materials/{material_id}/restore", response_model=MaterialRead)
def restore_material(material_id: str, db: Session = Depends(get_db)) -> Material:
    _guard_material(db, material_id)
    return restore_material_service(db, material_id)


@router.get("/notebooks/{notebook_id}/files", response_model=list[MaterialRead])
def list_notebook_files(notebook_id: str, db: Session = Depends(get_db)) -> list[Material]:
    _guard_notebook(db, notebook_id)
    return list_notebook_materials(db, notebook_id)


@router.get("/materials/{material_id}/pages", response_model=list[PageRead])
def list_material_pages(material_id: str, db: Session = Depends(get_db)) -> list[dict]:
    _guard_material(db, material_id)
    return get_legacy_material_pages(db, material_id)


@router.get("/materials/{material_id}/pages/{page_number}/evidence",
            response_model=PageEvidenceRead)
def get_page_evidence(material_id: str, page_number: int,
                      db: Session = Depends(get_db)) -> dict:
    _guard_material(db, material_id)
    return get_legacy_material_page_evidence(db, material_id, page_number)


@router.get("/materials/{material_id}/coverage", response_model=CoverageRead)
def get_material_coverage(material_id: str, db: Session = Depends(get_db)) -> dict:
    _guard_material(db, material_id)
    return material_coverage(db, material_id)


@router.get("/materials/{material_id}/latest-job", response_model=JobRead)
def get_latest_material_job(material_id: str, db: Session = Depends(get_db)) -> JobRead:
    _guard_material(db, material_id)
    return get_latest_material_job_service(db, material_id)


@router.get("/courses/{course_id}/web-sources", response_model=list[WebSourceRead])
def list_course_web_sources(course_id: str, db: Session = Depends(get_db)) -> list[WebSource]:
    _guard_course(db, course_id)
    return list_course_web_sources_service(db, course_id)


@router.get("/materials/{material_id}/web-sources", response_model=list[WebSourceRead])
def list_material_web_sources(material_id: str, db: Session = Depends(get_db)) -> list[WebSource]:
    _guard_material(db, material_id)
    return list_material_web_sources_service(db, material_id)


@router.get("/materials/{material_id}/download")
def download_material(material_id: str, db: Session = Depends(get_db)) -> FileResponse:
    _guard_material(db, material_id)
    material = ensure_material(db, material_id)
    file_path = settings.originals_dir / material.stored_filename
    if not file_path.is_file():
        raise HTTPException(status_code=404, detail="原始文件不存在")
    return FileResponse(
        path=file_path,
        filename=material.original_filename,
        media_type=material.media_type or "application/octet-stream",
    )


@router.delete("/courses/{course_id}/materials/{material_id}")
def remove_material_from_course(
    course_id: str,
    material_id: str,
    unlink_notebooks: bool = False,
    db: Session = Depends(get_db),
) -> dict:
    _guard_course(db, course_id)
    _guard_material(db, material_id)
    return remove_material_from_course_service(
        db, course_id, ensure_material(db, material_id), unlink_notebooks=unlink_notebooks,
    )


@router.post("/notebooks/{notebook_id}/materials/{material_id}/link")
def link_material_to_notebook(
    notebook_id: str, material_id: str, db: Session = Depends(get_db),
) -> dict:
    _guard_notebook(db, notebook_id)
    _guard_material(db, material_id)
    material = ensure_material(db, material_id)
    asset_id = material.asset_id or material.id
    existing = db.scalar(
        select(NotebookAsset).where(
            NotebookAsset.notebook_id == notebook_id,
            NotebookAsset.asset_id == asset_id,
            NotebookAsset.role == "source_material",
        )
    )
    if existing is None:
        db.add(NotebookAsset(
            notebook_id=notebook_id,
            asset_id=asset_id,
            role="source_material",
            is_owner=False,
            created_at=utc_now(),
        ))
        db.commit()
    elif existing.detached_at is not None:
        existing.detached_at = None
        db.commit()
    return {"notebook_id": notebook_id, "material_id": material_id, "asset_id": asset_id, "linked": True}
