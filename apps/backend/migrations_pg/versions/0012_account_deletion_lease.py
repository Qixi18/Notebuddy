"""Add worker lease fencing to account deletions."""

import sqlalchemy as sa
from alembic import op

revision = "0012_account_deletion_lease"
down_revision = "0011_worker_concurrency_policy"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("account_deletions", sa.Column("lease_token", sa.String(36), nullable=True))
    op.add_column("account_deletions", sa.Column("lease_until", sa.DateTime(), nullable=True))
    op.create_index("ix_account_deletions_lease_token", "account_deletions", ["lease_token"])
    op.create_index("ix_account_deletions_lease_until", "account_deletions", ["lease_until"])


def downgrade() -> None:
    op.drop_index("ix_account_deletions_lease_until", table_name="account_deletions")
    op.drop_index("ix_account_deletions_lease_token", table_name="account_deletions")
    op.drop_column("account_deletions", "lease_until")
    op.drop_column("account_deletions", "lease_token")
