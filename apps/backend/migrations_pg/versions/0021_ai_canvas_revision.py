"""Add revision optimistic lock and client_create_id deduplication to ai_canvases."""

import sqlalchemy as sa
from alembic import op

revision = "0021_ai_canvas_revision"
down_revision = "0020_course_visual_identity"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "ai_canvases",
        sa.Column("revision", sa.Integer(), server_default="1", nullable=False),
    )
    op.add_column(
        "ai_canvases",
        sa.Column("client_create_id", sa.String(length=128), nullable=True),
    )
    op.create_index(
        "uq_ai_canvases_owner_client_create_id",
        "ai_canvases",
        ["owner_id", "client_create_id"],
        unique=True,
        postgresql_where=sa.text("client_create_id IS NOT NULL"),
    )


def downgrade() -> None:
    op.drop_index("uq_ai_canvases_owner_client_create_id", table_name="ai_canvases")
    op.drop_column("ai_canvases", "client_create_id")
    op.drop_column("ai_canvases", "revision")
