"""Atomic per-principal request quotas and storage accounting."""

from __future__ import annotations

from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from app.db.identity_models import UserDailyUsage, UserPrincipal, UserSystemPolicy
from app.services.errors import ApplicationError


def reserve_ai_request(db: Session, principal: UserPrincipal) -> tuple[bool, int, int]:
    policy = db.get(UserSystemPolicy, 1)
    if policy is None:
        return False, 0, 0
    limit = policy.anonymous_daily_ai_calls if principal.kind == "anonymous" else policy.registered_daily_ai_calls
    now = datetime.now(UTC)
    day = now.date()
    if limit <= 0:
        current = db.scalar(select(UserDailyUsage.ai_calls).where(
            UserDailyUsage.principal_id == principal.id, UserDailyUsage.usage_day == day,
        )) or 0
        db.rollback()
        return False, current, limit
    dialect = db.get_bind().dialect.name
    insert = sqlite_insert if dialect == "sqlite" else pg_insert
    statement = insert(UserDailyUsage).values(
        principal_id=principal.id, usage_day=day, ai_calls=1, updated_at=now,
    ).on_conflict_do_update(
        index_elements=[UserDailyUsage.principal_id, UserDailyUsage.usage_day],
        set_={"ai_calls": UserDailyUsage.ai_calls + 1, "updated_at": now},
        where=UserDailyUsage.ai_calls < limit,
    ).returning(UserDailyUsage.ai_calls)
    count = db.scalar(statement)
    if count is not None:
        db.commit()
        return True, count, limit
    current = db.scalar(select(UserDailyUsage.ai_calls).where(
        UserDailyUsage.principal_id == principal.id, UserDailyUsage.usage_day == day,
    )) or 0
    db.rollback()
    return False, current, limit


def storage_usage_bytes(db: Session, principal_id: str) -> int:
    """Sum distinct live Assets linked to the principal's owned notebooks."""
    from sqlalchemy import func, or_, select

    from app.db.models import (
        Asset,
        Course,
        Material,
        Notebook,
        NotebookAsset,
        NotebookAttachment,
        NotebookCoverAsset,
        NotebookRevisionAsset,
    )

    owned_assets = select(NotebookAsset.asset_id).join(
        Notebook, Notebook.id == NotebookAsset.notebook_id,
    ).outerjoin(Course, Course.id == Notebook.course_id).where(
        NotebookAsset.detached_at.is_(None),
        or_(Notebook.owner_id == principal_id, Course.owner_id == principal_id),
    ).union(
        select(NotebookCoverAsset.asset_id).join(Notebook, Notebook.id == NotebookCoverAsset.notebook_id)
        .outerjoin(Course, Course.id == Notebook.course_id)
        .where(or_(Notebook.owner_id == principal_id, Course.owner_id == principal_id)),
        select(NotebookRevisionAsset.asset_id).join(Notebook, Notebook.id == NotebookRevisionAsset.notebook_id)
        .outerjoin(Course, Course.id == Notebook.course_id)
        .where(or_(Notebook.owner_id == principal_id, Course.owner_id == principal_id)),
        select(Material.asset_id).join(Notebook, Notebook.id == Material.notebook_id)
        .outerjoin(Course, Course.id == Notebook.course_id)
        .where(Material.asset_id.is_not(None), or_(Notebook.owner_id == principal_id, Course.owner_id == principal_id)),
    )
    asset_bytes = db.scalar(select(func.coalesce(func.sum(Asset.byte_size), 0)).where(
        Asset.id.in_(owned_assets),
    )) or 0
    legacy_attachment_bytes = db.scalar(select(func.coalesce(func.sum(NotebookAttachment.size_bytes), 0))
        .select_from(NotebookAttachment).join(Notebook, Notebook.id == NotebookAttachment.notebook_id)
        .outerjoin(Course, Course.id == Notebook.course_id)
        .where(NotebookAttachment.asset_id.is_(None),
               or_(Notebook.owner_id == principal_id, Course.owner_id == principal_id))) or 0
    return int(asset_bytes) + int(legacy_attachment_bytes)


def assert_storage_quota(db: Session, principal_id: str | None, additional_bytes: int) -> None:
    if principal_id is None:
        return
    principal = db.scalar(select(UserPrincipal).where(UserPrincipal.id == principal_id).with_for_update())
    policy = db.get(UserSystemPolicy, 1)
    if principal is None or policy is None:
        raise ApplicationError(503, "account storage policy is unavailable")
    if principal.status != "active":
        raise ApplicationError(403, "account is not active")
    limit = policy.anonymous_storage_bytes if principal.kind == "anonymous" else policy.registered_storage_bytes
    used = storage_usage_bytes(db, principal_id)
    if used + max(0, additional_bytes) > limit:
        raise ApplicationError(413, "account storage limit would be exceeded")


def assert_notebook_storage_quota(db: Session, notebook_id: str, additional_bytes: int) -> None:
    from app.db.models import Course, Notebook

    notebook = db.get(Notebook, notebook_id)
    course = db.get(Course, notebook.course_id) if notebook and notebook.course_id else None
    owner_id = notebook.owner_id if notebook and notebook.owner_id else course.owner_id if course else None
    assert_storage_quota(db, owner_id, additional_bytes)
