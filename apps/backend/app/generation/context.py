"""Build the immutable generation input snapshot from Document IR.

The snapshot records ParseRun identity and IR fingerprints so a job can be
audited and retried, and carries section/block structure instead of a flat
page-concatenated string.
"""

from __future__ import annotations

import json
from typing import Any

from sqlalchemy.orm import Session

from app.core.config import settings
from app.db.models import Asset, Notebook
from app.document_processing.ir import QualityReport
from app.document_processing.service import current_run, load_ir
from app.notes.document import load_document
from app.notes.index import node_text


class GenerationInputError(RuntimeError):
    def __init__(self, message: str, *, code: str = "generation_input_invalid",
                 details: list[dict] | None = None) -> None:
        super().__init__(message)
        self.code = code
        self.details = details or []


def build_snapshot(
    db: Session,
    notebook: Notebook,
    asset_ids: list[str],
    *,
    source_configs: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    config_by_asset = {
        str(cfg["asset_id"]): cfg
        for cfg in (source_configs or [])
        if isinstance(cfg, dict) and cfg.get("asset_id")
    }
    if len(config_by_asset) != len(source_configs or []) or set(config_by_asset) - set(asset_ids):
        raise GenerationInputError("资料配置重复或与所选文件不符")
    sources: list[dict[str, Any]] = []
    failures: list[dict] = []
    for asset_id in asset_ids:
        asset = db.get(Asset, asset_id)
        if asset is None:
            failures.append({"asset_id": asset_id, "code": "asset_missing",
                             "message": "资料资源不存在"})
            continue
        try:
            sources.append(_source_snapshot(db, asset, source_config=config_by_asset.get(asset_id)))
        except GenerationInputError as exc:
            failures.append({"asset_id": asset_id, "code": exc.code, "message": str(exc)})
    if failures:
        message = "部分资料尚不能用于生成：" + "；".join(item["message"] for item in failures)
        code = failures[0]["code"] if len(failures) == 1 else "generation_input_invalid"
        raise GenerationInputError(message, code=code, details=failures)
    routes = sorted({source["processing_route"] for source in sources})
    # Cross-route synthesis is supported: pick llm provider if any source uses llm, else first available.
    route = "llm" if "llm" in routes else (routes[0] if routes else "standard")
    provider = next((s.get("provider", {}) for s in sources if s.get("processing_route") == route and s.get("provider")), {})
    if not provider and sources:
        provider = sources[0].get("provider", {})
    current = load_document(notebook.document_json)
    return {
        "notebook_id": notebook.id,
        "notebook_title": notebook.title,
        "base_document_revision": notebook.document_revision,
        "current_document": current.content,
        "current_outline": current_outline(current.content),
        "sources": sources,
        "generator": settings.notebook_generator,
        "processing_route": route,
        "processing_routes": routes,
        "provider": provider,
        "batch_chars": settings.generation_batch_chars,
        "created_for_assets": list(asset_ids),
    }


def _page_in_ranges(page_number: int | None, ranges: list[list[int]] | None) -> bool:
    if not ranges:
        return True
    if page_number is None:
        return False
    return any(len(r) == 2 and r[0] <= page_number <= r[1] for r in ranges)


def _source_snapshot(
    db: Session,
    asset: Asset,
    *,
    source_config: dict[str, Any] | None = None,
) -> dict[str, Any]:
    run = current_run(db, asset.id)
    if run is None:
        raise GenerationInputError(
            f"{asset.original_name} 还没有完成的解析版本", code="parse_missing",
        )
    try:
        quality = QualityReport.from_dict(json.loads(run.quality_json or "{}"))
    except (TypeError, ValueError):
        quality = QualityReport()
    if not quality.generation_allowed:
        raise GenerationInputError(
            quality.generation_block_reason or f"{asset.original_name} 解析质量不足，不能生成正文",
            code="parse_quality_insufficient",
        )
    document = load_ir(db, run)
    page_ranges = (source_config or {}).get("page_ranges")
    role = (source_config or {}).get("role") or "reference"
    sections = []
    selected_sections = (source_config or {}).get("section_ids") or []
    if page_ranges and any(end > document.page_count for _, end in page_ranges):
        raise GenerationInputError(f"{asset.original_name} 页码超出范围，共 {document.page_count} 页")
    for section in document.sections:
        if selected_sections and section.section_id not in selected_sections:
            continue
        blocks = []
        for block in document.section_blocks(section):
            if not _page_in_ranges(block.page_number, page_ranges):
                continue
            blocks.append(_block_payload(block, full=asset.processing_route == 'llm'))
        if (selected_sections or page_ranges) and not blocks:
            continue
        sections.append({
            "section_id": section.section_id,
            "title": section.title,
            "level": section.level,
            "page_start": section.page_start,
            "page_end": section.page_end,
            "blocks": blocks,
        })
    if not sections and (selected_sections or (page_ranges and document.sections)):
        raise GenerationInputError(f"{asset.original_name} 所选范围没有可用内容")
    if not sections:
        # A document without sections still needs a stable grouping.
        blocks = [_block_payload(block, full=asset.processing_route == 'llm') for block in document.all_blocks() if block.searchable_text() and _page_in_ranges(block.page_number, page_ranges)]
        if page_ranges and not blocks:
            raise GenerationInputError("所选页码没有可用内容")
        sections = [{
            "section_id": "sec-1", "title": asset.original_name, "level": 0,
            "page_start": 1, "page_end": max(1, document.page_count), "blocks": blocks,
        }]
    return {
        "asset_id": asset.id,
        "name": asset.original_name,
        "filename": asset.original_name,
        "role": role,
        "page_ranges": page_ranges or [],
        "mime_type": asset.mime_type,
        "doc_type": document.doc_type,
        "page_count": document.page_count,
        "parse_run_id": run.id,
        "ir_fingerprint": run.fingerprint,
        "parser": f"{run.parser_name}@{run.parser_version}",
        "quality": quality.to_dict(),
        "processing_route": json.loads(run.config_json or '{}').get('processing_route', 'standard'),
        "provider": json.loads(run.config_json or '{}').get('provider', {}),
        "sections": sections,
    }


def _block_payload(block, *, full: bool = False) -> dict[str, Any]:
    # Both routes retain all evidence. Standard IR is split before persistence;
    # old immutable runs remain intact and oversized output fails explicitly.
    table = None
    if block.table:
        table = {
            "rows": [list(row) for row in block.table.rows],
            "header_rows": block.table.header_rows,
        }
    figure = None
    if block.figure:
        figure = {
            "kind": block.figure.kind,
            "description": block.figure.description,
            "nodes": list(block.figure.nodes),
            "edges": list(block.figure.edges),
            "latex": block.figure.latex,
            "uncertain": block.figure.uncertain,
            "evidence_ref": block.block_id if block.figure.image_key else None,
        }
    return {
        "block_id": block.block_id,
        "page_number": block.page_number,
        "type": block.type,
        "text": block.text,
        "latex": block.latex,
        "table": table,
        "figure": figure,
        "confidence": block.confidence,
        "warnings": block.warnings[:5],
    }


def current_outline(content: dict[str, Any]) -> list[dict[str, Any]]:
    outline: list[dict[str, Any]] = []
    for node in content.get("content") or []:
        if not isinstance(node, dict) or node.get("type") != "heading":
            continue
        attrs = node.get("attrs") or {}
        outline.append({
            "block_id": attrs.get("blockId"),
            "level": attrs.get("level") or 1,
            "heading": node_text(node).strip()[:300],
        })
    return outline


def current_section_texts(content: dict[str, Any]) -> dict[str, str]:
    """Normalized heading -> following text, used for duplicate avoidance."""

    result: dict[str, str] = {}
    current: str | None = None
    for node in content.get("content") or []:
        if not isinstance(node, dict):
            continue
        if node.get("type") == "heading":
            current = _normalize(node_text(node))
            result.setdefault(current, "")
        elif current is not None:
            result[current] = f"{result[current]}\n{node_text(node)}".strip()
    return result


def _normalize(text: str) -> str:
    return " ".join(text.split()).casefold()


def block_chars(block: dict[str, Any]) -> int:
    total = len(block.get("text") or "")
    table = block.get("table")
    if table:
        total += sum(len(" ".join(row)) for row in table.get("rows") or [])
    figure = block.get("figure")
    if figure:
        total += len(figure.get("description") or "") + len(" ".join(figure.get("nodes") or []))
    return total
