"""MarkItDown-inspired pluggable local document parser registry producing DocumentIR."""

from __future__ import annotations

import json
import mimetypes
from abc import ABC, abstractmethod
from dataclasses import dataclass
from pathlib import Path

from app.db.models import Asset
from app.document_processing.ir import BlockIR, DocumentIR, PageIR, SectionIR, SourceSpan

PRIORITY_SPECIFIC = 0.0
PRIORITY_GENERIC = 10.0


@dataclass(frozen=True)
class StreamInfo:
    extension: str
    mimetype: str | None = None
    filename: str | None = None


class BaseDocumentConverter(ABC):
    priority: float = PRIORITY_SPECIFIC

    @abstractmethod
    def accepts(self, path: Path, info: StreamInfo) -> bool:
        raise NotImplementedError

    @abstractmethod
    def convert(self, asset: Asset, path: Path, info: StreamInfo, *, parse_run_id: str) -> DocumentIR:
        raise NotImplementedError


class PptxRichConverter(BaseDocumentConverter):
    """Extracts slide titles, body text, tables, and speaker notes as separate source blocks."""

    priority = PRIORITY_SPECIFIC

    def accepts(self, path: Path, info: StreamInfo) -> bool:
        return info.extension.lower() == ".pptx"

    def convert(self, asset: Asset, path: Path, info: StreamInfo, *, parse_run_id: str) -> DocumentIR:
        from pptx import Presentation

        prs = Presentation(str(path))
        pages: list[PageIR] = []
        sections: list[SectionIR] = []
        global_order = 0
        for idx, slide in enumerate(prs.slides, start=1):
            blocks: list[BlockIR] = []
            slide_title = ""
            for shape in slide.shapes:
                if getattr(shape, "has_text_frame", False):
                    text = "\n".join(
                        p.text.strip() for p in shape.text_frame.paragraphs if p.text.strip()
                    ).strip()
                    if not text:
                        continue
                    is_title = not slide_title and getattr(slide.shapes, "title", None) == shape
                    if is_title:
                        slide_title = text.splitlines()[0][:120]
                    blocks.append(BlockIR(
                        block_id=f"s{idx}-b{len(blocks)}",
                        page_number=idx,
                        order=len(blocks),
                        global_order=global_order,
                        type="heading" if is_title else "paragraph",
                        level=1 if is_title else 0,
                        text=text,
                        source=SourceSpan(asset_id=asset.id, page_number=idx, location_label=f"Slide {idx}"),
                        extraction="native_text",
                    ))
                    global_order += 1
                elif getattr(shape, "has_table", False):
                    rows = [
                        " | ".join(cell.text.strip().replace("\n", " ") for cell in row.cells)
                        for row in shape.table.rows
                    ]
                    table_md = "\n".join(rows).strip()
                    if table_md:
                        blocks.append(BlockIR(
                            block_id=f"s{idx}-t{len(blocks)}",
                            page_number=idx,
                            order=len(blocks),
                            global_order=global_order,
                            type="table",
                            text=table_md,
                            source=SourceSpan(asset_id=asset.id, page_number=idx, location_label=f"Slide {idx}"),
                            extraction="native_text",
                        ))
                        global_order += 1

            if getattr(slide, "has_notes_slide", False) and slide.notes_slide and slide.notes_slide.notes_text_frame:
                note_text = slide.notes_slide.notes_text_frame.text.strip()
                if note_text:
                    blocks.append(BlockIR(
                        block_id=f"s{idx}-notes",
                        page_number=idx,
                        order=len(blocks),
                        global_order=global_order,
                        type="paragraph",
                        text=f"【演讲者备注】{note_text}",
                        source=SourceSpan(asset_id=asset.id, page_number=idx, location_label=f"Slide {idx} Notes"),
                        extraction="native_text",
                    ))
                    global_order += 1

            title = slide_title or f"第 {idx} 页"
            sections.append(SectionIR(
                section_id=f"slide-{idx}",
                order=len(sections),
                title=title,
                level=1,
                page_start=idx,
                page_end=idx,
                block_ids=[b.block_id for b in blocks],
            ))
            pages.append(PageIR(
                page_id=f"p{idx}",
                page_number=idx,
                status="parsed" if blocks else "empty",
                text="\n\n".join(b.text for b in blocks),
                blocks=blocks,
            ))

        return DocumentIR(
            document_id=asset.id,
            asset_id=asset.id,
            parse_run_id=parse_run_id,
            doc_type="pptx",
            file_sha256=asset.sha256,
            parser_name="local-pptx-rich",
            parser_version="1",
            page_count=len(pages),
            pages=pages,
            sections=sections,
        )


class DocxRichConverter(BaseDocumentConverter):
    """Extracts DOCX headings, paragraphs, and tables."""

    priority = PRIORITY_SPECIFIC

    def accepts(self, path: Path, info: StreamInfo) -> bool:
        return info.extension.lower() == ".docx"

    def convert(self, asset: Asset, path: Path, info: StreamInfo, *, parse_run_id: str) -> DocumentIR:
        from docx import Document

        doc = Document(str(path))
        blocks: list[BlockIR] = []
        sections: list[SectionIR] = []
        current_sec_id = "sec-0"
        current_sec_title = asset.original_name
        current_block_ids: list[str] = []

        def flush_section() -> None:
            if current_block_ids:
                sections.append(SectionIR(
                    section_id=current_sec_id,
                    order=len(sections),
                    title=current_sec_title,
                    level=1,
                    page_start=1,
                    page_end=1,
                    block_ids=list(current_block_ids),
                ))

        for para in doc.paragraphs:
            text = para.text.strip()
            if not text:
                continue
            style_name = (para.style.name if para.style else "") or ""
            is_heading = style_name.lower().startswith("heading")
            if is_heading:
                flush_section()
                current_sec_id = f"sec-{len(sections) + 1}"
                current_sec_title = text[:120]
                current_block_ids = []
            bid = f"d-b{len(blocks)}"
            blocks.append(BlockIR(
                block_id=bid,
                page_number=1,
                order=len(blocks),
                global_order=len(blocks),
                type="heading" if is_heading else "paragraph",
                level=1 if is_heading else 0,
                text=text,
                source=SourceSpan(asset_id=asset.id, page_number=1),
                extraction="native_text",
            ))
            current_block_ids.append(bid)

        for table in doc.tables:
            rows = [" | ".join(cell.text.strip().replace("\n", " ") for cell in row.cells) for row in table.rows]
            md = "\n".join(rows).strip()
            if md:
                bid = f"d-t{len(blocks)}"
                blocks.append(BlockIR(
                    block_id=bid,
                    page_number=1,
                    order=len(blocks),
                    global_order=len(blocks),
                    type="table",
                    text=md,
                    source=SourceSpan(asset_id=asset.id, page_number=1),
                    extraction="native_text",
                ))
                current_block_ids.append(bid)

        flush_section()
        return DocumentIR(
            document_id=asset.id,
            asset_id=asset.id,
            parse_run_id=parse_run_id,
            doc_type="docx",
            file_sha256=asset.sha256,
            parser_name="local-docx-rich",
            parser_version="1",
            page_count=1,
            pages=[PageIR(
                page_id="p1",
                page_number=1,
                status="parsed" if blocks else "empty",
                text="\n\n".join(b.text for b in blocks),
                blocks=blocks,
            )],
            sections=sections,
        )


class TextPdfConverter(BaseDocumentConverter):
    """Extracts page-accurate text blocks from text-based PDFs using PyMuPDF."""

    priority = PRIORITY_SPECIFIC

    def accepts(self, path: Path, info: StreamInfo) -> bool:
        return info.extension.lower() == ".pdf"

    def convert(self, asset: Asset, path: Path, info: StreamInfo, *, parse_run_id: str) -> DocumentIR:
        import pymupdf

        pages: list[PageIR] = []
        sections: list[SectionIR] = []
        global_order = 0
        with pymupdf.open(str(path)) as pdf:
            for idx, page in enumerate(pdf, start=1):
                raw_text = (page.get_text("text") or "").strip()
                paras = [p.strip() for p in raw_text.split("\n\n") if p.strip()]
                blocks: list[BlockIR] = []
                for p_text in paras:
                    blocks.append(BlockIR(
                        block_id=f"p{idx}-b{len(blocks)}",
                        page_number=idx,
                        order=len(blocks),
                        global_order=global_order,
                        type="paragraph",
                        text=p_text,
                        source=SourceSpan(asset_id=asset.id, page_number=idx),
                        extraction="native_text",
                    ))
                    global_order += 1
                pages.append(PageIR(
                    page_id=f"p{idx}",
                    page_number=idx,
                    status="parsed" if blocks else "needs_ocr",
                    text=raw_text,
                    blocks=blocks,
                ))
                if blocks:
                    sections.append(SectionIR(
                        section_id=f"page-{idx}",
                        order=len(sections),
                        title=f"第 {idx} 页",
                        level=1,
                        page_start=idx,
                        page_end=idx,
                        block_ids=[b.block_id for b in blocks],
                    ))
        return DocumentIR(
            document_id=asset.id,
            asset_id=asset.id,
            parse_run_id=parse_run_id,
            doc_type="pdf",
            file_sha256=asset.sha256,
            parser_name="local-pymupdf",
            parser_version="1",
            page_count=len(pages),
            pages=pages,
            sections=sections,
        )


class PlainTextMarkdownConverter(BaseDocumentConverter):
    """Handles Markdown, TXT, CSV, and Jupyter Notebook (.ipynb) inputs."""

    priority = PRIORITY_GENERIC

    def accepts(self, path: Path, info: StreamInfo) -> bool:
        return info.extension.lower() in {".md", ".markdown", ".txt", ".csv", ".ipynb"}

    def convert(self, asset: Asset, path: Path, info: StreamInfo, *, parse_run_id: str) -> DocumentIR:
        ext = info.extension.lower()
        raw = path.read_text(encoding="utf-8", errors="replace")
        chunks: list[str] = []
        if ext == ".ipynb":
            try:
                nb = json.loads(raw)
                for cell in nb.get("cells") or []:
                    src = "".join(cell.get("source") or []).strip()
                    if src:
                        ctype = cell.get("cell_type", "code")
                        chunks.append(f"```python\n{src}\n```" if ctype == "code" else src)
            except ValueError:
                chunks = [raw]
        else:
            chunks = [c.strip() for c in raw.split("\n\n") if c.strip()]

        blocks = [
            BlockIR(
                block_id=f"txt-b{i}",
                page_number=1,
                order=i,
                global_order=i,
                type="paragraph",
                text=text,
                source=SourceSpan(asset_id=asset.id, page_number=1),
                extraction="native_text",
            )
            for i, text in enumerate(chunks)
        ]
        sections = [
            SectionIR(
                section_id="sec-1",
                order=0,
                title=asset.original_name,
                level=1,
                page_start=1,
                page_end=1,
                block_ids=[b.block_id for b in blocks],
            )
        ] if blocks else []
        return DocumentIR(
            document_id=asset.id,
            asset_id=asset.id,
            parse_run_id=parse_run_id,
            doc_type=ext.lstrip(".") or "txt",
            file_sha256=asset.sha256,
            parser_name="local-text",
            parser_version="1",
            page_count=1,
            pages=[PageIR(
                page_id="p1",
                page_number=1,
                status="parsed" if blocks else "empty",
                text=raw,
                blocks=blocks,
            )],
            sections=sections,
        )


class DocumentParserRegistry:
    def __init__(self) -> None:
        self._converters: list[BaseDocumentConverter] = []

    def register(self, converter: BaseDocumentConverter) -> None:
        self._converters.insert(0, converter)

    def parse(self, asset: Asset, path: Path, *, parse_run_id: str = "local-run") -> DocumentIR:
        ext = (asset.extension or path.suffix or "").lower()
        mime, _ = mimetypes.guess_type(asset.original_name or path.name)
        info = StreamInfo(extension=ext, mimetype=asset.mime_type or mime, filename=asset.original_name)
        ordered = sorted(self._converters, key=lambda c: c.priority)
        errors: list[str] = []
        for converter in ordered:
            if not converter.accepts(path, info):
                continue
            try:
                return converter.convert(asset, path, info, parse_run_id=parse_run_id)
            except Exception as exc:
                errors.append(f"{converter.__class__.__name__}: {exc}")
        raise RuntimeError("未找到可用的本地解析器" + (f" ({'; '.join(errors)})" if errors else ""))


default_parser_registry = DocumentParserRegistry()
default_parser_registry.register(PlainTextMarkdownConverter())
default_parser_registry.register(TextPdfConverter())
default_parser_registry.register(DocxRichConverter())
default_parser_registry.register(PptxRichConverter())
