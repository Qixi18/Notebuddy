"""Runtime provider settings; personal settings remain disabled."""

from sqlalchemy.orm import Session

from app.core.config import Settings, settings


def effective_deepseek_settings(
    base: Settings = settings,
    *,
    owner_id: str | None = None,
    db: Session | None = None,
) -> Settings:
    """Use server settings until personal credentials have secure storage."""
    return base
