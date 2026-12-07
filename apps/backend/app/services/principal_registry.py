"""主体登记（ADR-0020）。

幂等：同一主体首次出现时创建，之后只更新 `last_seen_at` 与 `kind`。
并发首次登记时依赖主键冲突回退，不产生重复行。
"""

from __future__ import annotations

from datetime import UTC, timedelta

from sqlalchemy import and_, exists, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.db.identity_models import UserPrincipal
from app.db.model_utils import utc_now
from app.services.errors import ApplicationError

_ALLOWED_STATUS_TRANSITIONS = {
    ("active", "frozen"),
    ("frozen", "active"),
    ("frozen", "retired"),
}


def ensure_principal(
    db: Session,
    *,
    principal_id: str,
    kind: str,
    display_name: str | None = None,
) -> UserPrincipal:
    """幂等返回主体记录；首次调用创建，之后刷新 `last_seen_at`。"""
    row = db.get(UserPrincipal, principal_id)
    now = utc_now()
    if row is None:
        row = UserPrincipal(
            id=principal_id,
            kind=kind,
            status="active",
            display_name=display_name,
            created_at=now,
            last_seen_at=now,
        )
        db.add(row)
        try:
            db.commit()
        except IntegrityError:
            # 并发首次登记：另一请求已插入，回退并读取既有行。
            db.rollback()
            existing = db.get(UserPrincipal, principal_id)
            if existing is None:
                raise
            row = existing
        return row
    if row.status == "retired":
        raise ValueError("retired principal cannot be reactivated")
    changed = False
    if row.kind != kind:
        row.kind = kind
        changed = True
    last_seen = row.last_seen_at
    if last_seen.tzinfo is None:
        last_seen = last_seen.replace(tzinfo=UTC)
    if now - last_seen >= timedelta(minutes=5):
        row.last_seen_at = now
        changed = True
    if changed:
        db.commit()
    return row


def principal_execution_snapshot(db: Session) -> tuple[str | None, int | None]:
    """Return the active trusted request principal and its lifecycle version.

    The version is captured while the request is creating a durable task; workers
    later compare this immutable snapshot before external work and result commits.
    Local single-user calls without an authenticated principal retain NULL fields.
    """
    from app.core.identity import current_principal

    principal = current_principal()
    if principal is None:
        return None, None
    row = db.get(UserPrincipal, principal.id)
    if row is None or row.kind != principal.kind or row.status != "active":
        raise ApplicationError(403, "principal is unavailable for new work")
    return row.id, row.status_version


def eligible_task_owner(task_model):
    """SQL predicate fencing queued work to a currently active principal version.

    Shared/identity-enforced deployments require an explicit owner/version pair and
    a live registry row. Local single-user development keeps its ownerless operator
    queue, matching the request identity policy.
    """
    from app.core.identity import require_identity_enabled

    if not require_identity_enabled():
        return and_(
            (task_model.owner_id.is_(None) & task_model.principal_version.is_(None))
            | (
                task_model.owner_id.is_not(None)
                & task_model.principal_version.is_not(None)
                & exists(select(UserPrincipal.id).where(
                    UserPrincipal.id == task_model.owner_id,
                    UserPrincipal.status == "active",
                    UserPrincipal.status_version == task_model.principal_version,
                ))
            )
        )
    registered_live = exists(select(UserPrincipal.id).where(
        UserPrincipal.id == task_model.owner_id,
        UserPrincipal.status == "active",
        UserPrincipal.status_version == task_model.principal_version,
    ))
    return and_(task_model.owner_id.is_not(None), task_model.principal_version.is_not(None), registered_live)


def require_admin(db: Session, principal_id: str | None) -> UserPrincipal:
    """Resolve an active administrator from the trusted request principal."""
    if not principal_id:
        raise ApplicationError(403, "administrator role required")
    row = db.get(UserPrincipal, principal_id)
    if row is None or row.status != "active" or row.role != "admin":
        raise ApplicationError(403, "administrator role required")
    # Administrative authority is reserved for registered accounts; an
    # anonymous principal must never act as an administrator even if a stale
    # row still carries the role column.
    if row.kind != "user":
        raise ApplicationError(403, "administrator role required")
    return row


def principal_snapshot_is_current(db: Session, owner_id: str | None, version: int | None) -> bool:
    if owner_id is None and version is None:
        from app.core.identity import require_identity_enabled

        return not require_identity_enabled()
    if owner_id is None or version is None:
        return False
    row = db.get(UserPrincipal, owner_id)
    return bool(row and row.status == "active" and row.status_version == version)


def transition_principal_status(
    db: Session,
    principal_id: str,
    *,
    to_status: str,
    expected_version: int,
) -> UserPrincipal:
    """CAS a lifecycle transition and increment its fencing version atomically."""
    row = db.get(UserPrincipal, principal_id)
    if row is None:
        raise ApplicationError(404, "principal not found")
    if row.status_version != expected_version:
        raise ApplicationError(409, "principal lifecycle version changed")
    if (row.status, to_status) not in _ALLOWED_STATUS_TRANSITIONS:
        raise ApplicationError(409, "principal lifecycle transition is not allowed")
    result = db.execute(
        update(UserPrincipal)
        .where(
            UserPrincipal.id == principal_id,
            UserPrincipal.status == row.status,
            UserPrincipal.status_version == expected_version,
        )
        .values(status=to_status, status_version=UserPrincipal.status_version + 1)
    )
    if result.rowcount != 1:
        db.rollback()
        raise ApplicationError(409, "principal lifecycle version changed")
    db.commit()
    row = db.get(UserPrincipal, principal_id)
    assert row is not None
    db.refresh(row)
    return row
