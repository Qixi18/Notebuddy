from app.core.config import settings


def test_missing_database_url_is_rejected(monkeypatch) -> None:
    monkeypatch.delenv("DATABASE_URL", raising=False)
    try:
        _ = settings.database_url
    except RuntimeError as error:
        assert "DATABASE_URL" in str(error)
    else:
        raise AssertionError("missing DATABASE_URL must not select SQLite")


def test_sqlite_database_url_is_rejected(monkeypatch) -> None:
    monkeypatch.setenv("DATABASE_URL", "sqlite:///./data/notebook.sqlite3")
    try:
        _ = settings.database_url
    except RuntimeError as error:
        assert "PostgreSQL" in str(error)
    else:
        raise AssertionError("SQLite DSN must not be accepted")


def test_postgres_dsn_uses_psycopg3_driver(monkeypatch) -> None:
    monkeypatch.setenv("DATABASE_URL", "postgresql://notebuddy:secret@localhost/notebuddy_business")
    assert settings.database_url == "postgresql+psycopg://notebuddy:secret@localhost/notebuddy_business"


def test_postgres_alias_uses_psycopg3_driver(monkeypatch) -> None:
    monkeypatch.setenv("DATABASE_URL", "postgres://notebuddy:secret@localhost/notebuddy_business")
    assert settings.database_url == "postgresql+psycopg://notebuddy:secret@localhost/notebuddy_business"
