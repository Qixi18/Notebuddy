"""Persist owner and principal lifecycle snapshots on queued tasks."""

import sqlalchemy as sa
from alembic import op

revision = "d5b8a1c3f723"
down_revision = "d5b8a1c3f722"
branch_labels = None
depends_on = None


def upgrade() -> None:
    for table in (
        "processing_jobs",
        "asset_processing_jobs",
        "notebook_generation_jobs",
        "forest_jobs",
    ):
        with op.batch_alter_table(table) as batch_op:
            batch_op.add_column(sa.Column("owner_id", sa.String(64), nullable=True))
            batch_op.add_column(sa.Column("principal_version", sa.Integer(), nullable=True))
            batch_op.add_column(sa.Column("lease_token", sa.String(36), nullable=True))
            batch_op.create_index(f"ix_{table}_owner_id", ["owner_id"])
            batch_op.create_index(f"ix_{table}_lease_token", ["lease_token"])
    with op.batch_alter_table("curriculum_imports") as batch_op:
        batch_op.add_column(sa.Column("owner_id", sa.String(64), nullable=True))
        batch_op.create_index("ix_curriculum_imports_owner_id", ["owner_id"])


def downgrade() -> None:
    with op.batch_alter_table("curriculum_imports") as batch_op:
        batch_op.drop_index("ix_curriculum_imports_owner_id")
        batch_op.drop_column("owner_id")
    for table in (
        "forest_jobs",
        "notebook_generation_jobs",
        "asset_processing_jobs",
        "processing_jobs",
    ):
        with op.batch_alter_table(table) as batch_op:
            batch_op.drop_index(f"ix_{table}_lease_token")
            batch_op.drop_index(f"ix_{table}_owner_id")
            batch_op.drop_column("lease_token")
            batch_op.drop_column("principal_version")
            batch_op.drop_column("owner_id")
