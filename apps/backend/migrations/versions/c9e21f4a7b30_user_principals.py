"""Add user_principals for verified identities (ADR-0020)."""

import sqlalchemy as sa
from alembic import op

revision = "c9e21f4a7b30"
down_revision = "a0f9e62cc183"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "user_principals",
        sa.Column("id", sa.String(length=64), primary_key=True),
        sa.Column("kind", sa.String(length=16), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("display_name", sa.String(length=200), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("last_seen_at", sa.DateTime(), nullable=False),
        sa.CheckConstraint("kind IN ('user', 'anonymous')", name="ck_user_principals_kind"),
        sa.CheckConstraint(
            "status IN ('active', 'frozen', 'retired')",
            name="ck_user_principals_status",
        ),
    )
    op.create_index("ix_user_principals_status", "user_principals", ["status"])


def downgrade() -> None:
    op.drop_index("ix_user_principals_status", table_name="user_principals")
    op.drop_table("user_principals")
