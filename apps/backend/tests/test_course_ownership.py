"""课程归属隔离（ADR-0021）。

A/B 两主体各自建课程；列表、ID 猜测、改名、删除、回滚都不得越界。
未启用身份时保持单机旧行为。
"""

from __future__ import annotations

import time

import pytest
from fastapi.testclient import TestClient

from app.core.identity import Principal, sign_principal
from app.db.database import SessionLocal
from app.db.migrate import migrate_database
from app.db.models import Course, Material
from app.main import app

SECRET = "test-secret-0123456789"


@pytest.fixture(scope="module", autouse=True)
def _schema() -> None:
    migrate_database()


@pytest.fixture()
def client(monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setenv("GATEWAY_INTERNAL_SECRET", SECRET)
    monkeypatch.setenv("NOTEBOOK_REQUIRE_IDENTITY", "true")
    return TestClient(app)


def _headers(principal_id: str, kind: str = "user") -> dict[str, str]:
    timestamp = str(int(time.time()))
    signature = sign_principal(SECRET, Principal(principal_id, kind), timestamp)
    return {
        "x-nb-internal-principal": principal_id,
        "x-nb-internal-kind": kind,
        "x-nb-internal-timestamp": timestamp,
        "x-nb-internal-signature": signature,
    }


def _create_course(client: TestClient, principal_id: str, name: str) -> str:
    response = client.post(
        "/api/v1/courses",
        json={"name": name, "description": None},
        headers=_headers(principal_id),
    )
    assert response.status_code == 201, response.text
    return response.json()["id"]


def test_create_sets_owner(client: TestClient) -> None:
    course_id = _create_course(client, "owner-a", "A 的课程")
    with SessionLocal() as db:
        course = db.get(Course, course_id)
        assert course is not None
        assert course.owner_id == "owner-a"


def test_list_is_scoped_per_principal(client: TestClient) -> None:
    _create_course(client, "list-a", "A 列表课程")
    _create_course(client, "list-b", "B 列表课程")

    a_names = [c["name"] for c in client.get("/api/v1/courses", headers=_headers("list-a")).json()]
    b_names = [c["name"] for c in client.get("/api/v1/courses", headers=_headers("list-b")).json()]

    assert "A 列表课程" in a_names
    assert "A 列表课程" not in b_names
    assert "B 列表课程" in b_names
    assert "B 列表课程" not in a_names


def test_cross_principal_access_returns_404(client: TestClient) -> None:
    course_id = _create_course(client, "guess-a", "A 的私密课程")
    other = _headers("guess-b")

    for method, url in [
        ("get", f"/api/v1/courses/{course_id}/overview"),
        ("get", f"/api/v1/courses/{course_id}/deletion-preview"),
        ("patch", f"/api/v1/courses/{course_id}"),
        ("delete", f"/api/v1/courses/{course_id}"),
        ("post", f"/api/v1/courses/{course_id}/restore"),
    ]:
        if method in {"patch"}:
            response = client.patch(url, json={"name": "改名"}, headers=other)
        else:
            response = getattr(client, method)(url, headers=other)
        assert response.status_code == 404, f"{method} {url} -> {response.status_code}"


def test_owner_can_still_operate(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        "app.db.checkpoint.pg_dump_custom", lambda *_a, **_kw: pytest.fail("Tenant deletion called pg_dump"),
    )
    course_id = _create_course(client, "operate-a", "A 可操作课程")
    owner = _headers("operate-a")
    renamed = client.patch(
        f"/api/v1/courses/{course_id}", json={"name": "改名成功"}, headers=owner
    )
    assert renamed.status_code == 200
    assert renamed.json()["name"] == "改名成功"
    with SessionLocal() as db:
        material = Material(
            course_id=course_id, lecture_title="Owned material",
            original_filename="owner.pdf", stored_filename="owner.pdf", size_bytes=1,
        )
        db.add(material)
        db.commit()
        material_id = material.id
    for url in (f"/api/v1/materials/{material_id}", f"/api/v1/courses/{course_id}"):
        deleted = client.delete(url, headers=owner)
        assert deleted.status_code == 200, deleted.text
        assert deleted.json()["action"] == "soft_delete"


def test_legacy_behavior_when_identity_disabled(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("NOTEBOOK_REQUIRE_IDENTITY", raising=False)
    monkeypatch.delenv("GATEWAY_INTERNAL_SECRET", raising=False)
    client = TestClient(app)
    response = client.get("/api/v1/courses")
    assert response.status_code == 200
    # Local direct mode is scoped to the fixed, database-registered local principal.
    assert isinstance(response.json(), list)
