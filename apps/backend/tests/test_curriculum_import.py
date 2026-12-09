"""Curriculum jobs and previews use isolated synthetic data only."""
from __future__ import annotations

import json

import pytest
from sqlalchemy import select

from app.core.identity import LOCAL_PRINCIPAL_ID
from app.db.identity_models import UserPrincipal
from app.db.models import Course, CurriculumImport, ForestCourseProfile, ForestJob, utc_now
from app.forest.curriculum import confirm_import, create_import, extract_curriculum
from app.forest.errors import CurriculumOperationError
from app.schemas.forest_imports import CurriculumRow
from app.services.errors import ApplicationError
from app.services.forest_imports import get_curriculum_import, retry_curriculum_import
from app.services.principal_registry import principal_execution_snapshot

pytest_plugins = ["tests.notebook_fixtures"]


def failed_import(session):
    owner_id, principal_version = principal_execution_snapshot(session)
    record = CurriculumImport(owner_id=owner_id, principal_version=principal_version,
                              status="failed", input_text="Synthetic course table",
                              error_message="Synthetic failure")
    session.add(record)
    session.flush()
    job = ForestJob(kind="curriculum_import", curriculum_import_id=record.id,
                    owner_id=owner_id, principal_version=principal_version,
                    status="failed", progress=45, error_message="Synthetic failure")
    session.add(job)
    session.commit()
    return record, job


def test_retry_returns_pending_and_preserves_completed_progress(session):
    record, job = failed_import(session)
    response = retry_curriculum_import(session, record.id)
    assert response["status"] == "pending"
    assert response["error_message"] is None
    assert response["progress"] == 45
    assert job.status == "pending"
    assert job.error_message is None


def test_repeated_retry_is_rejected_without_restarting_the_queued_job(session):
    record, job = failed_import(session)
    retry_curriculum_import(session, record.id)
    with pytest.raises(ApplicationError) as caught:
        retry_curriculum_import(session, record.id)
    assert caught.value.status_code == 409
    assert job.status == "pending"


def test_confirmed_record_cannot_be_requeued_by_a_stale_failed_job(session):
    record, job = failed_import(session)
    record.status = "confirmed"
    session.commit()
    with pytest.raises(ApplicationError) as caught:
        retry_curriculum_import(session, record.id)
    assert caught.value.status_code == 409
    assert get_curriculum_import(session, record.id)["status"] == "confirmed"
    assert job.status == "failed"


def preview(session, text="课程名称 | 学期\n高等数学 | 1"):
    record = create_import(session, text=text, processing_route="standard")
    extract_curriculum(session, record)
    session.commit()
    return record, [CurriculumRow.model_validate(row) for row in json.loads(record.rows_json)]


def test_local_metadata_is_extracted_and_confirmed_mapping_is_retained(session):
    record, rows = preview(session, "课程代码 | 课程名称 | 学分 | 学时 | 性质 | 学期\nM101 | 高等数学 | 4.5 | 72 | 必修 | 1")
    row = rows[0]
    assert (row.course_code, row.credits, row.hours, row.requirement) == ("M101", 4.5, 72, "required")
    confirm_import(session, record, rows, owner_id=LOCAL_PRINCIPAL_ID)
    saved = json.loads(record.rows_json)[0]
    assert saved["existing_course_id"] is not None
    assert saved["credits"] == 4.5
    assert session.get(Course, saved["existing_course_id"]).name == "高等数学"
    snapshot = json.loads(session.get(
        ForestJob, get_curriculum_import(session, record.id)["job_id"],
    ).source_snapshot_json)
    assert snapshot["confirmation"]["courses"][0]["created"] is True


def test_confirmation_refuses_stale_profile_and_writes_nothing(session):
    course = Course(name="高等数学", owner_id=LOCAL_PRINCIPAL_ID)
    session.add(course)
    session.flush()
    profile = ForestCourseProfile(course_id=course.id, revision=3, semester=2)
    session.add(profile)
    session.commit()
    record, rows = preview(session)
    assert rows[0].expected_profile_revision == 3
    profile.revision = 4
    profile.semester = 5
    session.commit()
    with pytest.raises(CurriculumOperationError) as caught:
        confirm_import(session, record, rows, owner_id=LOCAL_PRINCIPAL_ID)
    assert caught.value.status_code == 409
    assert profile.semester == 5
    assert record.status == "preview"


@pytest.mark.parametrize("change", ["delete", "owner"])
def test_confirmation_refuses_course_deleted_or_reassigned_after_preview(session, change):
    course = Course(name="高等数学", owner_id=LOCAL_PRINCIPAL_ID)
    session.add(course)
    session.flush()
    session.add(ForestCourseProfile(course_id=course.id, revision=1))
    if change == "owner":
        session.add(UserPrincipal(
            id="curriculum-reassigned-owner", kind="user", status="active", status_version=1,
        ))
    session.commit()
    record, rows = preview(session)
    assert rows[0].existing_course_id == course.id

    if change == "delete":
        course.deleted_at = utc_now()
    else:
        course.owner_id = "curriculum-reassigned-owner"
    session.commit()

    with pytest.raises(CurriculumOperationError) as caught:
        confirm_import(session, record, rows, owner_id=LOCAL_PRINCIPAL_ID)
    assert caught.value.status_code == 409
    assert record.status == "preview"


def test_missing_course_profile_uses_default_revision_during_preview(session):
    course = Course(name="高等数学", owner_id=LOCAL_PRINCIPAL_ID)
    session.add(course)
    session.commit()
    record, rows = preview(session)

    assert rows[0].existing_course_id == course.id
    assert rows[0].expected_profile_revision == 0
    confirm_import(session, record, rows, owner_id=LOCAL_PRINCIPAL_ID)
    assert record.status == "confirmed"


def test_confirmation_rejects_duplicate_course_codes(session):
    record, rows = preview(session, "课程名称 | 学期\n数学 | 1\n英语 | 1")
    rows = [row.model_copy(update={"course_code": "A01"}) for row in rows]
    with pytest.raises(CurriculumOperationError) as caught:
        confirm_import(session, record, rows, owner_id=LOCAL_PRINCIPAL_ID)
    assert caught.value.status_code == 422


def test_late_confirmation_conflict_rolls_back_earlier_new_course(session):
    course = Course(name='已有课程', owner_id=LOCAL_PRINCIPAL_ID)
    session.add(course)
    session.flush()
    session.add(ForestCourseProfile(course_id=course.id, revision=1))
    session.commit()
    record, rows = preview(session, '课程名称 | 学期\n新课程 | 1\n已有课程 | 2')
    session.get(ForestCourseProfile, course.id).revision += 1
    session.commit()
    with pytest.raises(CurriculumOperationError):
        confirm_import(session, record, rows, owner_id=LOCAL_PRINCIPAL_ID)
    assert session.scalar(select(Course).where(Course.name == '新课程')) is None
    assert record.status == 'preview'


def test_curriculum_preview_matches_same_name_course_only_for_import_owner(session):
    session.add_all([
        UserPrincipal(id="curriculum-owner-a", kind="user", status="active", status_version=1),
        UserPrincipal(id="curriculum-owner-b", kind="user", status="active", status_version=1),
    ])
    course_a = Course(name="线性代数", owner_id="curriculum-owner-a")
    course_b = Course(name="线性代数", owner_id="curriculum-owner-b")
    session.add_all([course_a, course_b])
    session.flush()
    session.add_all([
        ForestCourseProfile(course_id=course_a.id, revision=9),
        ForestCourseProfile(course_id=course_b.id, revision=2),
    ])
    record = CurriculumImport(owner_id="curriculum-owner-b", principal_version=1,
                              input_text="课程名称 | 学期\n线性代数 | 1")
    session.add(record)
    session.flush()

    extract_curriculum(session, record)
    row = json.loads(record.rows_json)[0]

    assert row["existing_course_id"] == course_b.id
    assert row["expected_profile_revision"] == 2


def test_curriculum_preview_does_not_match_foreign_or_ambiguous_courses(session):
    session.add_all([
        UserPrincipal(id="curriculum-foreign-a", kind="user", status="active", status_version=1),
        UserPrincipal(id="curriculum-owner-b", kind="user", status="active", status_version=1),
    ])
    session.add(Course(name="线性代数", owner_id="curriculum-foreign-a"))
    session.flush()
    record = CurriculumImport(owner_id="curriculum-owner-b", principal_version=1,
                              input_text="课程名称 | 学期\n线性代数 | 1")
    session.add(record)
    session.flush()
    extract_curriculum(session, record)
    row = json.loads(record.rows_json)[0]
    assert row["existing_course_id"] is None

    own_courses = [
        Course(name="线性代数", owner_id="curriculum-owner-b"),
        Course(name="线性代数", owner_id="curriculum-owner-b"),
    ]
    session.add_all(own_courses)
    session.flush()
    duplicate_record = CurriculumImport(
        owner_id="curriculum-owner-b", principal_version=1,
        input_text="课程名称 | 学期\n线性代数 | 1",
    )
    session.add(duplicate_record)
    session.flush()
    extract_curriculum(session, duplicate_record)
    assert json.loads(duplicate_record.rows_json)[0]["existing_course_id"] is None
    assert "多个同名课程" in duplicate_record.warnings_json


def test_confirmation_rejects_import_owned_by_another_principal(session):
    record = CurriculumImport(owner_id="curriculum-owner-a", principal_version=1,
                              input_text="课程名称 | 学期", rows_json="[]", status="preview")
    session.add(UserPrincipal(id="curriculum-owner-a", kind="user", status="active", status_version=1))
    session.flush()
    session.add(record)
    session.flush()
    with pytest.raises(CurriculumOperationError) as caught:
        from app.forest.curriculum_confirmation import confirm_import as confirm_owned_import
        confirm_owned_import(session, record, [], owner_id="curriculum-owner-b")
    assert caught.value.status_code == 404
