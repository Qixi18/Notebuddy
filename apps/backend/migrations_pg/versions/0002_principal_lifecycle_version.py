"""Add a monotonic lifecycle version to trusted principals."""

import sqlalchemy as sa
from alembic import op

revision = "0002_principal_lifecycle_version"
down_revision = "0001_pg_baseline"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "user_principals",
        sa.Column("status_version", sa.Integer(), server_default="1", nullable=False),
    )
    op.create_check_constraint(
        "ck_user_principals_status_version", "user_principals", "status_version > 0",
    )


def downgrade() -> None:
    op.drop_constraint("ck_user_principals_status_version", "user_principals", type_="check")
    op.drop_column("user_principals", "status_version")
