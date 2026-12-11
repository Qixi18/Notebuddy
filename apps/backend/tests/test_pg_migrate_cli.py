"""PostgreSQL migration CLI validates and normalizes its DSN safely."""

from __future__ import annotations

import pytest

from app.db import pg_migrate


@pytest.mark.parametrize("arguments", [[], ["head"], ["upgrade", "head"]])
def test_pg_migrate_accepts_postgres_alias_and_normalizes_driver(monkeypatch, arguments) -> None:
    calls: dict[str, object] = {}

    class FakeConfig:
        def __init__(self, path: str) -> None:
            calls["config_path"] = path

        def set_main_option(self, key: str, value: str) -> None:
            calls[key] = value

    monkeypatch.setenv("DATABASE_URL", "postgres://note:secret@localhost/note_test")
    monkeypatch.setattr(pg_migrate.sys, "argv", ["pg_migrate", *arguments])
    monkeypatch.setattr(pg_migrate, "Config", FakeConfig)
    monkeypatch.setattr(
        pg_migrate.command, "upgrade", lambda config, revision: calls.update(
            config=config, revision=revision,
        ),
    )

    assert pg_migrate.main() == 0

    assert calls["sqlalchemy.url"] == (
        "postgresql+psycopg://note:secret@localhost/note_test"
    )
    assert calls["revision"] == "head"


def test_pg_migrate_rejects_non_postgresql_dsn_before_upgrade(monkeypatch) -> None:
    monkeypatch.setenv("DATABASE_URL", "mysql://localhost/notebook")
    monkeypatch.setattr(pg_migrate.sys, "argv", ["pg_migrate"])

    with pytest.raises(SystemExit, match="DATABASE_URL must point to PostgreSQL"):
        pg_migrate.main()
