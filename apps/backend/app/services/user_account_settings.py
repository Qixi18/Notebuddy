"""User-owned model credentials and profile avatar use cases."""

from __future__ import annotations

import hashlib
import io
import json
import os
import re
import tempfile
from dataclasses import dataclass
from datetime import datetime, timedelta
from pathlib import Path
from uuid import uuid4

import httpx
from PIL import Image, ImageOps, UnidentifiedImageError
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import settings
from app.db.identity_models import UserPrincipal
from app.db.model_utils import new_id, utc_now
from app.db.models import ProviderCall
from app.db.user_account_models import UserAIProvider, UserProfileAvatar
from app.services.credential_encryption import (
    CredentialEncryptionError,
    active_key_version,
    decrypt_api_key,
    encrypt_api_key,
)

ALLOWED_PROVIDER_TYPES = {"deepseek", "openai"}
PROVIDER_ENDPOINTS = {
    "deepseek": "https://api.deepseek.com/chat/completions",
    "openai": "https://api.openai.com/v1/chat/completions",
}
PROVIDER_BASE_URLS = {"deepseek": "https://api.deepseek.com", "openai": "https://api.openai.com/v1"}
DEFAULT_MODELS = {"deepseek": "deepseek-chat", "openai": "gpt-4.1-mini"}
_MODEL_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$")
_AVATAR_MIME = {
    b"\x89PNG\r\n\x1a\n": "image/png",
    b"\xff\xd8\xff": "image/jpeg",
}
MAX_AVATAR_UPLOAD_BYTES = 2 * 1024 * 1024
MAX_AVATAR_PIXELS = 20_000_000
AVATAR_OUTPUT_SIZE = 256
AVATAR_OUTPUT_BYTES = 512 * 1024
_AVATAR_KEY_RE = re.compile(r"^[0-9a-f]{32}\.webp$")
_PROVIDER_TEST_INTERVAL = timedelta(seconds=30)
_PROVIDER_TEST_RESPONSE_BYTES = 16 * 1024


class UserAccountSettingsError(ValueError):
    def __init__(self, message: str, status_code: int = 422, code: str = "invalid_request"):
        super().__init__(message)
        self.status_code = status_code
        self.code = code


@dataclass(frozen=True, slots=True)
class ResolvedUserProvider:
    owner_id: str
    provider_type: str
    model: str
    api_key: str
    record_id: str
    updated_at: datetime


def require_registered_principal(
    db: Session, owner_id: str, *, lock: bool = False,
) -> UserPrincipal:
    statement = select(UserPrincipal).where(UserPrincipal.id == owner_id)
    principal = db.scalar(statement.with_for_update() if lock else statement)
    if principal is None or principal.status != "active" or principal.kind != "user":
        raise UserAccountSettingsError("此功能仅对有效的注册账户开放", 403, "registered_account_required")
    return principal


def provider_storage_available() -> bool:
    try:
        active_key_version()
        return True
    except CredentialEncryptionError:
        return False


def system_provider_available() -> bool:
    """Whether this deployment actually configured its system-managed Provider."""
    return bool(
        (settings.deepseek_api_key or "").strip()
        and (settings.deepseek_base_url or "").strip()
        and (settings.deepseek_model or "").strip()
    )


def list_user_providers(db: Session, owner_id: str) -> list[dict[str, object]]:
    require_registered_principal(db, owner_id)
    rows = db.scalars(select(UserAIProvider).where(
        UserAIProvider.owner_id == owner_id,
    ).order_by(UserAIProvider.provider_type)).all()
    return [{
        "provider_type": row.provider_type,
        "model": row.model,
        "is_enabled": row.is_enabled,
        "is_default": row.is_default,
        "key_configured": bool(row.api_key_ciphertext),
        "masked_key": "••••••••" if row.api_key_ciphertext else None,
        "last_tested_at": row.last_tested_at,
    } for row in rows]


def _read_credential(row: UserAIProvider) -> str:
    return decrypt_api_key(
        row.api_key_ciphertext, row.api_key_nonce, row.key_version,
        record_id=row.id, owner_id=row.owner_id, provider_type=row.provider_type,
    )


def save_user_provider(
    db: Session,
    owner_id: str,
    *,
    provider_type: str,
    model: str,
    api_key: str | None,
    make_default: bool,
) -> dict[str, object]:
    require_registered_principal(db, owner_id, lock=True)
    if provider_type not in ALLOWED_PROVIDER_TYPES:
        raise UserAccountSettingsError("暂不支持该服务商", code="provider_not_supported")
    normalized_model = model.strip()
    if not _MODEL_RE.fullmatch(normalized_model):
        raise UserAccountSettingsError("模型名称格式无效")
    if api_key is not None:
        api_key = api_key.strip()
        if not api_key or len(api_key.encode("utf-8")) > 4096 or any(ord(ch) < 32 for ch in api_key):
            raise UserAccountSettingsError("API Key 格式无效")
    if not provider_storage_available():
        raise UserAccountSettingsError(
            "服务端尚未配置凭据加密密钥，无法安全保存 API Key", 503, "credential_storage_unavailable",
        )

    row = db.scalar(select(UserAIProvider).where(
        UserAIProvider.owner_id == owner_id,
        UserAIProvider.provider_type == provider_type,
    ).order_by(UserAIProvider.provider_type).with_for_update())
    if row is None and api_key is None:
        raise UserAccountSettingsError("首次配置时必须填写 API Key")
    previous_model = row.model if row is not None else None
    record_id = row.id if row is not None else new_id()
    if api_key is not None:
        ciphertext, nonce, key_version = encrypt_api_key(
            api_key, record_id=record_id, owner_id=owner_id, provider_type=provider_type,
        )
    elif row is not None:
        if make_default or row.is_default:
            _read_credential(row)
        ciphertext, nonce, key_version = row.api_key_ciphertext, row.api_key_nonce, row.key_version
    else:
        raise UserAccountSettingsError("首次配置时必须填写 API Key")

    if make_default:
        db.execute(update(UserAIProvider).where(
            UserAIProvider.owner_id == owner_id,
            UserAIProvider.id != record_id,
        ).values(is_default=False, updated_at=utc_now()))
        db.flush()
    now = utc_now()
    if row is None:
        row = UserAIProvider(
            id=record_id, owner_id=owner_id, provider_type=provider_type, model=normalized_model,
            api_key_ciphertext=ciphertext, api_key_nonce=nonce, key_version=key_version,
            is_enabled=True, is_default=make_default, created_at=now, updated_at=now,
        )
        db.add(row)
    else:
        row.model = normalized_model
        row.api_key_ciphertext = ciphertext
        row.api_key_nonce = nonce
        row.key_version = key_version
        row.is_enabled = True
        row.is_default = make_default or row.is_default
        row.updated_at = now
        if api_key is not None or previous_model != normalized_model:
            row.last_tested_at = None
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise UserAccountSettingsError(
            "模型服务配置发生并发冲突，请刷新后重试", 409, "provider_conflict",
        ) from None
    db.refresh(row)
    return next(
        provider for provider in list_user_providers(db, owner_id)
        if provider["provider_type"] == provider_type
    )


def set_user_provider_default(db: Session, owner_id: str, provider_type: str | None) -> None:
    require_registered_principal(db, owner_id, lock=True)
    rows = db.scalars(select(UserAIProvider).where(
        UserAIProvider.owner_id == owner_id,
    ).order_by(UserAIProvider.provider_type).with_for_update()).all()
    if provider_type is not None:
        selected = next((row for row in rows if row.provider_type == provider_type and row.is_enabled), None)
        if selected is None:
            raise UserAccountSettingsError("请先保存并启用该服务商", 404, "provider_not_found")
        _read_credential(selected)
    now = utc_now()
    # Clear every existing default and flush before selecting the next one so a
    # transient two-default state can never trip the partial unique index.
    db.execute(update(UserAIProvider).where(
        UserAIProvider.owner_id == owner_id,
        UserAIProvider.is_default.is_(True),
    ).values(is_default=False, updated_at=now))
    db.flush()
    if provider_type is not None:
        db.execute(update(UserAIProvider).where(
            UserAIProvider.owner_id == owner_id,
            UserAIProvider.provider_type == provider_type,
        ).values(is_default=True, updated_at=now))
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise UserAccountSettingsError(
            "默认模型服务发生并发冲突，请刷新后重试", 409, "provider_conflict",
        ) from None


def delete_user_provider(db: Session, owner_id: str, provider_type: str) -> None:
    require_registered_principal(db, owner_id, lock=True)
    row = db.scalar(select(UserAIProvider).where(
        UserAIProvider.owner_id == owner_id,
        UserAIProvider.provider_type == provider_type,
    ).with_for_update())
    if row is None:
        return
    db.delete(row)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise UserAccountSettingsError(
            "模型服务配置发生并发冲突，请刷新后重试", 409, "provider_conflict",
        ) from None


def resolve_user_provider(db: Session, owner_id: str) -> ResolvedUserProvider | None:
    row = db.scalar(select(UserAIProvider).where(
        UserAIProvider.owner_id == owner_id,
        UserAIProvider.is_enabled.is_(True),
        UserAIProvider.is_default.is_(True),
    ))
    if row is None:
        return None
    try:
        api_key = _read_credential(row)
    except CredentialEncryptionError:
        # A selected but unreadable key must fail closed; callers must not fall back
        # to a deployment credential after the user opted into this provider.
        raise UserAccountSettingsError(
            "已选择的模型服务凭据暂不可用，请重新保存 API Key", 503, "provider_credential_unavailable",
        ) from None
    return ResolvedUserProvider(
        owner_id=row.owner_id, provider_type=row.provider_type, model=row.model,
        api_key=api_key, record_id=row.id, updated_at=row.updated_at,
    )


def rotate_user_provider_credentials(db: Session) -> int:
    """Re-encrypt all stored keys with the active deployment key atomically."""
    target_version = active_key_version()
    rows = db.scalars(select(UserAIProvider).order_by(UserAIProvider.id).with_for_update()).all()
    changed = 0
    try:
        for row in rows:
            if row.key_version == target_version:
                continue
            plaintext = decrypt_api_key(
                row.api_key_ciphertext, row.api_key_nonce, row.key_version,
                record_id=row.id, owner_id=row.owner_id, provider_type=row.provider_type,
            )
            ciphertext, nonce, version = encrypt_api_key(
                plaintext, record_id=row.id, owner_id=row.owner_id, provider_type=row.provider_type,
            )
            row.api_key_ciphertext = ciphertext
            row.api_key_nonce = nonce
            row.key_version = version
            row.updated_at = utc_now()
            changed += 1
        db.commit()
    except Exception:
        db.rollback()
        raise
    return changed


def test_saved_user_provider(db: Session, owner_id: str, provider_type: str) -> dict[str, object]:
    require_registered_principal(db, owner_id, lock=True)
    row = db.scalar(select(UserAIProvider).where(
        UserAIProvider.owner_id == owner_id,
        UserAIProvider.provider_type == provider_type,
    ).with_for_update())
    if row is None:
        raise UserAccountSettingsError("未找到该服务商配置", 404, "provider_not_found")
    now = utc_now()
    # Record admission independently of editable credentials. The owner lock
    # serializes reservations across processes, including delete/recreate.
    scope = hashlib.sha256(f"provider-test:{owner_id}:{provider_type}".encode()).hexdigest()
    metadata = json.dumps({"scope": scope})
    recent = db.scalar(select(ProviderCall.id).where(
        ProviderCall.provider == provider_type,
        ProviderCall.operation == "personal_connection_test",
        ProviderCall.created_at > (now - _PROVIDER_TEST_INTERVAL).replace(tzinfo=None),
        ProviderCall.metadata_json == metadata,
    ).limit(1))
    if recent is not None:
        raise UserAccountSettingsError("连接测试过于频繁，请稍后再试", 429, "provider_test_rate_limited")
    credential = _read_credential(row)
    model = row.model
    db.add(ProviderCall(
        provider=provider_type, operation="personal_connection_test", status="admitted",
        metadata_json=metadata, created_at=now.replace(tzinfo=None), started_at=now.replace(tzinfo=None),
    ))
    row.last_tested_at = now
    row.updated_at = now
    db.commit()
    outcome = "provider_error"
    ok = False
    try:
        with (httpx.Client(
            timeout=httpx.Timeout(10.0, connect=4.0), follow_redirects=False, trust_env=False,
            verify=True, limits=httpx.Limits(max_connections=1, max_keepalive_connections=0),
        ) as client, client.stream(
            "POST", PROVIDER_ENDPOINTS[provider_type],
            headers={"Authorization": f"Bearer {credential}", "Content-Type": "application/json"},
            json={
                "model": model,
                "messages": [{"role": "user", "content": "Reply with OK."}],
                "max_tokens": 32, "stream": False,
            },
        ) as response):
            if response.status_code == 200:
                raw, too_large = _read_provider_test_body(response)
                if too_large:
                    outcome = "invalid_response"
                else:
                    try:
                        body = json.loads(raw.decode("utf-8"))
                    except (UnicodeDecodeError, json.JSONDecodeError):
                        outcome = "invalid_response"
                    else:
                        if _valid_chat_completion(body):
                            ok, outcome = True, "connected"
                        else:
                            outcome = "invalid_response"
            elif response.status_code in (401, 403):
                outcome = "invalid_key"
            elif response.status_code == 429:
                outcome = "rate_limited"
            elif response.status_code in (400, 404):
                raw, _too_large = _read_provider_test_body(response)
                outcome = (
                    "model_or_request_unsupported"
                    if _unsupported_model_or_request(response.status_code, raw)
                    else "provider_error"
                )
            else:
                outcome = "provider_error"
    except httpx.TimeoutException:
        outcome = "network_unavailable"
    except httpx.NetworkError:
        outcome = "network_unavailable"
    except httpx.ProtocolError:
        outcome = "invalid_response"
    except httpx.HTTPError:
        outcome = "provider_error"
    return {"ok": ok, "status": outcome}


def _read_provider_test_body(response: object) -> tuple[bytes, bool]:
    raw = bytearray()
    # iter_bytes decodes Content-Encoding (for example gzip) before yielding,
    # so the limit applies to the actual decoded response body.
    for chunk in response.iter_bytes(chunk_size=4096):
        raw.extend(chunk)
        if len(raw) > _PROVIDER_TEST_RESPONSE_BYTES:
            return bytes(raw[:_PROVIDER_TEST_RESPONSE_BYTES]), True
    return bytes(raw), False


def _valid_chat_completion(body: object) -> bool:
    if not isinstance(body, dict):
        return False
    choices = body.get("choices")
    if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
        return False
    message = choices[0].get("message")
    if not isinstance(message, dict):
        return False
    content = message.get("content")
    if isinstance(content, str) and bool(content.strip()):
        return True
    reasoning = message.get("reasoning_content")
    return isinstance(reasoning, str) and bool(reasoning.strip())


def _unsupported_model_or_request(status_code: int, raw: bytes) -> bool:
    markers: set[str] = set()
    try:
        payload = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        payload = None
    error = payload.get("error") if isinstance(payload, dict) else None
    if isinstance(error, dict):
        for key in ("code", "type", "param"):
            value = error.get(key)
            if isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_.:-]{1,80}", value):
                markers.add(value.lower())
    if status_code == 404:
        return True
    keywords = ("model", "unsupported", "invalid_request", "context_length", "max_tokens")
    return any(keyword in marker for marker in markers for keyword in keywords)


def _avatar_path(storage_key: str) -> Path:
    if not _AVATAR_KEY_RE.fullmatch(storage_key):
        raise UserAccountSettingsError("头像资源不可用", 404, "avatar_not_found")
    storage_root = settings.data_dir / "profile-avatars"
    if storage_root.is_symlink():
        raise UserAccountSettingsError("头像资源不可用", 404, "avatar_not_found")
    root = storage_root.resolve()
    candidate = root / storage_key
    path = candidate.resolve()
    if not path.is_relative_to(root) or path == root or candidate.is_symlink():
        raise UserAccountSettingsError("头像资源不可用", 404, "avatar_not_found")
    return path


def normalize_avatar(data: bytes) -> bytes:
    if not data or len(data) > MAX_AVATAR_UPLOAD_BYTES:
        raise UserAccountSettingsError("头像文件不能超过 2 MiB")
    mime = next((value for signature, value in _AVATAR_MIME.items() if data.startswith(signature)), None)
    if mime is None:
        if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
            mime = "image/webp"
        else:
            raise UserAccountSettingsError("请上传 JPG、PNG 或 WebP 图片")
    try:
        with Image.open(io.BytesIO(data)) as probe:
            if probe.format not in {"JPEG", "PNG", "WEBP"}:
                raise UserAccountSettingsError("图片格式不受支持")
            width, height = probe.size
            if width <= 0 or height <= 0 or width * height > MAX_AVATAR_PIXELS:
                raise UserAccountSettingsError("图片尺寸过大，请选择较小的图片")
            probe.verify()
        with Image.open(io.BytesIO(data)) as source:
            oriented = ImageOps.exif_transpose(source)
            if oriented.mode not in ("RGB", "RGBA"):
                oriented = oriented.convert("RGBA" if "transparency" in oriented.info else "RGB")
            width, height = oriented.size
            edge = min(width, height)
            left, top = (width - edge) // 2, (height - edge) // 2
            square = oriented.crop((left, top, left + edge, top + edge))
            square.thumbnail((AVATAR_OUTPUT_SIZE, AVATAR_OUTPUT_SIZE), Image.Resampling.LANCZOS)
            output = io.BytesIO()
            square.save(output, format="WEBP", quality=82, method=4)
            normalized = output.getvalue()
    except UserAccountSettingsError:
        raise
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError):
        raise UserAccountSettingsError("图片无法安全解码，请重新导出后再试") from None
    if len(normalized) > AVATAR_OUTPUT_BYTES:
        raise UserAccountSettingsError("头像处理失败，请更换图片后重试")
    return normalized


def save_profile_avatar(db: Session, owner_id: str, raw_data: bytes) -> UserProfileAvatar:
    require_registered_principal(db, owner_id)
    encoded = normalize_avatar(raw_data)
    existing = db.scalar(select(UserProfileAvatar).where(
        UserProfileAvatar.owner_id == owner_id,
    ).with_for_update())
    storage_key = f"{uuid4().hex}.webp"
    target = _avatar_path(storage_key)
    target.parent.mkdir(parents=True, exist_ok=True)
    old_key = existing.storage_key if existing is not None else None
    fd, temp_name = tempfile.mkstemp(prefix=".avatar-", suffix=".upload", dir=target.parent)
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(encoded)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp_name, target)
        now = utc_now()
        if existing is None:
            existing = UserProfileAvatar(
                id=new_id(), owner_id=owner_id, storage_key=storage_key,
                mime_type="image/webp", byte_size=len(encoded),
                sha256=hashlib.sha256(encoded).hexdigest(), updated_at=now,
            )
            db.add(existing)
        else:
            existing.storage_key = storage_key
            existing.byte_size = len(encoded)
            existing.sha256 = hashlib.sha256(encoded).hexdigest()
            existing.updated_at = now
        db.commit()
        db.refresh(existing)
    except Exception:
        db.rollback()
        Path(temp_name).unlink(missing_ok=True)
        target.unlink(missing_ok=True)
        raise
    if old_key:
        _avatar_path(old_key).unlink(missing_ok=True)
    return existing


def remove_profile_avatar(db: Session, owner_id: str) -> None:
    require_registered_principal(db, owner_id)
    existing = db.scalar(select(UserProfileAvatar).where(
        UserProfileAvatar.owner_id == owner_id,
    ).with_for_update())
    if existing is None:
        return
    old_key = existing.storage_key
    db.delete(existing)
    db.commit()
    _avatar_path(old_key).unlink(missing_ok=True)


def read_profile_avatar(db: Session, owner_id: str) -> tuple[bytes, str]:
    require_registered_principal(db, owner_id)
    row = db.scalar(select(UserProfileAvatar).where(UserProfileAvatar.owner_id == owner_id))
    if row is None:
        raise UserAccountSettingsError("尚未设置头像", 404, "avatar_not_found")
    path = _avatar_path(row.storage_key)
    try:
        data = path.read_bytes()
    except OSError:
        raise UserAccountSettingsError("头像资源暂不可用", 404, "avatar_not_found") from None
    if len(data) != row.byte_size or hashlib.sha256(data).hexdigest() != row.sha256:
        raise UserAccountSettingsError("头像资源校验失败", 404, "avatar_not_found")
    return data, row.sha256


def avatar_file_for_deletion(storage_key: str) -> Path:
    return _avatar_path(storage_key)
