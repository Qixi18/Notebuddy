"""Track Gateway cleanup acknowledgement for completed account claims."""

import sqlalchemy as sa
from alembic import op

revision = "d5b8a1c3f728"
down_revision = "d5b8a1c3f727"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "account_claims",
        sa.Column("auth_cleanup_completed", sa.Boolean(), server_default=sa.text("false"), nullable=False),
    )
    with op.batch_alter_table("account_claims") as batch_op:
        batch_op.add_column(sa.Column("lease_token", sa.String(36), nullable=True))
        batch_op.add_column(sa.Column("lease_until", sa.DateTime(), nullable=True))
        batch_op.create_index("ix_account_claims_lease_token", ["lease_token"])
        batch_op.create_index("ix_account_claims_lease_until", ["lease_until"])


def downgrade() -> None:
    with op.batch_alter_table("account_claims") as batch_op:
        batch_op.drop_index("ix_account_claims_lease_until")
        batch_op.drop_index("ix_account_claims_lease_token")
        batch_op.drop_column("lease_until")
        batch_op.drop_column("lease_token")
    op.drop_column("account_claims", "auth_cleanup_completed")
