"""Ownership-safe resource inventory for anonymous account claims."""

from __future__ import annotations

from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.db.database import Base
from app.db.forest_models import CurriculumImport
from app.db.identity_models import UserPrincipal
from app.db.model_utils import new_id
from app.db.models import Course, Notebook, NotebookGenerationJob, NotebookRelation
from app.services.account_claim_manifest import build_account_claim_manifest


def _session(isolated_pg_schema_url: str) -> tuple[object, Session]:
    engine = create_engine(isolated_pg_schema_url)
    Base.metadata.create_all(engine)
    return engine, Session(engine)


def _register_owners(db: Session, *owner_ids: str) -> None:
    db.add_all([
        UserPrincipal(id=owner_id, kind="user", status="active", status_version=1)
        for owner_id in owner_ids
    ])
    db.flush()


def test_manifest_counts_owned_resource_closure_and_is_stable(isolated_pg_schema_url) -> None:
    engine, db = _session(isolated_pg_schema_url)
    try:
        owner_id = new_id()
        _register_owners(db, owner_id)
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
        engine.dispose()


def test_manifest_blocks_cross_owner_notebook_relations(isolated_pg_schema_url) -> None:
    engine, db = _session(isolated_pg_schema_url)
    try:
        owner_id, other_owner_id = new_id(), new_id()
        _register_owners(db, owner_id, other_owner_id)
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
        engine.dispose()


def test_manifest_excludes_curriculum_imports_owned_by_another_principal(isolated_pg_schema_url) -> None:
    engine, db = _session(isolated_pg_schema_url)
    try:
        owner_id, other_owner_id = new_id(), new_id()
        _register_owners(db, owner_id, other_owner_id)
        db.add(CurriculumImport(
            id=new_id(), owner_id=other_owner_id, principal_version=1,
            input_text="must not be exposed",
        ))
        db.commit()

        manifest = build_account_claim_manifest(db, source_owner_id=owner_id)

        assert manifest.ready is True
        assert "curriculum_imports" not in manifest.resource_counts
        assert "must not be exposed" not in str(manifest.to_public_dict())
    finally:
        db.close()
        engine.dispose()


def test_manifest_requires_active_jobs_to_quiesce_before_claim(isolated_pg_schema_url) -> None:
    engine, db = _session(isolated_pg_schema_url)
    try:
        owner_id = new_id()
        _register_owners(db, owner_id)
        notebook = Notebook(
            id=new_id(), owner_id=owner_id, title="source", tree_slot=0,
        )
        db.add(notebook)
        db.flush()
        db.add(NotebookGenerationJob(
            id=new_id(), notebook_id=notebook.id, idempotency_key="job-1",
            request_fingerprint="a" * 64, status="processing", base_document_revision=0,
            input_snapshot_json="{}", model="test-model", prompt_version="v1",
            owner_id=owner_id, principal_version=1,
        ))
        db.commit()

        manifest = build_account_claim_manifest(db, source_owner_id=owner_id)

        assert manifest.active_job_count == 1
        assert manifest.ready is False
        assert "active_jobs_require_quiescence" in manifest.conflict_codes
    finally:
        db.close()
        engine.dispose()


def test_manifest_blocks_shared_asset_with_foreign_detached_reference(
    isolated_pg_schema_url, monkeypatch, tmp_path,
) -> None:
    import hashlib
    from datetime import UTC, datetime

    from app.core.config import settings
    from app.db.models import Asset, NotebookAsset

    engine, db = _session(isolated_pg_schema_url)
    monkeypatch.setattr(settings, "data_dir", tmp_path)
    try:
        owner_id, other_owner_id = new_id(), new_id()
        _register_owners(db, owner_id, other_owner_id)
        source = Notebook(id=new_id(), owner_id=owner_id, title="source", tree_slot=0)
        other = Notebook(id=new_id(), owner_id=other_owner_id, title="other", tree_slot=0)
        asset = Asset(id=new_id(), source_type="user_upload", media_type="document",
                      mime_type="application/pdf", extension=".pdf", original_name="x.pdf",
                      storage_key=f"originals/{new_id()}.pdf", byte_size=5,
                      sha256=hashlib.sha256(b"asset").hexdigest(), state="ready")
        db.add_all([source, other, asset])
        db.flush()
        now = datetime.now(UTC).replace(tzinfo=None)
        db.add_all([
            NotebookAsset(notebook_id=other.id, asset_id=asset.id, role="source_material",
                          is_owner=True, detached_at=now, created_at=now),
            NotebookAsset(notebook_id=source.id, asset_id=asset.id, role="source_material",
                          is_owner=True, detached_at=now, created_at=now),
        ])
        (settings.data_dir / "originals").mkdir(parents=True)
        (settings.data_dir / asset.storage_key).write_bytes(b"asset")
        db.commit()
        manifest = build_account_claim_manifest(db, source_owner_id=owner_id)
        assert manifest.ready is False
        assert "shared_asset_across_owners" in manifest.conflict_codes
    finally:
        db.close()
        engine.dispose()


def test_manifest_blocks_course_with_foreign_owned_notebook(isolated_pg_schema_url) -> None:
    engine, db = _session(isolated_pg_schema_url)
    try:
        owner_id, other_owner_id = new_id(), new_id()
        _register_owners(db, owner_id, other_owner_id)
        course = Course(id=new_id(), name="owner course", owner_id=owner_id)
        notebook = Notebook(id=new_id(), course_id=course.id, owner_id=other_owner_id,
                            title="foreign notebook", tree_slot=0)
        db.add_all([course, notebook])
        db.commit()
        manifest = build_account_claim_manifest(db, source_owner_id=owner_id)
        assert manifest.ready is False
        assert "cross_owner_relation" in manifest.conflict_codes
    finally:
        db.close()
        engine.dispose()
