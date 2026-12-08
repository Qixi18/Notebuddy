"""文件类端点归属（ADR-0021）：封面、附件、资产字节。

多用户模式下，附件与封面按 Notebook 归属校验；资产按链接推导归属，
无法归属的资产一律拒绝。
"""

from __future__ import annotations

import io
import time

import pytest
from fastapi.testclient import TestClient

from app.core.identity import Principal, sign_principal
from app.db.database import SessionLocal
from app.db.migrate import migrate_database
from app.main import app
from app.services.resource_ownership import asset_visible_to

SECRET = "test-secret-0123456789"
PNG_BYTES = bytes.fromhex(
    "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489"
    "0000000a49444154789c6360000002000100ffff03000006000557bfabd40000000049454e44ae426082"
)


@pytest.fixture(scope="module", autouse=True)
def _schema() -> None:
    migrate_database()


@pytest.fixture()
def client(monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setenv("GATEWAY_INTERNAL_SECRET", SECRET)
    monkeypatch.setenv("NOTEBOOK_REQUIRE_IDENTITY", "true")
    return TestClient(app)


def _headers(principal_id: str) -> dict[str, str]:
    timestamp = str(int(time.time()))
    signature = sign_principal(SECRET, Principal(principal_id, "user"), timestamp)
    return {
        "x-nb-internal-principal": principal_id,
        "x-nb-internal-kind": "user",
        "x-nb-internal-timestamp": timestamp,
        "x-nb-internal-signature": signature,
    }


def _new_unbound(client: TestClient, principal: str, title: str) -> str:
    response = client.post(
        "/api/v1/notebooks/unbound", json={"title": title}, headers=_headers(principal)
    )
    assert response.status_code == 201, response.text
    return response.json()["id"]


def _upload(client: TestClient, notebook_id: str, principal: str) -> str:
    response = client.post(
        f"/api/v1/notebooks/{notebook_id}/attachments",
        files={"file": ("image.png", io.BytesIO(PNG_BYTES), "image/png")},
        headers=_headers(principal),
    )
    assert response.status_code == 201, response.text
    return response.json()["id"]


def test_attachment_download_is_scoped(client: TestClient) -> None:
    notebook_id = _new_unbound(client, "res-a", "附件笔记")
    attachment_id = _upload(client, notebook_id, "res-a")

    assert client.get(
        f"/api/v1/notebook-attachments/{attachment_id}", headers=_headers("res-a")
    ).status_code == 200
    assert client.get(
        f"/api/v1/notebook-attachments/{attachment_id}", headers=_headers("res-b")
    ).status_code == 404


def test_cover_endpoints_are_scoped(client: TestClient) -> None:
    notebook_id = _new_unbound(client, "cover-a", "封面笔记")
    upload = client.put(
        f"/api/v1/notebooks/{notebook_id}/cover",
        files={"file": ("cover.png", io.BytesIO(PNG_BYTES), "image/png")},
        headers=_headers("cover-a"),
    )
    assert upload.status_code == 200, upload.text

    assert client.get(
        f"/api/v1/notebooks/{notebook_id}/cover", headers=_headers("cover-a")
    ).status_code == 200
    assert client.get(
        f"/api/v1/notebooks/{notebook_id}/cover", headers=_headers("cover-b")
    ).status_code == 404
    assert client.delete(
        f"/api/v1/notebooks/{notebook_id}/cover", headers=_headers("cover-b")
    ).status_code == 404


def test_attachment_upload_is_scoped(client: TestClient) -> None:
    notebook_id = _new_unbound(client, "up-a", "上传笔记")
    response = client.post(
        f"/api/v1/notebooks/{notebook_id}/attachments",
        files={"file": ("image.png", io.BytesIO(PNG_BYTES), "image/png")},
        headers=_headers("up-b"),
    )
    assert response.status_code == 404


def test_asset_content_endpoint_denies_unowned_assets(client: TestClient) -> None:
    # 不存在的资产在多用户模式下同样 404，不泄露存在性。
    assert client.get(
        "/api/v1/assets/does-not-exist/content", headers=_headers("asset-a")
    ).status_code == 404


def test_asset_visibility_helper() -> None:
    with SessionLocal() as db:
        assert asset_visible_to(db, "missing-asset", None) is True
        assert asset_visible_to(db, "missing-asset", "someone") is False


def test_legacy_behavior_when_identity_disabled(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("NOTEBOOK_REQUIRE_IDENTITY", raising=False)
    monkeypatch.delenv("GATEWAY_INTERNAL_SECRET", raising=False)
    client = TestClient(app)
    notebook_id = _new_unbound(client, "legacy-res", "单机附件笔记")
    attachment_id = _upload(client, notebook_id, "legacy-res")
    # Client-supplied identity headers are ignored without a secret; local access
    # uses the fixed principal and never becomes an ownerless global bypass.
    assert client.get(f"/api/v1/notebook-attachments/{attachment_id}").status_code == 200
