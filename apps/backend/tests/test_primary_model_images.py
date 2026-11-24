"""Image input uses the primary provider without a separate model or preflight."""
from __future__ import annotations

import io
import json

import pytest
from pypdf import PdfWriter

from app.core.config import settings
from app.document_processing import config, service
from app.document_processing.engines import vision
from app.services import processing_budget
from tests.notebook_fixtures import make_asset, make_course, make_notebook

pytest_plugins = ['tests.notebook_fixtures']


@pytest.fixture()
def primary(monkeypatch, tmp_path):
    monkeypatch.setattr(settings, 'data_dir', tmp_path)
    monkeypatch.setattr(settings, 'deepseek_base_url', 'https://primary.example/v1')
    monkeypatch.setattr(settings, 'deepseek_model', 'deepseek-test')
    monkeypatch.setattr(settings, 'deepseek_api_key', 'primary-synthetic-key')
    monkeypatch.setattr(settings, 'deepseek_timeout_seconds', 37)
    # Existing capability validation must fail for its policy, not sandbox hard-link permissions.
    (tmp_path / 'vision-capability-hmac.key').write_bytes(b'x' * 32)
    for suffix in ('BASE_URL', 'MODEL', 'API_KEY', 'TIMEOUT_SECONDS',
                   'INPUT_COST_PER_MILLION', 'OUTPUT_COST_PER_MILLION', 'PRICE_VERSION', 'PRICE_SOURCE'):
        monkeypatch.delenv('NOTEBOOK_VISION_' + suffix, raising=False)
    monkeypatch.setattr('httpx.post', lambda *_a, **_k: pytest.fail('Unexpected external request'))


def test_primary_model_accepts_ai_upload_without_preflight(session, primary):
    from app.services.uploads import ingest_document

    book = make_notebook(session, make_course(session))
    writer = PdfWriter()
    writer.add_blank_page(width=200, height=200)
    source = io.BytesIO()
    writer.write(source)
    source.seek(0)
    material, job = ingest_document(session, course_id=book.course_id, notebook_id=book.id,
        source=source, filename='synthetic.pdf', lecture_title='', topic_title='',
        media_type='application/pdf', processing_route='llm')
    assert material.processing_route == 'llm'
    assert job.status == 'pending'
    assert not vision._capability_path().exists()


def test_primary_model_ignores_independent_visual_connection(primary, monkeypatch):
    monkeypatch.setenv('NOTEBOOK_VISION_MODEL', 'obsolete-model')
    monkeypatch.setenv('NOTEBOOK_VISION_API_KEY', 'obsolete-key')
    monkeypatch.setenv('NOTEBOOK_VISION_BASE_URL', 'https://obsolete.example/v1')
    assert vision._settings() == {'model': 'deepseek-test', 'api_key': 'primary-synthetic-key',
        'base_url': 'https://primary.example/v1', 'timeout': 37}
    assert vision.availability().available


def test_plain_image_reader_preserves_provider_code_indentation(primary, monkeypatch):
    import httpx

    from app.ai.deepseek import DeepSeekClient
    from app.document_processing.llm_reader import read_page_text

    source = '    example_code()\n\n保留末尾换行。\n'

    def respond(url, **kwargs):
        return httpx.Response(200, request=httpx.Request('POST', url), json={
            'choices': [{'finish_reason': 'stop', 'message': {'content': source}}],
        })

    monkeypatch.setattr(httpx, 'post', respond)
    assert read_page_text(DeepSeekClient(), b'synthetic-image', 1).source_text == source


@pytest.mark.parametrize('mode', ['vision', 'hybrid'])
def test_both_readers_use_frozen_primary_identity_without_capability_cache(
    session, primary, tmp_path, monkeypatch, mode,
):
    from app.ai.deepseek import DeepSeekClient
    from app.document_processing import hybrid

    book = make_notebook(session, make_course(session))
    asset = make_asset(session, book, name='synthetic.pdf')
    asset.processing_route = 'llm'
    asset.processing_config_json = json.dumps({
        'model': 'frozen-primary', 'base_url': 'https://frozen.example/v1', 'timeout_seconds': 23,
        'reading_mode': mode, 'vision': {'model': 'obsolete-model', 'base_url': 'https://obsolete.example'},
        'vision_capability_fingerprint': 'obsolete-unverified-fingerprint',
    })
    path = tmp_path / 'synthetic.pdf'
    writer = PdfWriter()
    writer.add_blank_page(width=200, height=200)
    writer.write(path)
    import fitz
    with fitz.open(path) as pdf:
        pdf[0].insert_text((20, 40), 'Synthetic evidence for primary image input.')
        pdf.saveIncr()
    monkeypatch.setattr(hybrid, 'local_pages', lambda *_a, **_k: {})
    monkeypatch.setattr(hybrid, 'enhance_page', lambda *_a, **_k: None)
    calls = []

    def answer(self, messages, **kwargs):
        calls.append((self.settings, messages))
        return 'Synthetic page evidence.'

    monkeypatch.setattr(DeepSeekClient, 'complete', answer)
    session.commit()
    run = service.create_parse_run(session, asset=asset)
    outcome = service.execute_parse_run(session, run.id, source_path=path)
    assert outcome.run.status == 'completed'
    assert len(calls) == 1
    captured, messages = calls[0]
    assert captured.deepseek_model == 'frozen-primary'
    assert captured.deepseek_base_url == 'https://frozen.example/v1'
    assert captured.deepseek_timeout_seconds == 23
    assert captured.deepseek_api_key == 'primary-synthetic-key'
    assert messages[1]['content'][1]['type'] == 'image_url'
    assert not vision._capability_path().exists()


def test_image_tariff_uses_primary_prices_and_keeps_image_upper_bound(primary):
    processing_budget.ensure_budget_ready('vision')
    text = processing_budget._load_tariff('text', settings.deepseek_model)
    image = processing_budget._load_tariff('vision', settings.deepseek_model)
    assert image.input_usd_per_million == text.input_usd_per_million
    assert image.output_usd_per_million == text.output_usd_per_million
    assert image.tariff_version == text.tariff_version
    assert image.tariff_source == text.tariff_source
    assert image.max_image_tokens > 0
    assert config.provider_snapshot()['vision']['model'] == settings.deepseek_model


@pytest.mark.parametrize('budgeted', [True, False])
def test_mineru_image_enrichment_uses_primary_only_with_an_asset_budget(primary, tmp_path, monkeypatch, budgeted):
    from contextlib import nullcontext

    from app.document_processing.adapters import mineru
    from app.document_processing.ir import FigureData

    crop = tmp_path / 'crop.png'
    crop.write_bytes(b'synthetic-image')
    calls = []

    def describe(*_a, **_k):
        calls.append(processing_budget.active_budget_guard())
        return vision.VisionResult(description='Synthetic figure', uncertain=False)

    monkeypatch.setattr(vision, 'describe', describe)
    if not budgeted:
        # A legacy separate-model environment must not allow unmetered requests.
        monkeypatch.setenv('NOTEBOOK_VISION_BASE_URL', 'https://obsolete.example')
        monkeypatch.setenv('NOTEBOOK_VISION_MODEL', 'obsolete')
    scope = processing_budget.processing_budget_scope(asset_ids=['asset'], notebook_id='book',
        stage='parse', kind='vision') if budgeted else nullcontext()
    with scope:
        blocks = mineru._enrich_mineru_figure(FigureData(image_key='crop.png'), 'crop.png',
            asset_id='asset', page_number=1, order=0, global_order=0, bbox=None)
    assert bool(blocks) is budgeted
    assert len(calls) == int(budgeted)
    assert all(call is not None for call in calls)


def test_standard_mineru_service_enters_asset_budget_before_parsing(session, primary, tmp_path, monkeypatch):
    from tests.notebook_fixtures import simple_ir

    book = make_notebook(session, make_course(session))
    asset = make_asset(session, book, name='synthetic.pdf')
    asset.processing_route = 'standard'
    monkeypatch.setenv('NOTEBOOK_DOCUMENT_PARSER', 'mineru')
    seen = []

    def parse(_path, context):
        seen.append(processing_budget.active_budget_guard())
        return simple_ir(asset.id, context.parse_run_id)

    monkeypatch.setattr(service, 'parse_with_mineru', parse)
    run = service.create_parse_run(session, asset=asset)
    service.execute_parse_run(session, run.id, source_path=tmp_path / 'synthetic.pdf')
    assert len(seen) == 1
    assert seen[0] is not None
    assert seen[0].context.asset_ids == (asset.id,)
    assert seen[0].context.kind == 'vision'
