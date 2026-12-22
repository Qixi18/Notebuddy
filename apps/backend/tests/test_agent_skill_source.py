from datetime import UTC, datetime

from sqlalchemy.orm import Session

from app.core.identity import LOCAL_PRINCIPAL_ID
from app.db.database import engine
from app.db.identity_models import UserPrincipal
from app.db.models import Course, Notebook, NotebookCourse
from app.notes.document import dump_document
from app.services.skills import _skill_source


def test_course_skill_source_reads_only_canonical_notebooks() -> None:
    with Session(engine) as db:
        db.add(UserPrincipal(id=LOCAL_PRINCIPAL_ID, kind="user", status="active", status_version=1))
        db.add_all((Course(id="course-a", name="A", owner_id=LOCAL_PRINCIPAL_ID), Course(id="course-b", name="B", owner_id=LOCAL_PRINCIPAL_ID)))
        db.flush()
        for course, title, body, deleted in (
            ("course-a", "Active", "canonical A", False),
            ("course-b", "Other", "private B", False),
            ("course-a", "Removed", "deleted text", True),
        ):
            book = Notebook(
                course_id=course,
                owner_id=LOCAL_PRINCIPAL_ID,
                title=title,
                tree_slot=0 if title != "Removed" else 1,
                document_json=dump_document({
                    "type": "doc", "content": [{"type": "paragraph", "content": [
                        {"type": "text", "text": body},
                    ]}],
                }),
            )
            if deleted:
                book.deleted_at = datetime.now(UTC)
            db.add(book)
            db.flush()
            db.add(NotebookCourse(
                notebook_id=book.id, course_id=course, tree_slot=book.tree_slot, display_order=0,
            ))
        db.commit()

        source = _skill_source(db, course_id="course-a", material_id=None, notebook_id=None)
        assert "canonical A" in source
        assert "private B" not in source
        assert "deleted text" not in source
