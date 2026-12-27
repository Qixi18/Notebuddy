"""Unified course resource library services: dedup/reuse, batch linking, folders, tags, versions, search."""

from __future__ import annotations

import json

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.core.ownership import current_owner_id
from app.db.models import (
    Asset,
    AssetTag,
    AssetVersion,
    Course,
    CourseAsset,
    DocumentChunk,
    DocumentParseRun,
    Material,
    Notebook,
    NotebookAsset,
    NotebookSection,
    ResourceFolder,
    ResourceTag,
    utc_now,
)
from app.document_processing.ir import QualityReport
from app.document_processing.service import current_run, latest_run
from app.services.course_scope import (
    ensure_course_asset,
    materials_for_course,
    notebook_ids_for_course,
)
from app.services.errors import ApplicationError
from app.services.resource_ownership import asset_visible_to, require_visible_assets
from app.services.resource_scopes import require_course, require_notebook


def check_duplicate_asset(db: Session, *, sha256: str) -> dict:
    """User-scoped SHA-256 deduplication lookup across active ready assets."""
    owner_id = current_owner_id()
    cleaned = sha256.strip().lower()
    if len(cleaned) != 64:
        raise ApplicationError(422, "无效的 SHA-256 摘要")
    query = select(Asset).where(
        Asset.sha256 == cleaned,
        Asset.state == "ready",
        Asset.deleted_at.is_(None),
    )
    asset = next((a for a in db.scalars(query.where(Asset.media_type == "document")
                  .order_by(Asset.created_at.desc())) if asset_visible_to(db, a.id, owner_id)), None)
    if asset is None:
        return {"duplicate": False, "asset": None}
    material = db.scalar(
        select(Material).where(
            or_(Material.asset_id == asset.id, Material.id == asset.id),
            Material.deleted_at.is_(None),
        ).limit(1)
    )
    if not material:
        return {"duplicate": False, "asset": None}
    run = current_run(db, asset.id)
    return {
        "duplicate": True,
        "asset": {
            "id": asset.id,
            "material_id": material.id if material else None,
            "original_name": asset.original_name,
            "byte_size": asset.byte_size,
            "media_type": asset.media_type,
            "page_count": material.page_count if material else None,
            "parse_status": run.status if run else (material.status if material else None),
            "created_at": asset.created_at,
        },
    }


def list_course_resources(
    db: Session,
    course_id: str,
    *,
    folder_id: str | None = None,
    tag_id: str | None = None,
    query_text: str | None = None,
) -> dict:
    """Return unified course resource items, folders, and tags."""
    require_course(db, course_id)
    materials = materials_for_course(db, course_id)
    folders = list(db.scalars(
        select(ResourceFolder)
        .where(ResourceFolder.course_id == course_id)
        .order_by(ResourceFolder.sort_order, ResourceFolder.created_at)
    ).all())
    tags = list(db.scalars(
        select(ResourceTag)
        .where(ResourceTag.course_id == course_id)
        .order_by(ResourceTag.name)
    ).all())

    course_asset_map = {
        ca.asset_id: ca
        for ca in db.scalars(
            select(CourseAsset).where(
                CourseAsset.course_id == course_id,
                CourseAsset.detached_at.is_(None),
            )
        ).all()
    }

    asset_ids = [m.asset_id or m.id for m in materials]
    tag_map: dict[str, list[dict]] = {}
    if asset_ids:
        rows = db.execute(
            select(AssetTag.asset_id, ResourceTag.id, ResourceTag.name, ResourceTag.color_key)
            .join(ResourceTag, ResourceTag.id == AssetTag.tag_id)
            .where(AssetTag.asset_id.in_(asset_ids), ResourceTag.course_id == course_id)
        ).all()
        for aid, tid, tname, tcolor in rows:
            tag_map.setdefault(aid, []).append({"id": tid, "name": tname, "color_key": tcolor})

    items: list[dict] = []
    q_lower = (query_text or "").strip().lower()
    for material in materials:
        aid = material.asset_id or material.id
        ca = course_asset_map.get(aid)
        item_folder_id = ca.folder_id if ca else None
        item_tags = tag_map.get(aid, [])
        if folder_id and item_folder_id != folder_id:
            continue
        if tag_id and not any(t["id"] == tag_id for t in item_tags):
            continue
        display_name = (ca.display_name if ca and ca.display_name else None) or material.lecture_title or material.original_filename
        if q_lower and q_lower not in display_name.lower() and q_lower not in material.original_filename.lower():
            continue

        run = current_run(db, aid)
        latest = run or latest_run(db, aid)
        quality = QualityReport.from_dict(json.loads(run.quality_json or "{}")) if run else None
        linked_rows = db.execute(
            select(Notebook.id, Notebook.title)
            .join(NotebookAsset, NotebookAsset.notebook_id == Notebook.id)
            .where(
                NotebookAsset.asset_id == aid,
                NotebookAsset.detached_at.is_(None),
                Notebook.deleted_at.is_(None),
            )
            .order_by(Notebook.updated_at.desc())
        ).all()
        version = db.scalar(select(AssetVersion).where(AssetVersion.asset_id == aid))
        root = version.parent_asset_id if version else aid
        versions_count = db.scalar(select(func.count(AssetVersion.id)).where(
            AssetVersion.parent_asset_id == root)) + 1

        items.append({
            "id": material.id,
            "asset_id": aid,
            "title": display_name,
            "filename": material.original_filename,
            "media_type": material.media_type,
            "status": material.status,
            "size_bytes": material.size_bytes,
            "page_count": material.page_count,
            "folder_id": item_folder_id,
            "tags": item_tags,
            "version_count": int(versions_count),
            "version_number": version.version_number if version else 1,
            "family": root,
            "linked_notebooks": [{"id": r.id, "title": r.title} for r in linked_rows],
            "parse_run_id": run.id if run else (latest.id if latest else None),
            "quality_status": run.quality_status if run else None,
            "generation_allowed": quality.generation_allowed if quality else False,
            "quality_issues": [
                {
                    "code": issue.code,
                    "severity": issue.severity,
                    "message": issue.message,
                    "page_numbers": issue.page_numbers,
                    "retry_hint": issue.retry_hint,
                }
                for issue in (quality.issues if quality else [])
            ],
            "download_url": f"/api/v1/materials/{material.id}/download",
            "created_at": material.created_at,
        })

    return {
        "course_id": course_id,
        "folders": [
            {"id": f.id, "name": f.name, "parent_id": f.parent_id, "sort_order": f.sort_order}
            for f in folders
        ],
        "tags": [
            {"id": t.id, "name": t.name, "color_key": t.color_key}
            for t in tags
        ],
        "items": items,
    }


def _lock_active_course(db: Session, course_id: str) -> None:
    course = require_course(db, course_id)
    # Hold a shared lock until commit so a concurrent soft delete cannot win
    # between checking the destination and writing the link or metadata.
    if db.scalar(select(Course.id).where(
        Course.id == course_id, Course.owner_id == course.owner_id, Course.deleted_at.is_(None),
    ).with_for_update(read=True)) is None:
        raise ApplicationError(404, "课程不存在")


def _active_asset(db: Session, asset_id: str) -> Asset:
    require_visible_assets(db, [asset_id], current_owner_id())
    asset = db.scalar(select(Asset).where(
        Asset.id == asset_id, Asset.deleted_at.is_(None),
    ).with_for_update(read=True))
    if asset is None:
        raise ApplicationError(404, "资料资产不存在")
    return asset


def link_assets_to_notebook_batch(
    db: Session,
    notebook_id: str,
    asset_ids: list[str],
) -> dict:
    book = require_notebook(db, notebook_id)
    db.refresh(book, with_for_update=True)
    require_notebook(db, notebook_id)
    asset_ids = list(dict.fromkeys(asset_ids))
    require_visible_assets(db, asset_ids, current_owner_id())
    linked: list[str] = []
    now = utc_now()
    for raw_id in asset_ids:
        asset = db.get(Asset, raw_id)
        if asset is None:
            mat = db.get(Material, raw_id)
            if mat is not None:
                asset = db.get(Asset, mat.asset_id or mat.id)
        if asset is None or asset.deleted_at is not None:
            raise ApplicationError(404, "资料不存在")
        existing = db.scalar(
            select(NotebookAsset).where(
                NotebookAsset.notebook_id == notebook_id,
                NotebookAsset.asset_id == asset.id,
                NotebookAsset.role == "source_material",
            )
        )
        if existing is None:
            db.add(NotebookAsset(
                notebook_id=notebook_id,
                asset_id=asset.id,
                role="source_material",
                is_owner=False,
                created_at=now,
            ))
        elif existing.detached_at is not None:
            existing.detached_at = None
        linked.append(asset.id)
    db.commit()
    return {"notebook_id": notebook_id, "linked_asset_ids": linked, "count": len(linked)}


def link_asset_to_course(
    db: Session,
    course_id: str,
    asset_id: str,
    *,
    display_name: str | None = None,
    folder_id: str | None = None,
) -> dict:
    _lock_active_course(db, course_id)
    asset = _active_asset(db, asset_id)
    if folder_id and not db.scalar(select(ResourceFolder.id).where(
            ResourceFolder.id == folder_id, ResourceFolder.course_id == course_id)):
        raise ApplicationError(404, "目标文件夹不存在")
    link = ensure_course_asset(db, course_id, asset.id, display_name=display_name, folder_id=folder_id)
    db.commit()
    return {
        "course_id": course_id,
        "asset_id": asset.id,
        "display_name": link.display_name or asset.original_name,
        "folder_id": link.folder_id,
    }


def update_course_resource_meta(
    db: Session,
    course_id: str,
    asset_id: str,
    *,
    display_name: str | None = None,
    folder_id: str | None = None,
    clear_folder: bool = False,
) -> dict:
    _lock_active_course(db, course_id)
    _active_asset(db, asset_id)
    link = ensure_course_asset(db, course_id, asset_id)
    if display_name is not None and display_name.strip():
        link.display_name = display_name.strip()[:255]
    if clear_folder:
        link.folder_id = None
    elif folder_id is not None:
        folder = db.get(ResourceFolder, folder_id)
        if folder is None or folder.course_id != course_id:
            raise ApplicationError(404, "目标文件夹不存在")
        link.folder_id = folder.id
    db.commit()
    return {
        "course_id": course_id,
        "asset_id": asset_id,
        "display_name": link.display_name,
        "folder_id": link.folder_id,
    }


def create_folder(db: Session, course_id: str, *, name: str, parent_id: str | None = None) -> dict:
    _lock_active_course(db, course_id)
    if parent_id is not None and db.scalar(select(ResourceFolder.id).where(
        ResourceFolder.id == parent_id, ResourceFolder.course_id == course_id,
    ).with_for_update(read=True)) is None:
        raise ApplicationError(404, "父文件夹不存在")
    cleaned = name.strip()
    if not cleaned:
        raise ApplicationError(422, "文件夹名称不能为空")
    folder = ResourceFolder(course_id=course_id, name=cleaned[:120], parent_id=parent_id)
    db.add(folder)
    db.commit()
    db.refresh(folder)
    return {"id": folder.id, "course_id": folder.course_id, "name": folder.name, "parent_id": folder.parent_id}


def delete_folder(db: Session, course_id: str, folder_id: str) -> dict:
    _lock_active_course(db, course_id)
    folder = db.get(ResourceFolder, folder_id)
    if folder is None or folder.course_id != course_id:
        raise ApplicationError(404, "文件夹不存在")
    db.delete(folder)
    db.commit()
    return {"deleted": True, "folder_id": folder_id}


def create_tag(db: Session, course_id: str, *, name: str, color_key: str = "sage") -> dict:
    _lock_active_course(db, course_id)
    cleaned = name.strip()
    if not cleaned:
        raise ApplicationError(422, "标签名称不能为空")
    existing = db.scalar(
        select(ResourceTag).where(ResourceTag.course_id == course_id, ResourceTag.name == cleaned)
    )
    if existing is not None:
        return {"id": existing.id, "name": existing.name, "color_key": existing.color_key}
    tag = ResourceTag(course_id=course_id, name=cleaned[:60], color_key=color_key)
    db.add(tag)
    db.commit()
    db.refresh(tag)
    return {"id": tag.id, "name": tag.name, "color_key": tag.color_key}


def set_asset_tags(db: Session, course_id: str, asset_id: str, tag_ids: list[str]) -> dict:
    _lock_active_course(db, course_id)
    _active_asset(db, asset_id)
    valid_tags = set(db.scalars(
        select(ResourceTag.id).where(ResourceTag.course_id == course_id, ResourceTag.id.in_(tag_ids))
    ).all()) if tag_ids else set()
    existing = list(db.scalars(select(AssetTag).where(AssetTag.asset_id == asset_id, AssetTag.tag_id.in_(select(ResourceTag.id).where(ResourceTag.course_id == course_id)))).all())
    for row in existing:
        if row.tag_id not in valid_tags:
            db.delete(row)
    current_ids = {row.tag_id for row in existing}
    for tid in valid_tags - current_ids:
        db.add(AssetTag(asset_id=asset_id, tag_id=tid))
    db.commit()
    return {"asset_id": asset_id, "tag_ids": sorted(valid_tags)}


def search_course_content(db: Session, course_id: str, *, query: str, limit: int = 30) -> dict:
    """Unified full-text search across course notebooks (sections) and parsed material chunks."""
    require_course(db, course_id)
    q = query.strip()
    if not q:
        return {"query": "", "notebook_hits": [], "material_hits": []}
    pattern = f"%{q}%"

    nb_ids = notebook_ids_for_course(db, course_id, include_deleted=False)
    notebook_hits: list[dict] = []
    if nb_ids:
        rows = db.execute(
            select(NotebookSection, Notebook.title)
            .join(Notebook, Notebook.id == NotebookSection.notebook_id)
            .where(
                NotebookSection.notebook_id.in_(nb_ids),
                or_(
                    NotebookSection.heading.ilike(pattern),
                    NotebookSection.text.ilike(pattern),
                ),
            )
            .limit(limit)
        ).all()
        for sec, nb_title in rows:
            snippet = (sec.text or "")[:180]
            notebook_hits.append({
                "notebook_id": sec.notebook_id,
                "notebook_title": nb_title,
                "section_id": sec.id,
                "block_id": sec.block_id,
                "heading": sec.heading,
                "snippet": snippet,
            })

    materials = materials_for_course(db, course_id)
    asset_map = {m.asset_id or m.id: m for m in materials}
    material_hits: list[dict] = []
    if asset_map:
        run_ids = list(db.scalars(
            select(DocumentParseRun.id).where(
                DocumentParseRun.asset_id.in_(list(asset_map.keys())),
                DocumentParseRun.is_current.is_(True),
            )
        ).all())
        if run_ids:
            chunks = db.scalars(
                select(DocumentChunk)
                .where(
                    DocumentChunk.parse_run_id.in_(run_ids),
                    DocumentChunk.text.ilike(pattern),
                )
                .limit(limit)
            ).all()
            run_to_asset = dict(db.execute(
                select(DocumentParseRun.id, DocumentParseRun.asset_id)
                .where(DocumentParseRun.id.in_(run_ids))
            ).all())
            for chunk in chunks:
                aid = run_to_asset.get(chunk.parse_run_id)
                mat = asset_map.get(aid) if aid else None
                material_hits.append({
                    "asset_id": aid,
                    "material_id": mat.id if mat else None,
                    "filename": mat.original_filename if mat else "",
                    "page_start": chunk.page_start,
                    "page_end": chunk.page_end,
                    "snippet": (chunk.text or "")[:200],
                })

    return {
        "query": q,
        "notebook_hits": notebook_hits,
        "material_hits": material_hits,
    }


def register_version(db: Session, course_id: str, parent_id: str, asset_id: str) -> dict:
    _lock_active_course(db, course_id)
    require_visible_assets(db, [parent_id, asset_id], current_owner_id())
    available = {m.asset_id or m.id for m in materials_for_course(db, course_id)}
    if parent_id == asset_id or not {parent_id, asset_id} <= available:
        raise ApplicationError(422, "请选择本课程的两份不同文件")
    assets = {a.id: a for a in db.scalars(select(Asset).where(
        Asset.id.in_([parent_id, asset_id]), Asset.deleted_at.is_(None),
    ).order_by(Asset.id).with_for_update())}
    if len(assets) != 2 or assets[asset_id].state != "ready":
        raise ApplicationError(409, "文件尚未就绪")
    if db.scalar(select(AssetVersion.id).where(or_(AssetVersion.asset_id == asset_id,
                                                   AssetVersion.parent_asset_id == asset_id))):
        raise ApplicationError(409, "文件已有版本记录")
    previous = db.scalar(select(AssetVersion).where(AssetVersion.asset_id == parent_id))
    root = previous.parent_asset_id if previous else parent_id
    if root not in assets and db.scalar(select(Asset.id).where(
        Asset.id == root, Asset.deleted_at.is_(None),
    ).with_for_update()) is None:
        raise ApplicationError(404, "资料资产不存在")
    number = (db.scalar(select(func.max(AssetVersion.version_number)).where(
        AssetVersion.parent_asset_id == root)) or 1) + 1
    db.add(AssetVersion(asset_id=asset_id, parent_asset_id=root, version_number=number))
    db.commit()
    return {"version": number}
