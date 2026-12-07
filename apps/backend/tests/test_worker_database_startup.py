"""Worker startup must use the migration policy for its configured database."""

from __future__ import annotations

from app.core.config import settings
from app.workers import runner


def test_worker_startup_always_checks_postgresql_migration_head(monkeypatch) -> None:
    calls: list[str] = []
    monkeypatch.setattr(
        runner, "check_postgresql_database", lambda: calls.append("check-postgres")
    )

    runner.prepare_worker_database()

    assert calls == ["check-postgres"]


def test_worker_startup_only_checks_postgresql_revision(monkeypatch) -> None:
    calls: list[str] = []
    monkeypatch.setattr(
        runner, "check_postgresql_database", lambda: calls.append("check-postgres")
    )

    runner.prepare_worker_database()

    assert calls == ["check-postgres"]
