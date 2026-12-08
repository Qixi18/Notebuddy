"""Notebook 归属隔离（ADR-0021）。

未绑定 Notebook 与课程内 Notebook 都要按主体隔离；未启用身份时保持旧行为。
"""

from __future__ import annotations

import time

import pytest
from fastapi.testclient import TestClient

from app.core.identity import _CURRENT_PRINCIPAL, Principal, sign_principal
from app.db.database import SessionLocal
from app.db.migrate import migrate_database
from app.db.models import Notebook
from app.main import app
from app.services.errors import ApplicationError
from app.services.resource_scopes import require_notebook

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


def _create_unbound(client: TestClient, principal: str, title: str) -> str:
    response = client.post(
        "/api/v1/notebooks/unbound", json={"title": title}, headers=_headers(principal)
    )
    assert response.status_code == 201, response.text
    return response.json()["id"]


def test_unbound_create_sets_owner(client: TestClient) -> None:
    notebook_id = _create_unbound(client, "nb-a", "A 的未绑定笔记")
    with SessionLocal() as db:
        book = db.get(Notebook, notebook_id)
        assert book is not None
        assert book.owner_id == "nb-a"


def test_unbound_list_is_scoped(client: TestClient) -> None:
    _create_unbound(client, "list-nb-a", "A 列表未绑定")
    _create_unbound(client, "list-nb-b", "B 列表未绑定")

    a_titles = [
        n["title"]
        for n in client.get("/api/v1/notebooks/unbound", headers=_headers("list-nb-a")).json()
    ]
    b_titles = [
        n["title"]
        for n in client.get("/api/v1/notebooks/unbound", headers=_headers("list-nb-b")).json()
    ]
    assert "A 列表未绑定" in a_titles
    assert "A 列表未绑定" not in b_titles
    assert "B 列表未绑定" in b_titles
    assert "B 列表未绑定" not in a_titles


def test_cross_principal_notebook_access_returns_404(client: TestClient) -> None:
    notebook_id = _create_unbound(client, "nb-guess-a", "A 的私密未绑定")
    other = _headers("nb-guess-b")

    assert client.get(
        f"/api/v1/notebooks/unbound/{notebook_id}", headers=other
    ).status_code == 404
    assert client.patch(
        f"/api/v1/notebooks/unbound/{notebook_id}", json={"title": "劫持"}, headers=other
    ).status_code == 404
    assert client.delete(
        f"/api/v1/notebooks/unbound/{notebook_id}", headers=other
    ).status_code == 404
    assert client.get(
        f"/api/v1/notebooks/unbound/{notebook_id}", headers=_headers("nb-guess-a")
    ).status_code == 200


def test_direct_notebook_scope_always_checks_current_owner(client: TestClient) -> None:
    notebook_id = _create_unbound(client, "scope-owner", "直接作用域笔记")
    response = client.get(f"/api/v1/notebooks/unbound/{notebook_id}/document", headers=_headers("scope-other"))
    assert response.status_code == 404


def test_service_notebook_scope_rejects_another_owner(client: TestClient) -> None:
    notebook_id = _create_unbound(client, "service-scope-owner", "Service scope private")
    with SessionLocal() as db:
        principal_token = _CURRENT_PRINCIPAL.set(Principal("service-scope-other", "user"))
        try:
            with pytest.raises(ApplicationError) as raised:
                require_notebook(db, notebook_id)
            assert raised.value.status_code == 404
        finally:
            _CURRENT_PRINCIPAL.reset(principal_token)


def test_course_notebook_inherits_course_owner(client: TestClient) -> None:
    owner = _headers("nb-course-a")
    course = client.post(
        "/api/v1/courses", json={"name": "NB 课程", "description": None}, headers=owner
    )
    assert course.status_code == 201
    course_id = course.json()["id"]

    created = client.post(
        f"/api/v1/courses/{course_id}/notebooks", json={"title": "课程内笔记"}, headers=owner
    )
    assert created.status_code == 201, created.text
    with SessionLocal() as db:
        book = db.get(Notebook, created.json()["id"])
        assert book is not None
        assert book.owner_id == "nb-course-a"

    hostile = _headers("nb-course-b")
    assert client.get(
        f"/api/v1/courses/{course_id}/notebooks", headers=hostile
    ).status_code == 404


def test_bulk_manage_cannot_touch_other_principal_notebooks(client: TestClient) -> None:
    notebook_id = _create_unbound(client, "bulk-a", "A 的批量目标")
    response = client.post(
        "/api/v1/notebooks/bulk-manage",
        json={"notebook_ids": [notebook_id], "action": "delete", "course_id": None},
        headers=_headers("bulk-b"),
    )
    # 越权 id 被过滤：服务层得到空列表，不报错也不越权删除。
    assert response.status_code in (200, 204), response.text
    with SessionLocal() as db:
        book = db.get(Notebook, notebook_id)
        assert book is not None
        assert book.deleted_at is None


def test_legacy_behavior_when_identity_disabled(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("NOTEBOOK_REQUIRE_IDENTITY", raising=False)
    monkeypatch.delenv("GATEWAY_INTERNAL_SECRET", raising=False)
    client = TestClient(app)
    response = client.get("/api/v1/notebooks/unbound")
    assert response.status_code == 200
    assert isinstance(response.json(), list)
