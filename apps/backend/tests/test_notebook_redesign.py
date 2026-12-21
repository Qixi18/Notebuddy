"""Unit tests covering NoteBuddy five-batch redesign contracts (schema, locks, fingerprint, parser registry)."""

from __future__ import annotations

from pathlib import Path

import pytest

from app.db.models import Asset
from app.document_processing.registry import default_parser_registry
from app.notes.document import DocumentValidationError, normalize_document, validate_document
from app.notes.edits import EditRejected, apply_edits
from app.notes.store import body_fingerprint


def test_document_schema_supports_toggle_mermaid_semantic_callouts_and_locked() -> None:
    raw = {
        "type": "doc",
        "content": [
            {
                "type": "callout",
                "attrs": {"blockId": "c-def", "tone": "definition", "title": "定义 1.1", "locked": True},
                "content": [{"type": "paragraph", "content": [{"type": "text", "text": "随机变量"}]}],
            },
            {
                "type": "toggle",
                "attrs": {"blockId": "t-proof", "title": "查看证明过程", "kind": "proof", "defaultOpen": False},
                "content": [{"type": "paragraph", "content": [{"type": "text", "text": "证明略"}]}],
            },
            {
                "type": "mermaid",
                "attrs": {
                    "blockId": "d-1",
                    "diagramType": "flowchart",
                    "title": "随机变量分类",
                    "source": "flowchart TD\nA[随机变量] --> B[离散型]",
                    "caption": "核心结构",
                },
            },
        ],
    }
    validated = validate_document(normalize_document(raw))
    assert len(validated["content"]) == 3
    assert validated["content"][2]["type"] == "mermaid"


def test_body_fingerprint_ignores_locked_flag() -> None:
    unlocked = {
        "type": "paragraph",
        "attrs": {"blockId": "p-1"},
        "content": [{"type": "text", "text": "重要公式推导"}],
    }
    locked = {
        "type": "paragraph",
        "attrs": {"blockId": "p-1", "locked": True},
        "content": [{"type": "text", "text": "重要公式推导"}],
    }
    assert body_fingerprint(unlocked) == body_fingerprint(locked)


def test_apply_edits_blocks_ai_rewrite_on_locked_block_and_allows_insert_after_block() -> None:
    doc = {
        "type": "doc",
        "content": [
            {"type": "heading", "attrs": {"blockId": "h-1", "level": 1}, "content": [{"type": "text", "text": "第一章"}]},
            {"type": "paragraph", "attrs": {"blockId": "p-locked", "locked": True}, "content": [{"type": "text", "text": "受保护推导"}]},
        ],
    }
    with pytest.raises(EditRejected, match="已锁定"):
        apply_edits(doc, [{"op": "replace_section", "anchor": "第一章", "content": "覆写内容"}])

    updated = apply_edits(doc, [{"op": "insert_after_block", "block_id": "p-locked", "content": "新增例题补充"}])
    assert len(updated["content"]) == 3


def test_mermaid_empty_source_is_rejected() -> None:
    bad = {
        "type": "doc",
        "content": [
            {"type": "mermaid", "attrs": {"blockId": "d-bad", "diagramType": "flowchart", "source": "   "}},
        ],
    }
    with pytest.raises(DocumentValidationError):
        validate_document(bad)


def test_local_parser_registry_parses_markdown_to_document_ir(tmp_path: Path) -> None:
    md_file = tmp_path / "lecture.md"
    md_file.write_text("# 概率论\n\n随机变量是将样本空间映射到实数的函数。", encoding="utf-8")
    asset = Asset(
        id="asset-test-1",
        source_type="user_upload",
        media_type="document",
        mime_type="text/markdown",
        extension=".md",
        original_name="lecture.md",
        storage_key="originals/lecture.md",
        byte_size=md_file.stat().st_size,
    )
    ir = default_parser_registry.parse(asset, md_file)
    assert ir.doc_type == "md"
    assert len(ir.pages) == 1
    assert len(ir.pages[0].blocks) == 2
