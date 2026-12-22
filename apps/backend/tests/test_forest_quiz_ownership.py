"""森林与 Quiz 的归属校验（ADR-0021）。

- Quiz / ReviewArtifact 按课程归属；
- 森林课程视图、关系建议按课程归属；关系按两端 Notebook；
- 全局森林视图与培养方案导入无法归属 → 多用户模式下 403。
"""

from __future__ import annotations

import json
import time
from datetime import UTC, datetime

import pytest
from fastapi.testclient import TestClient

from app.core.identity import Principal, sign_principal
from app.db.database import SessionLocal
from app.db.forest_models import CurriculumImport, ForestJob
from app.db.migrate import migrate_database
from app.db.model_utils import new_id
from app.db.models import (
    Course,
    Notebook,
    NotebookCourse,
    Quiz,
    QuizItem,
    ReviewArtifact,
)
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
        db.flush()
        db.add(NotebookCourse(notebook_id=book.id, course_id=course.id, tree_slot=0, is_default=True))
        db.commit()
        quiz = Quiz(id=new_id(), course_id=course.id, title="自测卷", status="active")
        db.add(quiz)
        db.commit()
        item = QuizItem(
            id=new_id(), quiz_id=quiz.id, seq=1, item_type="choice", stem="题干",
            options_json=json.dumps(["A", "B"]), answer="A", explanation="", created_at=now,
        )
        db.add(item)
        db.commit()
        artifact = ReviewArtifact(
            id=new_id(), course_id=course.id, kind="review_outline", title="复习提纲",
            payload_json="{}", created_at=now,
        )
        db.add(artifact)
        db.commit()
        course_job = ForestJob(id=new_id(), owner_id=owner_id, principal_version=1,
                               kind="notebook_relations", course_id=course.id)
        orphan_job = ForestJob(id=new_id(), owner_id=owner_id, principal_version=1,
                               kind="curriculum_import", course_id=None)
        imported = CurriculumImport(id=new_id(), owner_id=owner_id, principal_version=1,
                                    status="pending")
        db.add_all([course_job, orphan_job, imported])
        db.commit()
        return {
            "course_id": course.id,
            "notebook_id": book.id,
            "quiz_id": quiz.id,
            "item_id": item.id,
            "artifact_id": artifact.id,
            "course_job_id": course_job.id,
            "orphan_job_id": orphan_job.id,
            "import_id": imported.id,
        }


def test_cross_principal_quiz_endpoints_return_404(client: TestClient) -> None:
    _seed("quiz-a")
    b = _seed("quiz-b")
    hostile = _headers("quiz-a")

    assert client.get(f"/api/v1/courses/{b['course_id']}/quizzes", headers=hostile).status_code == 404
    assert client.get(f"/api/v1/courses/{b['course_id']}/quiz-mistakes", headers=hostile).status_code == 404
    assert client.get(f"/api/v1/courses/{b['course_id']}/review-artifacts", headers=hostile).status_code == 404
    assert client.get(f"/api/v1/quizzes/{b['quiz_id']}", headers=hostile).status_code == 404
    assert client.post(
        f"/api/v1/quizzes/{b['quiz_id']}/attempts",
        json={"answers": [{"item_id": b["item_id"], "answer": "A"}]},
        headers=hostile,
    ).status_code == 404
    assert client.patch(
        f"/api/v1/quiz-items/{b['item_id']}/flags", json={"favorite": True}, headers=hostile
    ).status_code == 404
    assert client.patch(
        f"/api/v1/review-artifacts/{b['artifact_id']}", json={"favorite": True}, headers=hostile
    ).status_code == 404


def test_owner_quiz_endpoints_work(client: TestClient) -> None:
    a = _seed("quiz-owner")
    owner = _headers("quiz-owner")
    assert client.get(f"/api/v1/courses/{a['course_id']}/quizzes", headers=owner).status_code == 200
    assert client.get(f"/api/v1/quizzes/{a['quiz_id']}", headers=owner).status_code == 200
    assert client.patch(
        f"/api/v1/quiz-items/{a['item_id']}/flags", json={"favorite": True}, headers=owner
    ).status_code == 200


def test_global_forest_views_are_scoped_to_current_principal(client: TestClient) -> None:
    owner_data = _seed("forest-a")
    _seed("forest-b")
    owner = _headers("forest-a")
    forest = client.get("/api/v1/forest", headers=owner)
    assert forest.status_code == 200, forest.text
    assert {row["course_id"] for row in forest.json()["courses"]} == {owner_data["course_id"]}
    search = client.get("/api/v1/forest/search?q=forest-a", headers=owner)
    assert search.status_code == 200, search.text
    assert search.json()
    assert all(row["title"].startswith("forest-a") for row in search.json())
    assert client.get("/api/v1/forest/relations", headers=owner).status_code == 200


def test_curriculum_imports_are_scoped_in_multiuser(client: TestClient) -> None:
    imported = _seed("import-a")
    _seed("import-b")
    owner = _headers("import-a")
    listing = client.get("/api/v1/forest/curriculum-imports", headers=owner)
    assert listing.status_code == 200, listing.text
    assert [row["id"] for row in listing.json()] == [imported["import_id"]]
    foreign_id = _seed("import-c")["import_id"]
    assert client.get(f"/api/v1/forest/curriculum-imports/{foreign_id}", headers=owner).status_code == 404
    assert client.post(
        f"/api/v1/forest/curriculum-imports/{foreign_id}/confirm",
        json={"rows": [{"key": "row-1", "name": "Synthetic course",
                        "source_label": "fixture", "source_excerpt": "fixture"}]}, headers=owner,
    ).status_code == 404


def test_cross_principal_forest_course_and_jobs(client: TestClient) -> None:
    _seed("forest-course-a")
    b = _seed("forest-course-b")
    hostile = _headers("forest-course-a")

    assert client.get(
        f"/api/v1/forest/courses/{b['course_id']}/tree", headers=hostile
    ).status_code == 404
    assert client.get(
        f"/api/v1/forest/courses/{b['course_id']}/latest-job", headers=hostile
    ).status_code == 404
    assert client.get(
        f"/api/v1/forest/jobs/{b['course_job_id']}", headers=hostile
    ).status_code == 404
    # An unbound job has its own principal and hides foreign IDs.
    assert client.get(
        f"/api/v1/forest/jobs/{b['orphan_job_id']}", headers=hostile
    ).status_code == 404


def test_relation_endpoints_require_both_notebooks(client: TestClient) -> None:
    a = _seed("rel-a")
    b = _seed("rel-b")
    owner = _headers("rel-a")

    response = client.post(
        "/api/v1/forest/relations",
        json={
            "source_notebook_id": a["notebook_id"],
            "target_notebook_id": b["notebook_id"],
            "relation_type": "related",
            "reason": "test",
        },
        headers=owner,
    )
    assert response.status_code == 404, response.text


def test_configured_gateway_requires_identity_even_with_flag_disabled(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("NOTEBOOK_REQUIRE_IDENTITY", raising=False)
    monkeypatch.setenv("GATEWAY_INTERNAL_SECRET", SECRET)
    client = TestClient(app)
    a = _seed("quiz-legacy")
    assert client.get(f"/api/v1/courses/{a['course_id']}/quizzes").status_code == 401
    assert client.get("/api/v1/forest/curriculum-imports").status_code == 401
