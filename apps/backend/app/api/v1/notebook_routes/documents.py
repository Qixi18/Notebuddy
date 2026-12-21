"""Notebook document HTTP routes; persistence use cases live in services."""
from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.core.ownership import current_owner_id, owned_course, owned_notebook
from app.db.database import get_db
from app.schemas.notebook import BlockSourceRead, NotebookDocumentRead, NotebookDocumentUpdate
from app.services.notebook_document import (
    get_block_sources as get_block_sources_service,
)
from app.services.notebook_document import (
    get_notebook_document as get_notebook_document_service,
)
from app.services.notebook_document import (
    get_notebook_sections as get_notebook_sections_service,
)
from app.services.notebook_document import (
    save_notebook_document_payload,
)

router = APIRouter()


def _guard(db: Session, *, notebook_id: str, course_id: str | None = None) -> None:
    """正文是核心资产：读写与历史都必须先确认归属（ADR-0021）。"""
    owner_id = current_owner_id()
    if course_id is not None:
        owned_course(db, course_id, owner_id)
    owned_notebook(db, notebook_id, owner_id)

@router.get("/notebooks/unbound/{notebook_id}/document", response_model=NotebookDocumentRead)
def get_unbound_document(notebook_id: str, db: Session = Depends(get_db)):
    _guard(db, notebook_id=notebook_id)
    return get_notebook_document_service(db, notebook_id)

@router.put("/notebooks/unbound/{notebook_id}/document", response_model=NotebookDocumentRead)
def put_unbound_document(notebook_id: str, payload: NotebookDocumentUpdate,
                         db: Session = Depends(get_db)):
    _guard(db, notebook_id=notebook_id)
    return save_notebook_document_payload(
        db, notebook_id, payload, refresh_relations=False,
    )


@router.get("/notebooks/{notebook_id}/document", response_model=NotebookDocumentRead)
def get_document_by_id(notebook_id: str, db: Session = Depends(get_db)):
    _guard(db, notebook_id=notebook_id)
    return get_notebook_document_service(db, notebook_id, allow_associated=True)


@router.put("/notebooks/{notebook_id}/document", response_model=NotebookDocumentRead)
def put_document_by_id(notebook_id: str, payload: NotebookDocumentUpdate,
                       db: Session = Depends(get_db)):
    _guard(db, notebook_id=notebook_id)
    return save_notebook_document_payload(
        db, notebook_id, payload, refresh_relations=True, allow_associated=True,
    )

@router.get("/courses/{course_id}/notebooks/{notebook_id}/document", response_model=NotebookDocumentRead)
def get_notebook_document(course_id: str, notebook_id: str, db: Session = Depends(get_db)):
    _guard(db, notebook_id=notebook_id, course_id=course_id)
    return get_notebook_document_service(db, notebook_id, course_id=course_id)

@router.put("/courses/{course_id}/notebooks/{notebook_id}/document", response_model=NotebookDocumentRead)
def put_notebook_document(course_id: str, notebook_id: str, payload: NotebookDocumentUpdate,
                          db: Session = Depends(get_db)):
    _guard(db, notebook_id=notebook_id, course_id=course_id)
    return save_notebook_document_payload(
        db, notebook_id, payload, course_id=course_id, refresh_relations=True,
    )

@router.get("/notebooks/{notebook_id}/blocks/{block_id}/sources",
            response_model=list[BlockSourceRead])
def get_block_sources(notebook_id: str, block_id: str, db: Session = Depends(get_db)):
    _guard(db, notebook_id=notebook_id)
    return get_block_sources_service(db, notebook_id, block_id)

@router.get("/courses/{course_id}/notebooks/{notebook_id}/sections")
def get_notebook_sections(course_id: str, notebook_id: str, db: Session = Depends(get_db)):
    _guard(db, notebook_id=notebook_id, course_id=course_id)
    return get_notebook_sections_service(db, notebook_id, course_id)
