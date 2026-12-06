"""Ownership-safe resource inventory for anonymous account claims."""

from __future__ import annotations

from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.db.database import Base
from app.db.forest_models import CurriculumImport
from app.db.model_utils import new_id
from app.db.models import Course, Notebook, NotebookGenerationJob, NotebookRelation
from app.services.account_claim_manifest import build_account_claim_manifest


def _session() -> tuple[object, Session]:
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    return engine, Session(engine)


def test_manifest_counts_owned_resource_closure_and_is_stable() -> None:
    engine, db = _session()
    try:
        owner_id = new_id()
        course = Course(id=new_id(), name="private course", owner_id=owner_id)
        notebook = Notebook(
            id=new_id(), course_id=course.id, owner_id=owner_id,
            title="private notebook", tree_slot=0,
        )
        db.add_all([course, notebook])
        db.commit()

        first = build_account_claim_manifest(db, source_owner_id=owner_id)
        second = build_account_claim_manifest(db, source_owner_id=owner_id)

        assert first.ready is True
        assert first.manifest_hash == second.manifest_hash
        assert first.resource_counts["courses"] == 1
        assert first.resource_counts["notebooks"] == 1
        assert "private course" not in str(first.to_public_dict())
        assert "private notebook" not in str(first.to_public_dict())
        notebook.title = "updated private notebook"
        db.commit()
        changed = build_account_claim_manifest(db, source_owner_id=owner_id)
        assert changed.manifest_hash != first.manifest_hash
    finally:
        db.close()
        Base.metadata.drop_all(engine)
        engine.dispose()


def test_manifest_blocks_cross_owner_notebook_relations() -> None:
    engine, db = _session()
    try:
        owner_id, other_owner_id = new_id(), new_id()
        source, target = new_id(), new_id()
        db.add_all([
            Notebook(id=source, owner_id=owner_id, title="source", tree_slot=0),
            Notebook(id=target, owner_id=other_owner_id, title="target", tree_slot=0),
        ])
        db.flush()
        db.add(NotebookRelation(
            id=new_id(), source_notebook_id=source, target_notebook_id=target,
            relation_type="related", origin="manual",
        ))
        db.commit()

        manifest = build_account_claim_manifest(db, source_owner_id=owner_id)

        assert manifest.ready is False
        assert "cross_owner_relation" in manifest.conflict_codes
    finally:
        db.close()
        Base.metadata.drop_all(engine)
        engine.dispose()


def test_manifest_blocks_unattributable_curriculum_imports() -> None:
    engine, db = _session()
    try:
        owner_id = new_id()
        db.add(Course(id=new_id(), name="private course", owner_id=owner_id))
        db.add(CurriculumImport(id=new_id(), input_text="must not be exposed"))
        db.commit()

        manifest = build_account_claim_manifest(db, source_owner_id=owner_id)

        assert manifest.ready is False
        assert "unattributable_curriculum_import" in manifest.conflict_codes
        assert "must not be exposed" not in str(manifest.to_public_dict())
    finally:
        db.close()
        Base.metadata.drop_all(engine)
        engine.dispose()


def test_manifest_requires_active_jobs_to_quiesce_before_claim() -> None:
    engine, db = _session()
    try:
        owner_id = new_id()
        notebook = Notebook(
            id=new_id(), owner_id=owner_id, title="source", tree_slot=0,
        )
        db.add(notebook)
        db.flush()
        db.add(NotebookGenerationJob(
            id=new_id(), notebook_id=notebook.id, idempotency_key="job-1",
            request_fingerprint="a" * 64, status="processing", base_document_revision=0,
            input_snapshot_json="{}", model="test-model", prompt_version="v1",
        ))
        db.commit()

        manifest = build_account_claim_manifest(db, source_owner_id=owner_id)

        assert manifest.active_job_count == 1
        assert manifest.ready is False
        assert "active_jobs_require_quiescence" in manifest.conflict_codes
    finally:
        db.close()
        Base.metadata.drop_all(engine)
        engine.dispose()
