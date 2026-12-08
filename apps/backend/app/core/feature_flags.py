"""Environment-controlled optional features; absent or invalid values fail closed."""

from __future__ import annotations

import os


def enabled(name: str) -> bool:
    return os.getenv(name, "false").strip().lower() in {"1", "true", "yes", "on"}


def pricing_enabled() -> bool:
    return enabled("NOTEBOOK_ENABLE_COST_ESTIMATES")


def daily_ai_limit_enabled() -> bool:
    return enabled("NOTEBOOK_ENABLE_DAILY_AI_LIMIT")


def user_admin_enabled() -> bool:
    return enabled("NOTEBOOK_ENABLE_USER_ADMIN")
