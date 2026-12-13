"""Processing route and provider configuration helpers.

These helpers are shared by upload/application code and the parsing service;
they are not HTTP routes.
"""
from __future__ import annotations

import json
from dataclasses import replace

from app.core.config import settings

DIRECT_FILE_POLICY = 'deepseek-original-file-v1'
SOURCE_ROUTE = 'llm'  # Persisted route value used by existing jobs and clients.
CLOUD_FILE_PARSER = 'deepseek-files'
ORIGINAL_FILE_LABEL = '原文件'


def uses_official_flash(config: dict) -> bool:
    return (config.get('model') == 'deepseek-flash' and
            str(config.get('base_url', '')).rstrip('/') in {
                'https://api.deepseek.com', 'https://api.deepseek.com/v1',
            })


def resolve_route(value: str | None) -> str:
    route = value if isinstance(value, str) else settings.document_processing_route
    if route not in {"standard", "llm"}:
        raise ValueError("处理路线仅支持 standard 或 llm")
    return route


def direct_file_available(config: dict) -> bool:
    from app.services.user_ai_settings import effective_deepseek_settings

    effective = effective_deepseek_settings(settings)
    return (uses_official_flash(config) and uses_official_flash({
        'base_url': effective.deepseek_base_url, 'model': effective.deepseek_model,
    }) and bool((effective.deepseek_api_key or '').strip()))


def source_upload_limit() -> int:
    from app.document_processing.adapters.deepseek_files import FILE_LIMIT_BYTES

    return min(settings.max_upload_bytes, settings.llm_max_upload_bytes, FILE_LIMIT_BYTES)


def route_limits(route: str) -> tuple[int, int]:
    if route == "llm":
        return settings.llm_max_upload_bytes, settings.llm_max_pages
    return settings.max_upload_bytes, settings.max_pages


def provider_snapshot(*, for_source: bool = False) -> dict:
    from app.document_processing.engines.vision import config_snapshot

    provider = config_snapshot()
    if for_source:
        provider['direct_file'] = DIRECT_FILE_POLICY
    return provider


def asset_config(asset) -> dict:
    return json.loads(asset.processing_config_json or "{}")


def provider_client(config: dict):
    from app.ai.deepseek import DeepSeekClient
    from app.services.user_ai_settings import effective_deepseek_settings

    effective = effective_deepseek_settings(settings)
    return DeepSeekClient(replace(effective,
        deepseek_model=config.get("model") or effective.deepseek_model,
        deepseek_base_url=config.get("base_url") or effective.deepseek_base_url,
        deepseek_timeout_seconds=config.get("timeout_seconds") or effective.deepseek_timeout_seconds))


def vision_client(config: dict, effective_vision: dict | None = None):
    from app.ai.deepseek import DeepSeekClient
    from app.document_processing.engines.vision import _settings

    # Old snapshots can include a separate vision identity. Only the frozen
    # primary identity controls image requests, just as it controls text calls.
    vision = effective_vision or _settings({
        key: config[key] for key in ("base_url", "model", "timeout_seconds") if key in config
    })
    return DeepSeekClient(replace(settings,
        deepseek_model=vision["model"] or "",
        deepseek_base_url=vision["base_url"] or "",
        deepseek_api_key=vision["api_key"] or None,
        deepseek_timeout_seconds=vision["timeout"]))
