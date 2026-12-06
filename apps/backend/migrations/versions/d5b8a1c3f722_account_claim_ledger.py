"""Add durable account claim, resource manifest and auth inbox records."""

import sqlalchemy as sa
from alembic import op

revision = "d5b8a1c3f722"
down_revision = "d5b8a1c3f721"
branch_labels = None
depends_on = None

_NONTERMINAL = sa.text("status NOT IN ('completed', 'cancelled')")


def upgrade() -> None:
    op.create_table(
        "account_claims",
        sa.Column("id", sa.String(36), nullable=False),
        sa.Column("source_owner_id", sa.String(64), nullable=False),
        sa.Column("target_owner_id", sa.String(64), nullable=False),
        sa.Column("source_version", sa.Integer(), nullable=False),
        sa.Column("target_version", sa.Integer(), nullable=False),
        sa.Column("status", sa.String(24), server_default="pending", nullable=False),
        sa.Column("authorization_id", sa.String(128), nullable=False),
        sa.Column("idempotency_key", sa.String(200), nullable=False),
        sa.Column("request_hash", sa.String(64), nullable=False),
        sa.Column("manifest_version", sa.Integer(), nullable=False),
        sa.Column("manifest_hash", sa.String(64), nullable=False),
        sa.Column("error_code", sa.String(80), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.Column("completed_at", sa.DateTime(), nullable=True),
        sa.CheckConstraint("source_owner_id <> target_owner_id", name="ck_account_claims_distinct_owners"),
        sa.CheckConstraint(
            "status IN ('pending', 'frozen', 'transferring', 'reconciled', 'completed', "
            "'cancelled', 'failed_retryable', 'manual_review')",
            name="ck_account_claims_status",
        ),
        sa.CheckConstraint("source_version > 0", name="ck_account_claims_source_version"),
        sa.CheckConstraint("target_version > 0", name="ck_account_claims_target_version"),
        sa.CheckConstraint("manifest_version > 0", name="ck_account_claims_manifest_version"),
        sa.ForeignKeyConstraint(["source_owner_id"], ["user_principals.id"], ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["target_owner_id"], ["user_principals.id"], ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("source_owner_id", "idempotency_key", name="uq_account_claims_idempotency"),
        sa.UniqueConstraint("authorization_id", name="uq_account_claims_authorization"),
    )
    op.create_index("ix_account_claims_status_created", "account_claims", ["status", "created_at"])
    op.create_index(
        "uq_account_claims_one_nonterminal_per_source", "account_claims", ["source_owner_id"],
        unique=True, sqlite_where=_NONTERMINAL, postgresql_where=_NONTERMINAL,
    )
    op.create_table(
        "account_claim_items",
        sa.Column("id", sa.String(36), nullable=False),
        sa.Column("claim_id", sa.String(36), nullable=False),
        sa.Column("resource_type", sa.String(64), nullable=False),
        sa.Column("resource_id", sa.String(128), nullable=False),
        sa.Column("source_owner_id", sa.String(64), nullable=False),
        sa.Column("target_owner_id", sa.String(64), nullable=False),
        sa.Column("status", sa.String(16), server_default="pending", nullable=False),
        sa.Column("expected_hash", sa.String(64), nullable=True),
        sa.Column("before_ref", sa.Text(), nullable=True),
        sa.Column("after_ref", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.CheckConstraint(
            "status IN ('pending', 'transferred', 'skipped', 'conflict')",
            name="ck_account_claim_items_status",
        ),
        sa.ForeignKeyConstraint(["claim_id"], ["account_claims.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["source_owner_id"], ["user_principals.id"], ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["target_owner_id"], ["user_principals.id"], ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("claim_id", "resource_type", "resource_id", name="uq_account_claim_items_resource"),
    )
    op.create_table(
        "auth_inbox",
        sa.Column("event_id", sa.String(128), nullable=False),
        sa.Column("authorization_id", sa.String(128), nullable=False),
        sa.Column("claim_id", sa.String(36), nullable=False),
        sa.Column("payload_hash", sa.String(64), nullable=False),
        sa.Column("status", sa.String(16), server_default="processed", nullable=False),
        sa.Column("received_at", sa.DateTime(), nullable=False),
        sa.Column("processed_at", sa.DateTime(), nullable=False),
        sa.CheckConstraint("status IN ('processed', 'rejected')", name="ck_auth_inbox_status"),
        sa.ForeignKeyConstraint(["claim_id"], ["account_claims.id"], ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("event_id"),
        sa.UniqueConstraint("authorization_id"),
    )
    op.create_index("ix_auth_inbox_claim_id", "auth_inbox", ["claim_id"])


def downgrade() -> None:
    op.drop_index("ix_auth_inbox_claim_id", table_name="auth_inbox")
    op.drop_table("auth_inbox")
    op.drop_table("account_claim_items")
    op.drop_index("uq_account_claims_one_nonterminal_per_source", table_name="account_claims")
    op.drop_index("ix_account_claims_status_created", table_name="account_claims")
    op.drop_table("account_claims")
