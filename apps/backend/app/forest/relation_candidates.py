"""Rebuildable relation candidates from current Notebook body sections only."""

from __future__ import annotations

import hashlib
import json
import re
from collections import deque
from collections.abc import Collection

from app.db.models import Course, Notebook
from app.forest.service import active_placements, section_relation_fingerprint
from app.notes.document import load_document
from app.notes.index import build_sections

_MAX_SECTIONS_PER_SIDE = 24
RELATION_EXCERPT_CHARS = 640


def _tokens(value: str) -> set[str]:
    words = set(re.findall(r"[a-zA-Z0-9]+", value.casefold()))
    for group in re.findall(r"[\u4e00-\u9fff]+", value):
        words.update(group[index:index + 2] for index in range(max(1, len(group) - 1)))
    return words


def body_sections(db, *, owner_id: str, full: bool = False, preferred_course_id: str | None = None) -> list[dict]:
    # Pick one placement per notebook so a shared body cannot be its own target.
    rows = db.execute(
        active_placements(Notebook, Course.id, Course.name)
        .where(Notebook.owner_id == owner_id, Course.owner_id == owner_id)
        .distinct(Notebook.id)
        .order_by(Notebook.id, (Course.id == preferred_course_id).desc(),
                  (Course.id == Notebook.course_id).desc(), Course.id)
    )
    result = []
    for book, course_id, course_name in rows:
        stored = load_document(book.document_json)
        if stored.warning:
            continue
        for section in build_sections(stored.content):
            if not section.text.strip() and (not full or not section.heading.strip()):
                continue
            result.append({
                "notebook_id": book.id, "course_id": course_id,
                "course_name": course_name, "notebook_title": book.title,
                "block_id": section.block_id, "title": section.heading or book.title,
                "excerpt": section.text if full else section.text[:RELATION_EXCERPT_CHARS],
                "revision": book.document_revision,
                "fingerprint": section_relation_fingerprint(section.heading, section.text),
            })
    return result


def _terms(rows: list[dict]) -> set[str]:
    words: set[str] = set()
    for row in rows:
        words.update(_tokens(row["title"]))
        words.update(_tokens(row["excerpt"]))
    return words


def _select_sections(rows: list[dict], reference: set[str], preferred_blocks: Collection[str] = ()) -> list[dict]:
    def rank(row: dict) -> tuple:
        heading = _tokens(row["title"])
        body = _tokens(row["excerpt"])
        return (row["block_id"] not in preferred_blocks,
                -len(heading & reference), -len(body & reference) / max(1, len(body)),
                row["notebook_id"], row["block_id"])

    by_notebook: dict[str, deque[dict]] = {}
    for row in sorted(rows, key=rank):
        by_notebook.setdefault(row["notebook_id"], deque()).append(row)

    # Consider the best section of each notebook before taking further sections.
    pending = deque(by_notebook.values())
    selected = []
    while pending and len(selected) < _MAX_SECTIONS_PER_SIDE:
        sections = pending.popleft()
        selected.append(sections.popleft())
        if sections:
            pending.append(sections)
    return selected


def candidate_snapshots(db, course_id: str, *, owner_id: str, notebook_id: str | None = None,
                        processing_route: str = 'standard', preferred_source_blocks: Collection[str] = ()) -> dict:
    rows = body_sections(db, owner_id=owner_id, preferred_course_id=course_id, full=processing_route == 'llm')
    source = [row for row in rows if row["course_id"] == course_id
              and (notebook_id is None or row["notebook_id"] == notebook_id)]
    target = [row for row in rows if row["course_id"] != course_id]
    if processing_route == 'llm':
        for prefix, group in (('s', source), ('t', target)):
            for index, row in enumerate(group):
                row['key'] = f'{prefix}{index}'
        return {'sources': source, 'targets': target, 'processing_route': 'llm'}
    # Candidate ranking is a bounded model input, never a substitute body.
    # Its complete chosen identities/fingerprints are persisted with the job.
    source = _select_sections(source, _terms(target), preferred_source_blocks)
    target = _select_sections(target, _terms(source))
    for prefix, group in (("s", source), ("t", target)):
        for index, row in enumerate(group):
            row["key"] = f"{prefix}{index}"
    return {"sources": source, "targets": target, "candidate_policy": "notebook-round-robin-v1"}


def snapshot_fingerprint(snapshot: dict) -> str:
    return hashlib.sha256(json.dumps(snapshot, ensure_ascii=False, sort_keys=True,
                                     separators=(",", ":")).encode("utf-8")).hexdigest()
