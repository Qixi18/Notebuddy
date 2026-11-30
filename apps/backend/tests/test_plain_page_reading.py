import pytest

from app.document_processing.llm_reader import file_text_result


def test_long_file_keeps_markdown_formula_code_and_whitespace_across_chunks():
    source = 'A' * 3998 + r'\frac{x}{y}' + '\n\n    result = value + 1\n' * 250 + '尾部原文。\n'
    result = file_text_result(source)
    assert result.source_text == source
    assert ''.join(block.text for block in result.blocks) == source
    assert all(len(block.text) <= 4000 for block in result.blocks)


@pytest.mark.parametrize('source', [
    '清晰标题：微分方程。局部无法读取：图片太模糊。',
    '无法读取：图片太模糊。可见原文：矩阵乘法 AB=C。',
])
def test_partial_read_keeps_meaningful_source_even_if_a_local_part_is_unclear(source):
    assert file_text_result(source).source_text == source


@pytest.mark.parametrize('source', [' ', '无法读取', '该页面为空白页，没有可读取的内容。'])
def test_file_reader_rejects_empty_or_unreadable_source(source):
    with pytest.raises(ValueError):
        file_text_result(source)
