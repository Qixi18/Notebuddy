from __future__ import annotations

import base64
from io import BytesIO

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.core.config import settings
from app.db.models import (
    Asset,
    NotebookGenerationInput,
    NotebookGenerationJob,
    NotebookUploadBatch,
    ProcessingJob,
)
from app.main import app
from app.services.asset_uploads import upload_notebook_asset
from app.services.errors import ApplicationError
from app.services.notebook_generation_inputs import ensure_upload_batch, register_generation_input
from tests.notebook_fixtures import make_asset, make_course, make_material, make_notebook

PNG_1PX = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/"
    "lS8AAAAASUVORK5CYII="
)

pytest_plugins = ["tests.notebook_fixtures"]


def test_source_image_upload_registers_the_parse_job_and_generation_input(
    session, monkeypatch, tmp_path,
):
    monkeypatch.setattr(settings, "data_dir", tmp_path)
    notebook = make_notebook(session, make_course(session), "图片资料笔记")

    result = upload_notebook_asset(
        session,
        notebook_id=notebook.id,
        filename="figure.png",
        source=BytesIO(PNG_1PX),
        image_data=PNG_1PX,
        media_type="image/png",
        upload_batch_id=None,
    )

    row = session.scalar(select(NotebookGenerationInput).where(
        NotebookGenerationInput.asset_id == result.asset.id,
    ))
    batch = session.get(NotebookUploadBatch, result.upload_batch_id)
    assert result.job is not None
    assert row is not None
    assert row.parse_kind == "image"
    assert row.parse_job_id == result.job.id
    assert row.status == "waiting_parse"
    assert batch is not None and batch.closed_at is not None
    assert result.asset.state == "ready"

    result.job.status = "processing"
    result.job.phase = "ai_read"
    result.job.completed_pages = 2
    result.job.total_pages = 8
    session.commit()

    response = TestClient(app).get(f"/api/v1/notebooks/{notebook.id}/upload-batches/{batch.id}")
    assert response.status_code == 200
    progress = response.json()["inputs"][0]
    assert progress["parse_job_id"] == result.job.id
    assert progress["stage_label"] == "AI 正在读取资料"
    assert progress["progress_percent"] == 25


def test_failed_image_upload_does_not_leave_an_empty_batch_or_asset(session, monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "data_dir", tmp_path)
    notebook = make_notebook(session, make_course(session), "图片资料笔记")

    with pytest.raises(ApplicationError) as error:
        upload_notebook_asset(
            session,
            notebook_id=notebook.id,
            filename="broken.png",
            source=BytesIO(b"not-an-image"),
            image_data=b"not-an-image",
            media_type="image/png",
            upload_batch_id=None,
        )

    assert error.value.status_code == 422
    assert session.scalar(select(NotebookUploadBatch.id)) is None
    assert session.scalar(select(Asset.id)) is None


def test_upload_batch_endpoint_projects_current_document_and_generation_job_progress(session):
    notebook = make_notebook(session, make_course(session))
    asset = make_asset(session, notebook)
    material = make_material(session, notebook, asset)
    batch = ensure_upload_batch(session, notebook.id, None, close_if_new=True)
    parse_job = ProcessingJob(
        material_id=material.id, owner_id=notebook.owner_id, principal_version=1,
        kind="parse", status="processing", phase="ai_read", progress=61,
        completed_pages=3, total_pages=5,
    )
    session.add(parse_job)
    session.flush()
    row = register_generation_input(
        session, notebook_id=notebook.id, asset_id=asset.id, batch_id=batch.id,
        parse_kind="material", parse_job_id=parse_job.id,
    )
    row.status = "parsing"
    session.commit()

    client = TestClient(app)
    url = f"/api/v1/notebooks/{notebook.id}/upload-batches/{batch.id}"
    response = client.get(url)
    assert response.status_code == 200
    processing = response.json()["inputs"][0]
    assert processing["parse_job_id"] == parse_job.id
    assert processing["stage_label"] == "AI 正在读取资料"
    assert processing["progress_percent"] == 61

    parse_job.status = "completed"
    generation_job = NotebookGenerationJob(
        notebook_id=notebook.id, owner_id=notebook.owner_id, principal_version=1,
        idempotency_key="progress", request_fingerprint="progress", status="processing",
        base_document_revision=0, input_snapshot_json="{}", model="test", prompt_version="1",
    )
    session.add(generation_job)
    session.flush()
    row.generation_job_id = generation_job.id
    row.status = "generating"
    session.commit()

    response = client.get(url)
    assert response.status_code == 200
    assert response.json()["generation_jobs"] == [{
        "id": generation_job.id, "status": "processing",
        "stage_label": "正在规划笔记结构", "progress_percent": 10, "plan": None,
    }]


def test_course_upload_without_notebook_is_idempotent(session, monkeypatch, tmp_path):
    import fitz

    from app.db.models import Notebook
    from app.services.asset_uploads import upload_course_material
    from app.services.course_scope import direct_materials_for_course

    monkeypatch.setattr(settings, "data_dir", tmp_path)
    course = make_course(session)
    with fitz.open() as doc:
        doc.new_page().insert_text((60, 60), "NoteBuddy")
        data = doc.tobytes()

    def upload():
        return upload_course_material(
            session, course_id=course.id, source=BytesIO(data), filename="lesson.pdf",
            lecture_title="lesson", topic_title="", media_type="application/pdf",
            notebook_id=None, allow_duplicate=False, idempotency_key="same-upload", upload_batch_id=None,
        )

    result = upload()
    assert upload().job.id == result.job.id
    assert result.material.notebook_id is None
    assert direct_materials_for_course(session, course.id) == [result.material]
    assert session.scalar(select(Notebook.id)) is None
    assert session.scalar(select(NotebookGenerationJob.id)) is None
