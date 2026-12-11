"""Upload the original source to the official DeepSeek Files API."""
from __future__ import annotations

import time
from pathlib import Path

import httpx

from app.ai.deepseek import DeepSeekError, log_deepseek_provider_failure

FILES_ENDPOINT = 'https://api.deepseek.com/files'
FILE_TTL_SECONDS = 3600
FILE_LIMIT_BYTES = 100 * 1024 * 1024
FILE_UPLOAD_TIMEOUT = httpx.Timeout(connect=10, pool=10, write=122, read=125)


def read_uploaded_source(provider, file_id: str, *, system_prompt: str, instruction: str, after_read=None) -> str:
    text = provider.complete([
        {'role': 'system', 'content': system_prompt},
        {'role': 'user', 'content': [
            {'type': 'file', 'file_id': file_id},
            {'type': 'text', 'text': instruction},
        ]},
    ], max_tokens=64_000, thinking=False, preserve_whitespace=True)
    if after_read is not None:
        after_read()
    if provider.last_finish_reason != 'stop':
        raise DeepSeekError('原文件读取未完整结束。若文件过长，可拆分后重试。',
                            code='deepseek_file_read_incomplete')
    return text


def upload_source(client: httpx.Client, api_key: str, path: Path, *, image: bool,
                  remote_name: str | None = None) -> dict:
    purpose = 'user_data' if image else 'rich_layout_recognition'
    try:
        with path.open('rb') as stream:
            response = client.post(FILES_ENDPOINT, headers={'Authorization': f'Bearer {api_key}'},
                data={'purpose': purpose, 'expires_after[anchor]': 'created_at',
                      'expires_after[seconds]': str(FILE_TTL_SECONDS)},
                files={'file': (remote_name or f'source{path.suffix.lower()}', stream)}, follow_redirects=False)
        response.raise_for_status()
        payload = response.json()
    except httpx.HTTPStatusError as exc:
        status = exc.response.status_code
        log_deepseek_provider_failure("files_upload", "http_status", status)
        raise DeepSeekError(f'DeepSeek 原文件上传失败（HTTP {status}）', status_code=status,
                            code='deepseek_file_upload_failed') from exc
    except httpx.HTTPError as exc:
        log_deepseek_provider_failure("files_upload", "provider_transport")
        raise DeepSeekError('DeepSeek 原文件上传未收到确认，重试时会先核对远端文件',
                            code='deepseek_file_upload_unconfirmed') from exc
    except ValueError as exc:
        log_deepseek_provider_failure("files_upload", "provider_response_invalid")
        raise DeepSeekError('DeepSeek 返回了无效的文件信息', code='deepseek_file_upload_unconfirmed') from exc
    try:
        return _file_receipt(payload)
    except DeepSeekError:
        log_deepseek_provider_failure("files_upload", "invalid_receipt")
        raise


def _file_receipt(payload) -> dict:
    file_id = payload.get('id') if isinstance(payload, dict) else None
    if not isinstance(file_id, str) or not file_id.startswith('file-api-') or len(file_id) > 200:
        raise DeepSeekError('DeepSeek 返回了无效的文件 ID', code='deepseek_file_upload_unconfirmed')
    expires = payload.get('expires_at')
    return {'id': file_id, 'expires_at': expires if type(expires) is int else int(time.time()) + FILE_TTL_SECONDS}


def find_uploaded_source(client: httpx.Client, api_key: str, remote_name: str, *, image: bool) -> dict | None:
    purpose = 'user_data' if image else 'rich_layout_recognition'
    try:
        response = client.get(FILES_ENDPOINT, headers={'Authorization': f'Bearer {api_key}'},
            params={'limit': 100, 'order': 'desc', 'purpose': purpose}, follow_redirects=False)
        response.raise_for_status()
        data = response.json().get('data', [])
    except (httpx.HTTPError, TypeError, ValueError, AttributeError) as exc:
        status = exc.response.status_code if isinstance(exc, httpx.HTTPStatusError) else None
        log_deepseek_provider_failure("files_lookup", "lookup_failed", status)
        raise DeepSeekError('暂时无法核对 DeepSeek 原文件上传状态', code='deepseek_file_upload_unconfirmed') from exc
    for item in data if isinstance(data, list) else []:
        if isinstance(item, dict) and item.get('filename') == remote_name:
            return _file_receipt(item)
    return None
