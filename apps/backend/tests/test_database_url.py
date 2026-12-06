from app.core.config import settings


def test_postgres_dsn_uses_psycopg3_driver(monkeypatch) -> None:
    monkeypatch.setenv("DATABASE_URL", "postgresql://notebuddy:secret@localhost/notebuddy_business")
    assert settings.database_url == "postgresql+psycopg://notebuddy:secret@localhost/notebuddy_business"


def test_postgres_alias_uses_psycopg3_driver(monkeypatch) -> None:
    monkeypatch.setenv("DATABASE_URL", "postgres://notebuddy:secret@localhost/notebuddy_business")
    assert settings.database_url == "postgresql+psycopg://notebuddy:secret@localhost/notebuddy_business"
