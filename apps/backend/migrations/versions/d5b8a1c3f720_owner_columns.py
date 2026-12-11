"""Add owner_id to course and notebook roots (ADR-0021)."""

import sqlalchemy as sa
from alembic import op

revision = "d5b8a1c3f720"
down_revision = "c9e21f4a7b30"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("courses", sa.Column("owner_id", sa.String(length=64), nullable=True))
    op.add_column("notebooks", sa.Column("owner_id", sa.String(length=64), nullable=True))
    op.create_index("ix_courses_owner_id", "courses", ["owner_id"])
    op.create_index("ix_notebooks_owner_id", "notebooks", ["owner_id"])


def downgrade() -> None:
    op.drop_index("ix_notebooks_owner_id", table_name="notebooks")
    op.drop_index("ix_courses_owner_id", table_name="courses")
    op.drop_column("notebooks", "owner_id")
    op.drop_column("courses", "owner_id")
