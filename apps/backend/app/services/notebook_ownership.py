"""Notebook 归属过滤的查询实现（ADR-0021）。

路由层不得直接访问数据库（架构边界测试），因此把按主体过滤的 SQL/ORM 逻辑放在这里。
"""

from __future__ import annotations

from sqlalchemy.orm import Session

from app.core.ownership import notebook_owner_id
from app.db.models import Notebook


def filter_visible(
    db: Session, books: list[Notebook], owner_id: str | None
) -> list[Notebook]:
    """按主体过滤列表；owner_id 为 None（单机模式）时原样返回。"""
    if owner_id is None:
        return books
    return [book for book in books if notebook_owner_id(db, book) == owner_id]


def filter_owned_ids(db: Session, notebook_ids: list[str], owner_id: str | None) -> list[str]:
    """把批量操作的目标收窄为本人可见的 id；None 模式原样返回。"""
    if owner_id is None:
        return notebook_ids
    owned: list[str] = []
    for notebook_id in notebook_ids:
        book = db.get(Notebook, notebook_id)
        if book is not None and notebook_owner_id(db, book) == owner_id:
            owned.append(notebook_id)
    return owned
