"""正文与历史的归属校验（ADR-0021）。

正文是核心资产：跨主体读、写、历史、恢复都必须 404；本人操作与 CAS 语义不受影响。
"""

from __future__ import annotations

import time

import pytest
from fastapi.testclient import TestClient

from app.core.identity import Principal, sign_principal
from app.db.migrate import migrate_database
from app.main import app

SECRET = "test-secret-0123456789"
EMPTY_DOC = {"type": "doc", "content": []}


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


def test_cross_principal_cannot_read_or_write_document(client: TestClient) -> None:
    notebook_id = _new_unbound(client, "doc-a", "A 的正文笔记")
    hostile = _headers("doc-b")

    assert client.get(
        f"/api/v1/notebooks/unbound/{notebook_id}/document", headers=hostile
    ).status_code == 404
    put = client.put(
        f"/api/v1/notebooks/unbound/{notebook_id}/document",
        json={"schema_version": 2, "content": EMPTY_DOC, "expected_revision": 0},
        headers=hostile,
    )
    assert put.status_code == 404


def test_owner_can_read_and_save_with_cas(client: TestClient) -> None:
    notebook_id = _new_unbound(client, "doc-owner", "所有者正文笔记")
    owner = _headers("doc-owner")

    read = client.get(f"/api/v1/notebooks/unbound/{notebook_id}/document", headers=owner)
    assert read.status_code == 200
    revision = read.json()["revision"]

    saved = client.put(
        f"/api/v1/notebooks/unbound/{notebook_id}/document",
        json={"schema_version": 2, "content": EMPTY_DOC, "expected_revision": revision},
        headers=owner,
    )
    assert saved.status_code == 200, saved.text
    assert saved.json()["revision"] == revision + 1

    stale = client.put(
        f"/api/v1/notebooks/unbound/{notebook_id}/document",
        json={"schema_version": 2, "content": EMPTY_DOC, "expected_revision": revision},
        headers=owner,
    )
    assert stale.status_code == 409


def test_revision_history_is_scoped(client: TestClient) -> None:
    notebook_id = _new_unbound(client, "rev-a", "A 的历史笔记")
    owner = _headers("rev-a")
    read = client.get(f"/api/v1/notebooks/unbound/{notebook_id}/document", headers=owner)
    revision = read.json()["revision"]
    saved = client.put(
        f"/api/v1/notebooks/unbound/{notebook_id}/document",
        json={"schema_version": 2, "content": EMPTY_DOC, "expected_revision": revision},
        headers=owner,
    )
    assert saved.status_code == 200, saved.text

    listed = client.get(f"/api/v1/notebooks/{notebook_id}/revisions", headers=owner)
    assert listed.status_code == 200, listed.text
    hostile = _headers("rev-b")
    assert client.get(
        f"/api/v1/notebooks/{notebook_id}/revisions", headers=hostile
    ).status_code == 404
    assert client.post(
        f"/api/v1/notebooks/{notebook_id}/revisions/1/restore",
        json={"expected_revision": revision + 1},
        headers=hostile,
    ).status_code == 404


def test_course_bound_document_is_scoped(client: TestClient) -> None:
    owner = _headers("doc-course-a")
    course = client.post(
        "/api/v1/courses", json={"name": "DOC 课程", "description": None}, headers=owner
    )
    course_id = course.json()["id"]
    notebook = client.post(
        f"/api/v1/courses/{course_id}/notebooks", json={"title": "课程正文"}, headers=owner
    )
    notebook_id = notebook.json()["id"]

    assert client.get(
        f"/api/v1/courses/{course_id}/notebooks/{notebook_id}/document",
        headers=_headers("doc-course-b"),
    ).status_code == 404
    assert client.get(
        f"/api/v1/courses/{course_id}/notebooks/{notebook_id}/document", headers=owner
    ).status_code == 200


def test_configured_gateway_requires_identity_even_with_flag_disabled(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("NOTEBOOK_REQUIRE_IDENTITY", raising=False)
    monkeypatch.setenv("GATEWAY_INTERNAL_SECRET", SECRET)
    client = TestClient(app)
    notebook_id = _new_unbound(client, "legacy", "单机模式笔记")
    response = client.get(f"/api/v1/notebooks/unbound/{notebook_id}/document")
    assert response.status_code == 401
