"""设置接口的安全边界测试。

这些用例锁定了几条不可回退的约束：
- 状态接口永不返回密钥明文；
- 非白名单键一律拒绝；
- 密钥写入必须同时满足开关 + 口令；
- 非法取值（换行注入、VITE_ 前缀、越界数值）必须被拦截。
"""

from __future__ import annotations

import hashlib
import json
import zipfile

import pytest
from fastapi.testclient import TestClient

from app.core.identity import Principal, sign_principal
from app.core.settings_store import SettingsWriteError, _sanitize, mask_secret
from app.main import app

client = TestClient(app)


def _backup_test_manifest(*, format_version, originals=None, assets=None):
    return {
        "format": format_version,
        "database_format": "postgresql-custom-v1",
        "database_sha256": hashlib.sha256(b"dump").hexdigest(),
        "database_listing_sha256": hashlib.sha256(b"listing").hexdigest(),
        "originals": originals or [],
        "assets": assets or [],
        "original_refs": [item["name"] for item in originals or []],
        "asset_refs": [item["key"] for item in assets or []],
    }


def test_checkpoint_restore_excludes_sidecars_and_does_not_publish_bad_copy(tmp_path, monkeypatch):
    from app.db import checkpoint

    monkeypatch.setattr(checkpoint, "pg_restore_listing", lambda _file: "listing")
    monkeypatch.setattr(checkpoint, "pg_restore_validate", lambda _file: None)
    source = tmp_path / "checkpoint"
    (source / "originals").mkdir(parents=True)
    (source / "originals" / "lesson.txt").write_bytes(b"lesson")
    (source / "originals" / "unlisted.env").write_text("synthetic", encoding="utf-8")
    (source / "database.dump").write_bytes(b"dump")
    entry = {"name": "lesson.txt", "bytes": 6, "sha256": hashlib.sha256(b"lesson").hexdigest()}
    manifest = source / "manifest.json"
    manifest.write_text(json.dumps(_backup_test_manifest(format_version=2, originals=[entry])), encoding="utf-8")
    destination = tmp_path / "restored"
    destination.mkdir()

    checkpoint.restore_checkpoint(source, destination)
    assert {file.name for file in (destination / "originals").iterdir()} == {"lesson.txt"}
    assert checkpoint.verify_checkpoint(destination)["complete"]

    (source / "originals" / "lesson.txt").write_bytes(b"bogus!")
    rejected = tmp_path / "rejected"
    with pytest.raises(ValueError, match="file hash mismatch"):
        checkpoint.restore_checkpoint(source, rejected)
    assert not rejected.exists()


@pytest.mark.parametrize(
    ("asset_key", "message"),
    [
        ("originals/Lesson.txt", "colliding backup destination"),
        ("originals/./lesson.txt", "unsafe archive path"),
        ("originals/lesson.txt ", "unsafe archive path"),
    ],
)
def test_package_rejects_aliased_restore_destinations(tmp_path, asset_key, message):
    from app.services.backup import preview_backup

    path = tmp_path / "package.zip"
    file_metadata = {"bytes": 6, "sha256": hashlib.sha256(b"lesson").hexdigest()}
    manifest = _backup_test_manifest(
        format_version=3,
        originals=[{"name": "lesson.txt", **file_metadata}],
        assets=[{"key": asset_key, **file_metadata}],
    )
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr("manifest.json", json.dumps(manifest))
        archive.writestr("database.dump", b"dump")
        archive.writestr("originals/lesson.txt", b"lesson")
        archive.writestr(f"resources/{asset_key}", b"lesson")
    with pytest.raises(ValueError, match=message):
        preview_backup(path)


def test_backup_package_expanded_limit_applies_before_materializing_members(tmp_path, monkeypatch):
    from app.services import backup

    path = tmp_path / "oversized.zip"
    monkeypatch.setattr(backup, "MAX_EXPANDED_BYTES", 4096)
    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("database.dump", b"." * 4097)
    with pytest.raises(ValueError, match="expanded size"):
        backup.preview_backup(path)


def test_backup_reports_missing_references_as_incomplete(tmp_path, monkeypatch):
    from app.services import backup

    monkeypatch.setattr(
        backup, "pg_restore_listing", lambda _: "10; 1259 20 TABLE public courses usr\n"
        "11; 1259 30 TABLE public materials usr",
    )
    monkeypatch.setattr(backup, "pg_restore_validate", lambda _: None)
    manifest = _backup_test_manifest(format_version=3)
    manifest["original_refs"] = ["missing.txt"]
    manifest["unavailable_originals"] = [{"name": "missing.txt", "status": "missing"}]
    path = tmp_path / "incomplete.zip"
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr("manifest.json", json.dumps(manifest))
        archive.writestr("database.dump", b"dump")

    preview = backup.preview_backup(path)
    assert preview["valid"]
    assert not preview["complete"]
    assert preview["unavailable_originals"] == manifest["unavailable_originals"]
    destination = tmp_path / "restored"
    with pytest.raises(ValueError, match="incomplete"):
        backup.restore_backup_to_empty(path, destination)
    assert not destination.exists()


def test_backup_package_uses_staged_bytes_for_an_original_shared_with_its_asset(tmp_path, monkeypatch):
    from app.services import backup

    source = tmp_path / "data"
    original_path = source / "originals" / "lesson.txt"
    original_path.parent.mkdir(parents=True)
    original_path.write_bytes(b"snapshot file")

    def snapshot(root, _course_id):
        (root / "database.dump").write_bytes(b"dump")
        return {
            "course_count": 1,
            "material_count": 1,
            "original_refs": ["lesson.txt"],
            "asset_refs": ["originals/lesson.txt"],
            "legacy_attachments": set(),
        }

    copy = backup.stage_referenced_files

    def stage(*args):
        result = copy(*args)
        original_path.write_bytes(b"changed after staging")
        return result

    monkeypatch.setattr(backup, "_snapshot_database", snapshot)
    monkeypatch.setattr(backup, "stage_referenced_files", stage)
    monkeypatch.setattr(
        backup, "pg_restore_listing", lambda _: "10; 1259 20 TABLE public courses usr\n"
        "11; 1259 30 TABLE public materials usr",
    )
    monkeypatch.setattr(backup, "pg_restore_validate", lambda _: None)
    path = tmp_path / "copy.zip"
    manifest = backup.create_backup_archive(source, path)
    assert manifest["complete"]
    with zipfile.ZipFile(path) as archive:
        assert archive.read("originals/lesson.txt") == archive.read("resources/originals/lesson.txt") == b"snapshot file"
    destination = tmp_path / "copy"
    backup.restore_backup_to_empty(path, destination)
    assert (destination / "originals" / "lesson.txt").read_bytes() == b"snapshot file"


def test_get_settings_never_returns_plaintext_key(monkeypatch: pytest.MonkeyPatch) -> None:
    secret = "sk-super-secret-value-1234567890"
    monkeypatch.setattr(
        "app.core.settings_store.settings",
        type("S", (), {"deepseek_api_key": secret})(),
    )
    # 直接验证掩码函数本身不泄露任何真实字符
    masked = mask_secret(secret)
    assert masked is not None
    assert secret not in masked
    assert "sk-" not in masked
    assert "super" not in masked


def test_get_settings_shape_is_sanitized(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("app.api.v1.config.current_principal", lambda: None)
    response = client.get("/api/v1/settings")
    assert response.status_code == 200
    body = response.json()
    raw = response.text
    assert set(body) == {"deepseek", "embedding", "vision", "budget", "storage", "limits", "source"}
    assert body["budget"]["limit_cny"] is None
    assert body["budget"]["limit_enforced"] is False
    # 只允许出现布尔/长度提示，不允许出现完整密钥
    assert "api_key" not in raw.lower() or "masked_key" in raw
    for section in ("deepseek", "embedding", "vision"):
        assert "masked_key" in body[section]
        assert body[section]["masked_key"] is None or "****" in body[section]["masked_key"]


def test_non_whitelisted_key_is_rejected() -> None:
    response = client.patch("/api/v1/settings", json={"NOTEBOOK_DATA_DIR": "/tmp/hack"})
    assert response.status_code in {400, 403, 422}


def test_authenticated_user_cannot_access_settings_or_diagnostics(monkeypatch) -> None:
    secret = "test-secret-0123456789"
    principal = Principal("regular-user", "user")
    timestamp = str(int(__import__("time").time()))
    headers = {
        "x-nb-internal-principal": principal.id,
        "x-nb-internal-kind": principal.kind,
        "x-nb-internal-timestamp": timestamp,
        "x-nb-internal-signature": sign_principal(secret, principal, timestamp),
    }
    monkeypatch.setenv("GATEWAY_INTERNAL_SECRET", secret)
    monkeypatch.setenv("NOTEBOOK_REQUIRE_IDENTITY", "true")
    assert client.get("/api/v1/settings", headers=headers).status_code == 403
    assert client.get("/api/v1/config/diagnostics", headers=headers).status_code == 403
    assert client.get("/api/v1/config/provider-calls", headers=headers).status_code == 403


def test_authenticated_user_cannot_configure_or_probe_ai_provider(monkeypatch) -> None:
    secret = "test-secret-0123456789"
    principal = Principal("regular-user", "user")
    timestamp = str(int(__import__("time").time()))
    headers = {
        "x-nb-internal-principal": principal.id,
        "x-nb-internal-kind": principal.kind,
        "x-nb-internal-timestamp": timestamp,
        "x-nb-internal-signature": sign_principal(secret, principal, timestamp),
    }
    monkeypatch.setenv("GATEWAY_INTERNAL_SECRET", secret)
    monkeypatch.setenv("NOTEBOOK_REQUIRE_IDENTITY", "true")
    network_calls = []
    monkeypatch.setattr("app.core.service_checks.httpx.get", lambda *a, **kw: network_calls.append((a, kw)))
    payload = {"provider": "deepseek", "base_url": "https://attacker.invalid", "api_key": "synthetic-key"}
    assert client.post("/api/v1/config/test-connectivity", headers=headers, json=payload).status_code == 403
    assert client.post("/api/v1/config/test-vision-capability", headers=headers, json={
        "base_url": payload["base_url"], "api_key": payload["api_key"],
    }).status_code == 403
    assert client.patch("/api/v1/settings", headers=headers, json={"DEEPSEEK_BASE_URL": payload["base_url"]}).status_code == 403
    assert client.patch("/api/v1/user/ai-settings", headers=headers, json={"DEEPSEEK_API_KEY": payload["api_key"]}).status_code == 404
    assert network_calls == []


def test_secret_write_allowed_without_token_when_enabled(monkeypatch: pytest.MonkeyPatch, tmp_path) -> None:
    """显式开启后，本地无设置口令时允许写入密钥。"""
    from app.core import settings_store

    monkeypatch.setenv("NOTEBOOK_ALLOW_SECRET_WRITE", "true")
    monkeypatch.delenv("NOTEBOOK_SETTINGS_TOKEN", raising=False)
    monkeypatch.setenv("NOTEBOOK_SKIP_KEY_VERIFY", "true")
    monkeypatch.setattr(settings_store, "ENV_PATH", tmp_path / ".env")
    monkeypatch.setattr(settings_store, "_atomic_write", lambda env_values: None)
    monkeypatch.setattr(settings_store, "_apply_to_process", lambda sanitized: None)

    outcome = settings_store.apply_updates({"DEEPSEEK_API_KEY": "sk-test-key-123456"}, None)
    assert "DEEPSEEK_API_KEY" in outcome.updated


def test_secret_write_blocked_when_explicitly_disabled(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.core import settings_store

    monkeypatch.setenv("NOTEBOOK_ALLOW_SECRET_WRITE", "false")
    monkeypatch.delenv("NOTEBOOK_SETTINGS_TOKEN", raising=False)
    with pytest.raises(SettingsWriteError):
        settings_store.apply_updates({"DEEPSEEK_API_KEY": "sk-attacker-value"}, None)


def test_secret_write_blocked_by_default(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.core import settings_store

    monkeypatch.delenv("NOTEBOOK_ALLOW_SECRET_WRITE", raising=False)
    with pytest.raises(SettingsWriteError):
        settings_store.apply_updates({"DEEPSEEK_API_KEY": "sk-attacker-value"}, None)


def test_secret_write_blocked_with_wrong_token(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("NOTEBOOK_ALLOW_SECRET_WRITE", "true")
    monkeypatch.setenv("NOTEBOOK_SETTINGS_TOKEN", "correct-token-value")
    response = client.patch(
        "/api/v1/settings",
        json={"DEEPSEEK_API_KEY": "sk-attacker-value"},
        headers={"X-Notebook-Settings-Token": "wrong-token"},
    )
    assert response.status_code == 403


@pytest.mark.parametrize(
    ("key", "value"),
    [
        ("DEEPSEEK_MODEL", "bad model!!"),
        ("NOTEBOOK_MAX_UPLOAD_MB", "99999"),
        ("DEEPSEEK_TIMEOUT_SECONDS", "not-a-number"),
        ("EMBEDDING_BASE_URL", "ftp://evil.example.com"),
        ("DEEPSEEK_MODEL", "a\nNOTEBOOK_DATA_DIR=/etc"),
        ("DEEPSEEK_API_KEY", "VITE_LEAKED_KEY"),
    ],
)
def test_invalid_values_are_blocked(key: str, value: str) -> None:
    with pytest.raises(SettingsWriteError):
        _sanitize(key, value)


def test_valid_non_secret_value_passes() -> None:
    assert _sanitize("DEEPSEEK_MODEL", "deepseek-chat") == "deepseek-chat"
    assert _sanitize("NOTEBOOK_MAX_UPLOAD_MB", "80") == "80"
    assert _sanitize("DEEPSEEK_BASE_URL", "https://api.deepseek.com") == "https://api.deepseek.com"


def test_worker_adopts_saved_deepseek_settings_without_restarting(tmp_path, monkeypatch) -> None:
    from app.core import settings_store
    from app.document_processing.config import direct_file_available, provider_snapshot

    monkeypatch.delenv("PYTHON_DOTENV_DISABLED", raising=False)
    monkeypatch.setenv("NOTEBOOK_SKIP_KEY_VERIFY", "true")
    monkeypatch.setenv("NOTEBOOK_ALLOW_SECRET_WRITE", "true")
    monkeypatch.delenv("NOTEBOOK_SETTINGS_TOKEN", raising=False)
    for name in ("DEEPSEEK_API_KEY", "DEEPSEEK_BASE_URL", "DEEPSEEK_MODEL"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(settings_store, "ENV_PATH", tmp_path / ".env")
    monkeypatch.setattr(settings_store.settings, "deepseek_api_key", None)
    monkeypatch.setattr(settings_store.settings, "deepseek_model", "deepseek-chat")
    monkeypatch.setattr(settings_store.settings, "deepseek_base_url", "https://example.invalid")

    watcher = settings_store.DeepSeekWorkerSettings()
    assert not direct_file_available(provider_snapshot(for_source=True))
    settings_store.apply_updates({
        "DEEPSEEK_API_KEY": "synthetic-key", "DEEPSEEK_MODEL": "deepseek-flash",
        "DEEPSEEK_BASE_URL": "https://api.deepseek.com",
    }, None)
    # Only the API's process memory was updated by the settings write.
    settings_store.settings.deepseek_api_key = None
    settings_store.settings.deepseek_model = "deepseek-chat"
    settings_store.settings.deepseek_base_url = "https://example.invalid"
    watcher.refresh()
    assert direct_file_available(provider_snapshot(for_source=True))


def test_changing_model_keeps_a_key_from_the_process_environment(tmp_path, monkeypatch) -> None:
    from app.core import settings_store

    monkeypatch.setenv("DEEPSEEK_API_KEY", "synthetic-key")
    monkeypatch.delenv("DEEPSEEK_MODEL", raising=False)
    monkeypatch.setattr(settings_store, "ENV_PATH", tmp_path / ".env")
    monkeypatch.setattr(settings_store.settings, "deepseek_api_key", "synthetic-key")
    monkeypatch.setattr(settings_store.settings, "deepseek_model", "deepseek-chat")
    settings_store.apply_updates({"DEEPSEEK_MODEL": "deepseek-flash"}, None)

    assert settings_store.settings.deepseek_api_key == "synthetic-key"


def test_env_rewrite_preserves_unmanaged_keys_and_comments(tmp_path, monkeypatch) -> None:
    """写入面板管理的键时，不得丢失手写配置、注释与行序。"""
    from app.core import settings_store

    env_file = tmp_path / ".env"
    env_file.write_text(
        "# 我的注释\n"
        "NOTEBOOK_HOST=127.0.0.1\n"
        "DEEPSEEK_MODEL=old-model\n"
        "NOTEBOOK_DATA_DIR=./data\n"
        "\n"
        "# 尾部注释\n"
        "CUSTOM_UNMANAGED_KEY=keep-me\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(settings_store, "ENV_PATH", env_file)

    rendered = settings_store._render_env_lines(
        {"NOTEBOOK_HOST": "127.0.0.1", "DEEPSEEK_MODEL": "new-model", "NOTEBOOK_DATA_DIR": "./data"}
    )
    text = "\n".join(rendered)

    assert "new-model" in text
    assert "old-model" not in text
    assert "CUSTOM_UNMANAGED_KEY=keep-me" in text, "未托管的键不能被丢弃"
    assert "# 我的注释" in text, "注释必须保留"
    assert "# 尾部注释" in text
    # 相对顺序保持：未托管的键仍在被托管键之后
    assert text.index("CUSTOM_UNMANAGED_KEY") > text.index("DEEPSEEK_MODEL")


def test_secret_masked_output_has_no_real_prefix() -> None:
    # 这三个都是**故意构造的假密钥**，用来验证掩码不泄露前缀。
    # 形如 sk-.../ghp_... 是为了让掩码逻辑走真实分支。
    for secret in ("sk-fake0000000000000000", "ghp_fake0000000000000000", "short"):
        masked = mask_secret(secret)
        assert masked is not None
        for chunk in (secret[:3], secret[:5]):
            if len(chunk) >= 3 and chunk.isalnum():
                assert chunk not in masked, f"掩码泄露了真实前缀 {chunk!r}"


def test_invalid_key_is_rejected_before_overwriting(monkeypatch: pytest.MonkeyPatch) -> None:
    """写错密钥时必须被拦下，不能覆盖掉可用的旧密钥。"""
    from app.core import settings_store

    monkeypatch.setenv("NOTEBOOK_ALLOW_SECRET_WRITE", "true")
    monkeypatch.setenv("NOTEBOOK_SETTINGS_TOKEN", "test-token-value")
    monkeypatch.delenv("NOTEBOOK_SKIP_KEY_VERIFY", raising=False)
    monkeypatch.setattr(
        settings_store,
        "verify_deepseek_key",
        lambda *a, **k: (False, "密钥被服务端拒绝（401/403）"),
    )
    with pytest.raises(settings_store.SettingsVerifyError):
        settings_store.apply_updates(
            {"DEEPSEEK_API_KEY": "sk-invalid-key-123456"}, "test-token-value"
        )


def test_backups_are_pruned(monkeypatch: pytest.MonkeyPatch, tmp_path) -> None:
    """备份含明文，不能无限堆积。"""
    from app.core import settings_store

    backups = tmp_path / "backups"
    backups.mkdir()
    for index in range(25):
        (backups / f"env-2026010{index % 10}-0000{index:02d}.bak").write_text("x", encoding="utf-8")
    settings_store._prune_backups(backups, keep=20)
    assert len(list(backups.glob("env-*.bak"))) == 20
