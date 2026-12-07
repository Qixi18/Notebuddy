"""Heartbeat and fencing helpers for durable background tasks."""

from __future__ import annotations

import logging
import sys
from collections.abc import Callable
from datetime import UTC, datetime
from functools import wraps
from threading import Event, Thread
from typing import Any, TypeVar

from sqlalchemy import update

logger = logging.getLogger(__name__)
F = TypeVar("F", bound=Callable[..., Any])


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
            with session_factory() as db:
                task = db.get(model, task_id)
                if (
                    task is None
                    or task.status not in {"processing", "cancel_requested"}
                    or not task.lease_token
                ):
                    return None
                attempt, token = task.attempt_count, task.lease_token
            heartbeat = TaskLeaseHeartbeat(
                model, task_id, attempt, token, session_factory=session_factory,
            )
            heartbeat.start()
            try:
                return process(task_id, *args, **kwargs)
            finally:
                heartbeat.stop()

        return wrapped  # type: ignore[return-value]

    return decorate
