"""Versioned AEAD encryption for user-owned third-party API credentials."""

from __future__ import annotations

import base64
import binascii
import os

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM


class CredentialEncryptionError(RuntimeError):
    """Credential encryption is unavailable or the stored value is invalid."""


def _key_for_version(version: str) -> bytes:
    if not version.startswith("v") or not version[1:].isdigit():
        raise CredentialEncryptionError("credential encryption key version is invalid")
    variable = f"NOTEBUDDY_USER_CREDENTIAL_ENCRYPTION_KEY_{version[1:]}"
    encoded = os.environ.get(variable, "").strip()
    if not encoded:
        raise CredentialEncryptionError("credential encryption key is unavailable")
    try:
        key = base64.b64decode(encoded, validate=True)
    except (binascii.Error, ValueError):
        raise CredentialEncryptionError("credential encryption key is invalid") from None
    if len(key) != 32:
        raise CredentialEncryptionError("credential encryption key is invalid")
    return key


def active_key_version() -> str:
    version = os.environ.get("NOTEBUDDY_USER_CREDENTIAL_ACTIVE_KEY_VERSION", "v1").strip()
    _key_for_version(version)
    return version


def _associated_data(record_id: str, owner_id: str, provider_type: str) -> bytes:
    return f"notebuddy:user-ai-provider:{record_id}:{owner_id}:{provider_type}".encode()


def encrypt_api_key(
    api_key: str, *, record_id: str, owner_id: str, provider_type: str,
) -> tuple[bytes, bytes, str]:
    if not api_key or len(api_key.encode("utf-8")) > 4096:
        raise CredentialEncryptionError("provider credential is invalid")
    version = active_key_version()
    nonce = os.urandom(12)
    ciphertext = AESGCM(_key_for_version(version)).encrypt(
        nonce, api_key.encode("utf-8"), _associated_data(record_id, owner_id, provider_type),
    )
    return ciphertext, nonce, version


def decrypt_api_key(
    ciphertext: bytes, nonce: bytes, version: str, *,
    record_id: str, owner_id: str, provider_type: str,
) -> str:
    if len(nonce) != 12 or len(ciphertext) < 16:
        raise CredentialEncryptionError("stored provider credential is invalid")
    try:
        plaintext = AESGCM(_key_for_version(version)).decrypt(
            nonce, ciphertext, _associated_data(record_id, owner_id, provider_type),
        )
    except InvalidTag:
        raise CredentialEncryptionError("stored provider credential could not be verified") from None
    try:
        return plaintext.decode("utf-8")
    except UnicodeDecodeError:
        raise CredentialEncryptionError("stored provider credential is invalid") from None
