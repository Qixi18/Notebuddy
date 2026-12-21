"""Multi-source outline preview and incremental supplement planning."""

from __future__ import annotations

from typing import Any

from sqlalchemy.orm import Session

from app.core.ownership import current_owner_id, owned_notebook
from app.db.models import Notebook, NotebookEditSuggestion, utc_now
from app.generation.context import build_snapshot
from app.notes.document import dump_document, load_document
from app.notes.edits import apply_edits, EditRejected
from app.services.errors import ApplicationError
from app.generation.context import GenerationInputError


def _snapshot(db, notebook, asset_ids, source_configs):
    try:
        return build_snapshot(db, notebook, asset_ids, source_configs=source_configs)
    except GenerationInputError as exc:
        raise ApplicationError(422, str(exc)) from exc


ROLE_LABELS: dict[str, str] = {
    "primary_slides": "主线课件",
    "textbook": "教材参考",
    "lecture_notes": "课堂补充",
    "exercises": "例题练习",
    "exam": "考试参考",
    "reading": "扩展阅读",
    "reference": "对照来源",
}


def preview_synthesis_outline(
    db: Session,
    notebook_id: str,
    *,
    asset_ids: list[str],
    source_configs: list[dict[str, Any]] | None = None,
    organization_mode: str = "primary_slides",
) -> dict[str, Any]:
    """Generate a deterministic, editable multi-source outline before running LLM synthesis."""
    owned_notebook(db, notebook_id, current_owner_id())
    notebook = db.get(Notebook, notebook_id)
    assert notebook is not None
    snapshot = _snapshot(db, notebook, asset_ids, source_configs)

    sources = snapshot["sources"]
    primary_sources = [s for s in sources if s.get("role") == organization_mode] or sources[:1]
    supplementary = [s for s in sources if s not in primary_sources]

    outline_sections: list[dict[str, Any]] = []
    for src in primary_sources:
        for sec in src.get("sections") or []:
            sec_title = str(sec.get("title") or "未命名章节").strip()
            matched_supps = []
            for sup in supplementary:
                matched_supps.append({
                    "asset_id": sup["asset_id"],
                    "filename": sup["filename"],
                    "role": sup.get("role", "reference"),
                    "role_label": ROLE_LABELS.get(sup.get("role", "reference"), "参考资料"),
                })
            outline_sections.append({
                "section_id": sec.get("section_id"),
                "title": sec_title,
                "primary_asset_id": src["asset_id"],
                "primary_filename": src["filename"],
                "page_start": sec.get("page_start"),
                "page_end": sec.get("page_end"),
                "supporting_sources": matched_supps,
                "selected": True,
            })

    return {
        "notebook_id": notebook_id,
        "organization_mode": organization_mode,
        "processing_routes": snapshot.get("processing_routes", [snapshot.get("processing_route", "standard")]),
        "source_count": len(sources),
        "sections": outline_sections,
    }


def build_incremental_supplement_plan(
    db: Session,
    notebook_id: str,
    *,
    asset_ids: list[str],
    source_configs: list[dict[str, Any]] | None = None,
    supplement_mode: str = "missing_topics",
) -> dict[str, Any]:
    """Compare incoming sources against existing notebook sections and produce selectable diff proposals."""
    owned_notebook(db, notebook_id, current_owner_id())
    notebook = db.get(Notebook, notebook_id)
    assert notebook is not None
    snapshot = _snapshot(db, notebook, asset_ids, source_configs)
    current = load_document(notebook.document_json)
    doc_nodes = current.content.get("content") or []

    existing_headings: list[dict[str, Any]] = []
    locked_section_ids: set[str] = set()
    current_heading_id: str | None = None
    for node in doc_nodes:
        if not isinstance(node, dict):
            continue
        attrs = node.get("attrs") or {}
        if node.get("type") == "heading":
            current_heading_id = attrs.get("blockId")
            text = "".join(str(c.get("text") or "") for c in (node.get("content") or []) if isinstance(c, dict)).strip()
            existing_headings.append({"block_id": current_heading_id, "title": text})
        if attrs.get("locked") is True and current_heading_id:
            locked_section_ids.add(current_heading_id)

    proposals: list[dict[str, Any]] = []
    for src in snapshot["sources"]:
        role = src.get("role", "reference")
        role_label = ROLE_LABELS.get(role, "补充资料")
        for sec in src.get("sections") or []:
            sec_title = str(sec.get("title") or "").strip()
            blocks = sec.get("blocks") or []
            excerpt = "\n\n".join(str(b.get("text") or "").strip() for b in blocks[:3] if b.get("text")).strip()
            if not excerpt:
                continue
            matched = next(
                (h for h in existing_headings if h["title"] and (h["title"] in sec_title or sec_title in h["title"])),
                None,
            )
            has_locked = bool(matched and matched["block_id"] in locked_section_ids)
            proposals.append({
                "id": f"{src['asset_id'][:8]}-{sec.get('section_id', 'sec')}",
                "source_filename": src["filename"],
                "role_label": role_label,
                "target_heading": matched["title"] if matched else sec_title or "新增补充章节",
                "target_block_id": matched["block_id"] if matched else None,
                "operation": "insert_after_block" if matched else "append",
                "summary": f"基于《{src['filename']}》（{role_label}）补充内容",
                "markdown_preview": excerpt[:1200],
                "has_locked_content": has_locked,
                "default_selected": not has_locked,
                "supplement_mode": supplement_mode,
            })

    return {
        "notebook_id": notebook_id,
        "base_document_revision": notebook.document_revision,
        "revision": notebook.document_revision,
        "proposal_count": len(proposals),
        "proposals": proposals,
    }


def stage_incremental_proposals(
    db: Session,
    notebook_id: str,
    *,
    proposals: list[dict[str, Any]],
    expected_revision: int,
) -> dict[str, Any]:
    """Persist user-selected incremental proposals as a reviewable NotebookEditSuggestion."""
    owned_notebook(db, notebook_id, current_owner_id())
    notebook = db.get(Notebook, notebook_id)
    assert notebook is not None
    operations: list[dict[str, Any]] = []
    if notebook.document_revision != expected_revision:
        raise ApplicationError(409, "笔记已更新，请重新预览")
    for item in proposals:
        op = item.get("operation")
        md = str(item.get("markdown_preview") or "").strip()
        if not md:
            continue
        if op == "insert_after_block" and item.get("target_block_id"):
            operations.append({
                "op": "insert_after_block",
                "block_id": item["target_block_id"],
                "content": md,
            })
        else:
            operations.append({
                "op": "append",
                "content": md,
            })

    import json
    if not operations:
        raise ApplicationError(422, "没有可补充的内容")
    try:
        proposed = apply_edits(load_document(notebook.document_json).content, operations)
    except (EditRejected, ValueError) as exc:
        raise ApplicationError(422, str(exc)) from exc
    suggestion = NotebookEditSuggestion(
        notebook_id=notebook.id,
        base_revision=notebook.document_revision,
        status="pending",
        proposed_document_json=dump_document(proposed),
        rationale=f"增量补充 {len(operations)} 处学习内容",
        ops_json=json.dumps(operations, ensure_ascii=False),
        created_at=utc_now(),
    )
    db.add(suggestion)
    db.commit()
    db.refresh(suggestion)
    return {
        "suggestion_id": suggestion.id,
        "notebook_id": notebook.id,
        "operation_count": len(operations),
        "status": suggestion.status,
    }
