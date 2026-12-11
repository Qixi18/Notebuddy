"""Add durable account-deletion workflow."""

import sqlalchemy as sa
from alembic import op

revision = "0007_account_deletions"
down_revision = "0006_user_daily_usage"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "account_deletions",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("principal_id", sa.String(64), sa.ForeignKey("user_principals.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("principal_version", sa.Integer(), nullable=False),
        sa.Column("status", sa.String(20), server_default="pending", nullable=False),
        sa.Column("error_code", sa.String(80), nullable=True),
        sa.Column("pending_files_json", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.Column("completed_at", sa.DateTime(), nullable=True),
        sa.CheckConstraint("status IN ('pending', 'processing', 'files_pending', 'retryable', 'manual_review', 'completed', 'cancelled')", name="ck_account_deletions_status"),
    )
    op.create_index("ix_account_deletions_status_created", "account_deletions", ["status", "created_at"])
    op.create_index("uq_account_deletions_one_active", "account_deletions", ["principal_id"], unique=True, postgresql_where=sa.text("status NOT IN ('completed', 'cancelled')"))


def downgrade() -> None:
    op.drop_index("uq_account_deletions_one_active", table_name="account_deletions")
    op.drop_index("ix_account_deletions_status_created", table_name="account_deletions")
    op.drop_table("account_deletions")
