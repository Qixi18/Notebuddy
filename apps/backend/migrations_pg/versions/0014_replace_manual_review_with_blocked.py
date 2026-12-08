"""Replace administrator review with a safe blocked terminal state."""

from alembic import op

revision = "0014_blocked_account_state"
down_revision = "0013_document_revision_origin_width"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.drop_constraint("ck_account_claims_status", "account_claims", type_="check")
    op.drop_constraint("ck_account_deletions_status", "account_deletions", type_="check")
    op.execute("UPDATE account_claims SET status = 'blocked' WHERE status = 'manual_review'")
    op.execute("UPDATE account_deletions SET status = 'blocked' WHERE status = 'manual_review'")
    op.create_check_constraint(
        "ck_account_claims_status", "account_claims",
        "status IN ('pending', 'frozen', 'transferring', 'reconciled', 'completed', "
        "'cancelled', 'failed_retryable', 'blocked')",
    )
    op.create_check_constraint(
        "ck_account_deletions_status", "account_deletions",
        "status IN ('pending', 'processing', 'files_pending', 'retryable', 'blocked', 'completed', 'cancelled')",
    )


def downgrade() -> None:
    op.drop_constraint("ck_account_claims_status", "account_claims", type_="check")
    op.drop_constraint("ck_account_deletions_status", "account_deletions", type_="check")
    op.execute("UPDATE account_claims SET status = 'manual_review' WHERE status = 'blocked'")
    op.execute("UPDATE account_deletions SET status = 'manual_review' WHERE status = 'blocked'")
    op.create_check_constraint(
        "ck_account_claims_status", "account_claims",
        "status IN ('pending', 'frozen', 'transferring', 'reconciled', 'completed', "
        "'cancelled', 'failed_retryable', 'manual_review')",
    )
    op.create_check_constraint(
        "ck_account_deletions_status", "account_deletions",
        "status IN ('pending', 'processing', 'files_pending', 'retryable', 'manual_review', 'completed', 'cancelled')",
    )
