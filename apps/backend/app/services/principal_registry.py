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


def principal_execution_snapshot(db: Session, *, lock: bool = False) -> tuple[str, int]:
    """Return the active trusted request principal and its lifecycle version.

    The version is captured while the request is creating a durable task; workers
    later compare this immutable snapshot before external work and result commits.
    Direct local requests receive the fixed, database-registered local principal
    from IdentityMiddleware. Shared and Gateway-enforced requests must carry a
    valid signed principal. Every durable task therefore has an owner snapshot.
    """
    from app.core.identity import current_principal

    principal = current_principal()
    if principal is None:
        raise ApplicationError(401, "authenticated principal required for background work")
    row = db.get(UserPrincipal, principal.id, populate_existing=True, with_for_update=True if lock else None)
    if row is None or row.kind != principal.kind or row.status != "active":
        raise ApplicationError(403, "principal is unavailable for new work")
    return row.id, row.status_version


def eligible_task_owner(task_model):
    """SQL predicate fencing queued work to a currently active principal version.

    Every deployment requires an explicit owner/version pair and a live registry
    row. Direct local requests use the fixed registered local principal.
    """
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


def active_principal(db: Session, owner_id: str | None, version: int | None, *, lock: bool = False) -> UserPrincipal | None:
    if owner_id is None or version is None:
        return None
    row = db.get(UserPrincipal, owner_id, populate_existing=True, with_for_update=True if lock else None)
    return row if row and row.status == "active" and row.status_version == version else None


def principal_snapshot_is_current(db: Session, owner_id: str | None, version: int | None) -> bool:
    return active_principal(db, owner_id, version) is not None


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
