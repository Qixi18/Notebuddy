"""Worker startup must use the migration policy for its configured database."""

from __future__ import annotations

from app.core.config import settings
from app.workers import runner


def test_worker_startup_uses_sqlite_migration_for_local_database(monkeypatch) -> None:
    calls: list[str] = []
    monkeypatch.setattr(type(settings), "is_sqlite", property(lambda _self: True))
    monkeypatch.setattr(runner, "migrate_database", lambda: calls.append("migrate"))
    monkeypatch.setattr(
        runner, "check_postgresql_database", lambda: calls.append("check-postgres")
    )

    runner.prepare_worker_database()

    assert calls == ["migrate"]


def test_worker_startup_only_checks_postgresql_revision(monkeypatch) -> None:
    calls: list[str] = []
    monkeypatch.setattr(type(settings), "is_sqlite", property(lambda _self: False))
    monkeypatch.setattr(runner, "migrate_database", lambda: calls.append("migrate"))
    monkeypatch.setattr(
        runner, "check_postgresql_database", lambda: calls.append("check-postgres")
    )

    runner.prepare_worker_database()

    assert calls == ["check-postgres"]
