"""Configure global and per-principal worker concurrency limits."""

import sqlalchemy as sa
from alembic import op

revision = "0011_worker_concurrency_policy"
down_revision = "0010_claim_auth_cleanup_ack"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("user_system_policies", sa.Column(
        "global_worker_concurrency", sa.Integer(), server_default="8", nullable=False,
    ))
    op.add_column("user_system_policies", sa.Column(
        "per_principal_worker_concurrency", sa.Integer(), server_default="2", nullable=False,
    ))
    op.create_check_constraint(
        "ck_user_system_policies_global_worker_concurrency", "user_system_policies",
        "global_worker_concurrency > 0",
    )
    op.create_check_constraint(
        "ck_user_system_policies_principal_worker_concurrency", "user_system_policies",
        "per_principal_worker_concurrency > 0",
    )


def downgrade() -> None:
    op.drop_constraint(
        "ck_user_system_policies_principal_worker_concurrency", "user_system_policies", type_="check",
    )
    op.drop_constraint(
        "ck_user_system_policies_global_worker_concurrency", "user_system_policies", type_="check",
    )
    op.drop_column("user_system_policies", "per_principal_worker_concurrency")
    op.drop_column("user_system_policies", "global_worker_concurrency")
