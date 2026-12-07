"""Fail closed when an archived SQLite migration configuration is selected.

Historical SQLite revisions remain under ``migrations/versions`` for reference,
but NoteBuddy no longer executes that migration line. Runtime migrations use
``migrations_pg`` through ``alembic.ini`` or ``alembic_pg.ini``.
"""

raise RuntimeError(
    "The historical SQLite migration line is retired; use the PostgreSQL-only "
    "migration configuration and `python -m app.db.pg_migrate upgrade head`."
)
