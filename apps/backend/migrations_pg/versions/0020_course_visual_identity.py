"""Persist course card icon and color choices."""

import sqlalchemy as sa
from alembic import op

revision = "0020_course_visual_identity"
down_revision = "0019_notebook_course_membership"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("courses", sa.Column(
        "icon_key", sa.String(length=40), server_default="book", nullable=False,
    ))
    op.add_column("courses", sa.Column(
        "color_key", sa.String(length=40), server_default="sage", nullable=False,
    ))


def downgrade() -> None:
    op.drop_column("courses", "color_key")
    op.drop_column("courses", "icon_key")
