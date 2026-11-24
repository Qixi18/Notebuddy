"""Runtime reading accepts source Markdown without provider JSON contracts."""
from __future__ import annotations

import json

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.orm import sessionmaker

from app.ai.deepseek import DeepSeekClient, DeepSeekError
from app.core.config import settings
from app.db.models import ProcessingStep
from app.document_processing import hybrid, service
from app.services import processing_budget
from tests.test_hybrid_document_processing import setup_hybrid

pytest_plugins = ['tests.notebook_fixtures']

SOURCE = '# 原文 "引号"\n\n公式：$\\frac{x}{y}=2$，保留 \\unknown。\n\n| x | y |\n|---|---|\n| 1 | 2 |'


@pytest.mark.parametrize('mode', [None, 'vision', 'hybrid'])
def test_runtime_reads_markdown_without_json_even_for_old_snapshots(
    session, tmp_path, monkeypatch, mode,
):
    asset, path = setup_hybrid(session, tmp_path, monkeypatch, pages=1)
    monkeypatch.setattr(settings, 'deepseek_api_key', 'synthetic-reader-key')
    monkeypatch.setattr(processing_budget, 'SessionLocal',
                        sessionmaker(bind=session.get_bind(), expire_on_commit=False))
    config = json.loads(asset.processing_config_json)
    if mode is None:
        config.pop('reading_mode')
    else:
        config['reading_mode'] = mode
    asset.processing_config_json = json.dumps(config)
    session.commit()
    monkeypatch.setattr(hybrid, 'local_pages', lambda *_a, **_k: {})
    monkeypatch.setattr(hybrid, 'enhance_page', lambda *_a, **_k: None)
    payloads = []

    def respond(url, **kwargs):
        payload = kwargs['json']
        payloads.append(payload)
        assert 'response_format' not in payload
        assert payload['model'] == 'text-test'
        assert any(item['type'] == 'image_url' for item in payload['messages'][-1]['content'])
        return httpx.Response(200, request=httpx.Request('POST', url), json={
            'choices': [{'finish_reason': 'stop', 'message': {'content': SOURCE}}],
            'usage': {'prompt_tokens': 120, 'completion_tokens': 80, 'total_tokens': 200},
        })

    monkeypatch.setattr(httpx, 'post', respond)
    monkeypatch.setattr(DeepSeekClient, 'complete_json', lambda *_a, **_k: pytest.fail('JSON reader used'))
    run = service.create_parse_run(session, asset=asset)
    outcome = service.execute_parse_run(session, run.id, source_path=path)
    assert outcome.ir.pages[0].text == SOURCE
    assert outcome.ir.quality.generation_allowed
    blocks = list(outcome.ir.all_blocks())
    assert blocks and all(block.type == 'paragraph' for block in blocks)
    assert all(block.source.asset_id == asset.id and block.source.page_number == 1
               and block.source.render_key for block in blocks)
    assert (tmp_path / outcome.ir.pages[0].render_key).is_file()
    assert len(payloads) == 1
    retry = service.create_parse_run(session, asset=asset, reparse=True)
    reused = service.execute_parse_run(session, retry.id, source_path=path)
    assert reused.ir.pages[0].text == SOURCE
    assert all(block.block_id.startswith(retry.id[:8]) for block in reused.ir.all_blocks())
    assert len(payloads) == 1


@pytest.mark.parametrize('mode', ['vision', 'hybrid'])
@pytest.mark.parametrize('response,finish,match', [
    ('', 'stop', '空|可用内容'),
    ('无法读取', 'stop', '无法读取'),
    ('无法读取：图片太模糊。', 'stop', '无法读取'),
    ('该页面为空白页，没有可读取的内容。', 'stop', '空白'),
    ('Partial content', 'length', '截断'),
])
def test_runtime_does_not_cache_empty_unreadable_or_truncated_source(
    session, tmp_path, monkeypatch, mode, response, finish, match,
):
    asset, path = setup_hybrid(session, tmp_path, monkeypatch, pages=1)
    config = json.loads(asset.processing_config_json)
    config['reading_mode'] = mode
    asset.processing_config_json = json.dumps(config)
    session.commit()
    monkeypatch.setattr(hybrid, 'local_pages', lambda *_a, **_k: {})
    monkeypatch.setattr(hybrid, 'enhance_page', lambda *_a, **_k: None)

    def answer(self, *_a, **_k):
        self.last_finish_reason = finish
        return response

    monkeypatch.setattr(DeepSeekClient, 'complete', answer)
    run = service.create_parse_run(session, asset=asset)
    with pytest.raises((ValueError, DeepSeekError), match=match):
        service.execute_parse_run(session, run.id, source_path=path)
    assert session.scalar(select(ProcessingStep)) is None
    assert service.current_run(session, asset.id) is None


@pytest.mark.parametrize('mode', ['vision', 'hybrid'])
def test_long_page_preserves_math_code_and_whitespace_across_chunks_and_cache(
    session, tmp_path, monkeypatch, mode,
):
    asset, path = setup_hybrid(session, tmp_path, monkeypatch, pages=1)
    config = json.loads(asset.processing_config_json)
    config['reading_mode'] = mode
    asset.processing_config_json = json.dumps(config)
    session.commit()
    monkeypatch.setattr(hybrid, 'local_pages', lambda *_a, **_k: {})
    monkeypatch.setattr(hybrid, 'enhance_page', lambda *_a, **_k: None)
    source = ('A' * 3998 + '\\frac{x}{y}\n\n```python\n' +
              '    result = value + 1\n' * 250 + '```\n\n尾部原文。\n')
    monkeypatch.setattr(DeepSeekClient, 'complete', lambda *_a, **_k: source)
    first = service.create_parse_run(session, asset=asset)
    result = service.execute_parse_run(session, first.id, source_path=path)
    assert result.ir.pages[0].text == source
    assert ''.join(block.text for block in result.ir.pages[0].blocks) == source
    monkeypatch.setattr(DeepSeekClient, 'complete',
                        lambda *_a, **_k: pytest.fail('Successful text read replayed'))
    retry = service.create_parse_run(session, asset=asset, reparse=True)
    reused = service.execute_parse_run(session, retry.id, source_path=path)
    assert reused.ir.pages[0].text == source
    assert ''.join(block.text for block in reused.ir.pages[0].blocks) == source


@pytest.mark.parametrize('mode', ['vision', 'hybrid'])
@pytest.mark.parametrize('source', [
    '清晰标题：微分方程\n\n公式 $y=2x$。局部无法读取：图片太模糊。',
    '无法读取：图片太模糊。\n\n可见原文：矩阵乘法 AB=C。',
    '无法读取：图片太模糊。可见原文：矩阵乘法 AB=C。',
])
def test_local_unreadable_notice_does_not_discard_readable_source(
    session, tmp_path, monkeypatch, mode, source,
):
    asset, path = setup_hybrid(session, tmp_path, monkeypatch, pages=1)
    config = json.loads(asset.processing_config_json)
    config['reading_mode'] = mode
    asset.processing_config_json = json.dumps(config)
    session.commit()
    monkeypatch.setattr(hybrid, 'local_pages', lambda *_a, **_k: {})
    monkeypatch.setattr(hybrid, 'enhance_page', lambda *_a, **_k: None)
    monkeypatch.setattr(DeepSeekClient, 'complete', lambda *_a, **_k: source)
    run = service.create_parse_run(session, asset=asset)
    result = service.execute_parse_run(session, run.id, source_path=path)
    assert result.ir.pages[0].text == source


def test_blank_explanation_requires_and_accepts_a_white_raster():
    from io import BytesIO
    from types import SimpleNamespace

    from PIL import Image

    from app.document_processing.llm_reader import read_page_text

    buffer = BytesIO()
    Image.new('RGB', (100, 100), 'white').save(buffer, format='PNG')
    client = SimpleNamespace(last_finish_reason='stop',
        complete=lambda *_a, **_k: '该页面为空白页，没有可读取的内容。')
    assert read_page_text(client, buffer.getvalue(), 1).status == 'blank'


@pytest.mark.parametrize('mode', ['vision', 'hybrid'])
def test_cancel_during_text_read_does_not_cache_result(session, tmp_path, monkeypatch, mode):
    asset, path = setup_hybrid(session, tmp_path, monkeypatch, pages=1)
    config = json.loads(asset.processing_config_json)
    config['reading_mode'] = mode
    asset.processing_config_json = json.dumps(config)
    session.commit()
    monkeypatch.setattr(hybrid, 'local_pages', lambda *_a, **_k: {})
    monkeypatch.setattr(hybrid, 'enhance_page', lambda *_a, **_k: None)
    run = service.create_parse_run(session, asset=asset)

    def answer(*_a, **_k):
        run.status = 'failed'
        session.commit()
        return SOURCE

    monkeypatch.setattr(DeepSeekClient, 'complete', answer)
    with pytest.raises(RuntimeError, match='已停止'):
        service.execute_parse_run(session, run.id, source_path=path)
    assert session.scalar(select(ProcessingStep)) is None
    assert service.current_run(session, asset.id) is None
