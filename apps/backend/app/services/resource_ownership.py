"""文件类资源的归属解析（ADR-0021）。

附件与资产不是"根对象"：它们的归属由链接行推导。
- NotebookAttachment → Notebook → （自身 owner 或所属课程 owner）
- Asset → NotebookAsset 链接 → Notebook；或 → Material → Course
未归属（找不到任何 owner）的资产在多用户模式下**拒绝访问**。
"""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.ownership import notebook_owner_id
from app.db.models import Course, Material, Notebook, NotebookAsset, NotebookAttachment
from app.services.errors import ResourceNotFoundError


def attachment_notebook_id(db: Session, attachment_id: str) -> str | None:
    row = db.get(NotebookAttachment, attachment_id)
    return row.notebook_id if row is not None else None


def asset_owner_ids(db: Session, asset_id: str) -> set[str]:
    """汇总该资产在各归属路径上的 owner id 集合。"""
    owners: set[str] = set()
    linked_notebooks = db.scalars(
        select(Notebook)
        .join(NotebookAsset, NotebookAsset.notebook_id == Notebook.id)
        .where(NotebookAsset.asset_id == asset_id)
    ).all()
    for notebook in linked_notebooks:
        owner_id = notebook_owner_id(db, notebook)
        if owner_id:
            owners.add(owner_id)
    materials = db.scalars(select(Material).where(Material.asset_id == asset_id)).all()
    for material in materials:
        if material.course_id is None:
            continue
        course = db.get(Course, material.course_id)
        if course is not None and course.owner_id:
            owners.add(course.owner_id)
    return owners


def asset_visible_to(db: Session, asset_id: str, owner_id: str | None) -> bool:
    """owner_id 为 None（单机模式）时不限制；多用户模式下必须命中归属。"""
    if owner_id is None:
        return True
    return owner_id in asset_owner_ids(db, asset_id)


def require_visible_assets(
    db: Session, asset_ids: list[str], owner_id: str | None
) -> None:
    """校验请求体里客户端自带的资产 id 列表（如生成任务的 asset_ids）。

    请求体里的 id 不受路由守卫约束，必须逐个核对归属，否则会把别人的资料
    纳入生成流程（ADR-0021 决定 2）。
    """
    if owner_id is None:
        return
    for asset_id in asset_ids:
        if not asset_visible_to(db, asset_id, owner_id):
            raise ResourceNotFoundError(404, "resource not found")
