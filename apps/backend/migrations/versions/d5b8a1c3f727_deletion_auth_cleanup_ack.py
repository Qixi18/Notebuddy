"""Track Gateway cleanup acknowledgement for completed account deletions."""

import sqlalchemy as sa
from alembic import op

revision = "d5b8a1c3f727"
down_revision = "d5b8a1c3f726"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "account_deletions",
        sa.Column("auth_cleanup_completed", sa.Boolean(), server_default=sa.text("false"), nullable=False),
    )


def downgrade() -> None:
    op.drop_column("account_deletions", "auth_cleanup_completed")
