from __future__ import annotations

from fastapi import APIRouter, Depends, File, Form, UploadFile
from sqlalchemy.orm import Session

from app.core.ownership import (
    current_owner_id,
    deny_unattributable,
    owned_course,
    owned_forest_job,
)
from app.db.database import get_db
from app.schemas.forest_imports import (
    CurriculumConfirm,
    CurriculumImportRead,
    ForestJobRead,
    ForestRelationRatingRequest,
)
from app.services.forest_imports import (
    confirm_curriculum_import,
    create_curriculum_import,
    get_curriculum_import,
    get_forest_job,
    latest_forest_job,
    list_curriculum_imports,
    preview_curriculum_revert,
    rate_forest_relations,
    retry_curriculum_import,
    suggest_forest_relations,
)
from app.services.forest_imports import (
    retry_forest_job as retry_forest_job_use_case,
)
from app.services.forest_imports import (
    revert_curriculum_import as revert_curriculum_import_use_case,
)

router = APIRouter()

IMPORT_DENIED = "多用户模式下暂不提供培养方案导入（实体无归属字段）"
JOB_DENIED = "该森林任务无法归属到当前主体"


def _guard_curriculum(owner_id: str | None) -> None:
    """CurriculumImport 没有 owner 也没有课程挂载：多用户模式下拒绝。"""
    deny_unattributable(owner_id, IMPORT_DENIED)


def _guard_job(db: Session, job_id: str, owner_id: str | None) -> None:
    owned_forest_job(db, job_id, owner_id)


@router.get("/forest/curriculum-imports", response_model=list[CurriculumImportRead])
def list_imports(db: Session = Depends(get_db)):
    _guard_curriculum(current_owner_id())
    return list_curriculum_imports(db)


@router.post("/forest/curriculum-imports", response_model=CurriculumImportRead, status_code=201)
def import_curriculum(
    file: UploadFile | None = File(default=None),
    text: str | None = Form(default=None),
    processing_route: str | None = Form(default=None),
    db: Session = Depends(get_db),
):
    _guard_curriculum(current_owner_id())
    return create_curriculum_import(
        db, text=text, source=file.file if file else None,
        filename=file.filename if file else None, processing_route=processing_route,
    )


@router.get("/forest/curriculum-imports/{import_id}", response_model=CurriculumImportRead)
def get_import(import_id: str, db: Session = Depends(get_db)):
    _guard_curriculum(current_owner_id())
    return get_curriculum_import(db, import_id)


@router.post("/forest/curriculum-imports/{import_id}/retry", response_model=CurriculumImportRead)
def retry_import(import_id: str, db: Session = Depends(get_db)):
    _guard_curriculum(current_owner_id())
    return retry_curriculum_import(db, import_id)


@router.post("/forest/curriculum-imports/{import_id}/confirm")
def confirm_curriculum(import_id: str, payload: CurriculumConfirm, db: Session = Depends(get_db)):
    _guard_curriculum(current_owner_id())
    return confirm_curriculum_import(db, import_id, payload.rows)


@router.get("/forest/curriculum-imports/{import_id}/revert-preview")
def preview_revert(import_id: str, db: Session = Depends(get_db)):
    _guard_curriculum(current_owner_id())
    return preview_curriculum_revert(db, import_id)


@router.post("/forest/curriculum-imports/{import_id}/revert", response_model=CurriculumImportRead)
def revert_curriculum(import_id: str, db: Session = Depends(get_db)):
    _guard_curriculum(current_owner_id())
    return revert_curriculum_import_use_case(db, import_id)


@router.post("/forest/courses/{course_id}/suggest-relations", response_model=ForestJobRead)
def suggest_relations(course_id: str, db: Session = Depends(get_db)):
    owned_course(db, course_id, current_owner_id())
    return suggest_forest_relations(db, course_id)


@router.post("/forest/courses/{course_id}/rank-relations", response_model=ForestJobRead)
def rank_relations(course_id: str, payload: ForestRelationRatingRequest, db: Session = Depends(get_db)):
    owner_id = current_owner_id()
    owned_course(db, course_id, owner_id)
    if payload.target_course_id:
        # 跨课程排序的两个端点都要属于本人。
        owned_course(db, payload.target_course_id, owner_id)
    return rate_forest_relations(db, course_id, payload.target_course_id)


@router.get("/forest/jobs/{job_id}", response_model=ForestJobRead)
def get_job(job_id: str, db: Session = Depends(get_db)):
    _guard_job(db, job_id, current_owner_id())
    return get_forest_job(db, job_id)


@router.get("/forest/courses/{course_id}/latest-job", response_model=ForestJobRead | None)
def get_latest_course_forest_job(course_id: str, db: Session = Depends(get_db)):
    owned_course(db, course_id, current_owner_id())
    return latest_forest_job(db, course_id)


@router.post("/forest/jobs/{job_id}/retry", response_model=ForestJobRead)
def retry_forest_job(job_id: str, db: Session = Depends(get_db)):
    _guard_job(db, job_id, current_owner_id())
    return retry_forest_job_use_case(db, job_id)
