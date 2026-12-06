from __future__ import annotations

import os
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.api.v1.routes import router
from app.core.config import settings
from app.core.identity import IdentityMiddleware, enforce_identity_configuration
from app.db.migrate import migrate_database
from app.db.pg_check import check_postgresql_database
from app.services.errors import ApplicationError


def _cors_origins() -> list[str]:
    """允许的来源。

    默认覆盖本地 Web 开发与桌面打包来源（`app://notebuddy`，见 ADR-0018）。
    生产应由 `NOTEBOOK_CORS_ORIGINS` 显式给出，网关同源化后可以收窄到网关域名。
    注意：CORS 不是访问控制，身份与授权由 ADR-0020 的 Gateway 负责。
    """
    configured = os.getenv("NOTEBOOK_CORS_ORIGINS", "").strip()
    if configured:
        return [item.strip() for item in configured.split(",") if item.strip()]
    return ["http://localhost:5173", "http://127.0.0.1:5173", "app://notebuddy"]


@asynccontextmanager
async def lifespan(_: FastAPI):
    enforce_identity_configuration()
    if settings.is_sqlite:
        migrate_database()
    else:
        check_postgresql_database()
    yield


app = FastAPI(
    title="NoteBuddy Local API",
    version="0.1.0",
    description="Local course materials, page parsing, and retrieval preview API.",
    lifespan=lifespan,
)


@app.exception_handler(ApplicationError)
async def application_error_response(_: Request, exc: ApplicationError) -> JSONResponse:
    return JSONResponse(status_code=exc.status_code, content={"detail": exc.detail})


# 身份中间件先加入、CORS 后加入：Starlette 中最后加入的最外层，
# 这样预检请求由 CORS 先处理，不会被身份校验拦下。
app.add_middleware(IdentityMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=_cors_origins(),
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
    allow_headers=["Content-Type", "Idempotency-Key", "X-Notebook-Settings-Token"],
)
app.include_router(router, prefix="/api/v1")


@app.get("/")
def root() -> dict[str, str]:
    return {"name": "NoteBuddy Local API", "version": "0.1.0"}
