"""文件类资源的归属解析（ADR-0021）。

附件与资产不是"根对象"：它们的归属由链接行推导。
- NotebookAttachment → Notebook → （自身 owner 或所属课程 owner）
- Asset → 活动 NotebookAsset / NotebookAttachment → Notebook；或 → Material → owner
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


def _notebook_owner_paths(db: Session, notebook: Notebook | None) -> set[str | None]:
    if notebook is None:
        return {None}
    owners = {notebook_owner_id(db, notebook)}
    if notebook.course_id is not None:
        course = db.get(Course, notebook.course_id)
        owners.add(course.owner_id if course is not None else None)
    return owners


def asset_owner_ids(db: Session, asset_id: str) -> set[str | None]:
    """汇总资产各活动归属路径；None 表示存在无法判定的路径。"""
    owners: set[str | None] = set()
    linked_notebooks = db.scalars(
        select(Notebook)
        .join(NotebookAsset, NotebookAsset.notebook_id == Notebook.id)
        .where(
            NotebookAsset.asset_id == asset_id,
            NotebookAsset.detached_at.is_(None),
        )
    ).all()
    for notebook in linked_notebooks:
        owners.update(_notebook_owner_paths(db, notebook))
    attachments = db.scalars(
        select(NotebookAttachment).where(NotebookAttachment.asset_id == asset_id)
    ).all()
    for attachment in attachments:
        notebook = db.get(Notebook, attachment.notebook_id)
        owners.update(_notebook_owner_paths(db, notebook))
        if attachment.course_id is not None:
            course = db.get(Course, attachment.course_id)
            owners.add(course.owner_id if course is not None else None)
    materials = db.scalars(select(Material).where(Material.asset_id == asset_id)).all()
    for material in materials:
        if material.notebook_id is not None:
            owners.update(_notebook_owner_paths(db, db.get(Notebook, material.notebook_id)))
        if material.course_id is not None:
            course = db.get(Course, material.course_id)
            owners.add(course.owner_id if course is not None else None)
        if material.notebook_id is None and material.course_id is None:
            owners.add(None)
    return owners


def asset_visible_to(db: Session, asset_id: str, owner_id: str | None) -> bool:
    """单机模式不限制；多用户模式下所有活动归属路径必须唯一且一致。"""
    if owner_id is None:
        return True
    return asset_owner_ids(db, asset_id) == {owner_id}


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
