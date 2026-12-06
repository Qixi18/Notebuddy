"""Backfill explicit historical ownership and enforce PostgreSQL owner integrity.

NOTEBOOK_LEGACY_OWNER_ID is required only when null owner rows exist. The value
must be a verified active registered principal selected by the operator.
"""

import os

import sqlalchemy as sa
from alembic import op

revision = "0008_owner_backfill_and_constraints"
down_revision = "0007_account_deletions"
branch_labels = None
depends_on = None

ROOT_TABLES = ("courses", "notebooks")
TASK_TABLES = (
    "processing_jobs", "asset_processing_jobs", "notebook_generation_jobs",
    "forest_jobs", "curriculum_imports",
)
OWNER_TABLES = ROOT_TABLES + TASK_TABLES


def upgrade() -> None:
    bind = op.get_bind()
    legacy_owner_id = os.getenv("NOTEBOOK_LEGACY_OWNER_ID", "").strip()
    null_count = sum(
        bind.execute(sa.text(f'SELECT count(*) FROM "{table}" WHERE owner_id IS NULL')).scalar_one()
        for table in OWNER_TABLES
    )
    if null_count and not legacy_owner_id:
        raise RuntimeError(
            "owner_id backfill requires NOTEBOOK_LEGACY_OWNER_ID, an explicitly selected verified user"
        )
    if legacy_owner_id:
        selected = bind.execute(sa.text(
            "SELECT id, kind, status FROM user_principals WHERE id = :id"
        ), {"id": legacy_owner_id}).mappings().one_or_none()
        if selected is None or selected["kind"] != "user" or selected["status"] != "active":
            raise RuntimeError("NOTEBOOK_LEGACY_OWNER_ID must identify an active registered principal")
        for table in OWNER_TABLES:
            bind.execute(sa.text(
                f'UPDATE "{table}" SET owner_id = :owner_id WHERE owner_id IS NULL'
            ), {"owner_id": legacy_owner_id})

    for table in TASK_TABLES:
        orphan = bind.execute(sa.text(
            f'SELECT 1 FROM "{table}" t LEFT JOIN user_principals p ON p.id = t.owner_id '
            "WHERE p.id IS NULL LIMIT 1"
        )).first()
        if orphan:
            raise RuntimeError(f"{table} contains owner IDs absent from user_principals")
        bind.execute(sa.text(
            f'UPDATE "{table}" t SET principal_version = p.status_version '
            f'FROM user_principals p WHERE t.owner_id = p.id AND t.principal_version IS NULL'
        ))

    for table in ROOT_TABLES:
        bind.execute(sa.text(f'ALTER TABLE "{table}" ALTER COLUMN owner_id SET NOT NULL'))
    for table in TASK_TABLES:
        bind.execute(sa.text(
            f'ALTER TABLE "{table}" ALTER COLUMN owner_id SET NOT NULL, '
            "ALTER COLUMN principal_version SET NOT NULL"
        ))
    for table in OWNER_TABLES:
        op.create_foreign_key(
            f"fk_{table}_owner_principal", table, "user_principals",
            ["owner_id"], ["id"], ondelete="RESTRICT",
        )


def downgrade() -> None:
    for table in reversed(OWNER_TABLES):
        op.drop_constraint(f"fk_{table}_owner_principal", table, type_="foreignkey")
    for table in TASK_TABLES:
        op.alter_column(table, "principal_version", nullable=True)
        op.alter_column(table, "owner_id", nullable=True)
    for table in ROOT_TABLES:
        op.alter_column(table, "owner_id", nullable=True)
