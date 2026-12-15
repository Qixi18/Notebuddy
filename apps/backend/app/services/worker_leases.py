"""Heartbeat and fencing helpers for durable background tasks."""

from __future__ import annotations

import logging
import sys
from collections.abc import Callable
from contextvars import ContextVar
from datetime import UTC, datetime
from functools import wraps
from threading import Event, Thread
from typing import Any, TypeVar

from sqlalchemy import select, update

from app.core.identity import background_ai_access
from app.services.errors import ApplicationError
from app.services.principal_registry import active_principal

logger = logging.getLogger(__name__)
F = TypeVar("F", bound=Callable[..., Any])
_TASK: ContextVar[tuple | None] = ContextVar("worker_task_attempt", default=None)


class ClaimedTaskId(str):
    """A task ID carrying the lease assigned by the claim transaction."""

    def __new__(cls, task_id: str, lease_token: str):
        identifier = super().__new__(cls, task_id)
        identifier.lease_token = lease_token
        return identifier


def in_worker_attempt() -> bool:
    return _TASK.get() is not None


def refresh_task_attempt(db, task, *, lock: bool = False, statuses=("processing",)) -> bool:
    """Match the attempt captured at worker entry, including its immutable owner."""
    expected = _TASK.get()
    if expected is None:
        return False
    model = type(task)
    if expected != _task_identity(task):
        return False
    query = select(model.id).where(
        model.id == task.id, model.status.in_(statuses), model.attempt_count == expected[2],
        model.lease_token == expected[3], model.owner_id == expected[4], model.principal_version == expected[5],
    )
    return db.scalar(query.with_for_update() if lock else query) is not None


def active_task_principal(db, task, *, lock: bool = False):
    """Check principal before taking the job row lock, in lifecycle lock order."""
    principal = active_principal(db, task.owner_id, task.principal_version, lock=lock)
    if principal is None or principal.kind != "user" or not refresh_task_attempt(db, task, lock=lock):
        return None
    return principal


def _task_identity(task):
    return type(task), task.id, task.attempt_count, task.lease_token, task.owner_id, task.principal_version


def _session_factory_for(process: Callable[..., Any]) -> Callable[..., Any]:
    """Resolve the Session factory the wrapped worker itself uses.

    Production workers and the lease wrapper must share one database
    configuration. Tests replace ``SessionLocal`` on the worker module to point
    at an isolated schema, so the wrapper resolves the factory through the
    worker module at call time instead of importing the global one.
    """
    module = sys.modules.get(process.__module__)
    factory = getattr(module, "SessionLocal", None) if module is not None else None
    if factory is not None:
        return factory
    from app.db.database import SessionLocal as global_factory

    return global_factory


class TaskLeaseHeartbeat:
    """Keep a claimed task alive while its worker performs a long operation."""

    def __init__(
        self,
        model: Any,
        task_id: str,
        attempt: int,
        lease_token: str,
        *,
        interval_seconds: int = 30,
        session_factory: Callable[..., Any] | None = None,
    ):
        self.model = model
        self.task_id = task_id
        self.attempt = attempt
        self.lease_token = lease_token
        self.interval_seconds = interval_seconds
        self.session_factory = session_factory
        self._stop = Event()
        self._thread = Thread(target=self._run, name=f"task-heartbeat-{task_id[:8]}", daemon=True)

    def start(self) -> None:
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        self._thread.join(timeout=2)

    def _run(self) -> None:
        if self.session_factory is not None:
            session_factory = self.session_factory
        else:
            from app.db.database import SessionLocal as session_factory

        heartbeat_column = self.model.__table__.c.get("heartbeat_at")
        while not self._stop.wait(self.interval_seconds):
            now = datetime.now(UTC)
            values = {"updated_at": now}
            if heartbeat_column is not None:
                values["heartbeat_at"] = now
            try:
                # Each interval opens its own Session; SQLAlchemy Sessions are
                # not shared across the worker thread and this heartbeat.
                with session_factory() as db:
                    result = db.execute(update(self.model).where(
                        self.model.id == self.task_id,
                        self.model.status.in_(("processing", "cancel_requested")),
                        self.model.attempt_count == self.attempt,
                        self.model.lease_token == self.lease_token,
                    ).values(**values))
                    db.commit()
                if result.rowcount != 1:
                    return
            except Exception:
                # Retry on the next interval. If the task row has been fenced,
                # the CAS above will return zero and this thread will stop.
                logger.exception("Task heartbeat failed for %s", self.task_id)


def maintain_task_lease(model: Any) -> Callable[[F], F]:
    """Decorator that starts heartbeat renewal for the attempt being executed."""
    def decorate(process: F) -> F:
        @wraps(process)
        def wrapped(task_id: str, *args: Any, **kwargs: Any) -> Any:
            session_factory = _session_factory_for(process)
            claimed_token = task_id.lease_token if isinstance(task_id, ClaimedTaskId) else None
            with session_factory() as db:
                task = db.get(model, task_id)
                if (
                    task is None
                    or task.status not in {"processing", "cancel_requested"}
                    or not task.lease_token
                    or (claimed_token is not None and task.lease_token != claimed_token)
                ):
                    return None
                attempt, token, owner_id = task.attempt_count, task.lease_token, task.owner_id
                status = task.status
                identity = _task_identity(task)
            def check_ai_access() -> None:
                with session_factory() as db:
                    task = db.get(model, task_id)
                    if task is None or active_task_principal(db, task) is None:
                        raise ApplicationError(403, "background AI account or task is unavailable")
            heartbeat = TaskLeaseHeartbeat(
                model, task_id, attempt, token, session_factory=session_factory,
            )
            context = _TASK.set(identity)
            heartbeat.start()
            try:
                # A cancel_requested attempt is entering only to acknowledge the
                # cancellation. Its provider calls must still fail the strict
                # processing-only gate, but the entry itself has no AI work.
                with background_ai_access(
                    check_ai_access, principal_id=owner_id,
                    check_on_enter=status == "processing",
                ):
                    return process(task_id, *args, **kwargs)
            finally:
                heartbeat.stop()
                _TASK.reset(context)

        return wrapped  # type: ignore[return-value]

    return decorate
