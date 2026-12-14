"""Re-encrypt stored user provider credentials using the active Secret version."""

from __future__ import annotations

from app.db.database import SessionLocal
from app.services.user_account_settings import rotate_user_provider_credentials


def main() -> None:
    with SessionLocal() as db:
        changed = rotate_user_provider_credentials(db)
    print(f"Re-encrypted {changed} user provider credential(s).")


if __name__ == "__main__":
    main()
