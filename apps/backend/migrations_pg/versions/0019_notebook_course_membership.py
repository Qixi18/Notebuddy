"""Add course membership rows with independent per-course tree placement."""

import sqlalchemy as sa
from alembic import op

revision = "0019_notebook_course_membership"
down_revision = "0018_ai_canvases"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "notebook_courses",
        sa.Column("notebook_id", sa.String(36), nullable=False),
        sa.Column("course_id", sa.String(36), nullable=False),
        sa.Column("tree_slot", sa.Integer(), nullable=False),
        sa.Column("display_order", sa.Integer(), server_default="0", nullable=False),
        sa.Column("order_revision", sa.Integer(), server_default="0", nullable=False),
        sa.Column("is_default", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["notebook_id"], ["notebooks.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["course_id"], ["courses.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("notebook_id", "course_id"),
        sa.UniqueConstraint("course_id", "tree_slot", name="uq_notebook_courses_course_slot"),
    )
    op.create_index(
        "uq_notebook_courses_default", "notebook_courses", ["course_id"], unique=True,
        postgresql_where=sa.text("is_default IS TRUE"),
    )
    op.create_index("ix_notebook_courses_notebook", "notebook_courses", ["notebook_id"])
    op.execute("""
        INSERT INTO notebook_courses
          (notebook_id, course_id, tree_slot, display_order, order_revision, is_default, created_at)
        SELECT id, course_id, tree_slot, display_order, order_revision, is_default, created_at
        FROM notebooks WHERE course_id IS NOT NULL
    """)


def downgrade() -> None:
    op.drop_index("ix_notebook_courses_notebook", table_name="notebook_courses")
    op.drop_index("uq_notebook_courses_default", table_name="notebook_courses")
    op.drop_table("notebook_courses")
