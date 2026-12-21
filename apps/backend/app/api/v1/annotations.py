"""Smart margin note / block annotation HTTP routes."""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.db.database import get_db
from app.services.notebook_annotations import (
    create_annotation,
    delete_annotation,
    list_annotations,
    update_annotation,
)

router = APIRouter()

AnnotationType = Literal[
    "ai_concept",
    "ai_derivation",
    "ai_pitfall",
    "ai_quiz",
    "user_note",
    "lecture_note",
    "source_note",
]
SideHint = Literal["left", "right", "auto"]
AuthorType = Literal["ai", "user"]
AnnotationStatus = Literal["active", "needs_reanchor", "dismissed"]


class AnnotationCreateRequest(BaseModel):
    block_id: str = Field(min_length=1, max_length=64)
    body_markdown: str = Field(min_length=1, max_length=4000)
    anchor_quote: str = Field(default="", max_length=500)
    start_offset: int | None = None
    end_offset: int | None = None
    annotation_type: AnnotationType = "user_note"
    side_hint: SideHint = "auto"
    author_type: AuthorType = "user"
    source_ref: dict | None = None


class AnnotationUpdateRequest(BaseModel):
    body_markdown: str | None = Field(default=None, min_length=1, max_length=4000)
    side_hint: SideHint | None = None
    status: AnnotationStatus | None = None
    block_id: str | None = Field(default=None, min_length=1, max_length=64)


@router.get("/notebooks/{notebook_id}/annotations")
def api_list_annotations(
    notebook_id: str,
    include_dismissed: bool = Query(default=False),
    db: Session = Depends(get_db),
) -> list[dict]:
    return list_annotations(db, notebook_id, include_dismissed=include_dismissed)


@router.post("/notebooks/{notebook_id}/annotations", status_code=201)
def api_create_annotation(
    notebook_id: str,
    payload: AnnotationCreateRequest,
    db: Session = Depends(get_db),
) -> dict:
    return create_annotation(
        db,
        notebook_id,
        block_id=payload.block_id,
        body_markdown=payload.body_markdown,
        anchor_quote=payload.anchor_quote,
        start_offset=payload.start_offset,
        end_offset=payload.end_offset,
        annotation_type=payload.annotation_type,
        side_hint=payload.side_hint,
        author_type=payload.author_type,
        source_ref=payload.source_ref,
    )


@router.patch("/notebooks/{notebook_id}/annotations/{annotation_id}")
def api_update_annotation(
    notebook_id: str,
    annotation_id: str,
    payload: AnnotationUpdateRequest,
    db: Session = Depends(get_db),
) -> dict:
    return update_annotation(
        db,
        notebook_id,
        annotation_id,
        body_markdown=payload.body_markdown,
        side_hint=payload.side_hint,
        status=payload.status,
        block_id=payload.block_id,
    )


@router.delete("/notebooks/{notebook_id}/annotations/{annotation_id}")
def api_delete_annotation(
    notebook_id: str,
    annotation_id: str,
    db: Session = Depends(get_db),
) -> dict:
    return delete_annotation(db, notebook_id, annotation_id)
