"""Processing route and provider configuration helpers.

These helpers are shared by upload/application code and the parsing service;
they are not HTTP routes.
"""
from __future__ import annotations

import json
from dataclasses import replace

from app.core.config import settings


def resolve_route(value: str | None) -> str:
    route = value if isinstance(value, str) else settings.document_processing_route
    if route not in {"standard", "llm"}:
        raise ValueError("处理路线仅支持 standard 或 llm")
    return route


def route_limits(route: str) -> tuple[int, int]:
    if route == "llm":
        return settings.llm_max_upload_bytes, settings.llm_max_pages
    return settings.max_upload_bytes, settings.max_pages


def provider_snapshot() -> dict:
    from app.document_processing.engines.vision import config_snapshot

    vision = config_snapshot()
    mode = settings.llm_reading_mode
    if mode not in {"hybrid", "vision"}:
        raise ValueError("NOTEBOOK_LLM_READING_MODE 仅支持 hybrid 或 vision")
    from app.document_processing.adapters.mineru import availability

    return {"model": vision["model"], "base_url": vision["base_url"],
            "timeout_seconds": vision["timeout_seconds"],
            "vision": vision,
            "image_provider": "primary",
            "prompt_version": "llm-document-v1", "reading_mode": mode,
            "local_parser": "mineru", "local_parser_version": availability()["version"],
            "local_tier": "basic", "reading_policy": "hybrid-v1"}


def ensure_processing_ready() -> None:
    """Compatibility hook; optional pricing and image preflight do not gate uploads."""


# Compatibility for callers using the former helper name.
ensure_vision_preflight = ensure_processing_ready


def asset_config(asset) -> dict:
    return json.loads(asset.processing_config_json or "{}")


def provider_client(config: dict):
    from app.ai.deepseek import DeepSeekClient
    return DeepSeekClient(replace(settings,
        deepseek_model=config.get("model") or settings.deepseek_model,
        deepseek_base_url=config.get("base_url") or settings.deepseek_base_url,
        deepseek_timeout_seconds=config.get("timeout_seconds") or settings.deepseek_timeout_seconds))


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
