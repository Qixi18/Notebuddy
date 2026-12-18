"""Add session-level ask/write permission mode to conversations."""

import sqlalchemy as sa
from alembic import op

revision = "0017_conversation_permission_mode"
down_revision = "0016_user_account_settings"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "conversations",
        sa.Column("permission_mode", sa.String(10), server_default="ask", nullable=False),
    )
    op.create_check_constraint(
        "ck_conversations_permission_mode",
        "conversations",
        "permission_mode IN ('ask', 'write')",
    )


def downgrade() -> None:
    op.drop_constraint("ck_conversations_permission_mode", "conversations", type_="check")
    op.drop_column("conversations", "permission_mode")
