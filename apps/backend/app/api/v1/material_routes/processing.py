"""HTTP adapters for Material and Asset processing operations."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.core.identity import ai_endpoint
from app.core.ownership import current_owner_id, owned_material, owned_notebook
from app.db.database import get_db
from app.schemas.api import JobRead
from app.schemas.assets import AssetProcessingJobRead
from app.services.asset_processing import (
    cancel_asset_processing,
    list_notebook_asset_processing_jobs,
    read_asset_processing_budget,
    retry_asset_parse,
    retry_material_parse,
)
from app.services.asset_processing import (
    reparse_material as reparse_material_service,
)
from app.services.resource_ownership import asset_visible_to

router = APIRouter()


def _guard_asset(db: Session, asset_id: str) -> None:
    if current_owner_id() is not None and not asset_visible_to(db, asset_id, current_owner_id()):
        raise HTTPException(status_code=404, detail="resource not found")


@router.post("/materials/{material_id}/retry", response_model=JobRead, status_code=202)
@ai_endpoint
def retry_material(material_id: str, db: Session = Depends(get_db), *, local_parse: bool = False):
    if current_owner_id() is not None:
        owned_material(db, material_id, current_owner_id())
    return retry_material_parse(db, material_id, local_parse=local_parse)


@router.post("/materials/{material_id}/reparse", response_model=JobRead, status_code=202)
@ai_endpoint
def reparse_material_route(material_id: str, db: Session = Depends(get_db)):
    if current_owner_id() is not None:
        owned_material(db, material_id, current_owner_id())
    return reparse_material_service(db, material_id)


@router.post("/assets/{asset_id}/cancel-processing")
def cancel_asset_processing_route(asset_id: str, db: Session = Depends(get_db)):
    _guard_asset(db, asset_id)
    return cancel_asset_processing(db, asset_id)


@router.post(
    "/assets/{asset_id}/parse-retries",
    response_model=AssetProcessingJobRead,
    status_code=202,
)
@ai_endpoint
def retry_asset_parse_route(asset_id: str, db: Session = Depends(get_db)):
    _guard_asset(db, asset_id)
    return retry_asset_parse(db, asset_id)


@router.get("/assets/{asset_id}/processing-budget")
def get_asset_processing_budget(
    asset_id: str, notebook_id: str | None = None, db: Session = Depends(get_db),
):
    _guard_asset(db, asset_id)
    return read_asset_processing_budget(db, asset_id, notebook_id)


@router.get(
    "/notebooks/{notebook_id}/assets/{asset_id}/processing-jobs",
    response_model=list[AssetProcessingJobRead],
)
def list_notebook_asset_jobs(notebook_id: str, asset_id: str, db: Session = Depends(get_db)):
    if current_owner_id() is not None:
        owned_notebook(db, notebook_id, current_owner_id())
    return list_notebook_asset_processing_jobs(db, notebook_id, asset_id)
