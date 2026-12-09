"""Adapt the shared AI page reader to the curriculum's original-source contract."""
from __future__ import annotations

import time
from itertools import count, groupby
from uuid import uuid4

import httpx

from app.ai.deepseek import DeepSeekError
from app.document_processing import rendering
from app.document_processing.adapters.deepseek_files import (
    FILE_TTL_SECONDS,
    FILE_UPLOAD_TIMEOUT,
    find_uploaded_source,
    read_uploaded_source,
    upload_source,
)
from app.document_processing.checkpoints import WorkPending
from app.document_processing.config import CLOUD_FILE_PARSER, direct_file_available, route_limits
from app.document_processing.llm_reader import (
    READ_TEXT_PROMPT,
    file_text_result,
    read_page_image,
    validate_read_page,
)
from app.forest.curriculum_processing import CurriculumProcessingError
from app.notes.document import HEADING_RE, TABLE_DIVIDER_RE
from app.parsers.base import ParsedBlock, ParsedDocument, ParsedPage

_TRANSCRIBE_PROMPT = (
    READ_TEXT_PROMPT + '\n逐项转写附件中的全部课程表，保留学期和课程类别标题。'
    '课程表使用 Markdown 表格，必须保留原列名、空单元格、课程代码、课程名、学期、学分、学时、必选修和明确的先修条件。'
    '仅保留原件存在的列。缺失信息留空，不推断，不输出代码围栏。若无法完整读取，单独回答“无法读取”。'
)
_FILE_LABEL = '原文件转写'
_UPLOAD_STAGE = 'curriculum_file_upload'
_INTENT_STAGE = 'curriculum_file_intent'
_READ_STAGE = 'curriculum_file_read'


def _upload_receipt(run, path, identity):
    for slot in count():
        key = str(slot)
        receipt = run.cached(_UPLOAD_STAGE, key, identity)
        if receipt is None:
            break
        if receipt['expires_at'] > time.time() + 60:
            return receipt

    def upload():
        api_key = run.client.settings.deepseek_api_key
        intent = run.cached(_INTENT_STAGE, key, identity)
        if intent and intent['check_until'] > time.time():
            with httpx.Client(timeout=10) as client:
                existing = find_uploaded_source(client, api_key, intent['filename'], image=False)
            if existing is None:
                raise CurriculumProcessingError('上次文件上传仍未确认，暂缓再次上传以避免重复处理。')
            return existing
        if intent:
            run.forget(_INTENT_STAGE, key, identity)
        remote_name = f'notebuddy-{uuid4().hex}{path.suffix.lower()}'
        if not run.store(_INTENT_STAGE, key, identity,
                         {'filename': remote_name, 'check_until': time.time() + FILE_TTL_SECONDS + 600}):
            raise WorkPending()
        run.guard()
        run.db.commit()
        try:
            with httpx.Client(timeout=FILE_UPLOAD_TIMEOUT) as client:
                return upload_source(client, api_key, path, image=False, remote_name=remote_name)
        except DeepSeekError as exc:
            if exc.status_code in {400, 401, 402, 403, 413, 429, 503}:
                run.forget(_INTENT_STAGE, key, identity)
            raise

    receipt = run.step(_UPLOAD_STAGE, key, identity, upload, lambda value: value)
    run.forget(_INTENT_STAGE, key, identity)
    return receipt


def _source_blocks(text):
    lines = []
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith('```') or TABLE_DIVIDER_RE.match(line):
            continue
        heading = HEADING_RE.match(line)
        if heading:
            lines.append(('text', heading.group(2).strip()))
        elif '|' in line:
            lines.append(('table', line.removeprefix('|').removesuffix('|').strip()))
        else:
            lines.append(('text', line))
    return [ParsedBlock(block_type=kind, content='\n'.join(line for _, line in group), position=index,
                        extraction_method=CLOUD_FILE_PARSER, location_label=_FILE_LABEL)
            for index, (kind, group) in enumerate(groupby(lines, key=lambda item: item[0]))]


def read_curriculum_original(run, path):
    if not direct_file_available(run.snapshot.get('provider', {})):
        raise CurriculumProcessingError('原文件直读需要配置 DeepSeek 官方连接、deepseek-flash 和 API Key。')
    source = run.snapshot['source_sha256']
    read_identity = [source, _TRANSCRIBE_PROMPT]
    raw = run.cached(_READ_STAGE, 'original', read_identity)
    if raw is None:
        try:
            run.progress(10, 'uploading_file')
            receipt = _upload_receipt(run, path, source)
            run.progress(30, 'reading_file')
            raw = run.step(_READ_STAGE, 'original', read_identity,
                lambda: read_uploaded_source(run.client, receipt['id'], system_prompt=_TRANSCRIBE_PROMPT,
                    instruction='请直接读取原培养方案并转写其中的课程表。'),
                lambda value: file_text_result(value).source_text)
        except DeepSeekError as exc:
            raise CurriculumProcessingError(str(exc)) from exc
        except ValueError as exc:
            raise CurriculumProcessingError('DeepSeek 未读出完整的课程表，请检查原件或改用粘贴文本。') from exc
    blocks = _source_blocks(raw)
    return ParsedDocument(format=path.suffix.lstrip('.'), parser_version='curriculum-original-file-v1', pages=[
        ParsedPage(page_number=1, title=None, raw_text=raw, blocks=blocks,
                   location_label=_FILE_LABEL, extraction_method=CLOUD_FILE_PARSER),
    ])


def read_curriculum_document(run, path):
    pages = []
    with rendering.page_images(path, f'curriculum-{run.record.id}', route_limits('llm')[1]) as (count, render):
        for number in range(1, count + 1):
            try:
                result = run.step('curriculum_read', str(number),
                    [run.snapshot['source_sha256'], number, 'page-vision-v1'],
                    lambda number=number: read_page_image(run.client, render(number), number).model_dump(),
                    lambda value, number=number: validate_read_page(value, number).model_dump())
            except ValueError as exc:
                raise CurriculumProcessingError(f'第 {number} 页读取结果不完整或无法辨认，请检查原页清晰度后重新导入') from exc
            parsed = validate_read_page(result, number)
            blocks = []
            for index, item in enumerate(parsed.blocks):
                text = '\n'.join(' | '.join(row) for row in item.rows) if item.rows else item.text or item.latex or ''
                blocks.append(ParsedBlock(block_type='table' if item.rows else 'text',
                    content=text, position=index, location_label=f'第 {number} 页',
                    extraction_method='vision', warning='模型识别存在不确定内容，请核对原页' if item.uncertain else None))
            pages.append(ParsedPage(page_number=number, title=None,
                raw_text='\n'.join(block.content for block in blocks), blocks=blocks,
                location_label=f'第 {number} 页', extraction_method='vision'))
            run.progress(5 + round(50 * number / count), 'reading')
    return ParsedDocument(format=path.suffix.lstrip('.'), parser_version='curriculum-vision-v1', pages=pages)
