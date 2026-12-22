"""Unified course resource library HTTP routes."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.db.database import get_db
from app.services.resource_library import (
    check_duplicate_asset,
    create_folder,
    create_tag,
    delete_folder,
    link_asset_to_course,
    link_assets_to_notebook_batch,
    list_course_resources,
    register_version,
    search_course_content,
    set_asset_tags,
    update_course_resource_meta,
)

router = APIRouter()


class DuplicateCheckRequest(BaseModel):
    sha256: str = Field(min_length=64, max_length=64)


class BatchLinkAssetsRequest(BaseModel):
    asset_ids: list[str] = Field(min_length=1, max_length=100)


class CourseAssetLinkRequest(BaseModel):
    display_name: str | None = Field(default=None, max_length=255)
    folder_id: str | None = None


class CourseResourceMetaUpdate(BaseModel):
    display_name: str | None = Field(default=None, max_length=255)
    folder_id: str | None = None
    clear_folder: bool = False


class FolderCreateRequest(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    parent_id: str | None = None


class TagCreateRequest(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    color_key: str = Field(default="sage", max_length=24)


class AssetTagsUpdate(BaseModel):
    tag_ids: list[str] = Field(default_factory=list, max_length=30)


@router.post("/assets/check-duplicate")
def api_check_duplicate_asset(payload: DuplicateCheckRequest, db: Session = Depends(get_db)) -> dict:
    return check_duplicate_asset(db, sha256=payload.sha256)


@router.get("/courses/{course_id}/resources")
def api_list_course_resources(
    course_id: str,
    folder_id: str | None = Query(default=None),
    tag_id: str | None = Query(default=None),
    q: str | None = Query(default=None),
    db: Session = Depends(get_db),
) -> dict:
    return list_course_resources(db, course_id, folder_id=folder_id, tag_id=tag_id, query_text=q)


@router.post("/courses/{course_id}/assets/{asset_id}/link")
def api_link_asset_to_course(
    course_id: str,
    asset_id: str,
    payload: CourseAssetLinkRequest | None = None,
    db: Session = Depends(get_db),
) -> dict:
    return link_asset_to_course(
        db,
        course_id,
        asset_id,
        display_name=payload.display_name if payload else None,
        folder_id=payload.folder_id if payload else None,
    )


@router.patch("/courses/{course_id}/assets/{asset_id}")
def api_update_course_resource_meta(
    course_id: str,
    asset_id: str,
    payload: CourseResourceMetaUpdate,
    db: Session = Depends(get_db),
) -> dict:
    return update_course_resource_meta(
        db,
        course_id,
        asset_id,
        display_name=payload.display_name,
        folder_id=payload.folder_id,
        clear_folder=payload.clear_folder,
    )


@router.post("/notebooks/{notebook_id}/assets/link-batch")
def api_link_assets_batch(
    notebook_id: str,
    payload: BatchLinkAssetsRequest,
    db: Session = Depends(get_db),
) -> dict:
    return link_assets_to_notebook_batch(db, notebook_id, payload.asset_ids)


@router.post("/courses/{course_id}/folders")
def api_create_folder(
    course_id: str,
    payload: FolderCreateRequest,
    db: Session = Depends(get_db),
) -> dict:
    return create_folder(db, course_id, name=payload.name, parent_id=payload.parent_id)


@router.delete("/courses/{course_id}/folders/{folder_id}")
def api_delete_folder(
    course_id: str,
    folder_id: str,
    db: Session = Depends(get_db),
) -> dict:
    return delete_folder(db, course_id, folder_id)


@router.post("/courses/{course_id}/tags")
def api_create_tag(
    course_id: str,
    payload: TagCreateRequest,
    db: Session = Depends(get_db),
) -> dict:
    return create_tag(db, course_id, name=payload.name, color_key=payload.color_key)


@router.put("/courses/{course_id}/assets/{asset_id}/tags")
def api_set_asset_tags(
    course_id: str,
    asset_id: str,
    payload: AssetTagsUpdate,
    db: Session = Depends(get_db),
) -> dict:
    return set_asset_tags(db, course_id, asset_id, payload.tag_ids)


@router.get("/courses/{course_id}/search")
def api_search_course_content(
    course_id: str,
    q: str = Query(default="", max_length=200),
    limit: int = Query(default=30, ge=1, le=100),
    db: Session = Depends(get_db),
) -> dict:
    return search_course_content(db, course_id, query=q, limit=limit)


@router.post("/courses/{course_id}/assets/{parent_id}/versions/{asset_id}")
def api_register_version(course_id: str, parent_id: str, asset_id: str, db: Session = Depends(get_db)):
    return register_version(db, course_id, parent_id, asset_id)
