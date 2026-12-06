"""Track Gateway cleanup acknowledgement for completed account claims."""

import sqlalchemy as sa
from alembic import op

revision = "0010_claim_auth_cleanup_ack"
down_revision = "0009_deletion_auth_cleanup_ack"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "account_claims",
        sa.Column("auth_cleanup_completed", sa.Boolean(), server_default=sa.text("false"), nullable=False),
    )
    op.add_column("account_claims", sa.Column("lease_token", sa.String(36), nullable=True))
    op.add_column("account_claims", sa.Column("lease_until", sa.DateTime(), nullable=True))
    op.create_index("ix_account_claims_lease_token", "account_claims", ["lease_token"])
    op.create_index("ix_account_claims_lease_until", "account_claims", ["lease_until"])


def downgrade() -> None:
    op.drop_index("ix_account_claims_lease_until", table_name="account_claims")
    op.drop_index("ix_account_claims_lease_token", table_name="account_claims")
    op.drop_column("account_claims", "lease_until")
    op.drop_column("account_claims", "lease_token")
    op.drop_column("account_claims", "auth_cleanup_completed")
