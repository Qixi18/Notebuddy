"""Add AI canvases: user-owned learning canvases stored as a JSON tree."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0018_ai_canvases"
down_revision = "0017_conversation_permission_mode"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "ai_canvases",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("owner_id", sa.String(length=64), nullable=False),
        sa.Column("title", sa.String(length=200), nullable=False, server_default="未命名画布"),
        sa.Column("data_json", JSONB(), nullable=False, server_default="{}"),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["owner_id"], ["user_principals.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_ai_canvases_owner_id", "ai_canvases", ["owner_id"])
    op.create_index("ix_ai_canvases_owner_updated", "ai_canvases", ["owner_id", "updated_at"])


def downgrade() -> None:
    op.drop_index("ix_ai_canvases_owner_updated", table_name="ai_canvases")
    op.drop_index("ix_ai_canvases_owner_id", table_name="ai_canvases")
    op.drop_table("ai_canvases")
