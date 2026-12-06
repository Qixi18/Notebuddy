"""Track per-principal daily AI request usage."""

import sqlalchemy as sa
from alembic import op

revision = "d5b8a1c3f725"
down_revision = "d5b8a1c3f724"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "user_daily_usage",
        sa.Column("principal_id", sa.String(64), sa.ForeignKey("user_principals.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("usage_day", sa.Date(), primary_key=True),
        sa.Column("ai_calls", sa.Integer(), server_default="0", nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
    )
    op.create_index("ix_user_daily_usage_day", "user_daily_usage", ["usage_day"])


def downgrade() -> None:
    op.drop_index("ix_user_daily_usage_day", table_name="user_daily_usage")
    op.drop_table("user_daily_usage")
