"""已校验主体的后端登记（ADR-0020）。

与 Better Auth 的用户表**不是**同一张表：Gateway 拥有认证身份，Backend 只保存
它需要引用主体的最小信息（id / kind / 生命周期状态）。按规划 §4.1，
Gateway 在首次业务请求前通过可信接口幂等初始化本表。
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import CheckConstraint, Index, Integer, String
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
        CheckConstraint("status_version > 0", name="ck_user_principals_status_version"),
        Index("ix_user_principals_status", "status"),
    )

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    kind: Mapped[str] = mapped_column(String(16), nullable=False, default="user")
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="active")
    status_version: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    display_name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    last_seen_at: Mapped[datetime] = mapped_column(default=utc_now)
