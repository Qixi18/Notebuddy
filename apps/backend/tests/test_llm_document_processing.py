"""Structured page reading for curriculum imports."""
from __future__ import annotations

import pytest

pytest_plugins = ['tests.notebook_fixtures']


def page_result(text='Visual source content for a useful learning note.'):
    return {'status': 'read', 'blocks': [{'type': 'paragraph', 'text': text}]}


def test_legacy_json_helper_preserves_null_block_levels(monkeypatch):
    result = {'status': 'read', 'blocks': [
        {'type': 'heading', 'text': 'Matrix operations', 'level': 2},
        {'type': 'paragraph', 'text': 'Multiplication combines compatible matrices.', 'level': None},
        {'type': 'equation', 'text': '', 'latex': 'AB=C', 'level': None},
        {'type': 'table', 'text': '', 'rows': [['A', 'B'], ['2', '3']], 'level': None},
    ]}
    from app.ai.deepseek import DeepSeekClient
    monkeypatch.setattr(DeepSeekClient, 'complete_json', lambda *a, **k: result)
    from app.document_processing.llm_reader import read_page_image
    blocks = read_page_image(DeepSeekClient(), b'synthetic-image', 1).blocks
    assert [block.level for block in blocks] == [2, 0, 0, 0]
    assert blocks[1].text == result['blocks'][1]['text']
    assert blocks[2].latex == 'AB=C'
    assert blocks[3].rows == [['A', 'B'], ['2', '3']]


@pytest.mark.parametrize('level', [-1, 7, 'invalid'])
def test_invalid_block_levels_still_fail(level):
    from pydantic import ValidationError

    from app.document_processing.llm_reader import ReadPage
    result = page_result()
    result['blocks'][0]['level'] = level
    with pytest.raises(ValidationError):
        ReadPage.model_validate(result)


def test_page_reader_accepts_irrelevant_metadata_and_null_optional_fields():
    from app.document_processing.llm_reader import _validate_page
    page = _validate_page({'status': 'read', 'confidence': 0.9, 'blocks': [{
        'type': 'equation', 'text': None, 'latex': 'AB=C', 'level': None,
        'uncertain': None, 'font_size': 18,
    }]}, 18)
    block = page.blocks[0]
    assert block.latex == 'AB=C'
    assert block.text == ''
    assert block.level == 0
    assert block.uncertain is False


def test_page_reader_still_rejects_blocks_without_source_content():
    from app.document_processing.llm_reader import _validate_page
    with pytest.raises(ValueError, match='无效内容块'):
        _validate_page({'status': 'read', 'blocks': [{'type': 'paragraph', 'text': None}]}, 18)
