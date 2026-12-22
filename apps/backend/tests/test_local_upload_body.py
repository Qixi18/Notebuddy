import pytest

from app.core.config import settings
from app.db.models import NotebookGenerationJob
from app.workers import notebook_generation_worker as worker


@pytest.mark.parametrize("retry, from_course", [(False, False), (True, False), (True, True)])
def test_local_upload_to_saved_body(local_request_principal, tmp_path, monkeypatch, retry, from_course):
    from app.db.database import SessionLocal
    from app.services.asset_uploads import upload_course_material, upload_notebook_file
    from app.services.notebook_generation_inputs import coordinate_generation_inputs
    from app.workers import material_worker, runner
    from tests.notebook_fixtures import make_course, make_notebook
    from tests.test_document_ir_generation_e2e import _write_text_pdf

    monkeypatch.setattr(settings, "data_dir", tmp_path)
    monkeypatch.setattr(settings, "notebook_generator", "offline-extractive")
    with SessionLocal() as session:
        notebook = make_notebook(session, make_course(session))
        path = tmp_path / "input.pdf"
        _write_text_pdf(path)
        with path.open("rb") as source:
            upload = upload_course_material if from_course else upload_notebook_file
            placement = {"notebook_id": None, "course_id": notebook.course_id} if from_course else {"notebook_id": notebook.id}
            result = upload(
                session, **placement, source=source, filename="limits.pdf",
                lecture_title="Limits", topic_title="", media_type="application/pdf", local_parse=True,
                allow_duplicate=False, idempotency_key=None, upload_batch_id=None,
            )
        if retry:
            from app.db.models import Asset
            from app.services.asset_processing import retry_material_parse
            from app.services.course_management import course_overview

            asset = session.get(Asset, result.material.asset_id)
            asset.processing_config_json = "{}"  # retired parser, no external request
            session.commit()
            material_worker.process_material(runner.claim_next_job())
            session.expire_all()
            assert result.job.status == "failed"
            assert course_overview(session, notebook.course_id)["materials"][0]["quality_reason"]
            coordinate_generation_inputs(session)
            job = retry_material_parse(session, result.material.id, local_parse=True)
        else:
            job = result.job
        job_id = runner.claim_next_job()
        assert job_id == job.id
        material_worker.process_material(job_id)
        session.expire_all()
        assert job.status == "completed", (job.error_code, job.error_message)
        if from_course:
            from app.services.generation_jobs import create_generation_job
            from app.services.resource_library import link_assets_to_notebook_batch

            link_assets_to_notebook_batch(session, notebook.id, [asset.id])
            create_generation_job(session, notebook.id, [asset.id], "course-local-test")
        else:
            coordinate_generation_inputs(session)
        session.commit()
        generation_id = worker.claim_next_generation_job()
        assert generation_id
        worker.process_generation_job(generation_id)
        session.expire_all()
        job = session.get(NotebookGenerationJob, generation_id)
        assert job.status == "completed", job.error_message
        assert notebook.document_revision == 1
        assert "Limits" in notebook.document_json
