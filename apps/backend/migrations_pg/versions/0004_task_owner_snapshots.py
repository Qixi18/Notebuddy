"""Persist owner and principal lifecycle snapshots on queued tasks."""

import sqlalchemy as sa
from alembic import op

revision = "0004_task_owner_snapshots"
down_revision = "0003_account_claim_ledger"
branch_labels = None
depends_on = None


def upgrade() -> None:
    for table in (
        "processing_jobs",
        "asset_processing_jobs",
        "notebook_generation_jobs",
        "forest_jobs",
    ):
        op.add_column(table, sa.Column("owner_id", sa.String(64), nullable=True))
        op.add_column(table, sa.Column("principal_version", sa.Integer(), nullable=True))
        op.add_column(table, sa.Column("lease_token", sa.String(36), nullable=True))
        op.create_index(f"ix_{table}_owner_id", table, ["owner_id"])
        op.create_index(f"ix_{table}_lease_token", table, ["lease_token"])
    op.add_column("curriculum_imports", sa.Column("owner_id", sa.String(64), nullable=True))
    op.add_column("curriculum_imports", sa.Column("principal_version", sa.Integer(), nullable=True))
    op.add_column("curriculum_imports", sa.Column("lease_token", sa.String(36), nullable=True))
    op.create_index("ix_curriculum_imports_owner_id", "curriculum_imports", ["owner_id"])
    op.create_index("ix_curriculum_imports_lease_token", "curriculum_imports", ["lease_token"])


def downgrade() -> None:
    op.drop_index("ix_curriculum_imports_lease_token", table_name="curriculum_imports")
    op.drop_index("ix_curriculum_imports_owner_id", table_name="curriculum_imports")
    op.drop_column("curriculum_imports", "lease_token")
    op.drop_column("curriculum_imports", "principal_version")
    op.drop_column("curriculum_imports", "owner_id")
    for table in (
        "forest_jobs",
        "notebook_generation_jobs",
        "asset_processing_jobs",
        "processing_jobs",
    ):
        op.drop_index(f"ix_{table}_lease_token", table_name=table)
        op.drop_index(f"ix_{table}_owner_id", table_name=table)
        op.drop_column(table, "lease_token")
        op.drop_column(table, "principal_version")
        op.drop_column(table, "owner_id")
