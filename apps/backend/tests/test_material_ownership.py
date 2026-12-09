"""资料与解析结果的归属校验（ADR-0021），并补上资产下载的正例。"""

from __future__ import annotations

import time
from datetime import UTC, datetime

import pytest
from fastapi.testclient import TestClient

from app.core.config import settings
from app.core.identity import Principal, sign_principal
from app.db.database import SessionLocal
from app.db.migrate import migrate_database
from app.db.model_utils import new_id
from app.db.models import Asset, Course, Material, Notebook, NotebookAsset
from app.main import app
from app.services.principal_registry import ensure_principal

SECRET = "test-secret-0123456789"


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


def _seed(owner_id: str) -> dict[str, str]:
    """建课程/Notebook/资产/资料，并把真实字节写进 originals，返回各 id。"""
    now = datetime.now(UTC).replace(tzinfo=None)
    file_name = f"{new_id()}.pdf"
    payload = b"%PDF-1.4 test"
    settings.originals_dir.mkdir(parents=True, exist_ok=True)
    (settings.originals_dir / file_name).write_bytes(payload)
    with SessionLocal() as db:
        ensure_principal(db, principal_id=owner_id, kind="user")
        course = Course(id=new_id(), name=f"{owner_id} 课程", owner_id=owner_id)
        db.add(course)
        db.commit()
        book = Notebook(
            id=new_id(), course_id=course.id, title=f"{owner_id} 笔记", tree_slot=0,
            is_default=True, owner_id=owner_id,
        )
        db.add(book)
        db.commit()
        asset = Asset(
            id=new_id(), source_type="user_upload", media_type="document",
            mime_type="application/pdf", extension=".pdf", original_name=file_name,
            storage_key=f"originals/{file_name}", byte_size=len(payload), sha256=new_id(),
            state="ready", created_at=now,
        )
        db.add(asset)
        db.commit()
        db.add(NotebookAsset(
            notebook_id=book.id, asset_id=asset.id, role="source_material",
            is_owner=True, created_at=now,
        ))
        db.commit()
        material = Material(
            id=new_id(), asset_id=asset.id, notebook_id=book.id, course_id=None,
            lecture_title="第 1 讲", original_filename=file_name,
            stored_filename=file_name, size_bytes=len(payload), status="completed",
            page_count=1,
        )
        db.add(material)
        db.commit()
        return {
            "course_id": course.id, "notebook_id": book.id,
            "asset_id": asset.id, "material_id": material.id,
        }


def test_cross_principal_material_endpoints_return_404(client: TestClient) -> None:
    _seed("mat-a")
    b = _seed("mat-b")
    hostile = _headers("mat-a")

    for url in [
        f"/api/v1/courses/{b['course_id']}/materials",
        f"/api/v1/courses/{b['course_id']}/deleted-materials",
        f"/api/v1/courses/{b['course_id']}/notebook-files",
        f"/api/v1/notebooks/{b['notebook_id']}/files",
        f"/api/v1/materials/{b['material_id']}/pages",
        f"/api/v1/materials/{b['material_id']}/coverage",
        f"/api/v1/materials/{b['material_id']}/latest-job",
        f"/api/v1/materials/{b['material_id']}/deletion-preview",
        f"/api/v1/assets/{b['asset_id']}/document",
        f"/api/v1/assets/{b['asset_id']}/content",
    ]:
        assert client.get(url, headers=hostile).status_code == 404, url

    assert client.delete(
        f"/api/v1/materials/{b['material_id']}", headers=hostile
    ).status_code == 404
    assert client.post(
        f"/api/v1/materials/{b['material_id']}/restore", headers=hostile
    ).status_code == 404
    assert client.post(
        f"/api/v1/materials/{b['material_id']}/retry", headers=hostile
    ).status_code == 404
    assert client.post(
        f"/api/v1/materials/{b['material_id']}/reparse", headers=hostile
    ).status_code == 404
    assert client.get(
        f"/api/v1/assets/{b['asset_id']}/processing-budget", headers=hostile
    ).status_code == 404


def test_owner_material_endpoints_work(client: TestClient) -> None:
    a = _seed("mat-owner")
    owner = _headers("mat-owner")

    materials = client.get(f"/api/v1/courses/{a['course_id']}/materials", headers=owner)
    assert materials.status_code == 200
    assert [m["id"] for m in materials.json()] == [a["material_id"]]

    pages = client.get(f"/api/v1/materials/{a['material_id']}/pages", headers=owner)
    assert pages.status_code == 200


def test_owner_can_download_own_asset_bytes(client: TestClient) -> None:
    """补上 DEV-015 欠缺的资产正例：本人可真正取到字节。"""
    a = _seed("asset-owner")
    response = client.get(f"/api/v1/assets/{a['asset_id']}/content", headers=_headers("asset-owner"))
    assert response.status_code == 200, response.text
    assert response.content.startswith(b"%PDF")


def test_upload_requires_notebook_ownership(client: TestClient) -> None:
    a = _seed("upload-a")
    hostile = _headers("upload-b")
    response = client.post(
        f"/api/v1/notebooks/{a['notebook_id']}/upload-batches",
        headers=hostile,
    )
    # 该路径无 POST；用真实上传端点验证守卫：没有文件也会先 404（归属先于校验）。
    upload = client.post(
        f"/api/v1/notebooks/{a['notebook_id']}/assets",
        files={"file": ("a.pdf", b"%PDF-1.4", "application/pdf")},
        headers=hostile,
    )
    assert upload.status_code == 404, upload.text
    assert response.status_code in (404, 405)


def test_configured_gateway_requires_identity_even_with_flag_disabled(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("NOTEBOOK_REQUIRE_IDENTITY", raising=False)
    monkeypatch.setenv("GATEWAY_INTERNAL_SECRET", SECRET)
    client = TestClient(app)
    a = _seed("mat-legacy")
    assert client.get(f"/api/v1/courses/{a['course_id']}/materials").status_code == 401
    assert client.get(f"/api/v1/materials/{a['material_id']}/pages").status_code == 401
