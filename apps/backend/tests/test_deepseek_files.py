import json
from io import BytesIO

import httpx
import pytest
from PIL import Image

from app.document_processing.adapters.deepseek_files import find_uploaded_source, upload_source

pytest_plugins = ['tests.notebook_fixtures']


@pytest.mark.parametrize(('suffix', 'image', 'purpose'), [
    ('.pdf', False, b'rich_layout_recognition'),
    ('.pptx', False, b'rich_layout_recognition'),
    ('.docx', False, b'rich_layout_recognition'),
    ('.png', True, b'user_data'),
])
def test_uploads_the_original_bytes_with_the_correct_purpose(tmp_path, suffix, image, purpose):
    asset = tmp_path / f'source{suffix}'
    asset.write_bytes(b'original-synthetic-input')

    def respond(request):
        assert str(request.url) == 'https://api.deepseek.com/files'
        assert request.headers['authorization'] == 'Bearer synthetic'
        assert purpose in request.content
        assert b'expires_after[seconds]' in request.content
        assert b'original-synthetic-input' in request.content
        assert request.content.index(b'name="purpose"') < request.content.index(b'name="file"')
        return httpx.Response(200, json={'id': 'file-api-synthetic'})

    with httpx.Client(transport=httpx.MockTransport(respond)) as client:
        assert upload_source(client, 'synthetic', asset, image=image)['id'] == 'file-api-synthetic'


def test_recovery_matches_the_opaque_upload_name():
    def respond(request):
        assert request.method == 'GET'
        assert request.url.params['purpose'] == 'rich_layout_recognition'
        return httpx.Response(200, json={'data': [
            {'id': 'file-api-other', 'filename': 'unrelated.docx'},
            {'id': 'file-api-target', 'filename': 'notebuddy-target.docx', 'expires_at': 4_000_000_000},
        ]})

    with httpx.Client(transport=httpx.MockTransport(respond)) as client:
        result = find_uploaded_source(client, 'synthetic', 'notebuddy-target.docx', image=False)
    assert result == {'id': 'file-api-target', 'expires_at': 4_000_000_000}


def _original(suffix, pdf_text_case=None):
    buf = BytesIO()
    if suffix == '.png':
        Image.new('RGB', (32, 32), 'blue').save(buf, format='PNG')
    elif suffix == '.pptx':
        from pptx import Presentation
        slides = Presentation()
        slides.slides.add_slide(slides.slide_layouts[0]).shapes.title.text = 'Cloud slides'
        slides.save(buf)
    elif suffix == '.docx':
        from docx import Document
        document = Document()
        document.add_paragraph('Cloud document')
        document.save(buf)
    elif pdf_text_case:
        import pymupdf

        with pymupdf.open() as pdf:
            first = pdf.new_page()
            first.insert_text((40, 70), 'The oscilloscope plots voltage over time.'
                              if pdf_text_case == 'pdf_duplicate' else 'Digital systems lecture notes')
            pdf.new_page().insert_text((40, 70), 'The oscilloscope plots voltage over time.')
            return pdf.tobytes()
    else:
        from pypdf import PdfWriter
        writer = PdfWriter()
        writer.add_blank_page(160, 180)
        writer.write(buf)
    return buf.getvalue()


@pytest.mark.parametrize(('suffix', 'failure'), [
    ('.pdf', None), ('.pptx', None), ('.docx', None), ('.png', None),
    ('.docx', 'lost_upload'), ('.pptx', 'truncated'),
    ('.pdf', 'pdf_unique'), ('.pdf', 'pdf_duplicate'),
])
def test_original_upload_and_worker_use_cloud_then_cite_file(session, engine, tmp_path, monkeypatch, suffix, failure):
    from sqlalchemy import select
    from sqlalchemy.orm import sessionmaker

    from app.ai.deepseek import DeepSeekClient, DeepSeekError
    from app.ai.notebook_qa import _document_chunks
    from app.core.config import settings
    from app.db.models import Notebook, NotebookGenerationJob
    from app.document_processing import cloud_files, rendering, service
    from app.notes.document import load_document
    from app.notes.store import block_source_payload
    from app.services import processing_budget
    from app.services.asset_uploads import upload_notebook_asset
    from app.services.document_reads import get_document_page_evidence
    from app.services.generation_jobs import create_generation_job
    from app.workers import asset_worker, material_worker, notebook_generation_worker, runner
    from tests.notebook_fixtures import make_course, make_notebook

    # The default deployment setting disables optional cost estimates. File
    # ingestion must still work when the budget guard is absent.
    monkeypatch.setenv("NOTEBOOK_ENABLE_COST_ESTIMATES", "false")

    for name, value in {
        'data_dir': tmp_path,
        'deepseek_model': 'deepseek-flash', 'deepseek_base_url': 'https://api.deepseek.com',
        'deepseek_api_key': 'synthetic',
    }.items():
        monkeypatch.setattr(settings, name, value)
    session_factory = sessionmaker(bind=engine, expire_on_commit=False)
    for module in (material_worker, asset_worker, processing_budget,
                   notebook_generation_worker, runner):
        monkeypatch.setattr(module, 'SessionLocal', session_factory)
    monkeypatch.setattr(rendering, 'convert_office', lambda *a, **k: pytest.fail('Local Office conversion'))
    pdf_text_case = failure if failure and failure.startswith('pdf_') else None
    raw = _original(suffix, pdf_text_case)
    uploaded = []
    remote_names = []
    reads = []
    receipt = {'id': 'file-api-source', 'expires_at': 4_000_000_000}

    def upload(_, __, path, *, image, remote_name):
        assert image == (suffix == '.png')
        assert remote_name.startswith('notebuddy-') and remote_name.endswith(suffix)
        remote_names.append(remote_name)
        uploaded.append(path.read_bytes())
        if failure == 'lost_upload':
            raise DeepSeekError('Upload receipt lost', code='deepseek_file_upload_unconfirmed')
        return receipt

    def recover(_, __, name, *, image):
        assert remote_names == [name] and not image
        return receipt

    def read(self, messages, **kwargs):
        if isinstance(messages[1]['content'], str):
            assert 'The oscilloscope plots voltage over time.' in messages[1]['content']
            self.last_finish_reason = 'stop'
            if 'draft_markdown' in json.loads(messages[1]['content']):
                return 'PASS'
            return '## 电压\n\n---\n\n用 \\(V\\) 表示电压。\n\n\\[\nV=IR\n\\]'
        assert messages[1]['content'][0] == {'type': 'file', 'file_id': 'file-api-source'}
        reads.append(True)
        self.last_finish_reason = 'length' if failure == 'truncated' and len(reads) == 1 else 'stop'
        if pdf_text_case:
            return 'The oscilloscope plots voltage over time.'
        return '# Oscilloscope\n\nThe oscilloscope plots voltage over time.'

    monkeypatch.setattr(cloud_files, 'upload_source', upload)
    monkeypatch.setattr(cloud_files, 'find_uploaded_source', recover)
    monkeypatch.setattr(DeepSeekClient, 'complete', read)
    book = make_notebook(session, make_course(session))
    result = upload_notebook_asset(session, notebook_id=book.id, filename=f'lesson{suffix}',
        source=BytesIO(raw), image_data=None, media_type=None, upload_batch_id=None)
    assert result.asset.processing_route == 'llm'
    if suffix == '.png':
        job, process = result.job, asset_worker.process_asset_job
    else:
        from app.db.models import Material, ProcessingJob
        job = session.scalar(select(ProcessingJob).join(Material).where(Material.asset_id == result.asset.id))
        process = material_worker.process_material
    statuses = ('pending', 'completed')
    if failure == 'lost_upload':
        statuses = ('failed', *statuses)
    elif failure == 'truncated':
        statuses = ('pending', 'failed', 'completed')
    for expected in statuses:
        job.status = 'pending'
        session.commit()
        claimed_id = (
            asset_worker.claim_next_asset_job()
            if suffix == '.png' else runner.claim_next_job()
        )
        assert claimed_id == job.id
        process(claimed_id)
        session.refresh(job)
        assert job.status == expected, job.error_message
        if expected == 'failed':
            assert service.current_run(session, result.asset.id) is None
    assert uploaded == [raw]
    run = service.current_run(session, result.asset.id)
    assert run.parser_name == 'deepseek-files'
    generated = create_generation_job(session, book.id, [result.asset.id], 'cloud-generation')
    assert notebook_generation_worker.claim_next_generation_job() == generated['id']
    notebook_generation_worker.process_generation_job(generated['id'])
    session.expire_all()
    generated_job = session.get(NotebookGenerationJob, generated['id'])
    assert generated_job.status == 'completed', generated_job.error_message
    document = load_document(session.get(Notebook, book.id).document_json).content
    assert [node['type'] for node in document['content']] == ['heading', 'paragraph', 'blockMath']
    formula = document['content'][-1]
    assert formula['attrs']['latex'] == 'V=IR'
    [source] = block_source_payload(session, book.id, formula['attrs']['blockId'])
    original_url = f'/api/v1/notebooks/{book.id}/assets/{result.asset.id}/content'
    if failure == 'pdf_unique':
        assert source['page_number'] == 2
        assert source['location_label'] == '第 2 页'
        assert source['original_url'] == f'{original_url}#page=2'
        [evidence] = get_document_page_evidence(session, result.asset.id, 1, notebook_id=book.id, run_id=run.id)
        assert evidence['original_pdf_page'] == 2
    else:
        assert source['page_number'] is None
        assert source['original_url'] == original_url
    chunks = _document_chunks(session, book, 'oscilloscope')
    assert chunks and all(chunk.location_label == '原文件' and not chunk.page_number for chunk in chunks)
    if failure == 'pdf_unique':
        _check_uploaded_pdf_revision(session, book, result.asset.id, formula, monkeypatch)


def _check_uploaded_pdf_revision(session, book, asset_id, formula, monkeypatch):
    import json
    from uuid import uuid4

    from fastapi.testclient import TestClient
    from sqlalchemy import select

    from app.ai.deepseek import DeepSeekClient
    from app.db.database import get_db
    from app.db.models import NotebookAsset, utc_now
    from app.main import app
    from app.notes.document import load_document

    monkeypatch.setenv("NOTEBOOK_DEPLOYMENT_MODE", "local")
    monkeypatch.setenv("NOTEBOOK_REQUIRE_IDENTITY", "false")
    monkeypatch.delenv("GATEWAY_INTERNAL_SECRET", raising=False)

    def revise(self, messages, **kwargs):
        data = json.loads(messages[1]["content"])
        assert "V=IR" in data["selection"]
        assert data["sources"] == [{
            "id": "S1", "title": "lesson.pdf", "quote": "The oscilloscope plots voltage over time.",
        }]
        self.last_finish_reason = "stop"
        return {"replacement": "$$ I=V/R $$", "rationale": "改写成求电流的形式。", "evidence_ids": ["S1"]}

    monkeypatch.setattr(DeepSeekClient, "complete_json", revise)
    monkeypatch.setitem(app.dependency_overrides, get_db, lambda: session)
    client = TestClient(app)
    base = f"/api/v1/notebooks/{book.id}/edit-suggestions"
    revision = book.document_revision
    block_id = formula["attrs"]["blockId"]
    command = {"expected_revision": revision, "block_id": block_id, "intent": "clarify",
               "request_id": str(uuid4())}
    preview = client.post(f"{base}/selection", json=command)
    assert preview.status_code == 201, preview.text
    draft = preview.json()
    [source] = draft["operations"][0]["sources"]
    assert source["page_number"] == 2
    assert source["url"].endswith(f"/{asset_id}/content#page=2")
    review_url = f"{base}/{draft['id']}/review"
    link = session.scalar(select(NotebookAsset).where(
        NotebookAsset.asset_id == asset_id, NotebookAsset.notebook_id == book.id))
    link.detached_at = utc_now()
    session.commit()
    assert client.post(review_url, json={"decision": "accept", "expected_revision": revision}).status_code == 409
    assert book.document_revision == revision
    link.detached_at = None
    session.commit()
    review = client.post(review_url, json={"decision": "accept", "expected_revision": revision})
    assert review.status_code == 200, review.text
    revised = load_document(book.document_json).content["content"][-1]
    assert revised["attrs"]["blockId"] == block_id
    assert revised["attrs"]["latex"] == "I=V/R"
    document_url = f"/api/v1/courses/{book.course_id}/notebooks/{book.id}"
    restored = client.post(f"{document_url}/revisions/{revision}/restore", json={"expected_revision": revision + 1})
    assert restored.status_code == 200, restored.text
    assert restored.json()["content"]["content"][-1]["attrs"]["latex"] == "V=IR"
