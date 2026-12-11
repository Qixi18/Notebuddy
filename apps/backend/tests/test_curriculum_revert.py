"""Undo is tested only against synthetic in-memory courses."""
from __future__ import annotations

import json

import pytest

from app.db.models import Course, ForestCourseProfile
from app.forest import curriculum_revert
from app.forest.curriculum import confirm_import
from app.forest.errors import CurriculumOperationError
from tests.notebook_fixtures import make_course, make_notebook
from tests.test_curriculum_import import preview

pytest_plugins = ['tests.notebook_fixtures']


def test_revert_restores_existing_profile_and_recycles_only_empty_new_course(session, monkeypatch):
    monkeypatch.setattr(
        'app.db.checkpoint.pg_dump_custom', lambda *_a, **_kw: pytest.fail('Tenant undo called pg_dump'),
    )
    course = make_course(session, '高等数学')
    profile = ForestCourseProfile(course_id=course.id, semester=8, level='application', revision=2,
                                  prerequisites_json='["原有先修"]')
    session.add(profile)
    session.commit()
    record, rows = preview(session, '课程名称 | 学期\n高等数学 | 1\n英语 | 2')
    confirm_import(session, record, rows, owner_id=record.owner_id)
    new_id = json.loads(record.rows_json)[1]['existing_course_id']
    impact = curriculum_revert.revert_preview(session, record)
    assert [item['name'] for item in impact['recycle_courses']] == ['英语']
    assert [item['name'] for item in impact['restore_courses']] == ['高等数学']
    curriculum_revert.revert_import(session, record)
    session.refresh(profile)
    assert (profile.semester, profile.level, profile.revision) == (8, 'application', 4)
    assert profile.prerequisites_json == '["原有先修"]'
    assert session.get(Course, new_id).deleted_at is not None
    assert course.deleted_at is None
    assert record.status == 'reverted'
    with pytest.raises(CurriculumOperationError):
        curriculum_revert.revert_import(session, record)


@pytest.mark.parametrize('change', ['profile', 'rename', 'description', 'notebook'])
def test_revert_refuses_any_later_use_without_partial_changes(session, change):
    record, rows = preview(session, '课程名称 | 学期\n数学 | 1\n英语 | 2')
    confirm_import(session, record, rows, owner_id=record.owner_id)
    ids = [row['existing_course_id'] for row in json.loads(record.rows_json)]
    course = session.get(Course, ids[1])
    if change == 'profile':
        session.get(ForestCourseProfile, course.id).revision += 1
    elif change == 'rename':
        course.name = '用户改名'
    elif change == 'description':
        course.description = '用户内容'
    else:
        make_notebook(session, course)
    session.commit()
    with pytest.raises(CurriculumOperationError) as caught:
        curriculum_revert.revert_import(session, record)
    assert caught.value.status_code == 409
    assert all(session.get(Course, course_id).deleted_at is None for course_id in ids)
    assert record.status == 'confirmed'


def test_legacy_confirmed_import_has_no_fabricated_undo_receipt(session):
    from app.core.identity import LOCAL_PRINCIPAL_ID
    from app.db.models import CurriculumImport

    record = CurriculumImport(status='confirmed', owner_id=LOCAL_PRINCIPAL_ID, principal_version=1)
    session.add(record)
    session.commit()
    with pytest.raises(CurriculumOperationError) as caught:
        curriculum_revert.revert_import(session, record)
    assert caught.value.status_code == 409
