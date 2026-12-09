"""Restore PostgreSQL WHERE predicates on five partial unique indexes."""

from alembic import op

revision = "0015_partial_unique_indexes"
down_revision = "0014_blocked_account_state"
branch_labels = None
depends_on = None

_PARTIAL_INDEXES = (
    (
        "uq_document_parse_runs_current",
        "document_parse_runs",
        "(asset_id)",
        "WHERE is_current IS TRUE",
    ),
    (
        "uq_notebook_assets_active_use",
        "notebook_assets",
        "(notebook_id, asset_id, role)",
        "WHERE detached_at IS NULL",
    ),
    (
        "uq_notebook_assets_one_active_owner_per_asset",
        "notebook_assets",
        "(asset_id)",
        "WHERE is_owner IS TRUE AND detached_at IS NULL",
    ),
    (
        "uq_asset_processing_jobs_active",
        "asset_processing_jobs",
        "(asset_id)",
        "WHERE status IN ('pending', 'processing')",
    ),
    (
        "uq_processing_jobs_active_material",
        "processing_jobs",
        "(material_id)",
        "WHERE status IN ('pending', 'processing')",
    ),
)


def upgrade() -> None:
    for name, table, columns, predicate in _PARTIAL_INDEXES:
        op.execute(f"DROP INDEX IF EXISTS {name}")
        op.execute(f"CREATE UNIQUE INDEX {name} ON {table} {columns} {predicate}")


def downgrade() -> None:
    for name, table, columns, _predicate in _PARTIAL_INDEXES:
        op.execute(f"DROP INDEX IF EXISTS {name}")
        op.execute(f"CREATE UNIQUE INDEX {name} ON {table} {columns}")
