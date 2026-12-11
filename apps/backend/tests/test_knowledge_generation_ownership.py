"""知识提案与生成任务的归属校验（ADR-0021）。"""

from __future__ import annotations

import time
from datetime import UTC, datetime

import pytest
from fastapi.testclient import TestClient

from app.core.identity import Principal, sign_principal
from app.db.database import SessionLocal
from app.db.migrate import migrate_database
from app.db.model_utils import new_id
from app.db.models import Asset, Course, KnowledgeProposal, Notebook, NotebookAsset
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
    now = datetime.now(UTC).replace(tzinfo=None)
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
        proposal = KnowledgeProposal(
            id=new_id(), course_id=course.id, kind="add_node",
            candidate_name="候选知识点", status="pending", created_at=now,
        )
        db.add(proposal)
        db.commit()
        return {
            "course_id": course.id,
            "notebook_id": book.id,
            "proposal_id": proposal.id,
        }


def test_cross_principal_knowledge_endpoints_return_404(client: TestClient) -> None:
    _seed("know-a")
    b = _seed("know-b")
    hostile = _headers("know-a")

    for url in (
        f"/api/v1/courses/{b['course_id']}/knowledge-graph",
        f"/api/v1/courses/{b['course_id']}/knowledge-structure",
        f"/api/v1/courses/{b['course_id']}/knowledge-proposals",
        f"/api/v1/courses/{b['course_id']}/knowledge-changes",
    ):
        assert client.get(url, headers=hostile).status_code == 404, url

    assert client.post(
        f"/api/v1/knowledge-proposals/{b['proposal_id']}/review",
        json={"decision": "confirm"},
        headers=hostile,
    ).status_code == 404


def test_cross_principal_generation_endpoints_return_404(client: TestClient) -> None:
    _seed("gen-a")
    b = _seed("gen-b")
    hostile = _headers("gen-a")

    assert client.get(
        f"/api/v1/notebooks/{b['notebook_id']}/generation-jobs", headers=hostile
    ).status_code == 404
    assert client.post(
        f"/api/v1/notebooks/{b['notebook_id']}/generation-jobs",
        json={"asset_ids": []},
        headers=hostile,
    ).status_code == 404
    assert client.get(
        f"/api/v1/notebooks/{b['notebook_id']}/generation-jobs/job-x", headers=hostile
    ).status_code == 404
    assert client.post(
        f"/api/v1/notebooks/{b['notebook_id']}/generation-jobs/job-x/retry", headers=hostile
    ).status_code == 404
    assert client.post(
        f"/api/v1/notebooks/{b['notebook_id']}/generation-jobs/job-x/cancel", headers=hostile
    ).status_code == 404


def test_owner_knowledge_and_generation_work(client: TestClient) -> None:
    a = _seed("kg-owner")
    owner = _headers("kg-owner")
    assert client.get(
        f"/api/v1/courses/{a['course_id']}/knowledge-graph", headers=owner
    ).status_code == 200
    assert client.get(
        f"/api/v1/courses/{a['course_id']}/knowledge-proposals", headers=owner
    ).status_code == 200
    generation_jobs = client.get(
        f"/api/v1/notebooks/{a['notebook_id']}/generation-jobs", headers=owner
    )
    assert generation_jobs.status_code == 200
    assert generation_jobs.headers["Cache-Control"] == "private, no-store"


def test_generation_rejects_foreign_asset_ids(client: TestClient) -> None:
    """请求体里的 asset_ids 必须属于本人，不能把别人的资料纳入生成。"""
    now = datetime.now(UTC).replace(tzinfo=None)

    def seed(owner_id: str) -> tuple[str, str]:
        with SessionLocal() as db:
            ensure_principal(db, principal_id=owner_id, kind="user")
            course = Course(id=new_id(), name=f"{owner_id} 生成课程", owner_id=owner_id)
            db.add(course)
            db.commit()
            book = Notebook(
                id=new_id(), course_id=course.id, title=f"{owner_id} 生成笔记", tree_slot=0,
                is_default=True, owner_id=owner_id,
            )
            db.add(book)
            db.commit()
            asset = Asset(
                id=new_id(), source_type="user_upload", media_type="document",
                mime_type="application/pdf", extension=".pdf", original_name="a.pdf",
                storage_key=f"originals/{new_id()}.pdf", byte_size=10, sha256=new_id(),
                state="ready", created_at=now,
            )
            db.add(asset)
            db.commit()
            db.add(NotebookAsset(
                notebook_id=book.id, asset_id=asset.id, role="source_material",
                is_owner=True, created_at=now,
            ))
            db.commit()
            return book.id, asset.id

    a_notebook, a_asset = seed("gen-asset-a")
    _, b_asset = seed("gen-asset-b")
    owner = _headers("gen-asset-a")

    hostile = client.post(
        f"/api/v1/notebooks/{a_notebook}/generation-jobs",
        json={"asset_ids": [b_asset]},
        headers=owner,
    )
    assert hostile.status_code == 404, hostile.text

    own = client.post(
        f"/api/v1/notebooks/{a_notebook}/generation-jobs",
        json={"asset_ids": [a_asset]},
        headers=owner,
    )
    assert own.status_code != 404, own.text


def test_configured_gateway_requires_identity_even_with_flag_disabled(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("NOTEBOOK_REQUIRE_IDENTITY", raising=False)
    monkeypatch.setenv("GATEWAY_INTERNAL_SECRET", SECRET)
    client = TestClient(app)
    a = _seed("kg-legacy")
    assert client.get(f"/api/v1/courses/{a['course_id']}/knowledge-graph").status_code == 401
    assert client.get(f"/api/v1/notebooks/{a['notebook_id']}/generation-jobs").status_code == 401
