"""Widen the document revision origin to hold legacy migration markers."""

import sqlalchemy as sa
from alembic import op

revision = "0013_document_revision_origin_width"
down_revision = "0012_account_deletion_lease"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # ``legacy_note_migration`` is 21 characters but the column was VARCHAR(20),
    # so every legacy note migration aborted with a truncation error.
    op.alter_column(
        "notebook_document_revisions", "origin",
        type_=sa.String(40), existing_type=sa.String(20), existing_nullable=False,
    )


def downgrade() -> None:
    op.alter_column(
        "notebook_document_revisions", "origin",
        type_=sa.String(20), existing_type=sa.String(40), existing_nullable=False,
    )
