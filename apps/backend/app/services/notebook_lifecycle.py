"""Notebook lifecycle application rules shared by delete endpoints."""
from __future__ import annotations

from datetime import UTC, datetime

from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from app.core.ownership import NOT_FOUND_DETAIL, current_owner_id, notebook_owner_id
from app.db.models import (
    AssetProcessingJob,
    Course,
    Material,
    Notebook,
    NotebookCourse,
    NotebookGenerationJob,
    NotebookSection,
    ProcessingJob,
)
from app.notes.notebook import default_notebook, list_course_notebooks, notebook_outline
from app.services.deletion import DeletionConflict, permanently_delete_notebook
from app.services.errors import ApplicationError
from app.services.notebook_order import reorder_notebook as reorder_notebook_service
from app.services.principal_registry import principal_execution_snapshot
from app.services.resource_scopes import require_notebook


def list_unbound_notebooks(db: Session) -> list[Notebook]:
    return list(db.scalars(select(Notebook).where(
        Notebook.deleted_at.is_(None),
        ~select(NotebookCourse.notebook_id).join(Course, Course.id == NotebookCourse.course_id).where(
            NotebookCourse.notebook_id == Notebook.id, Course.deleted_at.is_(None),
        ).exists(),
    ).order_by(Notebook.created_at.desc(), Notebook.id)).all())


def get_course_notebooks(db: Session, course_id: str) -> list[Notebook]:
    _active_course(db, course_id)
    return list_course_notebooks(db, course_id)


def get_unbound_notebook(db: Session, notebook_id: str) -> Notebook:
    return require_notebook(db, notebook_id, unbound=True)


def get_notebook_by_id(db: Session, notebook_id: str) -> Notebook:
    return require_notebook(db, notebook_id)


def list_deleted_notebooks(db: Session) -> list[Notebook]:
    return list(db.scalars(select(Notebook).where(
        Notebook.deleted_at.is_not(None),
    ).order_by(Notebook.deleted_at.desc())).all())


def get_notebook_outline(db: Session, course_id: str, notebook_id: str | None = None):
    course = _active_course(db, course_id)
    if notebook_id is None:
        book = default_notebook(db, course, create=False)
        if book is None:
            raise ApplicationError(404, "此课程尚无笔记本，请先新建笔记本")
    else:
        book = require_notebook(db, notebook_id, course_id=course_id)
    return notebook_outline(db, course, book)


def reorder_notebook_outline(
    db: Session, course_id: str, notebook_id: str | None,
    material_ids: list[str], expected_order_revision: int,
):
    course = _active_course(db, course_id)
    if notebook_id is None:
        book = default_notebook(db, course, create=False)
        if book is None:
            raise ApplicationError(404, "此课程尚无笔记本，请先新建笔记本")
    else:
        book = require_notebook(db, notebook_id, course_id=course_id)
    reorder_notebook_service(db, book, material_ids, expected_order_revision)
    return notebook_outline(db, course, book)


def permanently_delete_notebook_service(db: Session, notebook_id: str) -> None:
    notebook = db.get(Notebook, notebook_id)
    if notebook is None or notebook.deleted_at is None:
        raise ApplicationError(404, "回收站中没有这篇笔记")
    try:
        permanently_delete_notebook(db, notebook)
    except DeletionConflict as exc:
        raise ApplicationError(409, str(exc)) from exc


def create_unbound_notebook(
    db: Session, title: str, owner_id: str | None = None,
    course_ids: list[str] | None = None,
) -> Notebook:
    verified_owner, _ = principal_execution_snapshot(db)
    if verified_owner is not None:
        owner_id = verified_owner
    normalized = title.strip()
    if not normalized:
        raise ApplicationError(422, "笔记名称不能为空")
    book = Notebook(course_id=None, title=normalized, tree_slot=0, is_default=False, owner_id=owner_id)
    db.add(book)
    db.flush()
    for course_id in course_ids or []:
        course = _active_course(db, course_id)
        _require_same_owner(db, book, course)
        slot, active_count = _reserve_course_notebook_slots(db, course_id)
        revision = course.notebook_order_revision + 1
        db.execute(update(Course).where(Course.id == course_id).values(
            notebook_order_revision=revision,
        ))
        db.add(NotebookCourse(
            notebook_id=book.id, course_id=course_id, tree_slot=slot,
            display_order=slot, order_revision=revision,
            is_default=active_count == 0,
        ))
        if book.course_id is None:
            book.course_id = course_id
            book.tree_slot = book.display_order = slot
            book.order_revision = revision
            book.is_default = active_count == 0
        from app.forest.notebook_relations import enqueue_notebook_relations
        enqueue_notebook_relations(db, course_id, notebook_id=book.id)
    db.commit()
    db.refresh(book)
    return book


def rename_notebook(
    db: Session, notebook_id: str, title: str, *, course_id: str | None = None,
    allow_associated: bool = False,
) -> Notebook:
    book = db.get(Notebook, notebook_id)
    if (book is None or book.deleted_at is not None
            or (course_id is None and not allow_associated and book.course_id is not None)
            or (course_id is not None and db.get(NotebookCourse, (notebook_id, course_id)) is None)):
        raise ApplicationError(404, "笔记不存在")
    if course_id is not None:
        _active_course(db, course_id)
    normalized = title.strip()
    if not normalized:
        raise ApplicationError(422, "笔记本名称不能为空")
    book.title = normalized
    db.commit()
    db.refresh(book)
    return book


def _active_course(db: Session, course_id: str) -> Course:
    course = db.get(Course, course_id)
    if course is None or course.deleted_at is not None:
        raise ApplicationError(404, "课程不存在")
    return course


def _require_same_owner(db: Session, book: Notebook, target: Course | None) -> None:
    owner_id = notebook_owner_id(db, book)
    request_owner_id = current_owner_id()
    if request_owner_id is not None and owner_id != request_owner_id:
        raise ApplicationError(404, NOT_FOUND_DETAIL)
    if target is not None and target.owner_id != owner_id:
        raise ApplicationError(404, NOT_FOUND_DETAIL)


def _reserve_course_notebook_slots(db: Session, course_id: str) -> tuple[int, int]:
    """Lock the course and allocate after historical slots, counting only active books for defaults."""
    locked = db.execute(update(Course).where(
        Course.id == course_id, Course.deleted_at.is_(None),
    ).values(notebook_order_revision=Course.notebook_order_revision))
    if locked.rowcount != 1:
        raise ApplicationError(404, "课程不存在")
    active_count, last_slot = db.execute(select(
        func.count(NotebookCourse.notebook_id).filter(Notebook.deleted_at.is_(None)),
        func.max(NotebookCourse.tree_slot),
    ).select_from(NotebookCourse).join(Notebook, Notebook.id == NotebookCourse.notebook_id)
      .where(NotebookCourse.course_id == course_id)).one()
    return (0 if last_slot is None else last_slot + 1), active_count


def _ensure_course_default(db: Session, course_id: str, excluding_ids: list[str] | None = None) -> None:
    has_default = db.scalar(select(NotebookCourse.notebook_id).join(Notebook, Notebook.id == NotebookCourse.notebook_id).where(
        NotebookCourse.course_id == course_id,
        Notebook.deleted_at.is_(None),
        NotebookCourse.is_default.is_(True),
    ).limit(1))
    if has_default is not None:
        return
    candidates = select(NotebookCourse).join(Notebook, NotebookCourse.notebook_id == Notebook.id).where(
        NotebookCourse.course_id == course_id,
        Notebook.deleted_at.is_(None),
    )
    if excluding_ids:
        candidates = candidates.where(Notebook.id.not_in(excluding_ids))
    replacement = db.scalar(candidates.order_by(NotebookCourse.display_order, NotebookCourse.notebook_id).limit(1))
    if replacement is not None:
        replacement.is_default = True
        book = db.get(Notebook, replacement.notebook_id)
        if book is not None and book.course_id == course_id:
            book.is_default = True


def bind_notebook(db: Session, notebook_id: str, course_id: str) -> Notebook:
    course = _active_course(db, course_id)
    book = db.get(Notebook, notebook_id)
    if book is None or book.deleted_at is not None:
        raise ApplicationError(404, "笔记不存在")
    _require_same_owner(db, book, course)
    if db.get(NotebookCourse, (notebook_id, course_id)) is not None:
        raise ApplicationError(409, "笔记已经属于该课程")
    slot, active_count = _reserve_course_notebook_slots(db, course_id)
    revision = course.notebook_order_revision + 1
    db.execute(update(Course).where(Course.id == course_id).values(notebook_order_revision=revision))
    db.add(NotebookCourse(notebook_id=notebook_id, course_id=course_id, tree_slot=slot,
                          display_order=slot, order_revision=revision, is_default=active_count == 0))
    if book.course_id is None:
        book.course_id = course_id
        book.tree_slot = slot
        book.display_order = slot
        book.order_revision = revision
        book.is_default = active_count == 0
    db.flush()
    db.execute(update(NotebookSection).where(NotebookSection.notebook_id == notebook_id)
               .values(course_id=course_id))
    from app.forest.notebook_relations import enqueue_notebook_relations
    enqueue_notebook_relations(db, course_id, notebook_id=notebook_id)
    db.commit()
    db.refresh(book)
    return book


def associate_notebook(db: Session, notebook_id: str, course_id: str) -> Notebook:
    """Add a course placement while preserving the notebook's other placements."""
    course = _active_course(db, course_id)
    book = db.get(Notebook, notebook_id)
    if book is None or book.deleted_at is not None:
        raise ApplicationError(404, "笔记不存在")
    _require_same_owner(db, book, course)
    if db.get(NotebookCourse, (notebook_id, course_id)) is not None:
        raise ApplicationError(409, "笔记已经属于该课程")
    slot, active_count = _reserve_course_notebook_slots(db, course_id)
    revision = course.notebook_order_revision + 1
    db.execute(update(Course).where(Course.id == course_id).values(notebook_order_revision=revision))
    db.add(NotebookCourse(notebook_id=notebook_id, course_id=course_id, tree_slot=slot,
                          display_order=slot, order_revision=revision, is_default=active_count == 0))
    if book.course_id is None:
        book.course_id, book.tree_slot = course_id, slot
        book.display_order, book.order_revision = slot, revision
        book.is_default = active_count == 0
    db.flush()
    from app.forest.notebook_relations import enqueue_notebook_relations
    enqueue_notebook_relations(db, course_id, notebook_id=notebook_id)
    db.commit()
    db.refresh(book)
    return book


def unbind_notebook(db: Session, notebook_id: str) -> Notebook:
    book = db.get(Notebook, notebook_id)
    if book is None or book.deleted_at is not None:
        raise ApplicationError(404, "笔记不存在")
    return _legacy_move(db, book, None)


def _legacy_move(db: Session, book: Notebook, course_id: str | None, *, commit: bool = True) -> Notebook:
    if len(_active_links(db, book.id)) > 1:
        raise ApplicationError(409, "此笔记关联多门课程，请使用管理课程标签")
    return set_notebook_associations(db, book.id, [course_id] if course_id else [], commit=commit)


def _active_links(db: Session, notebook_id: str):
    return db.scalars(select(NotebookCourse).join(Course, Course.id == NotebookCourse.course_id).where(
        Course.deleted_at.is_(None), NotebookCourse.notebook_id == notebook_id,
    )).all()


def remove_notebook_association(db: Session, notebook_id: str, course_id: str) -> Notebook:
    """Remove one course placement and retain the notebook and remaining placements."""
    course = _active_course(db, course_id)
    book = db.get(Notebook, notebook_id)
    if book is None or book.deleted_at is not None:
        raise ApplicationError(404, "笔记不存在")
    _require_same_owner(db, book, course)
    link = db.get(NotebookCourse, (notebook_id, course_id))
    if link is None:
        raise ApplicationError(404, "笔记不属于该课程")
    db.delete(link)
    db.flush()
    if book.course_id == course_id:
        remaining = db.scalar(
            select(NotebookCourse).join(Course, Course.id == NotebookCourse.course_id)
            .where(NotebookCourse.notebook_id == notebook_id, Course.deleted_at.is_(None))
            .order_by(NotebookCourse.display_order, NotebookCourse.course_id).limit(1)
        )
        if remaining is None:
            book.course_id = None
            book.tree_slot = book.display_order = book.order_revision = 0
            book.is_default = False
        else:
            book.course_id = remaining.course_id
            book.tree_slot = remaining.tree_slot
            book.display_order = remaining.display_order
            book.order_revision = remaining.order_revision
            book.is_default = remaining.is_default
        db.execute(update(NotebookSection).where(
            NotebookSection.notebook_id == notebook_id,
        ).values(course_id=book.course_id))
    db.flush()
    if link.is_default:
        _ensure_course_default(db, course_id)
    db.execute(update(Course).where(Course.id == course_id).values(
        notebook_order_revision=Course.notebook_order_revision + 1,
    ))
    from app.forest.notebook_relations import enqueue_notebook_relations
    enqueue_notebook_relations(db, course_id)
    db.commit()
    db.refresh(book)
    return book


def set_notebook_associations(db: Session, notebook_id: str, course_ids: list[str], *, commit: bool = True) -> Notebook:
    """Atomically replace one notebook's complete course-label set."""
    book = db.get(Notebook, notebook_id)
    if book is None or book.deleted_at is not None:
        raise ApplicationError(404, "笔记不存在")
    target_courses = {course_id: _active_course(db, course_id) for course_id in course_ids}
    for course in target_courses.values():
        _require_same_owner(db, book, course)
    old_links = _active_links(db, notebook_id)
    old_by_id = {link.course_id: link for link in old_links}
    additions = [course for course_id, course in target_courses.items() if course_id not in old_by_id]
    removals = [link for course_id, link in old_by_id.items() if course_id not in target_courses]
    if not additions and not removals:
        return book
    changed_ids = {course.id for course in additions} | {link.course_id for link in removals}
    for course_id in sorted(changed_ids):
        db.execute(update(Course).where(Course.id == course_id).values(
            notebook_order_revision=Course.notebook_order_revision + 1,
        ))
    for link in removals:
        db.delete(link)
    db.flush()
    new_links: dict[str, NotebookCourse] = {course_id: link for course_id, link in old_by_id.items()
                                              if course_id in target_courses}
    for course_id, course in target_courses.items():
        if course_id in old_by_id:
            continue
        slot, active_count = _reserve_course_notebook_slots(db, course_id)
        revision = db.scalar(select(Course.notebook_order_revision).where(Course.id == course_id)) or 0
        link = NotebookCourse(
            notebook_id=notebook_id, course_id=course_id, tree_slot=slot,
            display_order=slot, order_revision=revision,
            is_default=active_count == 0,
        )
        db.add(link)
        new_links[course_id] = link
    db.flush()
    primary_id = book.course_id if book.course_id in new_links else next(iter(target_courses), None)
    primary = new_links.get(primary_id) if primary_id else None
    if primary is None:
        book.owner_id = notebook_owner_id(db, book)
        book.course_id = None
        book.tree_slot = book.display_order = book.order_revision = 0
        book.is_default = False
    else:
        book.course_id = primary.course_id
        book.tree_slot = primary.tree_slot
        book.display_order = primary.display_order
        book.order_revision = primary.order_revision
        book.is_default = primary.is_default
    db.execute(update(NotebookSection).where(
        NotebookSection.notebook_id == notebook_id,
    ).values(course_id=book.course_id))
    db.flush()
    for link in removals:
        if link.is_default:
            _ensure_course_default(db, link.course_id)
    from app.forest.notebook_relations import enqueue_notebook_relations
    for course_id in sorted(changed_ids):
        enqueue_notebook_relations(db, course_id)
    db.flush()
    if commit:
        db.commit()
        db.refresh(book)
    return book


def create_course_notebook(
    db: Session, course_id: str, title: str, owner_id: str | None = None
) -> Notebook:
    verified_owner, _ = principal_execution_snapshot(db)
    if verified_owner is not None:
        owner_id = verified_owner
    normalized = title.strip()
    if not normalized:
        raise ApplicationError(422, "笔记本名称不能为空")
    course = _active_course(db, course_id)
    slot, active_count = _reserve_course_notebook_slots(db, course_id)
    revision = course.notebook_order_revision + 1
    db.execute(update(Course).where(Course.id == course_id).values(notebook_order_revision=revision))
    book = Notebook(course_id=course_id, title=normalized, tree_slot=slot,
                    display_order=slot, order_revision=revision,
                    is_default=active_count == 0, owner_id=owner_id)
    db.add(book)
    db.flush()
    db.add(NotebookCourse(
        notebook_id=book.id, course_id=course_id, tree_slot=slot,
        display_order=slot, order_revision=revision, is_default=active_count == 0,
    ))
    db.commit()
    db.refresh(book)
    return book


def move_notebook(db: Session, notebook_id: str, course_id: str) -> Notebook:
    return _legacy_move(db, require_notebook(db, notebook_id), course_id)


def restore_deleted_notebook(db: Session, notebook_id: str, course_id: str | None) -> Notebook:
    book = db.get(Notebook, notebook_id)
    if book is None or book.deleted_at is None:
        raise ApplicationError(404, "待恢复笔记不存在")
    course = _active_course(db, course_id) if course_id is not None else None
    _require_same_owner(db, book, course)
    book.deleted_at = None
    links = db.scalars(select(NotebookCourse).where(NotebookCourse.notebook_id == notebook_id)).all()
    active_course_ids = {
        link.course_id for link in links
        if (linked_course := db.get(Course, link.course_id)) is not None and linked_course.deleted_at is None
    }
    if course is not None and course.id not in active_course_ids:
        slot, active_count = _reserve_course_notebook_slots(db, course.id)
        revision = course.notebook_order_revision + 1
        db.execute(update(Course).where(Course.id == course.id).values(notebook_order_revision=revision))
        link = NotebookCourse(
            notebook_id=notebook_id, course_id=course.id, tree_slot=slot,
            display_order=slot, order_revision=revision, is_default=active_count == 0,
        )
        db.add(link)
        links.append(link)
        active_course_ids.add(course.id)
    if course is None and not active_course_ids:
        # The user chose an unclassified restore. Drop stale placements into
        # deleted courses so restoring those courses later cannot reclassify it.
        for link in links:
            db.delete(link)
        links = []
    active_links = [link for link in links if link.course_id in active_course_ids]
    primary = next((link for link in active_links if link.course_id == course_id), None)
    if primary is None and book.course_id in active_course_ids:
        primary = next((link for link in active_links if link.course_id == book.course_id), None)
    if primary is None and active_links:
        primary = sorted(active_links, key=lambda link: (link.display_order, link.course_id))[0]
    if primary is None:
        book.owner_id = notebook_owner_id(db, book)
        book.course_id = None
        book.tree_slot = book.display_order = book.order_revision = 0
        book.is_default = False
    else:
        book.course_id = primary.course_id
        book.tree_slot = primary.tree_slot
        book.display_order = primary.display_order
        book.order_revision = primary.order_revision
        book.is_default = primary.is_default
    db.execute(update(NotebookSection).where(
        NotebookSection.notebook_id == notebook_id,
    ).values(course_id=book.course_id))
    db.commit()
    db.refresh(book)
    return book


def ensure_notebook_has_no_active_jobs(db: Session, notebook_ids: list[str]) -> None:
    """Reject soft deletion while any material, image, or generation job is active."""
    if not notebook_ids:
        return
    active_jobs = db.scalar(select(func.count()).select_from(ProcessingJob).join(
        Material, ProcessingJob.material_id == Material.id).where(
        Material.notebook_id.in_(notebook_ids),
        ProcessingJob.status.in_(["pending", "processing", "cancel_requested"]))) or 0
    active_jobs += db.scalar(select(func.count()).select_from(AssetProcessingJob).where(
        AssetProcessingJob.notebook_id.in_(notebook_ids),
        AssetProcessingJob.status.in_(["pending", "processing", "cancel_requested"]))) or 0
    active_jobs += db.scalar(select(func.count()).select_from(NotebookGenerationJob).where(
        NotebookGenerationJob.notebook_id.in_(notebook_ids),
        NotebookGenerationJob.status.in_(["pending", "processing", "cancel_requested"]))) or 0
    if active_jobs:
        raise ApplicationError(409, "笔记本仍有资料处理或生成任务，完成或取消后再删除")


def bulk_manage_notebooks(
    db: Session, notebook_ids: list[str], *, action: str, course_id: str | None,
    course_ids: list[str] | None = None,
) -> dict:
    books = list(db.scalars(select(Notebook).where(
        Notebook.id.in_(notebook_ids), Notebook.deleted_at.is_(None),
    )).all())
    if len(books) != len(notebook_ids):
        raise ApplicationError(404, "部分笔记不存在或已在回收站，请刷新列表后重试")

    effective_course_ids = list(dict.fromkeys(
        (course_ids or []) + ([course_id] if course_id else [])
    ))

    if action == "replace":
        if not effective_course_ids:
            raise ApplicationError(422, "替换课程关联时必须至少指定一门课程")
        for cid in effective_course_ids:
            target = _active_course(db, cid)
            for book in books:
                _require_same_owner(db, book, target)
        affected = 0
        for book in books:
            old_ids = {link.course_id for link in _active_links(db, book.id)}
            if old_ids != set(effective_course_ids):
                set_notebook_associations(db, book.id, effective_course_ids, commit=False)
                affected += 1
        db.commit()
        return {"action": "replace", "affected": affected}

    if action == "clear":
        affected = 0
        for book in books:
            if _active_links(db, book.id):
                set_notebook_associations(db, book.id, [], commit=False)
                affected += 1
        db.commit()
        return {"action": "clear", "affected": affected}

    if action == "delete":
        for book in books:
            if book.course_id is not None:
                _active_course(db, book.course_id)
        ensure_notebook_has_no_active_jobs(db, notebook_ids)
        deleted_at = datetime.now(UTC)
        for book in books:
            book.deleted_at = deleted_at
            book.is_default = False
        db.execute(update(NotebookCourse).where(
            NotebookCourse.notebook_id.in_(notebook_ids),
        ).values(is_default=False))
        # Clear the partial unique default index before promoting replacements.
        db.flush()
        changed_courses = set(db.scalars(select(NotebookCourse.course_id).where(
            NotebookCourse.notebook_id.in_(notebook_ids),
        )).all())
        for changed_course_id in changed_courses:
            _ensure_course_default(db, changed_course_id, notebook_ids)
            db.execute(update(Course).where(Course.id == changed_course_id).values(
                notebook_order_revision=Course.notebook_order_revision + 1,
            ))
        db.commit()
        return {"action": "delete", "affected": len(books)}

    if action == "associate":
        if not effective_course_ids:
            raise ApplicationError(422, "请选择目标课程")
        from app.forest.notebook_relations import enqueue_notebook_relations
        total_added = 0
        for target_cid in effective_course_ids:
            target = _active_course(db, target_cid)
            for book in books:
                _require_same_owner(db, book, target)
            additions = [book for book in books if db.get(NotebookCourse, (book.id, target.id)) is None]
            if not additions:
                continue
            first_slot, active_count = _reserve_course_notebook_slots(db, target.id)
            revision = target.notebook_order_revision + 1
            db.execute(update(Course).where(Course.id == target.id).values(notebook_order_revision=revision))
            for offset, book in enumerate(additions):
                slot = first_slot + offset
                db.add(NotebookCourse(
                    notebook_id=book.id, course_id=target.id, tree_slot=slot,
                    display_order=slot, order_revision=revision,
                    is_default=active_count == 0 and offset == 0,
                ))
                if book.course_id is None:
                    book.course_id, book.tree_slot = target.id, slot
                    book.display_order, book.order_revision = slot, revision
                    book.is_default = active_count == 0 and offset == 0
                enqueue_notebook_relations(db, target.id, notebook_id=book.id)
            db.flush()
            total_added += len(additions)
        if total_added:
            db.commit()
        return {"action": "associate", "affected": total_added}

    if action == "remove":
        if not effective_course_ids:
            raise ApplicationError(422, "请选择要移除的课程")
        from app.forest.notebook_relations import enqueue_notebook_relations
        total_removed = 0
        for target_cid in effective_course_ids:
            target = _active_course(db, target_cid)
            for book in books:
                _require_same_owner(db, book, target)
            links = [db.get(NotebookCourse, (book.id, target.id)) for book in books]
            changed = [(book, link) for book, link in zip(books, links, strict=True) if link is not None]
            if not changed:
                continue
            db.execute(update(Course).where(Course.id == target.id).values(
                notebook_order_revision=Course.notebook_order_revision + 1,
            ))
            removed_ids = {book.id for book, _link in changed}
            default_removed = any(link.is_default for _book, link in changed)
            for _book, link in changed:
                db.delete(link)
            db.flush()
            for book, _link in changed:
                remaining = db.scalars(select(NotebookCourse).join(
                    Course, Course.id == NotebookCourse.course_id,
                ).where(NotebookCourse.notebook_id == book.id, Course.deleted_at.is_(None))
                  .order_by(NotebookCourse.display_order, NotebookCourse.course_id)).all()
                primary = next((link for link in remaining if link.course_id == book.course_id),
                               remaining[0] if remaining else None)
                if primary is None:
                    book.owner_id = notebook_owner_id(db, book)
                    book.course_id = None
                    book.tree_slot = book.display_order = book.order_revision = 0
                    book.is_default = False
                else:
                    book.course_id = primary.course_id
                    book.tree_slot = primary.tree_slot
                    book.display_order = primary.display_order
                    book.order_revision = primary.order_revision
                    book.is_default = primary.is_default
                db.execute(update(NotebookSection).where(
                    NotebookSection.notebook_id == book.id,
                ).values(course_id=book.course_id))
            if default_removed:
                _ensure_course_default(db, target.id, list(removed_ids))
            for book_id in removed_ids:
                enqueue_notebook_relations(db, target.id, notebook_id=book_id)
            db.flush()
            total_removed += len(changed)
        if total_removed:
            db.commit()
        return {"action": "remove", "affected": total_removed}

    if action != "move":
        raise ApplicationError(422, "未知批量操作")
    moving = [book for book in books if book.course_id != course_id]
    for book in moving:
        _legacy_move(db, book, course_id, commit=False)
    db.commit()
    return {"action": "move", "affected": len(moving)}


def delete_unbound_notebook(db: Session, notebook_id: str) -> None:
    book = db.get(Notebook, notebook_id)
    if book is None or book.course_id is not None or book.deleted_at is not None:
        raise ApplicationError(404, "未分类笔记不存在")
    ensure_notebook_has_no_active_jobs(db, [notebook_id])
    book.deleted_at = datetime.now(UTC)
    book.is_default = False
    db.commit()


def delete_course_notebook(db: Session, course_id: str, notebook_id: str) -> None:
    book = db.scalar(select(Notebook).join(
        NotebookCourse, NotebookCourse.notebook_id == Notebook.id,
    ).where(Notebook.id == notebook_id, NotebookCourse.course_id == course_id))
    if book is None or book.deleted_at is not None:
        raise ApplicationError(404, "笔记不存在")
    _active_course(db, course_id)
    ensure_notebook_has_no_active_jobs(db, [notebook_id])
    book.deleted_at = datetime.now(UTC)
    book.is_default = False
    db.execute(update(NotebookCourse).where(
        NotebookCourse.notebook_id == notebook_id,
    ).values(is_default=False))
    # Free the partial unique index before promoting the replacement.
    db.flush()
    associated_course_ids = set(db.scalars(select(NotebookCourse.course_id).where(
        NotebookCourse.notebook_id == notebook_id,
    )).all())
    for associated_course_id in associated_course_ids:
        _ensure_course_default(db, associated_course_id, [notebook_id])
        db.execute(update(Course).where(Course.id == associated_course_id).values(
            notebook_order_revision=Course.notebook_order_revision + 1,
        ))
    db.commit()
