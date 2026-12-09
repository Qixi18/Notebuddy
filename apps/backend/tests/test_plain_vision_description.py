"""Optional standard-route image enrichment accepts normal source Markdown."""
from __future__ import annotations

import pytest
from sqlalchemy.orm import sessionmaker

from app.core.config import settings
from app.document_processing.adapters import image, mineru, pdf
from app.document_processing.engines import vision
from app.document_processing.ir import FigureData, PageIR
from app.services import processing_budget
from tests.notebook_fixtures import make_asset, make_notebook

pytest_plugins = ['tests.notebook_fixtures']

SOURCE = '```python\n    x = "quoted"\n```\n\n公式 $\\frac{x}{y}=2$。'


@pytest.fixture()
def provider(monkeypatch):
    monkeypatch.setattr(settings, 'deepseek_base_url', 'https://primary.example/v1')
    monkeypatch.setattr(settings, 'deepseek_model', 'primary-describe-test')
    monkeypatch.setattr(settings, 'deepseek_api_key', 'synthetic-key')
    state = {'content': SOURCE, 'finish': 'stop', 'calls': []}

    class Response:
        def raise_for_status(self):
            pass

        def json(self):
            return {'choices': [{'finish_reason': state['finish'],
                                 'message': {'content': state['content']}}],
                    'usage': {'prompt_tokens': 100, 'completion_tokens': 50}}

    class Client:
        def __init__(self, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            pass

        def post(self, url, *, json, headers):
            state['calls'].append(json)
            assert json['model'] == 'primary-describe-test'
            assert 'response_format' not in json
            return Response()

    monkeypatch.setattr('httpx.Client', Client)
    return state


def test_plain_description_retains_markdown_without_inventing_structure(provider):
    result = vision.describe(b'synthetic-image')
    assert result.description == SOURCE
    assert result.latex is None and result.table is None and result.figure is None
    assert result.uncertain is False and result.warnings == []
    assert len(provider['calls']) == 1
    assert 'Markdown' in provider['calls'][0]['messages'][0]['content'][0]['text']


@pytest.mark.parametrize('caller', ['image', 'pdf', 'mineru'])
def test_standard_adapters_keep_plain_description_source(
    session, tmp_path, monkeypatch, provider, caller,
):
    monkeypatch.setattr(settings, 'data_dir', tmp_path)
    monkeypatch.setattr(processing_budget, 'SessionLocal',
                        sessionmaker(bind=session.get_bind(), expire_on_commit=False))
    book = make_notebook(session, None)
    asset = make_asset(session, book)
    session.commit()
    context = pdf.ParseContext(asset_id=asset.id, parse_run_id='synthetic-run')
    page = PageIR(page_id='synthetic-p1', page_number=1)
    if caller == 'pdf':
        blocks = pdf._describe_page_image(b'image', page, context, render_key='derived/page.png',
                                         start_global=0, describe=vision.describe)
    elif caller == 'image':
        blocks = []
        image._apply_vision(vision.describe(b'image'), page, blocks, context, index_base=0)
    else:
        monkeypatch.setenv('NOTEBOOK_ENABLE_COST_ESTIMATES', 'true')
        image_key = 'derived/crop.png'
        crop = tmp_path / image_key
        crop.parent.mkdir(parents=True)
        crop.write_bytes(b'synthetic-image')
        with processing_budget.processing_budget_scope(
            asset_ids=[asset.id], notebook_id=book.id, stage='parse', kind='vision',
        ):
            blocks = mineru._enrich_mineru_figure(FigureData(image_key=image_key), image_key,
                asset_id=asset.id, page_number=1, order=0, global_order=0, bbox=None)
    assert len(blocks) == 1
    assert blocks[0].text == SOURCE
    assert blocks[0].source.asset_id == asset.id
    assert blocks[0].latex is None and blocks[0].table is None
    assert blocks[0].figure.description == SOURCE
    assert not blocks[0].figure.nodes and not blocks[0].figure.edges
    assert len(provider['calls']) == 1


@pytest.mark.parametrize('content,finish', [
    ('', 'stop'), ('Some partial formula', 'length'),
    ('无法读取：图片太模糊。', 'stop'),
    ('该页面为空白页，没有可读取的内容。', 'stop'),
])
def test_optional_enrichment_does_not_return_failure_notices_as_source(provider, content, finish):
    provider.update(content=content, finish=finish)
    result = vision.describe(b'image')
    assert result.description is None
    assert result.latex is None and result.table is None and result.figure is None
    assert result.uncertain and result.warnings


def test_mixed_readable_content_survives_a_local_unreadable_notice(provider):
    provider['content'] = SOURCE + '\n\n局部无法读取：图片太模糊。'
    assert vision.describe(b'image').description == provider['content']


def test_json_example_inside_source_markdown_is_not_treated_as_response_schema(provider):
    provider['content'] = '原文代码示例：\n```json\n{"description":"示例字段"}\n```\n\n原文说明。'
    assert vision.describe(b'image').description == provider['content']


@pytest.mark.parametrize('source', [
    '{"description":"示例字段","id":1}',
    '```json\n{"description":"示例字段","id":1}\n```',
    '{"description":"示例字段","latex":null,"table":null,"figure":null,"uncertain":false}',
])
def test_standalone_json_source_is_preserved_without_legacy_opt_in(provider, source):
    provider['content'] = source
    result = vision.describe(b'image')
    assert result.description == source
    assert result.latex is None and result.table is None and result.figure is None
