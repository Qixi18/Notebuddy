"""Compatibility router composing the Material HTTP subroutes."""

from __future__ import annotations

from fastapi import APIRouter
from sqlalchemy.orm import Session

from app.api.v1.material_routes.assets import router as assets_router
from app.api.v1.material_routes.documents import (
    _document_payload,
    get_asset_document,
    get_document_coverage,
)
from app.api.v1.material_routes.documents import (
    router as documents_router,
)
from app.api.v1.material_routes.materials import router as materials_router
from app.api.v1.material_routes.processing import (
    router as processing_router,
)
from app.api.v1.material_routes.uploads import router as uploads_router
from app.db.models import ProcessingJob
from app.services.asset_processing import (
    reparse_material as reparse_material_service,
)
from app.services.asset_processing import (
    retry_material_parse,
)

__all__ = [
    "_document_payload",
    "get_asset_document",
    "get_document_coverage",
    "reparse_material",
    "retry_material",
    "router",
]

router = APIRouter()
for child_router in (assets_router, documents_router, processing_router, materials_router, uploads_router):
    router.include_router(child_router)


def retry_material(material_id: str, db: Session) -> ProcessingJob:
    return retry_material_parse(db, material_id)


def reparse_material(material_id: str, db: Session) -> ProcessingJob:
    return reparse_material_service(db, material_id)
