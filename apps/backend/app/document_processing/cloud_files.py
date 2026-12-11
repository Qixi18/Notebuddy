"""Read original files with DeepSeek Flash, keeping unverified sources at file level."""
from __future__ import annotations

import json
import re
import time
from uuid import uuid4

import httpx
from sqlalchemy import delete, select

from app.ai.deepseek import DeepSeekError
from app.ai.request_control import request_checkpoint
from app.core.config import settings
from app.core.feature_flags import pricing_enabled
from app.db.models import NotebookAsset, ProcessingStep
from app.document_processing.adapters.deepseek_files import (
    FILE_LIMIT_BYTES,
    FILE_TTL_SECONDS,
    FILE_UPLOAD_TIMEOUT,
    find_uploaded_source,
    read_uploaded_source,
    upload_source,
)
from app.document_processing.checkpoints import fingerprint, get_step, put_step
from app.document_processing.config import (
    CLOUD_FILE_PARSER,
    ORIGINAL_FILE_LABEL,
    direct_file_available,
    vision_client,
)
from app.document_processing.engines.vision import config_fingerprint
from app.document_processing.ir import DocumentIR, QualityReport, SectionIR
from app.document_processing.llm_reader import (
    READ_TEXT_PROMPT,
    ReadingPending,
    ReadPage,
    file_text_result,
    reading_page,
)
from app.document_processing.normalization.blocks import normalize_standard_blocks
from app.document_processing.pdf_source_pages import verify_pdf_source_pages
from app.services.processing_budget import (
    ProcessingBudgetError,
    active_budget_guard,
    processing_budget_scope,
)

_UPLOAD_STAGE = 'deepseek-file-upload'
_UPLOAD_INTENT_STAGE = 'deepseek-file-intent'
_READ_STAGE = 'deepseek-file-read'
_STEP = 'original'


def _pdf_passages(parsed: ReadPage) -> ReadPage:
    """Use Markdown paragraph boundaries to keep source passages page-sized."""
    passages = []
    for block in parsed.blocks:
        start = 0
        for separator in re.finditer(r"\n(?:[ \t]*\n)+", block.text):
            end = separator.end()
            if block.text[start:end].strip():
                passages.append(block.model_copy(update={"text": block.text[start:end]}))
                start = end
        if start < len(block.text):
            passages.append(block.model_copy(update={"text": block.text[start:]}))
        if len(passages) > 500:
            return parsed
    return parsed.model_copy(update={"blocks": passages})


def _clear_step(db, asset_id, stage, identity):
    db.execute(delete(ProcessingStep).where(ProcessingStep.scope == asset_id,
        ProcessingStep.stage == stage, ProcessingStep.step_key == _STEP,
        ProcessingStep.fingerprint == identity))
    db.commit()


def read_original_file(db, run, asset, path, *, progress=None, before_publish=None) -> DocumentIR:
    config = json.loads(run.config_json or '{}').get('provider', {})
    if not direct_file_available(config):
        raise DeepSeekError('原文件直读需要有效的 DeepSeek 官方连接及 deepseek-flash',
                            code='deepseek_file_provider_required')
    if path.stat().st_size > FILE_LIMIT_BYTES:
        raise DeepSeekError('DeepSeek 原文件直读最多接受 100 MiB，文件保留后可分拆上传',
                            code='deepseek_file_too_large')
    owner = db.scalar(select(NotebookAsset.notebook_id).where(
        NotebookAsset.asset_id == asset.id, NotebookAsset.is_owner.is_(True),
        NotebookAsset.detached_at.is_(None)))
    if not owner:
        raise DeepSeekError('原文件没有有效的笔记归属', code='deepseek_file_source_detached')
    identity = fingerprint([asset.sha256, config, CLOUD_FILE_PARSER, 'markdown-source-v1'])
    handle_identity = fingerprint([identity, config_fingerprint(config)])
    provider = vision_client(config)
    api_key = provider.settings.deepseek_api_key
    image = asset.media_type == 'image'

    def check(done=0):
        db.refresh(run)
        active_owner = db.scalar(select(NotebookAsset.notebook_id).where(
            NotebookAsset.asset_id == asset.id, NotebookAsset.is_owner.is_(True),
            NotebookAsset.detached_at.is_(None)))
        if run.status != 'running' or active_owner != owner:
            raise DeepSeekError('原文件读取已停止或归属已变更', code='deepseek_file_interrupted')
        if progress:
            progress(done, 1)
        db.commit()

    check()
    cached = get_step(db, asset.id, _READ_STAGE, _STEP, identity)
    if cached is None:
        uploaded = get_step(db, asset.id, _UPLOAD_STAGE, _STEP, handle_identity)
        if uploaded is None or uploaded['expires_at'] <= time.time() + 60:
            if uploaded is not None:
                _clear_step(db, asset.id, _UPLOAD_STAGE, handle_identity)
            intent = get_step(db, asset.id, _UPLOAD_INTENT_STAGE, _STEP, handle_identity)
            check()
            if intent and time.time() < intent['check_until']:
                with httpx.Client(timeout=10) as client:
                    uploaded = find_uploaded_source(client, api_key, intent['filename'], image=image)
                if not uploaded:
                    raise DeepSeekError('上次 DeepSeek 上传的结果仍未确认，暂缓重新上传以避免重复计费',
                                        code='deepseek_file_upload_unconfirmed')
                if before_publish:
                    before_publish()
                put_step(db, asset.id, _UPLOAD_STAGE, _STEP, handle_identity, uploaded)
                _clear_step(db, asset.id, _UPLOAD_INTENT_STAGE, handle_identity)
                check()
                raise ReadingPending()
            if intent:
                _clear_step(db, asset.id, _UPLOAD_INTENT_STAGE, handle_identity)
            remote_name = f'notebuddy-{uuid4().hex}{path.suffix.lower()}'
            # Persist an opaque name before sending bytes so a retry can check for a lost response.
            if before_publish:
                before_publish()
            if not put_step(db, asset.id, _UPLOAD_INTENT_STAGE, _STEP, handle_identity,
                            {'filename': remote_name, 'check_until': time.time() + FILE_TTL_SECONDS + 600}):
                raise ReadingPending()
            with processing_budget_scope(asset_ids=[asset.id], notebook_id=owner, stage='files-upload',
                                         job_id=run.id, step_key=_STEP, kind='file'):
                guard = active_budget_guard()
                receipt = None
                try:
                    if guard is None and pricing_enabled():
                        raise ProcessingBudgetError(
                            "成本估算已启用，但文件上传预算上下文不可用",
                            code="budget_context_missing",
                        )
                    check()
                    if guard is not None:
                        receipt = guard.before_request(provider='deepseek', model=CLOUD_FILE_PARSER,
                                                       messages=[], max_tokens=0)
                except Exception:
                    _clear_step(db, asset.id, _UPLOAD_INTENT_STAGE, handle_identity)
                    raise
                try:
                    with httpx.Client(timeout=FILE_UPLOAD_TIMEOUT) as client:
                        uploaded = upload_source(client, api_key, path, image=image, remote_name=remote_name)
                except Exception as exc:
                    if isinstance(exc, DeepSeekError) and exc.status_code in {400, 401, 402, 403, 413, 429, 503}:
                        _clear_step(db, asset.id, _UPLOAD_INTENT_STAGE, handle_identity)
                    if guard is not None and receipt is not None:
                        guard.request_failed(receipt, exc)
                    raise
                if guard is not None and receipt is not None:
                    guard.after_response(receipt, None)
                if before_publish:
                    before_publish()
                put_step(db, asset.id, _UPLOAD_STAGE, _STEP, handle_identity, uploaded)
                _clear_step(db, asset.id, _UPLOAD_INTENT_STAGE, handle_identity)
            check()
            raise ReadingPending()

        with request_checkpoint(check), processing_budget_scope(asset_ids=[asset.id], notebook_id=owner,
                stage='read', job_id=run.id, step_key=_STEP, kind='vision'):
            text = read_uploaded_source(provider, uploaded['id'],
                system_prompt=READ_TEXT_PROMPT + '\n读取整个附件，按原顺序保留各部分。若无法读取全部内容，单独回答“无法读取”。',
                instruction='请逐段读取整个原文件。保留可见文字、表格、公式和图示信息。', after_read=check)
        parsed = file_text_result(text)
        if before_publish:
            before_publish()
        put_step(db, asset.id, _READ_STAGE, _STEP, identity, parsed.model_dump(), provider.last_usage)
    else:
        parsed = ReadPage.model_validate(cached)

    is_pdf = asset.extension.lower() == ".pdf"
    passages = _pdf_passages(parsed) if is_pdf else parsed
    evidence = reading_page(passages, run, asset, 1, 0)
    document = DocumentIR(document_id=asset.id, asset_id=asset.id, parse_run_id=run.id,
        doc_type=asset.extension.lstrip('.'), file_sha256=asset.sha256,
        parser_name=CLOUD_FILE_PARSER, parser_version='original-file-v1', config_version='original-file-v1',
        page_count=1, pages=[evidence], sections=[], quality=QualityReport())
    normalize_standard_blocks(document)
    if is_pdf:
        verify_pdf_source_pages(path, evidence.blocks, max_pages=settings.max_pages)
        if passages.blocks != parsed.blocks and not any(block.source.original_pdf_page for block in evidence.blocks):
            evidence = reading_page(parsed, run, asset, 1, 0)
            document.pages = [evidence]
            normalize_standard_blocks(document)
    for block in evidence.blocks:
        block.source.location_label = ORIGINAL_FILE_LABEL
    document.sections = [SectionIR(section_id='original', order=0, title=asset.original_name,
        page_start=1, page_end=1, block_ids=[block.block_id for block in evidence.blocks])]
    check(1)
    return document
