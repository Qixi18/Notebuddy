"""已校验主体的后端登记（ADR-0020）。

与 Better Auth 的用户表**不是**同一张表：Gateway 拥有认证身份，Backend 只保存
它需要引用主体的最小信息（id / kind / 生命周期状态）。按规划 §4.1，
Gateway 在首次业务请求前通过可信接口幂等初始化本表。
"""

from __future__ import annotations

from datetime import date, datetime

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
    ForeignKey,
    Index,
    Integer,
    String,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.database import Base
from app.db.model_utils import utc_now


class UserPrincipal(Base):
    """经 Gateway 签名校验的主体。

    `id` 是 Better Auth 的不透明字符串标识，**不假设 UUID**。
    `status` 供认领/注销状态机使用：`active` → `frozen`（冻结写入）→ `retired`。
    """

    __tablename__ = "user_principals"
    __table_args__ = (
        CheckConstraint("kind IN ('user', 'anonymous')", name="ck_user_principals_kind"),
        CheckConstraint(
            "status IN ('active', 'frozen', 'retired')", name="ck_user_principals_status"
        ),
        CheckConstraint("role IN ('user', 'admin')", name="ck_user_principals_role"),
        CheckConstraint("status_version > 0", name="ck_user_principals_status_version"),
        Index("ix_user_principals_status", "status"),
    )

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    kind: Mapped[str] = mapped_column(String(16), nullable=False, default="user")
    role: Mapped[str] = mapped_column(String(16), nullable=False, default="user", server_default="user")
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="active")
    status_version: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    display_name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    last_seen_at: Mapped[datetime] = mapped_column(default=utc_now)


class UserSystemPolicy(Base):
    """Single-row defaults for anonymous and registered account limits."""

    __tablename__ = "user_system_policies"
    __table_args__ = (
        CheckConstraint("id = 1", name="ck_user_system_policies_singleton"),
        CheckConstraint("anonymous_retention_days > 0", name="ck_user_system_policies_retention"),
        CheckConstraint("anonymous_daily_ai_calls >= 0", name="ck_user_system_policies_anon_calls"),
        CheckConstraint("registered_daily_ai_calls >= 0", name="ck_user_system_policies_user_calls"),
        CheckConstraint("anonymous_storage_bytes >= 0", name="ck_user_system_policies_anon_storage"),
        CheckConstraint("registered_storage_bytes >= 0", name="ck_user_system_policies_user_storage"),
        CheckConstraint("global_worker_concurrency > 0", name="ck_user_system_policies_global_worker_concurrency"),
        CheckConstraint("per_principal_worker_concurrency > 0", name="ck_user_system_policies_principal_worker_concurrency"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, default=1)
    allow_anonymous: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    anonymous_retention_days: Mapped[int] = mapped_column(Integer, nullable=False, default=90, server_default="90")
    anonymous_daily_ai_calls: Mapped[int] = mapped_column(Integer, nullable=False, default=50, server_default="50")
    anonymous_storage_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False, default=536870912, server_default="536870912")
    registered_daily_ai_calls: Mapped[int] = mapped_column(Integer, nullable=False, default=500, server_default="500")
    registered_storage_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False, default=10737418240, server_default="10737418240")
    global_worker_concurrency: Mapped[int] = mapped_column(Integer, nullable=False, default=8, server_default="8")
    per_principal_worker_concurrency: Mapped[int] = mapped_column(Integer, nullable=False, default=2, server_default="2")
    updated_at: Mapped[datetime] = mapped_column(default=utc_now, onupdate=utc_now, nullable=False)


class UserDailyUsage(Base):
    __tablename__ = "user_daily_usage"
    __table_args__ = (Index("ix_user_daily_usage_day", "usage_day"),)

    principal_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("user_principals.id", ondelete="CASCADE"), primary_key=True,
    )
    usage_day: Mapped[date] = mapped_column(Date, primary_key=True)
    ai_calls: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    updated_at: Mapped[datetime] = mapped_column(default=utc_now, onupdate=utc_now, nullable=False)
