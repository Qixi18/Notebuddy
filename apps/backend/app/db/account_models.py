"""Durable records for Gateway-authorized anonymous account claims."""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    ForeignKey,
    Index,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.database import Base
from app.db.model_utils import UTCDateTime, new_id, utc_now

CLAIM_STATUSES = (
    "pending", "frozen", "transferring", "reconciled", "completed", "cancelled",
    "failed_retryable", "manual_review",
)
NONTERMINAL_CLAIM_SQL = "status NOT IN ('completed', 'cancelled')"


class AccountClaim(Base):
    __tablename__ = "account_claims"
    __table_args__ = (
        CheckConstraint("source_owner_id <> target_owner_id", name="ck_account_claims_distinct_owners"),
        CheckConstraint(
            "status IN ('pending', 'frozen', 'transferring', 'reconciled', 'completed', "
            "'cancelled', 'failed_retryable', 'manual_review')",
            name="ck_account_claims_status",
        ),
        CheckConstraint("source_version > 0", name="ck_account_claims_source_version"),
        CheckConstraint("target_version > 0", name="ck_account_claims_target_version"),
        CheckConstraint("manifest_version > 0", name="ck_account_claims_manifest_version"),
        UniqueConstraint("source_owner_id", "idempotency_key", name="uq_account_claims_idempotency"),
        UniqueConstraint("authorization_id", name="uq_account_claims_authorization"),
        Index("ix_account_claims_status_created", "status", "created_at"),
        Index(
            "uq_account_claims_one_nonterminal_per_source", "source_owner_id", unique=True,
            postgresql_where=text(NONTERMINAL_CLAIM_SQL),
        ),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    source_owner_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("user_principals.id", ondelete="RESTRICT"), nullable=False,
    )
    target_owner_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("user_principals.id", ondelete="RESTRICT"), nullable=False,
    )
    source_version: Mapped[int] = mapped_column(nullable=False)
    target_version: Mapped[int] = mapped_column(nullable=False)
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="pending", server_default="pending")
    authorization_id: Mapped[str] = mapped_column(String(128), nullable=False)
    idempotency_key: Mapped[str] = mapped_column(String(200), nullable=False)
    request_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    manifest_version: Mapped[int] = mapped_column(nullable=False)
    manifest_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    error_code: Mapped[str | None] = mapped_column(String(80), nullable=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utc_now, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utc_now, onupdate=utc_now, nullable=False)
    completed_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    auth_cleanup_completed: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    lease_token: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    lease_until: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True, index=True)


class AccountClaimItem(Base):
    __tablename__ = "account_claim_items"
    __table_args__ = (
        UniqueConstraint("claim_id", "resource_type", "resource_id", name="uq_account_claim_items_resource"),
        CheckConstraint(
            "status IN ('pending', 'transferred', 'skipped', 'conflict')",
            name="ck_account_claim_items_status",
        ),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    claim_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("account_claims.id", ondelete="CASCADE"), nullable=False,
    )
    resource_type: Mapped[str] = mapped_column(String(64), nullable=False)
    resource_id: Mapped[str] = mapped_column(String(128), nullable=False)
    source_owner_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("user_principals.id", ondelete="RESTRICT"), nullable=False,
    )
    target_owner_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("user_principals.id", ondelete="RESTRICT"), nullable=False,
    )
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="pending", server_default="pending")
    expected_hash: Mapped[str | None] = mapped_column(String(64), nullable=True)
    before_ref: Mapped[str | None] = mapped_column(Text, nullable=True)
    after_ref: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utc_now, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utc_now, onupdate=utc_now, nullable=False)


class AuthInbox(Base):
    __tablename__ = "auth_inbox"
    __table_args__ = (
        CheckConstraint("status IN ('processed', 'rejected')", name="ck_auth_inbox_status"),
        Index("ix_auth_inbox_claim_id", "claim_id"),
    )

    event_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    authorization_id: Mapped[str] = mapped_column(String(128), unique=True, nullable=False)
    claim_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("account_claims.id", ondelete="RESTRICT"), nullable=False,
    )
    payload_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="processed", server_default="processed")
    received_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utc_now, nullable=False)
    processed_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utc_now, nullable=False)


class AccountDeletion(Base):
    __tablename__ = "account_deletions"
    __table_args__ = (
        CheckConstraint(
            "status IN ('pending', 'processing', 'files_pending', 'retryable', 'manual_review', 'completed', 'cancelled')",
            name="ck_account_deletions_status",
        ),
        Index("ix_account_deletions_status_created", "status", "created_at"),
        Index(
            "uq_account_deletions_one_active", "principal_id", unique=True,
            postgresql_where=text("status NOT IN ('completed', 'cancelled')"),
        ),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    principal_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("user_principals.id", ondelete="RESTRICT"), nullable=False,
    )
    principal_version: Mapped[int] = mapped_column(nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="pending", server_default="pending")
    error_code: Mapped[str | None] = mapped_column(String(80), nullable=True)
    pending_files_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    auth_cleanup_completed: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utc_now, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utc_now, onupdate=utc_now, nullable=False)
    completed_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    lease_token: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    lease_until: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True, index=True)
