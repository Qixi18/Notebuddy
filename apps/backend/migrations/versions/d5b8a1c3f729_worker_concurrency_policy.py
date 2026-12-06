"""Configure global and per-principal worker concurrency limits."""

import sqlalchemy as sa
from alembic import op

revision = "d5b8a1c3f729"
down_revision = "d5b8a1c3f728"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("user_system_policies") as batch_op:
        batch_op.add_column(sa.Column("global_worker_concurrency", sa.Integer(), server_default="8", nullable=False))
        batch_op.add_column(sa.Column("per_principal_worker_concurrency", sa.Integer(), server_default="2", nullable=False))
        batch_op.create_check_constraint(
            "ck_user_system_policies_global_worker_concurrency", "global_worker_concurrency > 0",
        )
        batch_op.create_check_constraint(
            "ck_user_system_policies_principal_worker_concurrency", "per_principal_worker_concurrency > 0",
        )


def downgrade() -> None:
    with op.batch_alter_table("user_system_policies") as batch_op:
        batch_op.drop_constraint("ck_user_system_policies_principal_worker_concurrency", type_="check")
        batch_op.drop_constraint("ck_user_system_policies_global_worker_concurrency", type_="check")
        batch_op.drop_column("per_principal_worker_concurrency")
        batch_op.drop_column("global_worker_concurrency")
