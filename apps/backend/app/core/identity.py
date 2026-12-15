"""内部可信主体校验（ADR-0020）。

Gateway 是唯一签发主体的组件；Backend 只验证签名，不接受客户端自带的身份。
签名载荷与 Gateway 实现保持一致：``<principal>.<kind>.<timestamp>``，HMAC-SHA256，
默认 60 秒时间窗。
请求签名 v2 额外绑定 HTTP 方法与原始编码路径。设置 ``NOTEBOOK_REQUIRE_REQUEST_SIGNATURE=true``
后，受保护请求必须携带 v2 签名。

启用方式：``NOTEBOOK_REQUIRE_IDENTITY=true`` 时，除公开路径外所有请求必须携带
有效内部凭据，否则 401。仅 local 模式、未配置内部密钥且未强制身份时，才使用固定
的本地单用户主体；shared 部署始终要求有效内部凭据。
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from functools import wraps
from inspect import iscoroutinefunction
from typing import Final

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool
from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint
from starlette.responses import Response

PRINCIPAL_HEADER: Final = "x-nb-internal-principal"
KIND_HEADER: Final = "x-nb-internal-kind"
TIMESTAMP_HEADER: Final = "x-nb-internal-timestamp"
SIGNATURE_HEADER: Final = "x-nb-internal-signature"
REQUEST_SIGNATURE_HEADER: Final = "x-nb-internal-request-signature"

_MAX_SKEW_SECONDS: Final = 60
_VALID_KINDS: Final = frozenset({"user", "anonymous"})
LOCAL_PRINCIPAL_ID: Final = "notebuddy-local-single-user"

# 公开路径：健康检查与文档。其余一律需要主体（开启强制模式时）。
PUBLIC_PATHS: Final = frozenset({
    "/", "/api/v1/health", "/docs", "/redoc", "/openapi.json",
    "/api/v1/internal/user-system/anonymous-policy",
    "/api/v1/internal/user-system/completed-deletions",
    "/api/v1/internal/user-system/completed-deletions/ack",
    "/api/v1/internal/user-system/completed-claims",
    "/api/v1/internal/user-system/completed-claims/ack",
})


@dataclass(frozen=True)
class Principal:
    """已通过签名校验的主体。id 按不透明字符串处理，不假设 UUID。"""

    id: str
    kind: str


# 当前请求主体。中间件写入；路由可直接读取，无需新增 Request 参数。
_CURRENT_PRINCIPAL: ContextVar[Principal | None] = ContextVar(
    "notebuddy_current_principal", default=None
)
_AI_REQUEST_ALLOWED: ContextVar[bool] = ContextVar("notebuddy_ai_request_allowed", default=False)
_USER_PROVIDER_ALLOWED: ContextVar[bool] = ContextVar("notebuddy_user_provider_allowed", default=False)
_BACKGROUND_AI_CHECK: ContextVar[Callable[[], None] | None] = ContextVar(
    "notebuddy_background_ai_check", default=None,
)
_BACKGROUND_PROVIDER_OWNER_ID: ContextVar[str | None] = ContextVar(
    "notebuddy_background_provider_owner_id", default=None,
)
_AI_ENDPOINT_MARKER: Final = "notebuddy_ai_endpoint"


def ai_endpoint(function):
    """Check AI policy before an explicitly marked endpoint can run."""
    @wraps(function)
    def checked(*args, **kwargs):
        response = _require_ai_access()
        if response is not None:
            return response
        token = _AI_REQUEST_ALLOWED.set(True)
        provider_token = _USER_PROVIDER_ALLOWED.set(True)
        try:
            return function(*args, **kwargs)
        finally:
            _USER_PROVIDER_ALLOWED.reset(provider_token)
            _AI_REQUEST_ALLOWED.reset(token)

    if iscoroutinefunction(function):
        @wraps(function)
        async def async_checked(*args, **kwargs):
            response = await run_in_threadpool(_require_ai_access)
            if response is not None:
                return response
            token = _AI_REQUEST_ALLOWED.set(True)
            provider_token = _USER_PROVIDER_ALLOWED.set(True)
            try:
                return await function(*args, **kwargs)
            finally:
                _USER_PROVIDER_ALLOWED.reset(provider_token)
                _AI_REQUEST_ALLOWED.reset(token)

        setattr(async_checked, _AI_ENDPOINT_MARKER, True)
        return async_checked

    setattr(checked, _AI_ENDPOINT_MARKER, True)
    return checked


def _require_ai_access() -> JSONResponse | None:
    principal = current_principal()
    if principal is None:
        return JSONResponse(status_code=401, content={"detail": "authenticated principal required"})
    if principal.kind == "anonymous":
        return JSONResponse(
            status_code=403,
            content={"detail": "AI features are not available to anonymous accounts"},
        )

    from app.core.feature_flags import daily_ai_limit_enabled

    if not daily_ai_limit_enabled():
        return
    try:
        from app.db.database import SessionLocal
        from app.services.principal_registry import ensure_principal
        from app.services.user_usage import reserve_ai_request

        with SessionLocal() as db:
            row = ensure_principal(db, principal_id=principal.id, kind=principal.kind)
            allowed, used, limit = reserve_ai_request(db, row)
    except Exception:
        return JSONResponse(
            status_code=503,
            content={"detail": "account usage service unavailable"},
        )
    if not allowed:
        return JSONResponse(status_code=429, content={
            "detail": "daily AI request limit reached", "used": used, "limit": limit,
        })
    return None


def ensure_ai_provider_access() -> None:
    """Enforce AI policy for provider calls even if an HTTP route lacks a marker."""
    background_check = _BACKGROUND_AI_CHECK.get()
    if background_check is not None:
        background_check()
        return
    principal = current_principal()
    if principal is None or _AI_REQUEST_ALLOWED.get():
        return
    response = _require_ai_access()
    if response is not None:
        payload = json.loads(response.body)
        raise HTTPException(status_code=response.status_code, detail=payload.get("detail"))
    _AI_REQUEST_ALLOWED.set(True)


def ai_request_is_admitted() -> bool:
    return _AI_REQUEST_ALLOWED.get()


@contextmanager
def background_ai_access(
    check: Callable[[], None], *, principal_id: str | None = None,
    check_on_enter: bool = True,
) -> Iterator[None]:
    """Bind background provider calls to the task owner, never to task payload keys."""
    if check_on_enter:
        check()
    token = _BACKGROUND_AI_CHECK.set(check)
    owner_token = _BACKGROUND_PROVIDER_OWNER_ID.set(principal_id)
    provider_token = _USER_PROVIDER_ALLOWED.set(principal_id is not None)
    try:
        yield
    finally:
        _USER_PROVIDER_ALLOWED.reset(provider_token)
        _BACKGROUND_PROVIDER_OWNER_ID.reset(owner_token)
        _BACKGROUND_AI_CHECK.reset(token)


@contextmanager
def admitted_ai_stream(principal: Principal | None) -> Iterator[None]:
    """Carry an already-admitted HTTP AI request into a lazy streaming body.

    The endpoint decorator reserves usage and resolves the principal before it
    returns a StreamingResponse; contextvars set in that endpoint thread do not
    survive into the later response iteration. Re-bind the same admission here
    without reserving quota a second time.
    """
    if principal is None:
        yield
        return
    principal_token = _CURRENT_PRINCIPAL.set(principal)
    ai_token = _AI_REQUEST_ALLOWED.set(True)
    provider_allowed = principal.kind == "user"
    provider_token = _USER_PROVIDER_ALLOWED.set(provider_allowed)
    owner_token = _BACKGROUND_PROVIDER_OWNER_ID.set(principal.id if provider_allowed else None)
    try:
        yield
    finally:
        _BACKGROUND_PROVIDER_OWNER_ID.reset(owner_token)
        _USER_PROVIDER_ALLOWED.reset(provider_token)
        _AI_REQUEST_ALLOWED.reset(ai_token)
        _CURRENT_PRINCIPAL.reset(principal_token)


def user_provider_owner_id() -> str | None:
    """Return the trusted owner only inside an admitted user AI request or task."""
    if not _USER_PROVIDER_ALLOWED.get():
        return None
    background_owner = _BACKGROUND_PROVIDER_OWNER_ID.get()
    if background_owner:
        return background_owner
    principal = _CURRENT_PRINCIPAL.get()
    return principal.id if principal is not None and principal.kind == "user" else None


def internal_secret() -> str:
    """与 Gateway 共享的内部签名密钥；未配置时为空串。"""
    return os.getenv("GATEWAY_INTERNAL_SECRET", "").strip()


def require_identity_enabled() -> bool:
    value = os.getenv("NOTEBOOK_REQUIRE_IDENTITY", "false").strip().lower()
    return value in {"1", "true", "yes", "on"}


def require_request_signature_enabled() -> bool:
    return os.getenv("NOTEBOOK_REQUIRE_REQUEST_SIGNATURE", "").strip().lower() in {"1", "true"}


def local_single_user_fallback_enabled() -> bool:
    """Allow a fixed local principal only when no Gateway trust is configured."""
    mode = os.getenv("NOTEBOOK_DEPLOYMENT_MODE", "local").strip().lower()
    return mode == "local" and not require_identity_enabled() and not internal_secret()


def enforce_identity_configuration() -> None:
    mode = os.getenv("NOTEBOOK_DEPLOYMENT_MODE", "local").strip().lower()
    if mode not in {"local", "shared"}:
        raise RuntimeError("NOTEBOOK_DEPLOYMENT_MODE must be 'local' or 'shared'")
    if mode == "shared":
        if not require_identity_enabled():
            raise RuntimeError("NOTEBOOK_REQUIRE_IDENTITY=true is required in shared mode")
        if len(internal_secret()) < 16:
            raise RuntimeError("GATEWAY_INTERNAL_SECRET is required in shared mode")


def sign_principal(secret: str, principal: Principal, timestamp: str) -> str:
    payload = f"{principal.id}.{principal.kind}.{timestamp}".encode()
    return hmac.new(secret.encode(), payload, hashlib.sha256).hexdigest()


def sign_internal_request(
    secret: str, principal: Principal, timestamp: str, method: str, path: str,
) -> str:
    payload = f"internal-req-v2.{method.upper()}.{path}.{principal.id}.{principal.kind}.{timestamp}"
    return hmac.new(secret.encode(), payload.encode(), hashlib.sha256).hexdigest()


def verify_principal(
    secret: str,
    headers: dict[str, str],
    *,
    now: float | None = None,
    max_skew_seconds: int = _MAX_SKEW_SECONDS,
) -> Principal | None:
    """校验内部凭据。任何缺失/格式错误/过期/签名不符都返回 None。"""
    if not secret:
        return None
    principal_id = headers.get(PRINCIPAL_HEADER)
    kind = headers.get(KIND_HEADER)
    timestamp = headers.get(TIMESTAMP_HEADER)
    signature = headers.get(SIGNATURE_HEADER)
    if not principal_id or not kind or not timestamp or not signature:
        return None
    if kind not in _VALID_KINDS:
        return None
    if not timestamp.isascii() or not timestamp.isdigit():
        return None
    current = int(time.time() if now is None else now)
    try:
        signed_at = int(timestamp)
    except ValueError:
        return None
    if abs(current - signed_at) > max_skew_seconds:
        return None
    expected = sign_principal(secret, Principal(id=principal_id, kind=kind), timestamp)
    if not hmac.compare_digest(expected.encode(), signature.encode()):
        return None
    return Principal(id=principal_id, kind=kind)


def _lower_headers(request: Request) -> dict[str, str]:
    return {name.lower(): value for name, value in request.headers.items()}


def principal_from_request(request: Request) -> Principal | None:
    """从请求头解析主体；未配置密钥时返回 None。"""
    return verify_principal(internal_secret(), _lower_headers(request))


class IdentityMiddleware(BaseHTTPMiddleware):
    """校验可信主体、在首个业务请求登记，并强制应用主体生命周期状态。"""

    @staticmethod
    def _principal_status(principal: Principal) -> tuple[str, bool]:
        # Gateway 是认证权威；本表只保存业务侧主体最小状态。每个可信请求都查状态，
        # 因此冻结/注销能在下一个请求生效，且 Backend 断库时不会放行。
        from app.db.database import SessionLocal
        from app.db.identity_models import UserSystemPolicy
        from app.services.principal_registry import ensure_principal

        with SessionLocal() as db:
            row = ensure_principal(db, principal_id=principal.id, kind=principal.kind)
            policy = db.get(UserSystemPolicy, 1)
            allow = principal.kind != "anonymous" or bool(policy and policy.allow_anonymous)
            return row.status, allow

    async def dispatch(self, request: Request, call_next: RequestResponseEndpoint) -> Response:
        principal = principal_from_request(request)
        path = request.url.path
        public = request.method == "OPTIONS" or path in PUBLIC_PATHS
        request_signatures = request.headers.getlist(REQUEST_SIGNATURE_HEADER)
        if request_signatures:
            valid = False
            if principal is not None and len(request_signatures) == 1:
                raw_path = request.scope.get("raw_path")
                signed_path = raw_path.decode("latin-1") if raw_path is not None else path
                expected = sign_internal_request(
                    internal_secret(), principal, request.headers[TIMESTAMP_HEADER],
                    request.method, signed_path,
                )
                valid = hmac.compare_digest(expected.encode(), request_signatures[0].encode())
            if not valid:
                return JSONResponse(status_code=401, content={"detail": "invalid internal request signature"})
        elif not public and require_request_signature_enabled():
            return JSONResponse(status_code=401, content={"detail": "internal request signature required"})
        if principal is None and local_single_user_fallback_enabled():
            principal = Principal(id=LOCAL_PRINCIPAL_ID, kind="user")
        request.state.principal = principal
        token = _CURRENT_PRINCIPAL.set(principal)
        ai_token = _AI_REQUEST_ALLOWED.set(False)
        try:
            if public:
                return await call_next(request)
            if principal is None and (
                require_identity_enabled() or internal_secret()
                or os.getenv("NOTEBOOK_DEPLOYMENT_MODE", "local").strip().lower() != "local"
            ):
                return JSONResponse(status_code=401, content={"detail": "authentication required"})
            if principal is not None:
                try:
                    status, anonymous_allowed = await run_in_threadpool(self._principal_status, principal)
                except ValueError:
                    return JSONResponse(status_code=403, content={"detail": "account is unavailable"})
                except Exception:
                    # 身份状态存储故障时失败关闭，不以本地单机兼容模式绕过。
                    return JSONResponse(status_code=503, content={"detail": "identity service unavailable"})
                if status != "active":
                    detail = "account is frozen" if status == "frozen" else "account is unavailable"
                    return JSONResponse(status_code=403, content={"detail": detail})
                if not anonymous_allowed:
                    return JSONResponse(status_code=403, content={"detail": "anonymous accounts are currently disabled"})
            return await call_next(request)
        finally:
            _AI_REQUEST_ALLOWED.reset(ai_token)
            _CURRENT_PRINCIPAL.reset(token)


def current_principal(request: Request | None = None) -> Principal | None:
    """读取当前请求的主体。

    优先用 `request.state`（有请求对象时）；路由函数被直接调用（测试/内部用例）
    时退化为 contextvar，默认 None。这样路由签名不必新增 `Request` 参数。
    """
    if request is not None:
        return getattr(request.state, "principal", None)
    return _CURRENT_PRINCIPAL.get()
