"""Add course_assets, resource folders/tags/versions, asset ownership, and notebook_block_annotations."""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0022_notebook_workspace_redesign"
down_revision = "0021_ai_canvas_revision"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "assets",
        sa.Column(
            "owner_id",
            sa.String(length=36),
            sa.ForeignKey("user_principals.id", ondelete="SET NULL"),
            nullable=True,
        ),
    )
    op.add_column("assets", sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True))
    op.create_index("ix_assets_owner_sha256", "assets", ["owner_id", "sha256"])

    op.create_table(
        "resource_folders",
        sa.Column("id", sa.String(length=36), primary_key=True),
        sa.Column(
            "course_id",
            sa.String(length=36),
            sa.ForeignKey("courses.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "parent_id",
            sa.String(length=36),
            sa.ForeignKey("resource_folders.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("sort_order", sa.Integer(), server_default="0", nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_resource_folders_course", "resource_folders", ["course_id", "sort_order"])

    op.create_table(
        "course_assets",
        sa.Column("id", sa.String(length=36), primary_key=True),
        sa.Column(
            "course_id",
            sa.String(length=36),
            sa.ForeignKey("courses.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "asset_id",
            sa.String(length=36),
            sa.ForeignKey("assets.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("display_name", sa.String(length=255), nullable=True),
        sa.Column(
            "folder_id",
            sa.String(length=36),
            sa.ForeignKey("resource_folders.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("detached_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index(
        "uq_course_assets_active",
        "course_assets",
        ["course_id", "asset_id"],
        unique=True,
        postgresql_where=sa.text("detached_at IS NULL"),
    )
    op.create_index("ix_course_assets_course", "course_assets", ["course_id", "created_at"])
    op.create_index("ix_course_assets_asset", "course_assets", ["asset_id"])

    op.create_table(
        "resource_tags",
        sa.Column("id", sa.String(length=36), primary_key=True),
        sa.Column(
            "course_id",
            sa.String(length=36),
            sa.ForeignKey("courses.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("name", sa.String(length=60), nullable=False),
        sa.Column("color_key", sa.String(length=24), server_default="sage", nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("course_id", "name", name="uq_resource_tags_course_name"),
    )

    op.create_table(
        "asset_tags",
        sa.Column(
            "asset_id",
            sa.String(length=36),
            sa.ForeignKey("assets.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column(
            "tag_id",
            sa.String(length=36),
            sa.ForeignKey("resource_tags.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )

    op.create_table(
        "asset_versions",
        sa.Column("id", sa.String(length=36), primary_key=True),
        sa.Column(
            "asset_id",
            sa.String(length=36),
            sa.ForeignKey("assets.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "parent_asset_id",
            sa.String(length=36),
            sa.ForeignKey("assets.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("version_number", sa.Integer(), server_default="1", nullable=False),
        sa.Column("change_note", sa.String(length=500), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_asset_versions_asset", "asset_versions", ["asset_id", "version_number"])

    op.create_table(
        "notebook_block_annotations",
        sa.Column("id", sa.String(length=36), primary_key=True),
        sa.Column(
            "notebook_id",
            sa.String(length=36),
            sa.ForeignKey("notebooks.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("block_id", sa.String(length=64), nullable=False),
        sa.Column("anchor_quote", sa.Text(), server_default="", nullable=False),
        sa.Column("start_offset", sa.Integer(), nullable=True),
        sa.Column("end_offset", sa.Integer(), nullable=True),
        sa.Column("annotation_type", sa.String(length=32), server_default="user_note", nullable=False),
        sa.Column("side_hint", sa.String(length=16), server_default="auto", nullable=False),
        sa.Column("body_markdown", sa.Text(), nullable=False),
        sa.Column("author_type", sa.String(length=16), server_default="user", nullable=False),
        sa.Column("base_document_revision", sa.Integer(), server_default="0", nullable=False),
        sa.Column("block_fingerprint", sa.String(length=64), nullable=True),
        sa.Column("source_ref_json", sa.Text(), server_default="{}", nullable=False),
        sa.Column("status", sa.String(length=24), server_default="active", nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "status IN ('active','needs_reanchor','dismissed')",
            name="ck_notebook_block_annotations_status",
        ),
        sa.CheckConstraint(
            "side_hint IN ('left','right','auto')",
            name="ck_notebook_block_annotations_side",
        ),
        sa.CheckConstraint(
            "author_type IN ('ai','user')",
            name="ck_notebook_block_annotations_author",
        ),
    )
    op.create_index(
        "ix_notebook_block_annotations_notebook_block",
        "notebook_block_annotations",
        ["notebook_id", "block_id"],
    )

    # Backfill asset.owner_id from owning notebooks / courses where available.
    op.execute(sa.text("""
        UPDATE assets a
        SET owner_id = n.owner_id
        FROM notebook_assets na
        JOIN notebooks n ON n.id = na.notebook_id
        WHERE na.asset_id = a.id
          AND na.is_owner IS TRUE
          AND a.owner_id IS NULL
          AND n.owner_id IS NOT NULL
    """))
    op.execute(sa.text("""
        UPDATE assets a
        SET owner_id = c.owner_id
        FROM materials m
        JOIN courses c ON c.id = m.course_id
        WHERE m.asset_id = a.id
          AND a.owner_id IS NULL
          AND c.owner_id IS NOT NULL
    """))

    # Backfill course_assets from direct course materials and notebook source materials.
    op.execute(sa.text("""
        INSERT INTO course_assets (id, course_id, asset_id, display_name, created_at)
        SELECT DISTINCT ON (m.course_id, COALESCE(m.asset_id, m.id))
            md5(m.course_id || ':' || COALESCE(m.asset_id, m.id))::varchar(36),
            m.course_id,
            a.id,
            m.lecture_title,
            m.created_at
        FROM materials m
        JOIN assets a ON a.id = COALESCE(m.asset_id, m.id)
        WHERE m.course_id IS NOT NULL
          AND m.deleted_at IS NULL
        ON CONFLICT DO NOTHING
    """))
    op.execute(sa.text("""
        INSERT INTO course_assets (id, course_id, asset_id, display_name, created_at)
        SELECT DISTINCT ON (nc.course_id, na.asset_id)
            md5(nc.course_id || ':' || na.asset_id)::varchar(36),
            nc.course_id,
            na.asset_id,
            a.original_name,
            na.created_at
        FROM notebook_assets na
        JOIN notebook_courses nc ON nc.notebook_id = na.notebook_id
        JOIN assets a ON a.id = na.asset_id
        WHERE na.role = 'source_material'
          AND na.detached_at IS NULL
        ON CONFLICT DO NOTHING
    """))


def downgrade() -> None:
    op.drop_index("ix_notebook_block_annotations_notebook_block", table_name="notebook_block_annotations")
    op.drop_table("notebook_block_annotations")
    op.drop_index("ix_asset_versions_asset", table_name="asset_versions")
    op.drop_table("asset_versions")
    op.drop_table("asset_tags")
    op.drop_table("resource_tags")
    op.drop_index("ix_course_assets_asset", table_name="course_assets")
    op.drop_index("ix_course_assets_course", table_name="course_assets")
    op.drop_index("uq_course_assets_active", table_name="course_assets")
    op.drop_table("course_assets")
    op.drop_index("ix_resource_folders_course", table_name="resource_folders")
    op.drop_table("resource_folders")
    op.drop_index("ix_assets_owner_sha256", table_name="assets")
    op.drop_column("assets", "deleted_at")
    op.drop_column("assets", "owner_id")
