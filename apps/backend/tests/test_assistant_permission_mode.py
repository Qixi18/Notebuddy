"""ask/write 会话权限模式：工具授权与会话切换契约（ADR-0026）。

工具集断言为纯逻辑，不需要数据库；会话与越权用例需要 conftest 的隔离测试库。
"""

from __future__ import annotations

from app.ai.agent_tools import build_tool_specs, resolve_editable_notebook
from app.db.models import Course, Notebook


def _names(specs):
    return {spec["function"]["name"] for spec in specs}


def test_ask_mode_never_exposes_edit_tool():
    for scope in ("notebook", "note", "course", "global"):
        specs = build_tool_specs(scope=scope, editable_notebook=True, allow_web=False, write_mode=False)
        assert "propose_notebook_edits" not in _names(specs), scope


def test_write_mode_exposes_edit_tool_in_all_scopes():
    for scope in ("notebook", "note", "course", "global"):
        specs = build_tool_specs(scope=scope, editable_notebook=False, allow_web=False, write_mode=True)
        assert "propose_notebook_edits" in _names(specs), scope


def test_notebook_scope_write_mode_keeps_other_tools_locked():
    specs = build_tool_specs(scope="notebook", editable_notebook=False, allow_web=True, allow_quiz=True, write_mode=True)
    assert _names(specs) == {"read_notebook", "propose_notebook_edits"}


def test_legacy_editable_notebook_flag_still_works():
    specs = build_tool_specs(scope="global", editable_notebook=True, allow_web=False)
    assert "propose_notebook_edits" in _names(specs)


class _SessionStub:
    def __init__(self, books):
        self._books = books

    def get(self, _model, key):
        return self._books.get(key)


def _book(book_id, course_id, owner_id):
    return Notebook(
        id=book_id, course_id=course_id, owner_id=owner_id,
        document_json={}, title=book_id,
    )


class _CourseStub:
    def __init__(self, owner_id):
        self.owner_id = owner_id


def test_resolver_notebook_scope_only_locked():
    book = _book("b1", "c1", "u1")
    db = _SessionStub({"b1": book})
    found, _ = resolve_editable_notebook(
        db, scope="notebook", course_id="c1", locked_notebook_id="b1",
        requested_notebook_id="b1", owner_id="u1",
    )
    assert found is book
    found, err = resolve_editable_notebook(
        db, scope="notebook", course_id="c1", locked_notebook_id="b1",
        requested_notebook_id="other", owner_id="u1",
    )
    assert found is None and err


def test_resolver_course_scope_rejects_other_course():
    book = _book("b1", "c1", "u1")
    db = _SessionStub({"b1": book})
    found, err = resolve_editable_notebook(
        db, scope="course", course_id="c2", locked_notebook_id=None,
        requested_notebook_id="b1", owner_id="u1",
    )
    assert found is None and err


def test_resolver_rejects_foreign_owner(monkeypatch):
    book = _book("b1", "c1", "other")
    db = _SessionStub({"b1": book})
    monkeypatch.setattr("app.core.ownership.notebook_owner_id", lambda _db, _book: "other")
    found, err = resolve_editable_notebook(
        db, scope="global", course_id="c1", locked_notebook_id=None,
        requested_notebook_id="b1", owner_id="me",
    )
    assert found is None and err
