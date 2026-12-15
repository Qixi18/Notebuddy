from __future__ import annotations

import base64
import io

import pytest
from PIL import Image
from sqlalchemy import select

from app.db.checkpoint import backup_payload
from app.db.database import SessionLocal
from app.db.identity_models import UserPrincipal
from app.db.model_utils import new_id
from app.db.user_account_models import UserAIProvider
from app.services.credential_encryption import (
    CredentialEncryptionError,
    decrypt_api_key,
    encrypt_api_key,
)
from app.services.user_account_settings import (
    list_user_providers,
    normalize_avatar,
    provider_storage_available,
    read_profile_avatar,
    remove_profile_avatar,
    resolve_user_provider,
    rotate_user_provider_credentials,
    save_profile_avatar,
    save_user_provider,
)


def _set_key(monkeypatch, raw: bytes = b"x" * 32) -> None:
    monkeypatch.setenv("NOTEBUDDY_USER_CREDENTIAL_ACTIVE_KEY_VERSION", "v1")
    monkeypatch.setenv("NOTEBUDDY_USER_CREDENTIAL_ENCRYPTION_KEY_1", base64.b64encode(raw).decode())


def test_api_key_encryption_is_random_and_bound_to_owner_and_provider(monkeypatch):
    _set_key(monkeypatch)
    first, nonce, version = encrypt_api_key(
        "synthetic-key-value", record_id="provider-1", owner_id="user-a", provider_type="openai",
    )
    second, second_nonce, _ = encrypt_api_key(
        "synthetic-key-value", record_id="provider-1", owner_id="user-a", provider_type="openai",
    )

    assert version == "v1"
    assert first != second and nonce != second_nonce
    assert b"synthetic-key-value" not in first
    assert decrypt_api_key(
        first, nonce, version, record_id="provider-1", owner_id="user-a", provider_type="openai",
    ) == "synthetic-key-value"
    with pytest.raises(CredentialEncryptionError):
        decrypt_api_key(
            first, nonce, version, record_id="provider-1", owner_id="user-b", provider_type="openai",
        )


def test_api_key_encryption_fails_closed_without_key_and_on_tampering(monkeypatch):
    monkeypatch.delenv("NOTEBUDDY_USER_CREDENTIAL_ENCRYPTION_KEY_1", raising=False)
    monkeypatch.setenv("NOTEBUDDY_USER_CREDENTIAL_ACTIVE_KEY_VERSION", "v1")
    with pytest.raises(CredentialEncryptionError):
        encrypt_api_key("synthetic-key-value", record_id="p", owner_id="u", provider_type="deepseek")

    _set_key(monkeypatch)
    ciphertext, nonce, version = encrypt_api_key(
        "synthetic-key-value", record_id="p", owner_id="u", provider_type="deepseek",
    )
    with pytest.raises(CredentialEncryptionError):
        decrypt_api_key(
            ciphertext[:-1] + bytes([ciphertext[-1] ^ 1]), nonce, version,
            record_id="p", owner_id="u", provider_type="deepseek",
        )
    with pytest.raises(CredentialEncryptionError):
        decrypt_api_key(
            ciphertext, nonce, "v9",
            record_id="p", owner_id="u", provider_type="deepseek",
        )


@pytest.mark.parametrize("raw_value,version", [
    (None, "v1"),
    ("not-base64-secret", "v1"),
    (base64.b64encode(b"short" * 3).decode(), "v1"),
    (base64.b64encode(b"x" * 32).decode(), "v2"),
    (base64.b64encode(b"x" * 32).decode(), "invalid-version"),
])
def test_credential_configuration_missing_or_mismatched_closes_storage(
    monkeypatch, raw_value: str | None, version: str,
):
    if raw_value is None:
        monkeypatch.delenv("NOTEBUDDY_USER_CREDENTIAL_ENCRYPTION_KEY_1", raising=False)
    else:
        monkeypatch.setenv("NOTEBUDDY_USER_CREDENTIAL_ENCRYPTION_KEY_1", raw_value)
    monkeypatch.setenv("NOTEBUDDY_USER_CREDENTIAL_ACTIVE_KEY_VERSION", version)
    assert provider_storage_available() is False


def test_avatar_is_center_cropped_resized_and_reencoded_without_metadata():
    source = Image.new("RGB", (640, 320), (54, 101, 72))
    source.info["comment"] = "private-metadata-must-not-survive"
    buffer = io.BytesIO()
    source.save(buffer, format="PNG", pnginfo=None)

    normalized = normalize_avatar(buffer.getvalue())
    with Image.open(io.BytesIO(normalized)) as result:
        assert result.format == "WEBP"
        assert result.size == (256, 256)
        assert "exif" not in result.info
        assert "comment" not in result.info


@pytest.mark.parametrize("raw", [b"", b"not an image", b"\x89PNG\r\n\x1a\n" + bytes(24)])
def test_avatar_rejects_invalid_image_data(raw):
    with pytest.raises(ValueError):
        normalize_avatar(raw)


def test_avatar_rejects_oversized_upload():
    with pytest.raises(ValueError):
        normalize_avatar(b"x" * (2 * 1024 * 1024 + 1))


def test_avatar_backup_manifest_only_accepts_generated_private_storage_keys():
    key = "a" * 32 + ".webp"
    payload = backup_payload({"avatars": [{"key": key, "bytes": 128, "sha256": "b" * 64}]})
    assert payload == {f"profile-avatars/{key}": {"key": key, "bytes": 128, "sha256": "b" * 64}}
    with pytest.raises(ValueError):
        backup_payload({"avatars": [{"key": "../../private.webp", "bytes": 128, "sha256": "b" * 64}]})


def test_provider_credentials_are_isolated_by_registered_owner(monkeypatch):
    _set_key(monkeypatch)
    owner_a, owner_b = new_id(), new_id()
    with SessionLocal() as db:
        db.add_all([
            UserPrincipal(id=owner_a, kind="user", status="active", status_version=1),
            UserPrincipal(id=owner_b, kind="user", status="active", status_version=1),
        ])
        db.commit()
        save_user_provider(
            db, owner_a, provider_type="openai", model="gpt-4.1-mini",
            api_key="synthetic-owner-a-key", make_default=True,
        )
        assert list_user_providers(db, owner_b) == []
        assert resolve_user_provider(db, owner_b) is None
        stored = db.scalar(select(UserAIProvider).where(UserAIProvider.owner_id == owner_a))
        assert stored is not None and b"synthetic-owner-a-key" not in stored.api_key_ciphertext
        assert resolve_user_provider(db, owner_a).api_key == "synthetic-owner-a-key"


def test_provider_credentials_can_be_rotated_atomically(monkeypatch):
    _set_key(monkeypatch)
    owner_id = new_id()
    with SessionLocal() as db:
        db.add(UserPrincipal(id=owner_id, kind="user", status="active", status_version=1))
        db.commit()
        save_user_provider(
            db, owner_id, provider_type="deepseek", model="deepseek-chat",
            api_key="synthetic-rotation-key", make_default=True,
        )
        monkeypatch.setenv("NOTEBUDDY_USER_CREDENTIAL_ENCRYPTION_KEY_2", base64.b64encode(b"y" * 32).decode())
        monkeypatch.setenv("NOTEBUDDY_USER_CREDENTIAL_ACTIVE_KEY_VERSION", "v2")
        assert rotate_user_provider_credentials(db) == 1
        row = db.scalar(select(UserAIProvider).where(UserAIProvider.owner_id == owner_id))
        assert row is not None and row.key_version == "v2"
        assert resolve_user_provider(db, owner_id).api_key == "synthetic-rotation-key"


def test_provider_credential_rotation_rolls_back_when_one_credential_cannot_decrypt(monkeypatch):
    _set_key(monkeypatch)
    first_id, second_id = new_id(), new_id()
    with SessionLocal() as db:
        db.add_all([
            UserPrincipal(id=first_id, kind="user", status="active", status_version=1),
            UserPrincipal(id=second_id, kind="user", status="active", status_version=1),
        ])
        db.commit()
        for owner_id in (first_id, second_id):
            save_user_provider(
                db, owner_id, provider_type="openai", model="gpt-4.1-mini",
                api_key="synthetic-rotation-key", make_default=True,
            )
        tampered = db.scalar(select(UserAIProvider).where(UserAIProvider.owner_id == first_id))
        assert tampered is not None
        tampered.api_key_ciphertext = tampered.api_key_ciphertext[:-1] + bytes(
            [tampered.api_key_ciphertext[-1] ^ 1]
        )
        db.commit()
    with SessionLocal() as db:
        monkeypatch.setenv("NOTEBUDDY_USER_CREDENTIAL_ENCRYPTION_KEY_2", base64.b64encode(b"y" * 32).decode())
        monkeypatch.setenv("NOTEBUDDY_USER_CREDENTIAL_ACTIVE_KEY_VERSION", "v2")
        with pytest.raises(CredentialEncryptionError):
            rotate_user_provider_credentials(db)
        versions = set(db.scalars(select(UserAIProvider.key_version)).all())
        assert versions == {"v1"}


def test_avatar_storage_is_private_owner_scoped_and_removable(monkeypatch, tmp_path):
    import app.services.user_account_settings as account_settings

    monkeypatch.setattr(account_settings.settings, "data_dir", tmp_path)
    owner_id = new_id()
    with SessionLocal() as db:
        db.add(UserPrincipal(id=owner_id, kind="user", status="active", status_version=1))
        db.commit()
        avatar = save_profile_avatar(db, owner_id, _png())
        assert avatar.storage_key.endswith(".webp")
        assert read_profile_avatar(db, owner_id)[0].startswith(b"RIFF")
        remove_profile_avatar(db, owner_id)
        assert not (tmp_path / "profile-avatars" / avatar.storage_key).exists()
        with pytest.raises(ValueError):
            read_profile_avatar(db, owner_id)


def _png() -> bytes:
    image = Image.new("RGB", (16, 12), (30, 70, 45))
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()
