"""Image input uses the primary provider without a separate model or preflight."""
from __future__ import annotations

import io

import pytest
from pypdf import PdfWriter

from app.core.config import settings
from app.document_processing import config
from app.document_processing.engines import vision
from app.services import processing_budget
from tests.notebook_fixtures import make_course, make_notebook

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
        media_type='application/pdf')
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


def test_image_tariff_uses_primary_prices_and_keeps_image_upper_bound(primary):
    processing_budget.ensure_budget_ready('vision')
    text = processing_budget._load_tariff('text', settings.deepseek_model)
    image = processing_budget._load_tariff('vision', settings.deepseek_model)
    assert image.input_usd_per_million == text.input_usd_per_million
    assert image.output_usd_per_million == text.output_usd_per_million
    assert image.tariff_version == text.tariff_version
    assert image.tariff_source == text.tariff_source
    assert image.max_image_tokens > 0
    assert config.provider_snapshot()['model'] == settings.deepseek_model


@pytest.mark.parametrize('budgeted', [True, False])
def test_mineru_image_enrichment_uses_primary_only_with_an_asset_budget(primary, tmp_path, monkeypatch, budgeted):
    from contextlib import nullcontext

    from app.document_processing.adapters import mineru
    from app.document_processing.ir import FigureData

    monkeypatch.setenv('NOTEBOOK_ENABLE_COST_ESTIMATES', 'true')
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
