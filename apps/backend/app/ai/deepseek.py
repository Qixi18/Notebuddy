from __future__ import annotations

import json
import logging
import math
from collections.abc import Iterator
from dataclasses import replace
from typing import Any
from urllib.parse import urlsplit

import httpx

from app.core.config import Settings, settings

_provider_logger = logging.getLogger("notebuddy.providers")
_MAX_PROVIDER_RESPONSE_BYTES = 8 * 1024 * 1024
_USER_PROVIDER_ENDPOINTS = {
    "deepseek": ("api.deepseek.com", "/chat/completions"),
    "openai": ("api.openai.com", "/v1/chat/completions"),
}
_PROVIDER_NAMES = {"deepseek": "DeepSeek", "openai": "OpenAI"}


def _provider_name(provider_type: str) -> str:
    return _PROVIDER_NAMES.get(provider_type, "模型服务")


def _http_error_message(provider_type: str, status_code: int) -> str:
    label = _provider_name(provider_type)
    if status_code in (401, 403):
        return f"{label} 认证失败（HTTP {status_code}）"
    if status_code == 429:
        return f"{label} 请求被限流（HTTP {status_code}）"
    if status_code == 404:
        return f"{label} 模型不存在或接口不可用（HTTP {status_code}）"
    if status_code == 400:
        return f"{label} 请求参数不受支持（HTTP {status_code}）"
    return f"{label} 调用失败：HTTP {status_code}"


def _transport_error_message(provider_type: str, exc: Exception) -> str:
    label = _provider_name(provider_type)
    if isinstance(exc, httpx.TimeoutException):
        return f"{label} 请求超时（{type(exc).__name__}）"
    if isinstance(exc, httpx.NetworkError):
        return f"{label} 网络不可用（{type(exc).__name__}）"
    return f"{label} 调用失败：{type(exc).__name__}"


def log_deepseek_provider_failure(
    operation: str, reason: str, status: int | None = None, *, provider: str = "deepseek",
) -> None:
    _provider_logger.warning(
        "provider_call_failed provider=%s operation=%s reason=%s status=%s",
        provider, operation, reason, status if status is not None else "-",
    )


def _retry_after(value: str | None) -> float | None:
    try:
        return max(0.0, float(value)) if value else None
    except ValueError:
        return None


def _json_failure_details(error: json.JSONDecodeError, finish_reason: str | None) -> str:
    # Keep diagnostics useful without exposing model text or arbitrary provider
    # fields. Never include error.doc, a content excerpt, or a raw provider value.
    kinds = {
        "Invalid \\escape": "invalid_escape",
        "Invalid control character at": "invalid_control_character",
        "Unterminated string starting at": "unterminated_string",
        "Expecting ',' delimiter": "expected_comma",
        "Expecting ':' delimiter": "expected_colon",
        "Expecting property name enclosed in double quotes": "expected_property_name",
        "Expecting value": "expected_value",
        "Extra data": "extra_data",
    }
    kind = kinds.get(error.msg, "invalid_syntax")
    known_reasons = {"stop", "length", "content_filter", "tool_calls",
                     "insufficient_system_resource", "aborted"}
    reason = finish_reason if finish_reason in known_reasons else "unknown"
    return (
        f"json_error={kind}; line={error.lineno}, column={error.colno}; "
        f"offset={error.pos}, chars={len(error.doc)}; finish_reason={reason}"
    )


def _validate_user_provider_url(provider_type: str, url: str) -> None:
    """Keep user-owned credentials on their registered official HTTPS endpoint."""
    expected = _USER_PROVIDER_ENDPOINTS.get(provider_type)
    if expected is None:
        raise DeepSeekError("暂不支持该模型服务商", code="provider_not_supported")
    host, path = expected
    parsed = urlsplit(url)
    if (
        parsed.scheme != "https"
        or parsed.hostname != host
        or parsed.port not in (None, 443)
        or parsed.username is not None
        or parsed.password is not None
        or parsed.path != path
        or parsed.query
        or parsed.fragment
    ):
        raise DeepSeekError("模型服务端点配置无效", code="provider_endpoint_invalid")


def _read_limited_json(response: Any) -> Any:
    headers = getattr(response, "headers", None)
    if headers is not None:
        length = headers.get("content-length")
        if length:
            try:
                if int(length) > _MAX_PROVIDER_RESPONSE_BYTES:
                    raise DeepSeekError("模型服务响应过大", code="provider_response_too_large")
            except (TypeError, ValueError):
                pass
    raw = bytearray()
    for chunk in response.iter_bytes():
        raw.extend(chunk)
        if len(raw) > _MAX_PROVIDER_RESPONSE_BYTES:
            raise DeepSeekError("模型服务响应过大", code="provider_response_too_large")
    try:
        return json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ValueError("invalid provider JSON response") from exc


class DeepSeekError(RuntimeError):
    """Raised when the configured model provider cannot return a result."""

    def __init__(
        self, message: str, *, status_code: int | None = None, code: str = "provider_error",
        retry_after: float | None = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.retry_after = retry_after


class DeepSeekClient:
    def __init__(self, provider_settings: Settings | None = None) -> None:
        self.settings = settings if provider_settings is None else provider_settings
        self.provider_type = "deepseek"
        self.billing_source = "system"
        self._explicit_settings = provider_settings is not None
        self._provider_resolved = False
        self.last_usage: dict[str, int] | None = None
        self.last_finish_reason: str | None = None

    def _provider_label(self) -> str:
        return _provider_name(self.provider_type)

    def _request_url(self) -> str:
        url = f"{self.settings.deepseek_base_url.rstrip('/')}/chat/completions"
        if self.billing_source == "byok":
            _validate_user_provider_url(self.provider_type, url)
        return url

    def _timeout(self, override: float | None) -> float:
        try:
            value = float(self.settings.deepseek_timeout_seconds if override is None else override)
        except (TypeError, ValueError):
            value = float(self.settings.deepseek_timeout_seconds)
        if not math.isfinite(value) or value <= 0:
            value = float(self.settings.deepseek_timeout_seconds)
        return value

    def _resolve_user_provider(self) -> None:
        if self._explicit_settings or self._provider_resolved:
            return
        from app.core.identity import user_provider_owner_id

        owner_id = user_provider_owner_id()
        if not owner_id:
            self._provider_resolved = True
            return
        from app.db.database import SessionLocal
        from app.services.user_account_settings import (
            PROVIDER_BASE_URLS,
            UserAccountSettingsError,
            resolve_user_provider,
        )

        try:
            with SessionLocal() as db:
                provider = resolve_user_provider(db, owner_id)
        except UserAccountSettingsError as exc:
            raise DeepSeekError(
                "已选择的模型服务凭据暂不可用，请检查账户设置",
                code="provider_credential_unavailable",
            ) from exc
        self._provider_resolved = True
        if provider is None:
            return
        self.provider_type = provider.provider_type
        self.billing_source = "byok"
        self.settings = replace(
            self.settings,
            deepseek_api_key=provider.api_key,
            deepseek_base_url=PROVIDER_BASE_URLS[provider.provider_type],
            deepseek_model=provider.model,
        )

    @property
    def model(self) -> str:
        self._resolve_user_provider()
        return self.settings.deepseek_model

    def estimated_platform_cost(self, usage: dict[str, int] | None) -> float | None:
        if self.billing_source == "byok" or not usage:
            return None
        from app.services.provider_audit import estimate_token_cost

        return estimate_token_cost(
            usage,
            input_rate_per_million=self.settings.deepseek_input_cost_per_million,
            output_rate_per_million=self.settings.deepseek_output_cost_per_million,
        )

    @property
    def configured(self) -> bool:
        self._resolve_user_provider()
        return bool(self.settings.deepseek_api_key)

    def complete(
        self,
        messages: list[dict[str, Any]],
        *,
        json_mode: bool = False,
        max_tokens: int = 3000,
        temperature: float = 0.2,
        thinking: bool | None = None,
        preserve_whitespace: bool = False,
        timeout_seconds: float | None = None,
    ) -> str:
        from app.ai.request_control import check_request_allowed
        check_request_allowed()
        from app.core.identity import ensure_ai_provider_access
        ensure_ai_provider_access()
        self._resolve_user_provider()
        if not self.configured:
            raise DeepSeekError("模型服务 API Key 未配置")
        from app.services.processing_budget import ProcessingBudgetError, active_budget_guard

        guard = None if self.billing_source == "byok" else active_budget_guard()
        reservation = None
        if guard is not None:
            try:
                reservation = guard.before_request(
                    provider=self.provider_type, model=self.settings.deepseek_model,
                    messages=messages, max_tokens=max_tokens,
                )
            except ProcessingBudgetError as exc:
                raise DeepSeekError(str(exc), code=exc.code) from exc
        self.last_finish_reason = None
        url = self._request_url()
        timeout = self._timeout(timeout_seconds)

        payload: dict[str, Any] = {
            "model": self.settings.deepseek_model,
            "messages": messages,
            "max_tokens": max_tokens,
            "temperature": temperature,
            "stream": False,
        }
        if json_mode:
            payload["response_format"] = {"type": "json_object"}
        if thinking is not None and self.provider_type == "deepseek":
            payload["thinking"] = {"type": "enabled" if thinking else "disabled"}

        try:
            for attempt in range(2):
                try:
                    with httpx.stream(
                        "POST",
                        url,
                        headers={
                            "Authorization": f"Bearer {self.settings.deepseek_api_key}",
                            "Content-Type": "application/json",
                        },
                        json=payload,
                        timeout=timeout,
                        trust_env=False,
                        follow_redirects=False,
                        verify=True,
                    ) as response:
                        response.raise_for_status()
                        body = _read_limited_json(response)
                    break
                except (httpx.ConnectError, httpx.ConnectTimeout) as exc:
                    if attempt:
                        raise
                    # These errors occur before sending to the provider. A
                    # read error can follow a billable request and is not retried.
                    try:
                        check_request_allowed()
                    except Exception:
                        if guard is not None and reservation is not None:
                            guard.request_failed(reservation, exc)
                        raise
            if not isinstance(body, dict):
                raise TypeError("provider response is not a JSON object")
            choices = body.get("choices") or []
            finish_reason = choices[0].get("finish_reason") if choices and isinstance(choices[0], dict) else None
            self.last_finish_reason = finish_reason if isinstance(finish_reason, str) else None
            usage = body.get("usage")
            self.last_usage = {
                key: int(usage[key])
                for key in ("prompt_tokens", "completion_tokens", "total_tokens")
                if isinstance(usage, dict) and isinstance(usage.get(key), (int, float))
            } or None
            if guard is not None and reservation is not None:
                try:
                    guard.after_response(reservation, self.last_usage)
                except ProcessingBudgetError as exc:
                    raise DeepSeekError(str(exc), code=exc.code) from exc
            content = body["choices"][0]["message"]["content"]
            if self.last_finish_reason == "length" and json_mode:
                # A thinking model may exhaust the budget before emitting any
                # content. Even parseable JSON cannot prove the answer is whole.
                raise DeepSeekError(
                    f"{self._provider_label()} JSON 输出达到输出长度限制，结果可能被截断",
                    code="output_truncated",
                )
            if not isinstance(content, str) or not content.strip():
                if self.last_finish_reason == 'length':
                    raise DeepSeekError('模型输出被截断，请减小批次后重试', code='output_truncated')
                raise DeepSeekError(f"{self._provider_label()} 返回了空内容", code='provider_empty')
            return content if preserve_whitespace else content.strip()
        except httpx.HTTPStatusError as exc:
            log_deepseek_provider_failure("chat", "http_status", exc.response.status_code, provider=self.provider_type)
            if guard is not None and reservation is not None:
                guard.request_failed(reservation, exc)
            self.last_usage = None
            self.last_finish_reason = None
            raise DeepSeekError(
                _http_error_message(self.provider_type, exc.response.status_code),
                status_code=exc.response.status_code,
                retry_after=_retry_after(exc.response.headers.get('Retry-After')),
            ) from exc
        except DeepSeekError as exc:
            if exc.code == "provider_response_too_large" and guard is not None and reservation is not None:
                guard.request_failed(reservation, exc)
            raise
        except (httpx.HTTPError, KeyError, IndexError, TypeError, ValueError) as exc:
            reason = "provider_transport" if isinstance(exc, httpx.HTTPError) else "provider_response_invalid"
            log_deepseek_provider_failure("chat", reason, provider=self.provider_type)
            if guard is not None and reservation is not None:
                guard.request_failed(reservation, exc)
            self.last_usage = None
            self.last_finish_reason = None
            message = (
                _transport_error_message(self.provider_type, exc)
                if isinstance(exc, httpx.HTTPError)
                else f"{self._provider_label()} 返回了无效内容"
            )
            raise DeepSeekError(message, code=reason) from exc

    def complete_json(
        self,
        messages: list[dict[str, Any]],
        *,
        max_tokens: int = 3000,
        thinking: bool | None = None,
        timeout_seconds: float | None = None,
    ) -> dict[str, Any]:
        content = self.complete(
            messages, json_mode=True, max_tokens=max_tokens, thinking=thinking,
            timeout_seconds=timeout_seconds,
        )
        try:
            decoded = json.loads(content)
        except json.JSONDecodeError as exc:
            details = _json_failure_details(exc, self.last_finish_reason)
            raise DeepSeekError(
                f"{self._provider_label()} 返回内容不是有效 JSON（{details}）", code="invalid_json",
            ) from exc
        if not isinstance(decoded, dict):
            raise DeepSeekError(f"{self._provider_label()} JSON 输出不是对象", code="invalid_json")
        return decoded

    def chat_stream(
        self,
        messages: list[dict[str, Any]],
        *,
        tools: list[dict[str, Any]] | None = None,
        max_tokens: int = 3000,
        temperature: float = 0.2,
        thinking: bool | None = None,
        timeout_seconds: float | None = None,
    ) -> Iterator[dict[str, Any]]:
        """流式 chat completions，支持 function calling（agent 循环专用）。

        逐块产出事件：
        - ``{"type": "reasoning", "text": str}`` 思考模式思维链增量（仅思考模型输出）；
        - ``{"type": "delta", "text": str}`` 回答文本增量；
        - ``{"type": "tool_calls", "tool_calls": [...], "reasoning_content": str}``
          流结束后聚合完成的工具调用，每项为 ``{"id", "name", "arguments"}``
          （arguments 为原始 JSON 字符串）；``reasoning_content`` 是本轮思维链全文，
          思考模型要求在下一轮回传，否则请求报 400；
        - 最后一条之后 ``last_usage`` 与 ``complete()`` 语义一致。

        生成器是惰性的：调用方必须完整迭代才会触发请求并遇到异常。
        """
        from app.core.identity import ensure_ai_provider_access

        ensure_ai_provider_access()
        self._resolve_user_provider()
        if not self.configured:
            raise DeepSeekError("模型服务 API Key 未配置")

        payload: dict[str, Any] = {
            "model": self.settings.deepseek_model,
            "messages": messages,
            "max_tokens": max_tokens,
            "temperature": temperature,
            "stream": True,
            "stream_options": {"include_usage": True},
        }
        if tools:
            payload["tools"] = tools
            payload["tool_choice"] = "auto"
        if thinking is not None and self.provider_type == "deepseek":
            payload["thinking"] = {"type": "enabled" if thinking else "disabled"}

        # 工具调用按 index 分槽聚合：id/name 与 arguments 分片可能落在不同 chunk
        pending: dict[int, dict[str, str]] = {}
        reasoning_parts: list[str] = []
        usage: dict[str, int] | None = None
        url = self._request_url()
        timeout = self._timeout(timeout_seconds)
        try:
            with httpx.stream(
                "POST",
                url,
                headers={
                    "Authorization": f"Bearer {self.settings.deepseek_api_key}",
                    "Content-Type": "application/json",
                },
                json=payload,
                timeout=timeout,
                trust_env=False,
                follow_redirects=False,
                verify=True,
            ) as response:
                response.raise_for_status()
                streamed_bytes = 0
                for line in response.iter_lines():
                    streamed_bytes += len(line.encode("utf-8")) + 1
                    if streamed_bytes > _MAX_PROVIDER_RESPONSE_BYTES:
                        raise DeepSeekError("模型服务响应过大", code="provider_response_too_large")
                    if not line.startswith("data:"):
                        continue
                    data = line[len("data:"):].strip()
                    if not data or data == "[DONE]":
                        continue
                    try:
                        chunk = json.loads(data)
                    except json.JSONDecodeError:
                        continue
                    if isinstance(chunk.get("usage"), dict):
                        usage = {
                            key: int(chunk["usage"][key])
                            for key in ("prompt_tokens", "completion_tokens", "total_tokens")
                            if isinstance(chunk["usage"].get(key), (int, float))
                        } or None
                    choices = chunk.get("choices") or []
                    if not choices:
                        continue
                    delta = choices[0].get("delta") or {}
                    reasoning = delta.get("reasoning_content")
                    if isinstance(reasoning, str) and reasoning:
                        reasoning_parts.append(reasoning)
                        yield {"type": "reasoning", "text": reasoning}
                    content = delta.get("content")
                    if isinstance(content, str) and content:
                        yield {"type": "delta", "text": content}
                    for call in delta.get("tool_calls") or []:
                        index = int(call.get("index") or 0)
                        slot = pending.setdefault(index, {"id": "", "name": "", "arguments": ""})
                        if call.get("id"):
                            slot["id"] = str(call["id"])
                        function = call.get("function") or {}
                        if function.get("name"):
                            slot["name"] = str(function["name"])
                        arguments = function.get("arguments")
                        if isinstance(arguments, str):
                            slot["arguments"] += arguments
        except httpx.HTTPStatusError as exc:
            log_deepseek_provider_failure("chat_stream", "http_status", exc.response.status_code, provider=self.provider_type)
            self.last_usage = None
            raise DeepSeekError(
                _http_error_message(self.provider_type, exc.response.status_code),
                status_code=exc.response.status_code,
                retry_after=_retry_after(exc.response.headers.get('Retry-After')),
            ) from exc
        except (httpx.HTTPError, KeyError, IndexError, TypeError, ValueError) as exc:
            reason = "provider_transport" if isinstance(exc, httpx.HTTPError) else "provider_response_invalid"
            log_deepseek_provider_failure("chat_stream", reason, provider=self.provider_type)
            self.last_usage = None
            message = (
                _transport_error_message(self.provider_type, exc)
                if isinstance(exc, httpx.HTTPError)
                else f"{self._provider_label()} 返回了无效内容"
            )
            raise DeepSeekError(message, code=reason) from exc

        self.last_usage = usage
        if pending:
            yield {
                "type": "tool_calls",
                "reasoning_content": "".join(reasoning_parts) or None,
                "tool_calls": [
                    {
                        "id": slot["id"] or f"call_{index}",
                        "name": slot["name"],
                        "arguments": slot["arguments"],
                    }
                    for index, slot in sorted(pending.items())
                ],
            }

    def _chat_completions_url(self) -> str:
        return self._request_url()


def model_generation_client(
    *, system_snapshot: dict[str, Any] | None = None, client: DeepSeekClient | None = None,
) -> DeepSeekClient:
    """Select the provider for user-facing text generation.

    A personal default wins when the caller is admitted/bound to its owner.
    When the user has no personal default, an explicit system snapshot (source
    processing route) is preserved for backward compatibility; source parsing
    itself never calls this helper and keeps using ``provider_client``.
    """
    client = client or DeepSeekClient()
    if client.configured and getattr(client, "billing_source", "system") == "byok":
        return client
    if system_snapshot:
        from app.document_processing.config import provider_client

        return provider_client(system_snapshot)
    return client
