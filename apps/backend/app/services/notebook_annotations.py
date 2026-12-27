"""Independent smart margin notes & user annotations anchored by stable blockId."""

from __future__ import annotations

import json
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import Notebook, NotebookBlockAnnotation, utc_now
from app.notes.document import load_document
from app.notes.index import node_text
from app.notes.store import body_fingerprint
from app.services.errors import ApplicationError
from app.services.resource_scopes import require_notebook


def _serialize_annotation(row: NotebookBlockAnnotation) -> dict[str, Any]:
    try:
        source_ref = json.loads(row.source_ref_json or "{}")
    except ValueError:
        source_ref = {}
    return {
        "id": row.id,
        "notebook_id": row.notebook_id,
        "block_id": row.block_id,
        "anchor_quote": row.anchor_quote,
        "start_offset": row.start_offset,
        "end_offset": row.end_offset,
        "annotation_type": row.annotation_type,
        "side_hint": row.side_hint,
        "body_markdown": row.body_markdown,
        "author_type": row.author_type,
        "base_document_revision": row.base_document_revision,
        "source_ref": source_ref,
        "status": row.status,
        "created_at": row.created_at,
        "updated_at": row.updated_at,
    }


def _find_block_node(doc_content: dict[str, Any], block_id: str) -> dict[str, Any] | None:
    for node in doc_content.get("content") or []:
        if isinstance(node, dict) and (node.get("attrs") or {}).get("blockId") == block_id:
            return node
    return None


def _lock_notebook(db: Session, notebook_id: str) -> Notebook:
    # Serialize anchor changes with write_document and its reconciliation pass.
    notebook = require_notebook(db, notebook_id)
    db.refresh(notebook, with_for_update=True)
    return require_notebook(db, notebook_id)


def _anchor_fingerprint(notebook: Notebook, block_id: str) -> str:
    node = _find_block_node(load_document(notebook.document_json).content, block_id)
    if node is None:
        raise ApplicationError(422, "正文中找不到该段落，请先保存正文并重新选择")
    return body_fingerprint(node)


def list_annotations(db: Session, notebook_id: str, *, include_dismissed: bool = False) -> list[dict[str, Any]]:
    require_notebook(db, notebook_id)
    query = select(NotebookBlockAnnotation).where(NotebookBlockAnnotation.notebook_id == notebook_id)
    if not include_dismissed:
        query = query.where(NotebookBlockAnnotation.status != "dismissed")
    rows = db.scalars(query.order_by(NotebookBlockAnnotation.created_at.asc())).all()
    return [_serialize_annotation(row) for row in rows]


def create_annotation(
    db: Session,
    notebook_id: str,
    *,
    block_id: str,
    body_markdown: str,
    anchor_quote: str = "",
    start_offset: int | None = None,
    end_offset: int | None = None,
    annotation_type: str = "user_note",
    side_hint: str = "auto",
    author_type: str = "user",
    source_ref: dict[str, Any] | None = None,
) -> dict[str, Any]:
    notebook = _lock_notebook(db, notebook_id)
    cleaned_body = body_markdown.strip()
    if not cleaned_body:
        raise ApplicationError(422, "旁注内容不能为空")

    block_id = block_id.strip()
    fingerprint = _anchor_fingerprint(notebook, block_id)

    row = NotebookBlockAnnotation(
        notebook_id=notebook.id,
        block_id=block_id,
        anchor_quote=anchor_quote[:500],
        start_offset=start_offset,
        end_offset=end_offset,
        annotation_type=annotation_type,
        side_hint=side_hint if side_hint in {"left", "right", "auto"} else "auto",
        body_markdown=cleaned_body,
        author_type=author_type if author_type in {"ai", "user"} else "user",
        base_document_revision=notebook.document_revision,
        block_fingerprint=fingerprint,
        source_ref_json=json.dumps(source_ref or {}, ensure_ascii=False),
        status="active",
        created_at=utc_now(),
        updated_at=utc_now(),
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    return _serialize_annotation(row)


def update_annotation(
    db: Session,
    notebook_id: str,
    annotation_id: str,
    *,
    body_markdown: str | None = None,
    side_hint: str | None = None,
    status: str | None = None,
    block_id: str | None = None,
) -> dict[str, Any]:
    notebook = _lock_notebook(db, notebook_id)
    row = db.scalar(
        select(NotebookBlockAnnotation).where(
            NotebookBlockAnnotation.id == annotation_id,
            NotebookBlockAnnotation.notebook_id == notebook_id,
        )
    )
    if row is None:
        raise ApplicationError(404, "旁注不存在")
    if block_id is not None or status == "active":
        target = block_id.strip() if block_id is not None else row.block_id
        row.block_fingerprint = _anchor_fingerprint(notebook, target)
        row.base_document_revision = notebook.document_revision
        if target != row.block_id:
            row.anchor_quote = ""
            row.start_offset = row.end_offset = None
        row.block_id = target
        row.status = "active"
    if body_markdown is not None:
        cleaned = body_markdown.strip()
        if not cleaned:
            raise ApplicationError(422, "旁注内容不能为空")
        row.body_markdown = cleaned
    if side_hint in {"left", "right", "auto"}:
        row.side_hint = side_hint
    if status in {"active", "needs_reanchor", "dismissed"}:
        row.status = status
    row.updated_at = utc_now()
    db.commit()
    db.refresh(row)
    return _serialize_annotation(row)


def delete_annotation(db: Session, notebook_id: str, annotation_id: str) -> dict[str, Any]:
    _lock_notebook(db, notebook_id)
    row = db.scalar(
        select(NotebookBlockAnnotation).where(
            NotebookBlockAnnotation.id == annotation_id,
            NotebookBlockAnnotation.notebook_id == notebook_id,
        )
    )
    if row is None:
        raise ApplicationError(404, "旁注不存在")
    db.delete(row)
    db.commit()
    return {"deleted": True, "id": annotation_id}


def reconcile_annotations_on_save(
    db: Session,
    notebook_id: str,
    content: dict[str, Any],
) -> int:
    """Validate annotation anchors after document saves; mark drifted anchors as needs_reanchor."""
    rows = list(db.scalars(
        select(NotebookBlockAnnotation).where(
            NotebookBlockAnnotation.notebook_id == notebook_id,
            NotebookBlockAnnotation.status.in_(("active", "needs_reanchor")),
        )
    ).all())
    if not rows:
        return 0
    nodes_by_id: dict[str, dict[str, Any]] = {}
    for node in content.get("content") or []:
        if isinstance(node, dict):
            bid = (node.get("attrs") or {}).get("blockId")
            if isinstance(bid, str):
                nodes_by_id[bid] = node

    updated = 0
    for row in rows:
        target = nodes_by_id.get(row.block_id)
        if target is None:
            if row.status != "needs_reanchor":
                row.status = "needs_reanchor"
                updated += 1
            continue
        fp = body_fingerprint(target)
        if row.block_fingerprint == fp:
            if row.status != "active":
                row.status = "active"
                updated += 1
            continue
        quote = (row.anchor_quote or "").strip()
        plain = node_text(target)
        if not quote or quote in plain:
            row.block_fingerprint = fp
            if row.status != "active":
                row.status = "active"
                updated += 1
        else:
            if row.status != "needs_reanchor":
                row.status = "needs_reanchor"
                updated += 1
    return updated
