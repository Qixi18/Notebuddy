"""Forest domain rules over Notebook body and Notebook relations.

No function here reads or writes a legacy Note body.  Course profiles are
unchanged; counts and relations are derived from Notebook / NotebookSection.
"""

from __future__ import annotations

import hashlib
import json

from sqlalchemy import case, func, or_, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session, aliased

from app.db.models import (
    Course,
    ForestCourseProfile,
    Material,
    Notebook,
    NotebookRelation,
    NotebookSection,
)
from app.forest.relation_reason import clean_model_relation_reason
from app.notes.document import load_document
from app.notes.index import SectionDraft, build_sections


class ForestConflict(ValueError):
    pass


HOME_COURSE_LIMIT = 3


def _learning_count(owner_id: str | None):
    course_owner = Course.owner_id == owner_id if owner_id is not None else Course.owner_id.is_not(None)
    counted = aliased(ForestCourseProfile)
    return (
        select(func.count())
        .select_from(counted)
        .join(Course, Course.id == counted.course_id)
        .where(
            Course.deleted_at.is_(None),
            counted.learning_state == "learning",
            course_owner,
        )
        .scalar_subquery()
    )


def _json_strings(value: str) -> list[str]:
    try:
        decoded = json.loads(value)
    except (TypeError, json.JSONDecodeError):
        return []
    return [item for item in decoded if isinstance(item, str)] if isinstance(decoded, list) else []


def ensure_profile(
    db: Session, course: Course, *, owner_id: str | None = None, auto_home: bool = False,
) -> ForestCourseProfile:
    """Initialize once; a later upload never changes a user's learning state."""
    owner_id = course.owner_id if owner_id is None else owner_id
    if owner_id != course.owner_id:
        raise ValueError("course owner does not match forest profile owner")
    profile = db.get(ForestCourseProfile, course.id)
    if profile is not None:
        return profile
    last_position = db.scalar(
        select(func.max(ForestCourseProfile.position))
        .join(Course, Course.id == ForestCourseProfile.course_id)
        .where(Course.owner_id == owner_id if owner_id is not None else Course.owner_id.is_not(None))
    )
    position = int(last_position) + 1 if last_position is not None else 0
    has_material = (
        db.scalar(
            select(Material.id)
            .join(Notebook, Notebook.id == Material.notebook_id)
            .where(Notebook.course_id == course.id, Notebook.deleted_at.is_(None),
                   Material.deleted_at.is_(None))
            .limit(1)
        )
        is not None
    )
    db.execute(
        insert(ForestCourseProfile)
        .values(
            course_id=course.id,
            position=position,
            learning_state=(
                case((_learning_count(owner_id) < HOME_COURSE_LIMIT, "learning"), else_="planned")
                if has_material or auto_home else "planned"
            ),
        )
        .on_conflict_do_nothing(index_elements=[ForestCourseProfile.course_id])
    )
    return db.get(ForestCourseProfile, course.id, populate_existing=True)


def list_forest_courses(db: Session, owner_id: str | None = None) -> list[dict]:
    course_scope = [Course.owner_id == owner_id] if owner_id is not None else [Course.owner_id.is_not(None)]
    notebook_owner_scope = (
        [or_(Notebook.owner_id == owner_id,
             (Notebook.owner_id.is_(None) & (Course.owner_id == owner_id)))]
        if owner_id is not None else [or_(Notebook.owner_id.is_not(None), Course.owner_id.is_not(None))]
    )
    courses = list(
        db.scalars(
            select(Course).where(Course.deleted_at.is_(None), *course_scope)
            .order_by(Course.created_at, Course.id)
        ).all()
    )
    notebook_counts = dict(
        db.execute(
            select(Notebook.course_id, func.count())
            .join(Course, Course.id == Notebook.course_id)
            .where(Notebook.deleted_at.is_(None), Notebook.course_id.is_not(None), *course_scope, *notebook_owner_scope)
            .group_by(Notebook.course_id)
        ).all()
    )
    section_counts = dict(
        db.execute(
            select(Notebook.course_id, func.count(NotebookSection.id))
            .join(Notebook, Notebook.id == NotebookSection.notebook_id)
            .join(Course, Course.id == Notebook.course_id)
            .where(Notebook.course_id.is_not(None), Notebook.deleted_at.is_(None), *course_scope, *notebook_owner_scope)
            .group_by(Notebook.course_id)
        ).all()
    )
    material_counts = dict(
        db.execute(
            select(Notebook.course_id, func.count(Material.id))
            .join(Material, Material.notebook_id == Notebook.id)
            .join(Course, Course.id == Notebook.course_id)
            .where(Notebook.deleted_at.is_(None), Material.deleted_at.is_(None), *course_scope, *notebook_owner_scope)
            .group_by(Notebook.course_id)
        ).all()
    )
    rows = []
    for course in courses:
        profile = ensure_profile(db, course, owner_id=course.owner_id)
        rows.append(
            {
                "course_id": course.id,
                "name": course.name,
                "semester": profile.semester,
                "level": profile.level,
                "learning_state": profile.learning_state,
                "position": profile.position,
                "revision": profile.revision,
                "note_count": int(section_counts.get(course.id, 0)),
                "section_count": int(section_counts.get(course.id, 0)),
                "notebook_count": int(notebook_counts.get(course.id, 0)),
                "material_count": int(material_counts.get(course.id, 0)),
                "prerequisites": _json_strings(profile.prerequisites_json),
            }
        )
    return sorted(rows, key=lambda row: (row["position"], row["course_id"]))


def update_profile(
    db: Session, course: Course, *, owner_id: str | None = None,
    expected_revision: int, changes: dict,
) -> None:
    owner_id = course.owner_id if owner_id is None else owner_id
    if owner_id != course.owner_id:
        raise ValueError("course owner does not match forest profile owner")
    ensure_profile(db, course, owner_id=owner_id)
    values = dict(changes)
    if "prerequisites" in values:
        values["prerequisites_json"] = json.dumps(values.pop("prerequisites"), ensure_ascii=False)
    values["revision"] = ForestCourseProfile.revision + 1
    criteria = [
        ForestCourseProfile.course_id == course.id,
        ForestCourseProfile.revision == expected_revision,
    ]
    if changes.get("learning_state") == "learning":
        # Keep the count in the write statement: two readers may both have seen
        # the final free slot, but only one writer may claim it.
        criteria.append(or_(
            ForestCourseProfile.learning_state == "learning",
            _learning_count(owner_id) < HOME_COURSE_LIMIT,
        ))
    updated = db.execute(
        update(ForestCourseProfile)
        .where(*criteria)
        .values(**values)
    )
    if updated.rowcount != 1:
        current = db.get(ForestCourseProfile, course.id, populate_existing=True)
        if (
            current is not None
            and current.revision == expected_revision
            and changes.get("learning_state") == "learning"
            and current.learning_state != "learning"
        ):
            raise ForestConflict("首页最多放 3 棵正在学的课程树，请先移出一门课程后重试")
        raise ForestConflict("森林课程信息已被修改，请刷新后重试")


def prepare_course_restore(db: Session, course: Course, *, owner_id: str | None = None) -> None:
    """Restore all course data while keeping an already full home selection."""
    owner_id = course.owner_id if owner_id is None else owner_id
    if owner_id != course.owner_id:
        raise ValueError("course owner does not match forest profile owner")
    ensure_profile(db, course, owner_id=owner_id)
    db.execute(
        update(ForestCourseProfile)
        .where(
            ForestCourseProfile.course_id == course.id,
            ForestCourseProfile.learning_state == "learning",
            _learning_count(owner_id) >= HOME_COURSE_LIMIT,
        )
        .values(learning_state="planned", revision=ForestCourseProfile.revision + 1)
    )


def notebook_relation_display(
    db: Session, relation: NotebookRelation, *, section_cache: dict[str, dict[str, SectionDraft]] | None = None,
) -> dict | None:
    source = db.get(Notebook, relation.source_notebook_id)
    target = db.get(Notebook, relation.target_notebook_id)
    if source is None or target is None or source.deleted_at or target.deleted_at:
        return None
    if source.course_id is None or target.course_id is None or source.course_id == target.course_id:
        return None
    source_course = db.get(Course, source.course_id)
    target_course = db.get(Course, target.course_id)
    if source_course is None or target_course is None or source_course.deleted_at or target_course.deleted_at:
        return None

    cache = section_cache if section_cache is not None else {}

    def section_at(book: Notebook, block_id: str | None) -> SectionDraft | None:
        if block_id is None:
            return None
        if book.id not in cache:
            stored = load_document(book.document_json)
            cache[book.id] = {} if stored.warning else {row.block_id: row for row in build_sections(stored.content)}
        return cache[book.id].get(block_id)

    source_section = section_at(source, relation.source_block_id)
    target_section = section_at(target, relation.target_block_id)
    reason = relation.description or ""
    return {
        "id": relation.id,
        "source_course_id": source.course_id,
        "target_course_id": target.course_id,
        "source_notebook_id": source.id,
        "target_notebook_id": target.id,
        "source_title": source.title,
        "target_title": target.title,
        "source_section_title": (source_section.heading.strip() or None) if source_section else None,
        "target_section_title": (target_section.heading.strip() or None) if target_section else None,
        "source_course_name": source_course.name,
        "target_course_name": target_course.name,
        "_source_owner_id": source.owner_id or source_course.owner_id,
        "_target_owner_id": target.owner_id or target_course.owner_id,
        "relation_type": relation.relation_type,
        "reason": clean_model_relation_reason(reason) if relation.origin == "ai" else reason,
        "importance": relation.importance,
        "created_at": relation.created_at,
        "origin": relation.origin,
        "source_fingerprint": relation.source_fingerprint,
        "target_fingerprint": relation.target_fingerprint,
        "source_block_id": relation.source_block_id,
        "target_block_id": relation.target_block_id,
        "stale": any(
            block_id is not None and (
                section is None or section_relation_fingerprint(section.heading, section.text) != saved
            )
            for section, block_id, saved in (
                (source_section, relation.source_block_id, relation.source_fingerprint),
                (target_section, relation.target_block_id, relation.target_fingerprint),
            )
        ),
    }


def relation_anchor_fingerprint(notebook: Notebook, block_id: str | None) -> str | None:
    if block_id is None:
        return None
    stored = load_document(notebook.document_json)
    if stored.warning:
        return None
    section = next((row for row in build_sections(stored.content) if row.block_id == block_id), None)
    if section is None:
        return None
    return section_relation_fingerprint(section.heading, section.text)


def section_relation_fingerprint(heading: str, text: str) -> str:
    return hashlib.sha256(json.dumps(
        {"heading": heading, "text": text},
        sort_keys=True, ensure_ascii=False, separators=(",", ":"),
    ).encode("utf-8")).hexdigest()
