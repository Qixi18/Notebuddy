"""Notebook revision HTTP adapters; document history use cases live in services."""
from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.core.ownership import current_owner_id, owned_course, owned_notebook
from app.db.database import get_db
from app.schemas.notebook import (
    NotebookDocumentRead,
    NotebookRestoreRequest,
    NotebookRevisionRead,
    NotebookRevisionSummary,
)
from app.services.notebook_document import (
    get_notebook_revision,
    restore_notebook_document_payload,
)
from app.services.notebook_document import (
    list_notebook_revisions as list_notebook_revisions_service,
)

router = APIRouter()


def _guard(db: Session, *, notebook_id: str, course_id: str | None = None) -> None:
    """历史与恢复同样属于核心资产，必须先确认归属（ADR-0021）。"""
    owner_id = current_owner_id()
    if course_id is not None:
        owned_course(db, course_id, owner_id)
    owned_notebook(db, notebook_id, owner_id)


@router.get("/notebooks/{notebook_id}/revisions",
            response_model=list[NotebookRevisionSummary])
def list_unbound_revisions(notebook_id: str, db: Session = Depends(get_db)):
    _guard(db, notebook_id=notebook_id)
    return list_notebook_revisions_service(db, notebook_id)


@router.get("/notebooks/{notebook_id}/revisions/{revision}",
            response_model=NotebookRevisionRead)
def read_unbound_revision(notebook_id: str, revision: int,
                          db: Session = Depends(get_db)):
    _guard(db, notebook_id=notebook_id)
    return get_notebook_revision(db, notebook_id, revision)


@router.post("/notebooks/{notebook_id}/revisions/{revision}/restore",
             response_model=NotebookDocumentRead)
def restore_unbound_revision(notebook_id: str, revision: int,
                             payload: NotebookRestoreRequest,
                             db: Session = Depends(get_db)):
    _guard(db, notebook_id=notebook_id)
    return restore_notebook_document_payload(
        db, notebook_id, revision, payload.expected_revision,
        refresh_relations=True, allow_associated=True,
    )


@router.get("/courses/{course_id}/notebooks/{notebook_id}/revisions",
            response_model=list[NotebookRevisionSummary])
def list_notebook_revisions(course_id: str, notebook_id: str, db: Session = Depends(get_db)):
    _guard(db, notebook_id=notebook_id, course_id=course_id)
    return list_notebook_revisions_service(db, notebook_id, course_id=course_id)


@router.get("/courses/{course_id}/notebooks/{notebook_id}/revisions/{revision}",
            response_model=NotebookRevisionRead)
def read_notebook_revision(course_id: str, notebook_id: str, revision: int,
                           db: Session = Depends(get_db)):
    _guard(db, notebook_id=notebook_id, course_id=course_id)
    return get_notebook_revision(db, notebook_id, revision, course_id=course_id)


@router.post("/courses/{course_id}/notebooks/{notebook_id}/revisions/{revision}/restore",
             response_model=NotebookDocumentRead)
def restore_notebook_revision(course_id: str, notebook_id: str, revision: int,
                              payload: NotebookRestoreRequest, db: Session = Depends(get_db)):
    _guard(db, notebook_id=notebook_id, course_id=course_id)
    return restore_notebook_document_payload(
        db, notebook_id, revision, payload.expected_revision,
        course_id=course_id, refresh_relations=True,
    )
