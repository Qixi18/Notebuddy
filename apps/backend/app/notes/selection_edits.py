"""Resolve and edit bounded ranges in persisted ProseMirror blocks."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from app.notes.document import document_to_markdown, markdown_to_nodes
from app.notes.store import body_fingerprint

_EDITABLE = {"paragraph", "heading", "blockMath"}


@dataclass(frozen=True)
class Selection:
    siblings: list[dict[str, Any]]
    index: int
    root: dict[str, Any]
    node: dict[str, Any]
    before: str
    prefix: list[dict[str, Any]]
    suffix: list[dict[str, Any]]
    whole_block: bool

    @property
    def inline_replacement(self) -> bool:
        return self.root is not self.node or not self.whole_block or self.node["type"] == "heading"


def _split_inline(nodes: list[dict], offset: int) -> tuple[list[dict], list[dict]]:
    if type(offset) is not int or offset < 0:
        raise ValueError("选区位置不合法")
    prefix = []
    for index, node in enumerate(nodes):
        if offset == 0:
            return prefix, nodes[index:]
        if node["type"] == "text":
            # ProseMirror counts JavaScript UTF-16 units, not Unicode code points.
            encoded = node["text"].encode("utf-16-le")
            size = len(encoded) // 2
            if offset < size:
                try:
                    left = encoded[:offset * 2].decode("utf-16-le")
                    right = encoded[offset * 2:].decode("utf-16-le")
                except UnicodeDecodeError as exc:
                    raise ValueError("选区切开了一个字符，请重新选择") from exc
                return [*prefix, {**node, "text": left}], [{**node, "text": right}, *nodes[index + 1:]]
        else:
            size = 1
        prefix.append(node)
        offset -= size
    if offset != 0:
        raise ValueError("选区超出当前段落，请重新选择")
    return prefix, []


def resolve_selection(nodes: list[dict], block_id: str, start: int | None, end: int | None,
                      path: tuple[int, ...] = ()) -> Selection:
    for index, node in enumerate(nodes):
        if (node.get("attrs") or {}).get("blockId") == block_id:
            break
    else:
        raise ValueError("所选内容块已不可用，请重新选择")
    root = node
    siblings = nodes
    for child_index in path:
        siblings = node.get("content") or []
        if type(child_index) is not int or not 0 <= child_index < len(siblings):
            raise ValueError("所选段落已不可用，请重新选择")
        index = child_index
        node = siblings[index]
    if node["type"] not in _EDITABLE:
        raise ValueError("请选择一个普通段落、标题或独立公式")
    if start is None and end is None:
        if any(child["type"] == "image" for child in node.get("content") or []):
            raise ValueError("请只选择段落里的文字，以保留图片")
        before = document_to_markdown({"type": "doc", "content": [node]}).rstrip("\n")
        return Selection(siblings, index, root, node, before, [], [], True)
    if start is None or end is None or end <= start or node["type"] == "blockMath":
        raise ValueError("选区位置不合法")
    prefix, tail = _split_inline(node.get("content") or [], start)
    chosen, suffix = _split_inline(tail, end - start)
    if any(item["type"] == "image" for item in chosen):
        raise ValueError("请只选择文字或公式，以保留图片")
    before = document_to_markdown({"type": "doc", "content": [{"type": "paragraph", "content": chosen}]}).rstrip("\n")
    return Selection(siblings, index, root, node, before, prefix, suffix, False)


def _contains_unrequested_resource(node: dict) -> bool:
    return (node["type"] == "image"
            or any(mark["type"] == "link" for mark in node.get("marks") or [])
            or any(_contains_unrequested_resource(child) for child in node.get("content") or []))


def replace_selection(nodes: list[dict], operation: dict) -> None:
    chosen = resolve_selection(nodes, operation.get("block_id"), operation.get("start"),
                               operation.get("end"), tuple(operation.get("path") or ()))
    if body_fingerprint(chosen.root) != operation.get("block_fingerprint"):
        raise ValueError("选区所在段落已变化，请重新生成建议")
    replacement = markdown_to_nodes(operation["content"])
    if not replacement or any(_contains_unrequested_resource(node) for node in replacement):
        raise ValueError("建议须包含正文，且不能加入新图片或链接")
    original_type = chosen.node["type"]
    if original_type == "blockMath":
        if len(replacement) != 1 or replacement[0]["type"] != "blockMath":
            raise ValueError("独立公式只能替换为一个独立公式")
        replacement = [{**chosen.node, "attrs": {**chosen.node["attrs"],
                        "latex": replacement[0]["attrs"]["latex"]}}]
    elif chosen.inline_replacement:
        if len(replacement) != 1 or replacement[0]["type"] != "paragraph":
            raise ValueError("局部文字或标题只能替换为一段文字，可包含行内公式")
        replacement = [{**chosen.node, "content": [
            *chosen.prefix, *(replacement[0].get("content") or []), *chosen.suffix,
        ]}]
    else:
        if any(node["type"] in {"heading", "horizontalRule"} for node in replacement):
            raise ValueError("段落修订不能新增章节标题或分隔线")
        replacement[0].setdefault("attrs", {})["blockId"] = operation["block_id"]
    chosen.siblings[chosen.index:chosen.index + 1] = replacement
