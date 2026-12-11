"""Add principal role and configurable anonymous-account policy."""

import sqlalchemy as sa
from alembic import op

revision = "d5b8a1c3f724"
down_revision = "d5b8a1c3f723"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("user_principals") as batch_op:
        batch_op.add_column(sa.Column("role", sa.String(16), server_default="user", nullable=False))
        batch_op.create_check_constraint("ck_user_principals_role", "role IN ('user', 'admin')")
    op.create_table(
        "user_system_policies",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("allow_anonymous", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("anonymous_retention_days", sa.Integer(), server_default="90", nullable=False),
        sa.Column("anonymous_daily_ai_calls", sa.Integer(), server_default="50", nullable=False),
        sa.Column("anonymous_storage_bytes", sa.BigInteger(), server_default="536870912", nullable=False),
        sa.Column("registered_daily_ai_calls", sa.Integer(), server_default="500", nullable=False),
        sa.Column("registered_storage_bytes", sa.BigInteger(), server_default="10737418240", nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.CheckConstraint("id = 1", name="ck_user_system_policies_singleton"),
        sa.CheckConstraint("anonymous_retention_days > 0", name="ck_user_system_policies_retention"),
        sa.CheckConstraint("anonymous_daily_ai_calls >= 0", name="ck_user_system_policies_anon_calls"),
        sa.CheckConstraint("registered_daily_ai_calls >= 0", name="ck_user_system_policies_user_calls"),
        sa.CheckConstraint("anonymous_storage_bytes >= 0", name="ck_user_system_policies_anon_storage"),
        sa.CheckConstraint("registered_storage_bytes >= 0", name="ck_user_system_policies_user_storage"),
    )
    op.execute("INSERT INTO user_system_policies (id, updated_at) VALUES (1, CURRENT_TIMESTAMP)")


def downgrade() -> None:
    op.drop_table("user_system_policies")
    with op.batch_alter_table("user_principals") as batch_op:
        batch_op.drop_constraint("ck_user_principals_role", type_="check")
        batch_op.drop_column("role")
