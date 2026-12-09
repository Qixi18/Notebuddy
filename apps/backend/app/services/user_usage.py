"""Atomic per-principal request quotas and storage accounting."""

from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path
from stat import S_ISREG

from sqlalchemy import and_, func, or_, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from app.core.config import settings
from app.db.account_models import AccountClaim, AccountClaimItem
from app.db.checkpoint import validate_original_name
from app.db.identity_models import UserDailyUsage, UserPrincipal, UserSystemPolicy
from app.services.errors import ApplicationError


def reserve_ai_request(db: Session, principal: UserPrincipal, *, commit: bool = True) -> tuple[bool, int, int]:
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
        if commit:
            db.rollback()
        return False, current, limit
    statement = pg_insert(UserDailyUsage).values(
        principal_id=principal.id, usage_day=day, ai_calls=1, updated_at=now,
    ).on_conflict_do_update(
        index_elements=[UserDailyUsage.principal_id, UserDailyUsage.usage_day],
        set_={"ai_calls": UserDailyUsage.ai_calls + 1, "updated_at": now},
        where=UserDailyUsage.ai_calls < limit,
    ).returning(UserDailyUsage.ai_calls)
    count = db.scalar(statement)
    if count is not None:
        if commit:
            db.commit()
        return True, count, limit
    current = db.scalar(select(UserDailyUsage.ai_calls).where(
        UserDailyUsage.principal_id == principal.id, UserDailyUsage.usage_day == day,
    )) or 0
    if commit:
        db.rollback()
    return False, current, limit


def storage_usage_bytes(db: Session, principal_id: str) -> int:
    """Return persisted storage usage for a principal."""
    return _storage_usage_bytes(db, principal_id, include_claims=False)


def original_file_path(name: str | None) -> Path | None:
    """Resolve a regular original without following a redirected storage path."""
    if not name:
        return None
    try:
        validate_original_name(name)
    except ValueError:
        return None
    directory = settings.data_dir.resolve() / "originals"
    if directory.resolve() != directory:
        return None
    candidate = directory / name
    try:
        return candidate if S_ISREG(candidate.lstat().st_mode) else None
    except FileNotFoundError:
        return None


def _storage_usage_bytes(
    db: Session, principal_id: str, *, include_claims: bool, claim_id: str | None = None,
) -> int:
    from app.db.models import (
        Asset,
        Course,
        CurriculumImport,
        Material,
        Notebook,
        NotebookAsset,
        NotebookAttachment,
        NotebookCoverAsset,
        NotebookRevisionAsset,
    )

    def claimed_resource_ids(resource_type: str):
        started = select(AccountClaimItem.claim_id).where(AccountClaimItem.status == "transferred")
        # Once a batch has committed, reserve every remaining item in that
        # claim until completion. Other claims can still create their ledgers.
        reserving = select(AccountClaim.id).where(
            AccountClaim.target_owner_id == principal_id,
            AccountClaim.status.not_in(("completed", "cancelled")),
            or_(AccountClaim.id == claim_id, AccountClaim.id.in_(started)),
        )
        return select(AccountClaimItem.resource_id).where(
            AccountClaimItem.claim_id.in_(reserving), AccountClaimItem.resource_type == resource_type,
        )

    notebook_ids = select(Notebook.id).outerjoin(
        Course, Course.id == Notebook.course_id,
    ).where(func.coalesce(Notebook.owner_id, Course.owner_id) == principal_id)
    course_ids = select(Course.id).where(Course.owner_id == principal_id)
    material_owner = or_(Material.notebook_id.in_(notebook_ids), and_(
        Material.notebook_id.is_(None), Material.course_id.in_(course_ids),
    ))
    attachment_owner = NotebookAttachment.notebook_id.in_(notebook_ids)
    curriculum_owner = CurriculumImport.owner_id == principal_id
    if include_claims:
        material_owner = or_(material_owner, Material.id.in_(claimed_resource_ids("materials")))
        attachment_owner = or_(attachment_owner, NotebookAttachment.id.in_(claimed_resource_ids("notebook_attachments")))
        curriculum_owner = or_(curriculum_owner, CurriculumImport.id.in_(claimed_resource_ids("curriculum_imports")))

    owned_assets = select(NotebookAsset.asset_id).where(
        NotebookAsset.detached_at.is_(None), NotebookAsset.notebook_id.in_(notebook_ids),
    ).union(
        select(NotebookCoverAsset.asset_id).where(NotebookCoverAsset.notebook_id.in_(notebook_ids)),
        select(NotebookRevisionAsset.asset_id).where(NotebookRevisionAsset.notebook_id.in_(notebook_ids)),
        select(Material.asset_id).where(Material.asset_id.is_not(None), material_owner),
        select(NotebookAttachment.asset_id).where(NotebookAttachment.asset_id.is_not(None), attachment_owner),
    )
    asset_owner = Asset.id.in_(owned_assets)
    if include_claims:
        asset_owner = or_(asset_owner, Asset.id.in_(claimed_resource_ids("assets")))
    asset_bytes = db.scalar(select(func.coalesce(func.sum(Asset.byte_size), 0)).where(
        asset_owner,
    )) or 0
    legacy_attachment_bytes = db.scalar(select(func.coalesce(func.sum(NotebookAttachment.size_bytes), 0)).where(
        NotebookAttachment.asset_id.is_(None), attachment_owner,
    )) or 0
    originals = select(CurriculumImport.stored_filename).where(curriculum_owner).union(
        select(Material.stored_filename).where(Material.asset_id.is_(None), material_owner),
    )
    paths = {path for name in db.scalars(originals) if (path := original_file_path(name)) is not None}
    original_bytes = 0
    for path in paths:
        try:
            file = path.lstat()
        except FileNotFoundError:
            continue
        if S_ISREG(file.st_mode):
            original_bytes += file.st_size
    return int(asset_bytes) + int(legacy_attachment_bytes) + original_bytes


def assert_storage_quota(
    db: Session, principal_id: str | None, additional_bytes: int, *, claim_id: str | None = None,
) -> None:
    if principal_id is None:
        return
    principal = db.scalar(select(UserPrincipal).where(UserPrincipal.id == principal_id)
                          .with_for_update().execution_options(populate_existing=True))
    policy = db.get(UserSystemPolicy, 1, populate_existing=True)
    if principal is None or policy is None:
        raise ApplicationError(503, "account storage policy is unavailable")
    if principal.status != "active":
        raise ApplicationError(403, "account is not active")
    limit = policy.anonymous_storage_bytes if principal.kind == "anonymous" else policy.registered_storage_bytes
    used = _storage_usage_bytes(db, principal_id, include_claims=True, claim_id=claim_id)
    if used + max(0, additional_bytes) > limit:
        raise ApplicationError(413, "account storage limit would be exceeded")


def assert_notebook_storage_quota(db: Session, notebook_id: str, additional_bytes: int) -> None:
    from app.db.models import Course, Notebook

    notebook = db.get(Notebook, notebook_id)
    course = db.get(Course, notebook.course_id) if notebook and notebook.course_id else None
    owner_id = notebook.owner_id if notebook and notebook.owner_id else course.owner_id if course else None
    assert_storage_quota(db, owner_id, additional_bytes)
