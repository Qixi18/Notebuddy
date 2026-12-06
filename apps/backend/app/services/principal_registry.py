"""主体登记（ADR-0020）。

幂等：同一主体首次出现时创建，之后只更新 `last_seen_at` 与 `kind`。
并发首次登记时依赖主键冲突回退，不产生重复行。
"""

from __future__ import annotations

from datetime import UTC, timedelta

from sqlalchemy import update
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
