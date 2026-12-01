"""Verify source passages against the text layer of the original PDF."""

from __future__ import annotations

import re
import unicodedata
from pathlib import Path

from app.document_processing.ir import BlockIR

_MAX_TEXT_CHARS = 12_000_000
_MIN_QUOTE_CHARS = 24


def _normalize(text: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", text).casefold().split())


def verify_pdf_source_pages(path: Path, blocks: list[BlockIR], *, max_pages: int) -> None:
    """Record a physical page only when the passage matches exactly one text layer."""
    candidates = []
    for block in blocks:
        if block.source is None:
            continue
        plain = re.sub(r"^\s*(?:#{1,6}|>|[-*+])\s+", "", block.text)
        quote = _normalize(plain)
        if sum(character.isalnum() for character in quote) >= _MIN_QUOTE_CHARS:
            candidates.append((block.source, quote))
    if not candidates:
        return

    try:
        import pymupdf

        matches: dict[str, int | None] = {}
        text_chars = 0
        with pymupdf.open(path) as pdf:
            if not pdf.is_pdf or pdf.needs_pass or pdf.page_count > max_pages:
                return
            quotes = {quote for _, quote in candidates}
            for number, page in enumerate(pdf, 1):
                text = _normalize(page.get_text(sort=True))
                text_chars += len(text)
                if text_chars > _MAX_TEXT_CHARS:
                    return
                for quote in quotes:
                    if quote in text:
                        matches[quote] = number if quote not in matches else None
                # Once a quote matches two pages, later pages can't make it unique.
                quotes.difference_update(quote for quote, number in matches.items() if number is None)
                if not quotes:
                    return
    except (ImportError, OSError, RuntimeError, ValueError):
        return

    for source, quote in candidates:
        source.original_pdf_page = matches.get(quote)
