"""Current, Notebook-scoped source passages for a local revision."""
from __future__ import annotations

import json

from sqlalchemy import and_, select, tuple_
from sqlalchemy.orm import Session

from app.ai.notebook_qa import _document_chunks
from app.db.models import (
    Asset,
    DocumentBlock,
    DocumentPage,
    DocumentParseRun,
    Notebook,
    NotebookAsset,
    NotebookBlockSource,
)
from app.document_processing.config import CLOUD_FILE_PARSER
from app.document_processing.ir import SourceSpan
from app.services.errors import ApplicationError


def _owned_runs(notebook_id: str):
    return (select(DocumentParseRun.id, Asset.id)
            .join(Asset, Asset.id == DocumentParseRun.asset_id)
            .join(NotebookAsset, and_(NotebookAsset.asset_id == Asset.id,
                  NotebookAsset.notebook_id == notebook_id, NotebookAsset.role == "source_material",
                  NotebookAsset.is_owner.is_(True), NotebookAsset.detached_at.is_(None)))
            .where(Asset.state == "ready", DocumentParseRun.status == "completed",
                   DocumentParseRun.is_current.is_(True)))


def revision_sources(db: Session, book: Notebook, block_id: str, query: str) -> list[dict]:
    runs = _owned_runs(book.id).subquery()
    linked = db.execute(
        select(DocumentBlock.parse_run_id, DocumentBlock.block_id)
        .join(NotebookBlockSource, NotebookBlockSource.document_block_id == DocumentBlock.id)
        .join(runs, runs.c.id == DocumentBlock.parse_run_id)
        .where(NotebookBlockSource.notebook_id == book.id, NotebookBlockSource.block_id == block_id,
               NotebookBlockSource.status == "active")
        .order_by(DocumentBlock.global_order).limit(8)
    ).all()
    keys = list(dict.fromkeys(tuple(row) for row in linked))
    if len(keys) < 6:
        for chunk in _document_chunks(db, book, query):
            keys.extend((chunk.parse_run_id, item) for item in chunk.document_block_ids)
        keys = list(dict.fromkeys(keys))[:12]
    if not keys:
        return []
    rows = db.execute(
        select(DocumentBlock, DocumentPage.page_number, DocumentParseRun, Asset)
        .join(DocumentPage, DocumentPage.id == DocumentBlock.page_id)
        .join(DocumentParseRun, DocumentParseRun.id == DocumentBlock.parse_run_id)
        .join(Asset, Asset.id == DocumentParseRun.asset_id)
        .join(runs, runs.c.id == DocumentParseRun.id)
        .where(tuple_(DocumentBlock.parse_run_id, DocumentBlock.block_id).in_(keys))
    ).all()
    by_key = {(block.parse_run_id, block.block_id): (block, number, run, asset)
              for block, number, run, asset in rows}
    sources = []
    for key in keys:
        if key not in by_key:
            continue
        block, number, run, asset = by_key[key]
        quote = (block.text or block.latex or "").strip()[:1400]
        if not quote:
            continue
        url = f"/api/v1/notebooks/{book.id}/assets/{asset.id}/content"
        if run.parser_name == CLOUD_FILE_PARSER:
            span = SourceSpan.from_dict(json.loads(block.source_json or "{}"))
            number = span.original_pdf_page if span and asset.extension == ".pdf" else None
        if number and asset.extension == ".pdf":
            url += f"#page={number}"
        sources.append({"id": f"S{len(sources) + 1}", "asset_id": asset.id, "parse_run_id": run.id,
                        "document_block_id": block.block_id, "title": asset.original_name, "quote": quote,
                        "page_number": number, "url": url})
        if len(sources) == 6:
            break
    return sources


def require_current_revision_sources(db: Session, notebook_id: str, operations: list[dict]) -> None:
    expected = {(source["parse_run_id"], source["asset_id"])
                for op in operations if op.get("op") == "replace_selection"
                for source in op.get("sources", [])}
    if not expected:
        return
    query = _owned_runs(notebook_id).where(tuple_(DocumentParseRun.id, Asset.id).in_(expected))
    if {tuple(row) for row in db.execute(query)} != expected:
        raise ApplicationError(409, "修订引用的资料已移除或重新读取，请重新生成建议")
