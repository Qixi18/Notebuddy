"""Per-user AI provider settings stored per owner without touching server .env."""

from __future__ import annotations

import json
import re
from dataclasses import replace
from typing import Any
from urllib.parse import urlsplit

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.core.config import Settings, settings
from app.core.identity import current_principal
from app.core.settings_store import mask_secret
from app.db.database import SessionLocal
from app.db.models import ProcessingStep, new_id, utc_now
from app.services.errors import ApplicationError

_STAGE = "user_ai_settings"
_STEP_KEY = "deepseek"
_FINGERPRINT = "v1"
_MODEL_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$")


def _scope(owner_id: str) -> str:
    return f"user-settings:{owner_id}"


def current_ai_owner_id() -> str | None:
    principal = current_principal()
    if principal is not None and principal.id:
        return principal.id
    from app.services.worker_leases import _TASK

    task = _TASK.get()
    if task is not None and len(task) >= 5 and isinstance(task[4], str) and task[4]:
        return task[4]
    return None


def load_user_deepseek_override(
    owner_id: str | None,
    db: Session | None = None,
) -> dict[str, Any] | None:
    if not owner_id:
        return None
    try:
        if db is not None:
            row = db.scalar(select(ProcessingStep).where(
                ProcessingStep.scope == _scope(owner_id),
                ProcessingStep.stage == _STAGE,
                ProcessingStep.step_key == _STEP_KEY,
                ProcessingStep.fingerprint == _FINGERPRINT,
            ))
        else:
            with SessionLocal() as session:
                row = session.scalar(select(ProcessingStep).where(
                    ProcessingStep.scope == _scope(owner_id),
                    ProcessingStep.stage == _STAGE,
                    ProcessingStep.step_key == _STEP_KEY,
                    ProcessingStep.fingerprint == _FINGERPRINT,
                ))
    except Exception:
        return None
    if row is None or not row.result_json:
        return None
    try:
        data = json.loads(row.result_json)
    except (TypeError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def effective_deepseek_settings(
    base: Settings = settings,
    *,
    owner_id: str | None = None,
    db: Session | None = None,
) -> Settings:
    resolved_owner = owner_id or current_ai_owner_id()
    override = load_user_deepseek_override(resolved_owner, db=db)
    if not override:
        return base
    updates: dict[str, Any] = {}
    if isinstance(override.get("api_key"), str) and override["api_key"].strip():
        updates["deepseek_api_key"] = override["api_key"].strip()
    if isinstance(override.get("base_url"), str) and override["base_url"].strip():
        updates["deepseek_base_url"] = override["base_url"].strip().rstrip("/")
    if isinstance(override.get("model"), str) and override["model"].strip():
        updates["deepseek_model"] = override["model"].strip()
    timeout = override.get("timeout_seconds")
    if isinstance(timeout, (int, float)) and 5 <= float(timeout) <= 600:
        updates["deepseek_timeout_seconds"] = float(timeout)
    if not updates:
        return base
    return replace(base, **updates)


def get_user_ai_settings_status(db: Session, owner_id: str) -> dict[str, Any]:
    override = load_user_deepseek_override(owner_id, db=db) or {}
    effective = effective_deepseek_settings(settings, owner_id=owner_id, db=db)
    api_key = (effective.deepseek_api_key or "").strip()
    has_user_key = bool(isinstance(override.get("api_key"), str) and override["api_key"].strip())
    return {
        "scope": "user",
        "deepseek": {
            "configured": bool(api_key),
            "masked_key": mask_secret(api_key) if api_key else None,
            "base_url": effective.deepseek_base_url,
            "model": effective.deepseek_model,
            "timeout_seconds": effective.deepseek_timeout_seconds,
            "using_personal_key": has_user_key,
        },
    }


def _validate_base_url(value: str) -> str:
    cleaned = value.strip().rstrip("/")
    parsed = urlsplit(cleaned)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        raise ApplicationError(422, "DeepSeek 服务地址必须以 http:// 或 https:// 开头")
    if parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise ApplicationError(422, "DeepSeek 服务地址不能包含凭据、查询参数或片段")
    return cleaned


def _validate_model(value: str) -> str:
    cleaned = value.strip()
    if not cleaned or not _MODEL_RE.match(cleaned):
        raise ApplicationError(422, "模型名只能包含字母、数字、点、下划线或连字符")
    return cleaned


def _validate_timeout(value: str | float) -> float:
    try:
        numeric = float(str(value).strip())
    except ValueError as exc:
        raise ApplicationError(422, "请求超时必须是数字（5–600 秒）") from exc
    if numeric < 5 or numeric > 600:
        raise ApplicationError(422, "请求超时需在 5 到 600 秒之间")
    return numeric


def _validate_api_key(value: str) -> str:
    cleaned = value.strip()
    if len(cleaned) < 8 or any(ch.isspace() for ch in cleaned):
        raise ApplicationError(422, "DeepSeek API Key 长度至少 8 位且不能包含空白字符")
    return cleaned


def update_user_ai_settings(
    db: Session,
    owner_id: str,
    updates: dict[str, Any],
) -> dict[str, Any]:
    existing = load_user_deepseek_override(owner_id, db=db) or {}
    next_data = dict(existing)
    updated_keys: list[str] = []

    if "DEEPSEEK_BASE_URL" in updates and updates["DEEPSEEK_BASE_URL"] is not None:
        raw = str(updates["DEEPSEEK_BASE_URL"]).strip()
        if raw:
            next_data["base_url"] = _validate_base_url(raw)
        else:
            next_data.pop("base_url", None)
        updated_keys.append("DEEPSEEK_BASE_URL")

    if "DEEPSEEK_MODEL" in updates and updates["DEEPSEEK_MODEL"] is not None:
        raw = str(updates["DEEPSEEK_MODEL"]).strip()
        if raw:
            next_data["model"] = _validate_model(raw)
        else:
            next_data.pop("model", None)
        updated_keys.append("DEEPSEEK_MODEL")

    if "DEEPSEEK_TIMEOUT_SECONDS" in updates and updates["DEEPSEEK_TIMEOUT_SECONDS"] is not None:
        raw = str(updates["DEEPSEEK_TIMEOUT_SECONDS"]).strip()
        if raw:
            next_data["timeout_seconds"] = _validate_timeout(raw)
        else:
            next_data.pop("timeout_seconds", None)
        updated_keys.append("DEEPSEEK_TIMEOUT_SECONDS")

    if "DEEPSEEK_API_KEY" in updates and updates["DEEPSEEK_API_KEY"] is not None:
        raw = str(updates["DEEPSEEK_API_KEY"]).strip()
        if raw:
            next_data["api_key"] = _validate_api_key(raw)
            updated_keys.append("DEEPSEEK_API_KEY")

    encoded = json.dumps(next_data, ensure_ascii=False)
    stmt = insert(ProcessingStep).values(
        id=new_id(),
        scope=_scope(owner_id),
        stage=_STAGE,
        step_key=_STEP_KEY,
        fingerprint=_FINGERPRINT,
        result_json=encoded,
        usage_json=None,
        created_at=utc_now(),
    ).on_conflict_do_update(
        index_elements=["scope", "stage", "step_key", "fingerprint"],
        set_={"result_json": encoded, "created_at": utc_now()},
    )
    db.execute(stmt)
    db.commit()
    return {
        "updated": updated_keys,
        "status": get_user_ai_settings_status(db, owner_id),
    }


def test_user_deepseek_connectivity(
    db: Session,
    owner_id: str,
    *,
    api_key: str | None = None,
    base_url: str | None = None,
    model: str | None = None,
) -> dict[str, Any]:
    from app.core.service_checks import test_connectivity

    effective = effective_deepseek_settings(settings, owner_id=owner_id, db=db)
    resolved_key = _validate_api_key(api_key) if (api_key and api_key.strip()) else (effective.deepseek_api_key or "")
    resolved_url = _validate_base_url(base_url) if (base_url and base_url.strip()) else effective.deepseek_base_url
    resolved_model = _validate_model(model) if (model and model.strip()) else effective.deepseek_model
    return test_connectivity(
        "deepseek",
        db,
        api_key=resolved_key or None,
        base_url=resolved_url,
        model=resolved_model,
    )
