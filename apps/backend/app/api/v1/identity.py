"""当前主体只读接口（规划 §4.2）。

只返回安全 DTO：不暴露认证库字段、不暴露内部签名细节。
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.core.identity import current_principal
from app.db.database import get_db
from app.services.principal_registry import ensure_principal

router = APIRouter(tags=["identity"])


class IdentityRead(BaseModel):
    id: str
    kind: str
    status: str
    display_name: str | None = None


@router.get("/identity", response_model=IdentityRead)
def read_identity(request: Request, db: Session = Depends(get_db)) -> IdentityRead:
    principal = current_principal(request)
    if principal is None:
        raise HTTPException(status_code=401, detail="authentication required")
    row = ensure_principal(db, principal_id=principal.id, kind=principal.kind)
    return IdentityRead(
        id=row.id,
        kind=row.kind,
        status=row.status,
        display_name=row.display_name,
    )
