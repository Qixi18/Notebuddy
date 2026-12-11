"""Add a monotonic lifecycle version to trusted principals."""

import sqlalchemy as sa
from alembic import op

revision = "d5b8a1c3f721"
down_revision = "d5b8a1c3f720"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("user_principals") as batch_op:
        batch_op.add_column(
            sa.Column("status_version", sa.Integer(), server_default="1", nullable=False)
        )
        batch_op.create_check_constraint(
            "ck_user_principals_status_version", "status_version > 0",
        )


def downgrade() -> None:
    with op.batch_alter_table("user_principals") as batch_op:
        batch_op.drop_constraint("ck_user_principals_status_version", type_="check")
        batch_op.drop_column("status_version")
