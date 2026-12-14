"""User-owned profile media and encrypted model provider credentials."""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    String,
    UniqueConstraint,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.database import Base
from app.db.model_utils import UTCDateTime, new_id, utc_now


class UserAIProvider(Base):
    __tablename__ = "user_ai_providers"
    __table_args__ = (
        CheckConstraint("provider_type IN ('openai', 'deepseek')", name="ck_user_ai_providers_type"),
        CheckConstraint("length(api_key_nonce) = 12", name="ck_user_ai_providers_nonce"),
        CheckConstraint("length(api_key_ciphertext) >= 16", name="ck_user_ai_providers_ciphertext"),
        CheckConstraint("NOT is_default OR is_enabled", name="ck_user_ai_providers_default_enabled"),
        UniqueConstraint("owner_id", "provider_type", name="uq_user_ai_providers_owner_type"),
        Index(
            "uq_user_ai_providers_one_default", "owner_id", unique=True,
            postgresql_where=text("is_default IS TRUE"),
        ),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    owner_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("user_principals.id", ondelete="CASCADE"), nullable=False, index=True,
    )
    provider_type: Mapped[str] = mapped_column(String(16), nullable=False)
    model: Mapped[str] = mapped_column(String(120), nullable=False)
    api_key_ciphertext: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    api_key_nonce: Mapped[bytes] = mapped_column(LargeBinary(12), nullable=False)
    key_version: Mapped[str] = mapped_column(String(24), nullable=False)
    is_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default="true")
    is_default: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default="true")
    last_tested_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utc_now, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utc_now, onupdate=utc_now, nullable=False)


class UserProfileAvatar(Base):
    __tablename__ = "user_profile_avatars"
    __table_args__ = (
        CheckConstraint("byte_size > 0 AND byte_size <= 524288", name="ck_user_profile_avatar_size"),
        CheckConstraint("mime_type = 'image/webp'", name="ck_user_profile_avatar_mime"),
        UniqueConstraint("storage_key", name="uq_user_profile_avatar_storage_key"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    owner_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("user_principals.id", ondelete="CASCADE"), nullable=False, unique=True,
    )
    storage_key: Mapped[str] = mapped_column(String(80), nullable=False)
    mime_type: Mapped[str] = mapped_column(String(32), nullable=False, default="image/webp")
    byte_size: Mapped[int] = mapped_column(Integer, nullable=False)
    sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utc_now, onupdate=utc_now, nullable=False)
