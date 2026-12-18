"""AI 画布数据模型。

一份画布 = 一棵节点树 = 一个学习主题，整棵树（节点/对话/笔记/视图）作为一个 JSON 聚合存储：
画布内部不做跨节点查询，整体读写最简单，也便于一次事务保存。
"""
from __future__ import annotations

from datetime import datetime

from sqlalchemy import ForeignKey, String, Text, Index
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.database import Base
from app.db.model_utils import new_id, utc_now


class AiCanvas(Base):
    __tablename__ = "ai_canvases"
    __table_args__ = (
        Index("ix_ai_canvases_owner_updated", "owner_id", "updated_at"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    owner_id: Mapped[str] = mapped_column(
        ForeignKey("user_principals.id", ondelete="CASCADE"), nullable=False, index=True,
    )
    title: Mapped[str] = mapped_column(String(200), nullable=False, default="未命名画布")
    # data_json: { nodes, chats, note, noteUpdatedAt, view }
    data_json: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(default=utc_now, onupdate=utc_now)
