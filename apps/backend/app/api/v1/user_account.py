"""Authenticated profile and user-owned model provider settings."""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Depends, File, HTTPException, Request, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

from app.core.identity import current_principal
from app.db.database import get_db
from app.services.credential_encryption import CredentialEncryptionError
from app.services.user_account_settings import (
    MAX_AVATAR_UPLOAD_BYTES,
    UserAccountSettingsError,
    delete_user_provider,
    list_user_providers,
    provider_storage_available,
    read_profile_avatar,
    remove_profile_avatar,
    save_profile_avatar,
    save_user_provider,
    set_user_provider_default,
    system_provider_available,
    test_saved_user_provider,
)

router = APIRouter(prefix="/account", tags=["account settings"])


class ProviderWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")

    model: str = Field(min_length=1, max_length=120)
    # Validate length inside the service so FastAPI never echoes submitted key input.
    api_key: str | None = None
    is_default: bool = True


class ProviderDefaultWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")

    provider_type: Literal["openai", "deepseek"] | None


def _owner_id(request: Request) -> str:
    principal = current_principal(request)
    if principal is None:
        raise HTTPException(status_code=401, detail="authentication required")
    return principal.id


def _raise_settings_error(error: Exception) -> None:
    if isinstance(error, UserAccountSettingsError):
        raise HTTPException(
            status_code=error.status_code,
            detail={"code": error.code, "message": str(error)},
        ) from None
    if isinstance(error, CredentialEncryptionError):
        raise HTTPException(
            status_code=503,
            detail={"code": "provider_credential_unavailable", "message": "模型服务凭据暂不可用"},
        ) from None
    raise error


@router.get("/ai-providers")
def get_ai_providers(request: Request, db: Session = Depends(get_db)) -> dict[str, object]:
    owner_id = _owner_id(request)
    try:
        return {
            "credential_storage_available": provider_storage_available(),
            "system_provider_available": system_provider_available(),
            "providers": list_user_providers(db, owner_id),
        }
    except (UserAccountSettingsError, CredentialEncryptionError) as error:
        _raise_settings_error(error)


@router.put("/ai-providers/{provider_type}")
def put_ai_provider(
    provider_type: str,
    payload: ProviderWrite,
    request: Request,
    db: Session = Depends(get_db),
) -> dict[str, object]:
    try:
        return save_user_provider(
            db, _owner_id(request), provider_type=provider_type, model=payload.model,
            api_key=payload.api_key, make_default=payload.is_default,
        )
    except (UserAccountSettingsError, CredentialEncryptionError) as error:
        _raise_settings_error(error)


@router.patch("/ai-providers/default")
def patch_default_provider(
    payload: ProviderDefaultWrite,
    request: Request,
    db: Session = Depends(get_db),
) -> dict[str, bool]:
    try:
        set_user_provider_default(db, _owner_id(request), payload.provider_type)
    except (UserAccountSettingsError, CredentialEncryptionError) as error:
        _raise_settings_error(error)
    return {"success": True}


@router.delete("/ai-providers/{provider_type}", status_code=204)
def delete_ai_provider(
    provider_type: str,
    request: Request,
    db: Session = Depends(get_db),
) -> Response:
    try:
        delete_user_provider(db, _owner_id(request), provider_type)
    except (UserAccountSettingsError, CredentialEncryptionError) as error:
        _raise_settings_error(error)
    return Response(status_code=204)


@router.post("/ai-providers/{provider_type}/test")
def test_ai_provider(
    provider_type: str,
    request: Request,
    db: Session = Depends(get_db),
) -> dict[str, object]:
    try:
        return test_saved_user_provider(db, _owner_id(request), provider_type)
    except (UserAccountSettingsError, CredentialEncryptionError) as error:
        _raise_settings_error(error)


@router.put("/profile/avatar")
async def put_profile_avatar(
    request: Request,
    image: UploadFile = File(...),
    db: Session = Depends(get_db),
) -> dict[str, object]:
    if image.size is not None and image.size > MAX_AVATAR_UPLOAD_BYTES:
        await image.close()
        raise HTTPException(status_code=413, detail="头像文件不能超过 2 MiB")
    data = await image.read(MAX_AVATAR_UPLOAD_BYTES + 1)
    await image.close()
    try:
        avatar = save_profile_avatar(db, _owner_id(request), data)
    except (UserAccountSettingsError, CredentialEncryptionError) as error:
        _raise_settings_error(error)
    return {"updated_at": avatar.updated_at, "mime_type": avatar.mime_type}


@router.get("/profile/avatar")
def get_profile_avatar(
    request: Request,
    db: Session = Depends(get_db),
) -> Response:
    try:
        data, etag = read_profile_avatar(db, _owner_id(request))
    except (UserAccountSettingsError, CredentialEncryptionError) as error:
        _raise_settings_error(error)
    return Response(
        data, media_type="image/webp",
        headers={
            "Cache-Control": "private, no-store",
            "ETag": f'"{etag}"',
            "X-Content-Type-Options": "nosniff",
            "Content-Length": str(len(data)),
        },
    )


@router.delete("/profile/avatar", status_code=204)
def delete_profile_avatar(
    request: Request,
    db: Session = Depends(get_db),
) -> Response:
    try:
        remove_profile_avatar(db, _owner_id(request))
    except (UserAccountSettingsError, CredentialEncryptionError) as error:
        _raise_settings_error(error)
    return Response(status_code=204)
