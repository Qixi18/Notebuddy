from __future__ import annotations

import json
import subprocess
import zipfile
from datetime import date
from uuid import uuid4

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.api.v1 import backup as backup_api
from app.api.v1 import config as config_api
from app.core.identity import LOCAL_PRINCIPAL_ID, Principal
from app.db.account_models import AccountDeletion
from app.db.database import Base, SessionLocal, get_db
from app.db.identity_models import UserDailyUsage, UserPrincipal, UserSystemPolicy
from app.db.migrate import migrate_database
from app.db.models import BackupRecord, Course, Material, ProcessingStep
from app.db.postgres_tools import _utility
from app.main import app
from app.services.backup import create_backup_archive, preview_backup, restore_backup_to_empty
from app.services.principal_registry import ensure_principal
from app.services.restore import stage_backup


def test_backup_routes_reject_authenticated_user_principal(monkeypatch):
    monkeypatch.setattr(
        backup_api,
        "current_principal",
        lambda: Principal(id="user-1", kind="user"),
    )

    with pytest.raises(HTTPException) as error:
        backup_api._require_local_operator()

    assert error.value.status_code == 403


@pytest.mark.parametrize(
    ("endpoint", "args"),
    [
        (config_api.check_config_provider, ("deepseek", None)),
        (config_api.test_api_connectivity, (None, None)),
        (config_api.test_vision_image_capability, (None, None)),
    ],
)
def test_provider_diagnostics_reject_authenticated_user_principal(monkeypatch, endpoint, args):
    monkeypatch.setattr(
        config_api,
        "current_principal",
        lambda: Principal(id="user-1", kind="user"),
    )

    with pytest.raises(HTTPException) as error:
        endpoint(*args)

    assert error.value.status_code == 403


def test_persistent_conversation_feedback_and_proposal(tmp_path, monkeypatch):
    engine = create_engine(f"sqlite:///{(tmp_path / 'phase34.sqlite3').as_posix()}")
    Base.metadata.create_all(engine)
    factory = sessionmaker(bind=engine, expire_on_commit=False)

    def override_db():
        with factory() as db:
            yield db

    app.dependency_overrides[get_db] = override_db
    try:
        with factory() as db:
            ensure_principal(db, principal_id=LOCAL_PRINCIPAL_ID, kind="user")
        client = TestClient(app)
        created = client.post("/api/v1/courses", json={"name": "阶段三四测试"})
        assert created.status_code == 201, created.text
        course = created.json()
        created = client.post(
            f"/api/v1/courses/{course['id']}/conversations", json={"title": "连续追问"}
        )
        assert created.status_code == 201, created.text
        conversation = created.json()
        answer = client.post(
            f"/api/v1/conversations/{conversation['id']}/messages",
            json={"question": "课程里现在有什么内容？", "allow_web": False, "idempotency_key": "q-1"},
        )
        assert answer.status_code == 201, answer.text
        assert answer.json()["status"] == "completed"
        repeated = client.post(
            f"/api/v1/conversations/{conversation['id']}/messages",
            json={"question": "课程里现在有什么内容？", "allow_web": False, "idempotency_key": "q-1"},
        )
        assert repeated.status_code == 201
        assert repeated.json()["id"] == answer.json()["id"]
        feedback = client.post(
            f"/api/v1/courses/{course['id']}/feedback",
            json={"target_type": "assistant_message", "target_id": answer.json()["id"], "category": "helpful"},
        )
        assert feedback.status_code == 201
        term = client.post(
            f"/api/v1/courses/{course['id']}/terms/explain",
            json={"term": "dependency injection", "discipline": "软件工程"},
        )
        assert term.status_code == 200
        assert term.json()["uncertain"] is True
        with monkeypatch.context() as operator:
            operator.setattr(backup_api, "current_principal", lambda: None)
            restore_without_confirmation = client.post(
                "/api/v1/backups/restore", files={"file": ("notebook.zip", b"not a backup")}
            )
            assert restore_without_confirmation.status_code == 400
        assert client.post(
            f"/api/v1/courses/{course['id']}/feedback",
            json={"target_type": "assistant_message", "target_id": answer.json()["id"], "category": "helpful"},
        ).json()["id"] == feedback.json()["id"]
        with factory() as db:
            from app.knowledge.proposals import create_knowledge_proposal

            proposal = create_knowledge_proposal(
                db, course_id=course["id"], material_id=None, candidate_name="待确认概念",
                candidate_summary="需要人工确认的摘要", kind="deepen", confidence=0.65,
                rationale="名称相似但不能自动合并",
            )
            duplicate = create_knowledge_proposal(
                db, course_id=course["id"], material_id=None, candidate_name="待确认概念",
                candidate_summary="重复请求", kind="deepen", confidence=0.65,
                rationale="应复用同一个待确认提案",
            )
            db.commit()
            proposal_id = proposal.id
            assert duplicate.id == proposal_id
        reviewed = client.post(
            f"/api/v1/knowledge-proposals/{proposal_id}/review",
            json={"decision": "reject", "note": "测试拒绝"},
        )
        assert reviewed.status_code == 200
        assert reviewed.json()["status"] == "rejected"
    finally:
        app.dependency_overrides.clear()
        engine.dispose()


def _backup_fixture(tmp_path, course_names):
    migrate_database()
    data_dir = tmp_path / "data"
    originals = data_dir / "originals"
    originals.mkdir(parents=True)
    owner_ids = [f"backup-owner-{uuid4().hex}" for _ in course_names]
    courses = []
    with SessionLocal() as db:
        db.add_all([UserPrincipal(id=owner_id) for owner_id in owner_ids])
        db.flush()
        for index, name in enumerate(course_names):
            stored_name = f"lesson-{index}.pptx"
            payload = f"synthetic lesson {index}".encode()
            (originals / stored_name).write_bytes(payload)
            course = Course(name=name, owner_id=owner_ids[index])
            db.add(course)
            db.flush()
            courses.append((course.id, stored_name, payload))
            db.add(Material(
                course_id=course.id, lecture_title="第一讲", original_filename=stored_name,
                stored_filename=stored_name,
                media_type="application/vnd.openxmlformats-officedocument.presentationml.presentation",
                size_bytes=len(payload), status="completed", page_count=1,
            ))
        db.commit()
    return data_dir, courses, owner_ids


def _cleanup_backup_fixture(courses, owner_ids):
    course_ids = [item[0] for item in courses]
    with SessionLocal() as db:
        db.query(Material).filter(Material.course_id.in_(course_ids)).delete(synchronize_session=False)
        db.query(Course).filter(Course.id.in_(course_ids)).delete(synchronize_session=False)
        db.query(UserPrincipal).filter(UserPrincipal.id.in_(owner_ids)).delete(synchronize_session=False)
        db.commit()


def test_backup_package_round_trip(tmp_path):
    data_dir, courses, owner_ids = _backup_fixture(tmp_path, ["PG 备份测试"])
    _course_id, stored_name, payload = courses[0]
    archive = tmp_path / "lesson.notebuddy.zip"
    try:
        manifest = create_backup_archive(data_dir, archive)
        assert manifest["format"] == 3
        preview = preview_backup(archive, current_database=__import__("app.core.config", fromlist=["settings"]).settings.database_url)
        assert preview["valid"] is True
        (data_dir / "originals" / stored_name).write_bytes(b"changed local file")
        conflict_preview = preview_backup(archive, current_files_dir=data_dir / "originals")
        assert any("同名但内容不同" in item for item in conflict_preview["conflicts"])
        restored = tmp_path / "restored"
        restore_backup_to_empty(archive, restored)
        assert (restored / "database.dump").is_file()
        assert (restored / "originals" / stored_name).read_bytes() == payload
    finally:
        _cleanup_backup_fixture(courses, owner_ids)


def test_course_backup_contains_only_requested_course(tmp_path, course_backup_admin):
    data_dir, courses, owner_ids = _backup_fixture(
        tmp_path, ["requested course", "foreign owner course", "same owner other course"],
    )
    first_id, first_file, first_payload = courses[0]
    second_id, second_file, _ = courses[1]
    third_id, third_file, _ = courses[2]
    archive = tmp_path / "course-one.notebuddy.zip"
    backup_id, step_id, deletion_id = (str(uuid4()) for _ in range(3))
    usage_day = date(2000, 1, 1)
    old_quota = None
    try:
        with SessionLocal.begin() as db:
            db.get(Course, third_id).owner_id = owner_ids[0]
            policy = db.get(UserSystemPolicy, 1)
            old_quota = policy.registered_daily_ai_calls
            policy.registered_daily_ai_calls = 918273645
            db.add_all([
                BackupRecord(id=backup_id, action="export", course_id=first_id),
                ProcessingStep(id=step_id, scope=first_id, stage="test", step_key="test", fingerprint="test", result_json="{}"),
                AccountDeletion(id=deletion_id, principal_id=owner_ids[0], principal_version=1),
                UserDailyUsage(principal_id=owner_ids[0], usage_day=usage_day, ai_calls=845723619),
            ])

        manifest = create_backup_archive(data_dir, archive, course_id=first_id)
        assert manifest["course_count"] == 1
        assert manifest["material_count"] == 1
        assert manifest["original_refs"] == [first_file]
        restored = tmp_path / "course-one-restored"
        restore_backup_to_empty(archive, restored)
        dump = restored / "database.dump"
        assert dump.is_file()
        assert (restored / "originals" / first_file).read_bytes() == first_payload
        assert not (restored / "originals" / second_file).exists()
        assert not (restored / "originals" / third_file).exists()
        dump_sql = subprocess.run(
            [_utility("pg_restore"), "--data-only", "--file=-", str(dump)],
            check=True, capture_output=True, text=True, encoding="utf-8",
        ).stdout
        assert first_id in dump_sql
        for excluded in (
            second_id, third_id, owner_ids[1], owner_ids[2], backup_id, step_id, deletion_id,
            "918273645", "845723619",
        ):
            assert excluded not in dump_sql
    finally:
        with SessionLocal.begin() as db:
            if old_quota is not None:
                db.get(UserSystemPolicy, 1).registered_daily_ai_calls = old_quota
            for model, key in (
                (BackupRecord, backup_id), (ProcessingStep, step_id), (AccountDeletion, deletion_id),
                (UserDailyUsage, (owner_ids[0], usage_day)),
            ):
                row = db.get(model, key)
                if row is not None:
                    db.delete(row)
        _cleanup_backup_fixture(courses, owner_ids)


def test_backup_restore_stages_dump_without_touching_live_database(tmp_path):
    data_dir, courses, owner_ids = _backup_fixture(tmp_path, ["PG stage test"])
    package = tmp_path / "replace.notebuddy.zip"
    try:
        create_backup_archive(data_dir, package)
        restored = tmp_path / "staged"
        result = stage_backup(package, restored)
        assert result["valid"] is True
        assert (restored / "database.dump").is_file()
        assert (data_dir / "originals" / courses[0][1]).is_file()
    finally:
        _cleanup_backup_fixture(courses, owner_ids)


def test_backup_preview_detects_missing_original_and_unsafe_member(tmp_path):
    data_dir, courses, owner_ids = _backup_fixture(tmp_path, ["PG damaged package test"])
    valid_archive = tmp_path / "valid.zip"
    create_backup_archive(data_dir, valid_archive)
    missing_archive = tmp_path / "missing.zip"
    with zipfile.ZipFile(valid_archive) as source, zipfile.ZipFile(missing_archive, "w") as target:
        for info in source.infolist():
            if info.filename != f"originals/{courses[0][1]}":
                target.writestr(info, source.read(info.filename))
    preview = preview_backup(missing_archive)
    assert preview["valid"] is False
    assert f"missing package file: {courses[0][1]}" in preview["errors"]

    unsafe_archive = tmp_path / "unsafe.zip"
    with zipfile.ZipFile(unsafe_archive, "w") as archive:
        archive.writestr("manifest.json", json.dumps({"format": 3, "originals": [], "assets": []}))
        archive.writestr("../escape.txt", b"unsafe")
    try:
        preview_backup(unsafe_archive)
    except ValueError as exc:
        assert "unsafe archive path" in str(exc)
    else:
        raise AssertionError("unsafe archive member was accepted")
    _cleanup_backup_fixture(courses, owner_ids)
