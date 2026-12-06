"""Reviewed PostgreSQL baseline generated from the current SQLAlchemy metadata.

This is the root of the PostgreSQL-only migration line. It does not replay or
stamp any SQLite revision. Keep operations explicit and review metadata changes
with the schema-diff checks before modifying this published baseline.
"""

from alembic import op
from migrations_pg.pg_baseline_ddl import CREATE_STATEMENTS, TABLE_NAMES

revision = "0001_pg_baseline"
down_revision = None
branch_labels = ("postgresql",)
depends_on = None


def upgrade() -> None:
    for statement in CREATE_STATEMENTS:
        op.execute(statement)


def downgrade() -> None:
    for table_name in reversed(TABLE_NAMES):
        op.drop_table(table_name)

