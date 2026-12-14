"""Add user owned profile avatars and encrypted AI provider credentials."""

import sqlalchemy as sa
from alembic import op

revision = "0016_user_account_settings"
down_revision = "0015_partial_unique_indexes"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "user_ai_providers",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("owner_id", sa.String(length=64), nullable=False),
        sa.Column("provider_type", sa.String(length=16), nullable=False),
        sa.Column("model", sa.String(length=120), nullable=False),
        sa.Column("api_key_ciphertext", sa.LargeBinary(), nullable=False),
        sa.Column("api_key_nonce", sa.LargeBinary(length=12), nullable=False),
        sa.Column("key_version", sa.String(length=24), nullable=False),
        sa.Column("is_enabled", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        sa.Column("is_default", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        sa.Column("last_tested_at", sa.DateTime(), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.CheckConstraint("provider_type IN ('openai', 'deepseek')", name="ck_user_ai_providers_type"),
        sa.CheckConstraint("length(api_key_nonce) = 12", name="ck_user_ai_providers_nonce"),
        sa.CheckConstraint("length(api_key_ciphertext) >= 16", name="ck_user_ai_providers_ciphertext"),
        sa.CheckConstraint("NOT is_default OR is_enabled", name="ck_user_ai_providers_default_enabled"),
        sa.ForeignKeyConstraint(["owner_id"], ["user_principals.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("owner_id", "provider_type", name="uq_user_ai_providers_owner_type"),
    )
    op.create_index("ix_user_ai_providers_owner_id", "user_ai_providers", ["owner_id"])
    op.create_index(
        "uq_user_ai_providers_one_default", "user_ai_providers", ["owner_id"],
        unique=True, postgresql_where=sa.text("is_default IS TRUE"),
    )

    op.create_table(
        "user_profile_avatars",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("owner_id", sa.String(length=64), nullable=False),
        sa.Column("storage_key", sa.String(length=80), nullable=False),
        sa.Column("mime_type", sa.String(length=32), nullable=False),
        sa.Column("byte_size", sa.Integer(), nullable=False),
        sa.Column("sha256", sa.String(length=64), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.CheckConstraint("byte_size > 0 AND byte_size <= 524288", name="ck_user_profile_avatar_size"),
        sa.CheckConstraint("mime_type = 'image/webp'", name="ck_user_profile_avatar_mime"),
        sa.ForeignKeyConstraint(["owner_id"], ["user_principals.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("owner_id", name="uq_user_profile_avatars_owner_id"),
        sa.UniqueConstraint("storage_key", name="uq_user_profile_avatar_storage_key"),
    )


def downgrade() -> None:
    op.drop_table("user_profile_avatars")
    op.drop_index("uq_user_ai_providers_one_default", table_name="user_ai_providers")
    op.drop_index("ix_user_ai_providers_owner_id", table_name="user_ai_providers")
    op.drop_table("user_ai_providers")
