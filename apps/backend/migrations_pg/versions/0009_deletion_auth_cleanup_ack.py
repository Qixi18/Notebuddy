"""Track Gateway cleanup acknowledgement for completed account deletions."""

import sqlalchemy as sa
from alembic import op

revision = "0009_deletion_auth_cleanup_ack"
down_revision = "0008_owner_backfill_and_constraints"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "account_deletions",
        sa.Column("auth_cleanup_completed", sa.Boolean(), server_default=sa.text("false"), nullable=False),
    )


def downgrade() -> None:
    op.drop_column("account_deletions", "auth_cleanup_completed")
