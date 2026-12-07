"""Provision or revoke an administrator using an explicit principal ID.

Usage from apps/backend after applying the selected database migrations:
  python scripts/set_principal_role.py <principal-id> admin
  python scripts/set_principal_role.py <principal-id> user
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.db.database import SessionLocal
from app.db.identity_models import UserPrincipal


def main() -> int:
    if len(sys.argv) != 3 or sys.argv[2] not in {"user", "admin"}:
        raise SystemExit("usage: python scripts/set_principal_role.py <principal-id> user|admin")
    principal_id, role = sys.argv[1:]
    with SessionLocal() as db:
        principal = db.get(UserPrincipal, principal_id)
        if principal is None:
            raise SystemExit("principal not found")
        # Mirror the API guard: only registered accounts may become administrators.
        if role == "admin" and principal.kind != "user":
            raise SystemExit("administrator role can only be assigned to a registered account")
        principal.role = role
        db.commit()
    print(f"Updated principal role to {role}.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
