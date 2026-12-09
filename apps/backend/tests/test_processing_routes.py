"""Route selection is durable and controls admission, never running jobs."""
from __future__ import annotations

import io

import pytest
from fastapi.testclient import TestClient

from app.core import settings_store
from app.core.config import settings
from app.main import app


def test_settings_switch_persists_and_survives_reload(tmp_path, monkeypatch):
    env = tmp_path / '.env'
    env.write_text('# local settings\n', encoding='utf-8')
    monkeypatch.setattr(settings_store, 'ENV_PATH', env)
    monkeypatch.setattr(settings, 'data_dir', tmp_path)
    monkeypatch.setattr(settings, 'document_processing_route', 'standard', raising=False)
    monkeypatch.delenv('NOTEBOOK_SETTINGS_TOKEN', raising=False)
    with TestClient(app) as client:
        response = client.patch('/api/v1/settings', json={'NOTEBOOK_DOCUMENT_PROCESSING_ROUTE': 'llm'})
        assert response.status_code == 403, response.text
        assert env.read_text(encoding='utf-8') == '# local settings\n'

        settings_store.apply_updates({'NOTEBOOK_DOCUMENT_PROCESSING_ROUTE': 'llm'}, None)
        assert 'NOTEBOOK_DOCUMENT_PROCESSING_ROUTE=llm' in env.read_text(encoding='utf-8')
        assert client.get('/api/v1/config/capabilities').json()['default_processing_route'] == 'llm'
        settings_store.apply_updates({'NOTEBOOK_DOCUMENT_PROCESSING_ROUTE': 'standard'}, None)
        assert client.get('/api/v1/config/capabilities').json()['default_processing_route'] == 'standard'


def test_invalid_route_is_rejected_before_settings_write():
    with pytest.raises(settings_store.SettingsWriteError):
        settings_store._sanitize('NOTEBOOK_DOCUMENT_PROCESSING_ROUTE', 'unknown')


def test_llm_upload_rejects_an_empty_file_without_requiring_image_preflight(session, tmp_path, monkeypatch):
    from app.services.uploads import UploadRejected, ingest_document
    from tests.notebook_fixtures import make_course, make_notebook

    monkeypatch.setattr(settings, 'data_dir', tmp_path)
    course = make_course(session)
    book = make_notebook(session, course)

    with pytest.raises(UploadRejected) as rejected:
        ingest_document(session, course_id=course.id, notebook_id=book.id,
                        source=io.BytesIO(b''), filename='test.pdf', lecture_title='',
                        topic_title='', media_type='application/pdf')

    assert rejected.value.status_code == 415
    assert '文件为空' in str(rejected.value)


def test_llm_upload_bypasses_standard_docx_position_limit(session, tmp_path, monkeypatch):
    from docx import Document

    from app.services.uploads import ingest_document
    from tests.notebook_fixtures import make_course, make_notebook

    monkeypatch.setattr(settings, 'data_dir', tmp_path)
    monkeypatch.setattr(settings, 'max_pages', 1)
    course = make_course(session)
    book = make_notebook(session, course)
    document = Document()
    for number in range(4):
        document.add_paragraph(f'Paragraph {number}')
    source = io.BytesIO()
    document.save(source)
    source.seek(0)
    material, job = ingest_document(session, course_id=course.id, notebook_id=book.id,
        source=source, filename='large.docx', lecture_title='test', topic_title='',
        media_type=None)
    session.refresh(material)
    assert material.processing_route == 'llm'
    from app.db.models import Asset
    asset = session.get(Asset, material.asset_id)
    assert asset.processing_route == 'llm'
    monkeypatch.setattr(settings, 'document_processing_route', 'standard', raising=False)
    session.expire_all()
    assert session.get(Asset, asset.id).processing_route == 'llm'
    assert job.status == 'pending'


pytest_plugins = ['tests.notebook_fixtures']


def test_existing_batch_accepts_old_form_but_uses_direct_file_for_new_uploads(session, tmp_path, monkeypatch):
    import json

    from pypdf import PdfWriter

    from app.db.database import get_db
    from app.db.models import Asset
    from app.document_processing.config import DIRECT_FILE_POLICY
    from app.services.notebook_generation_inputs import ensure_upload_batch
    from tests.notebook_fixtures import make_course, make_notebook

    monkeypatch.setattr(settings, 'data_dir', tmp_path)
    book = make_notebook(session, make_course(session))
    batch = ensure_upload_batch(session, book.id, 'old-batch')
    batch.processing_route = 'standard'
    source = io.BytesIO()
    writer = PdfWriter()
    writer.add_blank_page(width=100, height=100)
    writer.write(source)
    source.seek(0)
    session.commit()
    app.dependency_overrides[get_db] = lambda: session
    try:
        response = TestClient(app).post(
            f'/api/v1/notebooks/{book.id}/files', data={'processing_route': 'standard'},
            files={'file': ('paper.pdf', source.read(), 'application/pdf')},
            headers={'X-Upload-Batch-ID': batch.id},
        )
    finally:
        app.dependency_overrides.pop(get_db, None)
    assert response.status_code == 201, response.text
    asset = session.get(Asset, response.json()['material']['asset_id'])
    assert asset.processing_route == 'llm'
    assert json.loads(asset.processing_config_json)['direct_file'] == DIRECT_FILE_POLICY


def test_retired_route_requires_retry_and_keeps_last_successful_version(session, engine, tmp_path, monkeypatch):
    import json

    from sqlalchemy.orm import sessionmaker

    from app.db.models import ProcessingJob
    from app.document_processing.config import DIRECT_FILE_POLICY
    from app.document_processing.service import current_run
    from app.services.asset_processing import retry_material_parse
    from app.workers import material_worker
    from tests.notebook_fixtures import (
        make_asset,
        make_course,
        make_material,
        make_notebook,
        persist_ir,
    )

    monkeypatch.setattr(settings, 'data_dir', tmp_path)
    monkeypatch.setattr(material_worker, 'SessionLocal', sessionmaker(engine, expire_on_commit=False))
    book = make_notebook(session, make_course(session))
    asset = make_asset(session, book)
    material = make_material(session, book, asset)
    original_path = tmp_path / asset.storage_key
    original_path.parent.mkdir(parents=True)
    original_path.write_bytes(b'%PDF-test')
    material.stored_filename = original_path.name
    previous = persist_ir(session, book, asset)
    job = ProcessingJob(material_id=material.id, kind='reparse_material', status='pending',
                        owner_id=book.owner_id, principal_version=1)
    session.add(job)
    session.commit()

    from app.workers import runner
    monkeypatch.setattr(runner, 'SessionLocal', sessionmaker(engine, expire_on_commit=False))
    claimed_id = runner.claim_next_job()
    assert claimed_id == job.id
    material_worker.process_material(claimed_id)
    session.expire_all()
    assert job.status == 'failed'
    assert job.error_code == 'processing_route_retired'
    assert current_run(session, asset.id).id == previous.id
    retry = retry_material_parse(session, material.id)
    assert retry.status == 'pending'
    assert asset.processing_route == material.processing_route == 'llm'
    assert json.loads(asset.processing_config_json)['direct_file'] == DIRECT_FILE_POLICY
    assert current_run(session, asset.id).id == previous.id
    assert original_path.read_bytes() == b'%PDF-test'


def test_old_switch_and_manual_ocr_routes_are_gone():
    routes = app.openapi()['paths']
    assert '/api/v1/assets/{asset_id}/processing-route' not in routes
    assert '/api/v1/materials/{material_id}/ocr' not in routes


def test_upload_replay_prefers_current_route_when_both_legacy_keys_exist(session):
    import hashlib

    from app.db.models import ProcessingJob
    from app.services.uploads import ingest_document
    from tests.notebook_fixtures import make_asset, make_material, make_notebook

    book = make_notebook(session, None)
    for route in ('standard', 'llm'):
        material = make_material(session, book, make_asset(session, book))
        material.processing_route = route
        key = hashlib.sha256(f'{book.id}:{route}:same-request'.encode()).hexdigest()
        session.add(ProcessingJob(material_id=material.id, kind='parse_material', idempotency_key=key,
                                  owner_id=book.owner_id, principal_version=1))
    session.flush()
    material, _ = ingest_document(session, course_id=None, notebook_id=book.id, source=io.BytesIO(),
        filename='lesson.pdf', lecture_title='', topic_title='', media_type=None,
        idempotency_key='same-request')
    assert material.processing_route == 'llm'


def test_image_retry_replaces_invalid_provider_even_after_legacy_attempts(session, monkeypatch):
    import json

    from sqlalchemy import select

    from app.db.models import AssetProcessingJob, NotebookAsset
    from app.document_processing.config import DIRECT_FILE_POLICY, uses_official_flash
    from app.services.asset_processing import retry_asset_parse
    from tests.notebook_fixtures import make_asset, make_notebook

    monkeypatch.setattr(settings, 'deepseek_model', 'deepseek-flash')
    monkeypatch.setattr(settings, 'deepseek_base_url', 'https://api.deepseek.com')
    book = make_notebook(session, None)
    asset = make_asset(session, book, name='figure.png', media_type='image', extension='.png')
    asset.processing_config_json = json.dumps({'direct_file': DIRECT_FILE_POLICY, 'model': 'invalid'})
    owner = session.scalar(select(NotebookAsset).where(NotebookAsset.asset_id == asset.id))
    for _ in range(5):
        session.add(AssetProcessingJob(asset_id=asset.id, notebook_id=book.id,
            owner_link_id=owner.id, kind='image_parse', status='failed',
            owner_id=book.owner_id, principal_version=1))
    session.commit()
    assert retry_asset_parse(session, asset.id).status == 'pending'
    assert uses_official_flash(json.loads(asset.processing_config_json))
