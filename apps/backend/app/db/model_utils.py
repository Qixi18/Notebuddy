"""Shared ORM identity and timestamp defaults."""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import uuid4

from sqlalchemy import DateTime
from sqlalchemy.types import TypeDecorator


def new_id() -> str:
    return str(uuid4())


def utc_now() -> datetime:
    return datetime.now(UTC)


class UTCDateTime(TypeDecorator[datetime]):
    """Keep UTC semantics while the PostgreSQL column stays ``timestamp``.

    Every existing column is ``timestamp without time zone`` and already stores
    UTC wall-clock values. PostgreSQL therefore returns naive datetimes, while
    :func:`utc_now` returns aware UTC datetimes; comparing the two raises
    ``TypeError``. This type normalises both directions:

    - bind: convert an aware value to naive UTC before it reaches the driver;
    - result: attach ``UTC`` to the naive value read back from the database.

    A naive value bound by mistake is treated as already-UTC by project
    convention, so legacy writes keep their meaning. No migration is required
    because the physical column type does not change.
    """

    impl = DateTime
    cache_ok = True

    def process_bind_param(self, value: datetime | None, dialect) -> datetime | None:
        if value is None:
            return None
        if value.tzinfo is None:
            return value
        return value.astimezone(UTC).replace(tzinfo=None)

    def process_result_value(self, value: datetime | None, dialect) -> datetime | None:
        if value is None:
            return None
        if value.tzinfo is None:
            return value.replace(tzinfo=UTC)
        return value.astimezone(UTC)
