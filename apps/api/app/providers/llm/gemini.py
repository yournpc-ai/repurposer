"""First-class Google Gemini client (cloud & Desktop BYOK).

Speaks Google's OpenAI-compatible Chat Completions endpoint with:
- Native image + video + audio understanding (``understands_video_audio=True``)
- Multi-turn ``thought_signature`` (``extra_content``) preservation on tool calls
  so Gemini 2.5/3 thinking models complete arbitrarily deep tool loops cleanly
- Reasoning effort mapping (``low`` / ``medium`` / ``high``)
- Streaming retries, full tracing, and Gemini usage metering
- Transparent Plan A Desktop BYOK forwarding via ``_pooled_client()``
"""

from __future__ import annotations

import asyncio
import json
import time
from collections.abc import AsyncIterator
from typing import Any, TypeVar

import httpx
import structlog
from pydantic import BaseModel
from tenacity import retry, retry_if_exception, stop_after_attempt, wait_exponential

from app.config import settings
from app.providers.llm.base import (
    DeltaCallback,
    LLMError,
    ProviderCapabilities,
    ToolGeneration,
    current_reasoning_effort,
)
from app.providers.llm.openai_chat import (
    _ToolCallAccumulator,
    _pooled_client,
    _raise_for_status,
    _retryable_provider_error,
    _tool_call_from_object,
    _validated_json,
)
from app.providers.llm.trace import trace_finish, trace_start

logger = structlog.get_logger()
T = TypeVar("T", bound=BaseModel)

# Public Gemini list rates (USD per 1M tokens, <= 200k prompt context): (input, output, cache_read).
_PRICING_USD_PER_M: dict[str, tuple[float, float, float]] = {
    "gemini-2.5-pro": (1.25, 10.0, 0.3125),
    "gemini-2.5-flash": (0.30, 2.50, 0.075),
    "gemini-2.5-flash-lite": (0.10, 0.40, 0.025),
    "gemini-3": (1.25, 10.0, 0.3125),
}


def _match_pricing(model: str) -> tuple[float, float, float]:
    lowered = model.lower()
    for prefix in sorted(_PRICING_USD_PER_M, key=len, reverse=True):
        if lowered.startswith(prefix):
            return _PRICING_USD_PER_M[prefix]
    if "flash" in lowered:
        return _PRICING_USD_PER_M["gemini-2.5-flash"]
    return _PRICING_USD_PER_M["gemini-2.5-pro"]


def price_tokens(
    prompt_tokens: int,
    completion_tokens: int,
    *,
    model: str | None = None,
    cached_tokens: int = 0,
) -> float:
    in_rate, out_rate, cache_rate = _match_pricing(model or settings.gemini_model)
    uncached = max(prompt_tokens - cached_tokens, 0)
    return (
        uncached * in_rate
        + cached_tokens * cache_rate
        + completion_tokens * out_rate
    ) / 1_000_000.0


def _extract_cached_tokens(usage: dict[str, Any]) -> int:
    details = usage.get("prompt_tokens_details")
    if isinstance(details, dict) and details.get("cached_tokens") is not None:
        return int(details.get("cached_tokens") or 0)
    return int(usage.get("cached_tokens") or 0)


async def _record_usage(usage: dict[str, Any] | None, *, model: str) -> None:
    if not usage:
        return
    from app.metering import record_usage

    prompt_tokens = int(usage.get("prompt_tokens") or usage.get("input_tokens") or 0)
    completion_tokens = int(usage.get("completion_tokens") or usage.get("output_tokens") or 0)
    cached_tokens = _extract_cached_tokens(usage)
    if not prompt_tokens and not completion_tokens:
        return
    normalized: dict[str, int] = {
        "prompt_tokens": prompt_tokens,
        "completion_tokens": completion_tokens,
    }
    if cached_tokens:
        normalized["cached_tokens"] = cached_tokens
    logger.info(
        "gemini_usage",
        prompt_tokens=prompt_tokens,
        completion_tokens=completion_tokens,
        cached_tokens=cached_tokens,
    )
    cost_usd = price_tokens(
        prompt_tokens,
        completion_tokens,
        model=model,
        cached_tokens=cached_tokens,
    )
    await record_usage(
        normalized,
        provider="gemini",
        model=model,
        cost_usd=cost_usd,
    )


def _map_gemini_reasoning_effort(effort: str | None) -> str | None:
    if effort in {"low", "medium", "high"}:
        return effort
    if effort in {"xhigh", "max"}:
        return "high"
    return None


async def _iter_sse_json(response: httpx.Response) -> AsyncIterator[dict[str, Any]]:
    """Yield decoded JSON objects from an OpenAI-compatible SSE response stream."""
    async for raw_line in response.aiter_lines():
        line = raw_line.strip()
        if not line or line.startswith(":") or not line.startswith("data:"):
            continue
        payload = line[5:].strip()
        if not payload:
            continue
        if payload == "[DONE]":
            break
        try:
            event = json.loads(payload)
        except json.JSONDecodeError as exc:
            raise LLMError(f"Malformed Gemini SSE JSON chunk: {exc}") from exc
        if isinstance(event, dict):
            yield event


def _project_messages(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Keep text + image/video/audio parts; fold media in tool messages into follow-up user evidence."""
    projected: list[dict[str, Any]] = []
    evidence_parts: list[dict[str, Any]] = []

    def flush_evidence() -> None:
        if not evidence_parts:
            return
        projected.append({"role": "user", "content": list(evidence_parts)})
        evidence_parts.clear()

    for message in messages:
        role = message.get("role")
        content = message.get("content")
        if role != "tool" or not isinstance(content, list):
            if role != "tool":
                flush_evidence()
            # Keep Gemini's tool_calls extra_content (thought_signature), strip other private fields.
            clean_msg = {k: v for k, v in message.items() if not k.startswith("_")}
            projected.append(clean_msg)
            continue
        has_media = any(isinstance(part, dict) and part.get("type") != "text" for part in content)
        if not has_media:
            projected.append(message)
            continue
        tool_text: list[str] = []
        evidence_started = False
        for part in content:
            if not isinstance(part, dict):
                continue
            ptype = part.get("type")
            if ptype in {"image_url", "video_url", "input_audio"}:
                evidence_started = True
                evidence_parts.append(part)
            elif ptype == "text":
                text = str(part.get("text") or "")
                if evidence_started:
                    evidence_parts.append({"type": "text", "text": text})
                else:
                    tool_text.append(text)
            else:
                tool_text.append(f"Unsupported tool media part: {ptype}")
        projected.append({**message, "content": "\n".join(tool_text)})
    flush_evidence()
    return projected


class GeminiClient:
    """First-class Google Gemini client implementing ``LLMClient``."""

    provider = "gemini"

    def __init__(
        self,
        api_key: str | None = None,
        base_url: str | None = None,
        model: str | None = None,
    ) -> None:
        self._api_key = api_key
        self._base_url = base_url
        self._model = model
        self.capabilities = ProviderCapabilities(
            supports_native_tools=True,
            supports_json_schema=True,
            reasoning_dialect=None,
            supports_constrained_decoding=False,
            prompt_cache="passive_prefix",
            supports_image_input=True,
            supports_video_input=True,
            supports_tool_result_images=False,
            understands_video_audio=True,
        )

    @property
    def api_key(self) -> str:
        return self._api_key if self._api_key is not None else settings.gemini_api_key

    @property
    def base_url(self) -> str:
        return (self._base_url or settings.gemini_base_url).rstrip("/")

    @property
    def model(self) -> str:
        return self._model or settings.gemini_model

    def _require_key(self) -> None:
        if not self.api_key:
            raise LLMError("GEMINI_API_KEY not configured")

    def _headers(self) -> dict[str, str]:
        return {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
        }

    def _payload(
        self,
        messages: list[dict[str, Any]],
        *,
        temperature: float,
        thinking: bool | None,
        stream: bool,
        tools: list[dict[str, Any]] | None = None,
        tool_choice: str | dict[str, Any] = "auto",
        json_output: bool = False,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "model": self.model,
            "messages": _project_messages(messages),
            "temperature": temperature,
            "max_tokens": settings.gemini_max_output_tokens,
            "stream": stream,
        }
        if thinking is not False:
            mapped = _map_gemini_reasoning_effort(current_reasoning_effort())
            if mapped is not None:
                payload["reasoning_effort"] = mapped
        if stream:
            payload["stream_options"] = {"include_usage": True}
        if json_output:
            payload["response_format"] = {"type": "json_object"}
        if tools:
            payload["tools"] = tools
            payload["tool_choice"] = tool_choice
        return payload

    @retry(
        stop=stop_after_attempt(3),
        wait=wait_exponential(multiplier=1, min=2, max=10),
        retry=retry_if_exception(_retryable_provider_error),
        reraise=True,
    )
    async def generate(
        self,
        messages: list[dict],
        response_model: type[T],
        temperature: float = 0.3,
        thinking: bool = False,
        timeout_s: float | None = None,
    ) -> T:
        self._require_key()
        payload = self._payload(
            messages,
            temperature=temperature,
            thinking=thinking,
            stream=False,
            json_output=True,
        )
        call_id = trace_start(payload, "generate", provider="gemini", model=self.model)
        t0 = time.monotonic()
        try:
            async with _pooled_client() as client:
                response = await client.post(
                    f"{self.base_url}/chat/completions",
                    headers=self._headers(),
                    json=payload,
                    timeout=timeout_s or 180.0,
                )
                _raise_for_status(response, provider="Gemini")
                data = response.json()
        except Exception as exc:
            trace_finish(call_id, provider="gemini", model=self.model, error=exc)
            raise
        trace_finish(call_id, provider="gemini", model=self.model, response=data)
        await _record_usage(data.get("usage"), model=self.model)
        choice = (data.get("choices") or [{}])[0]
        message = choice.get("message") or {}
        logger.info(
            "llm_response",
            provider=self.provider,
            model=self.model,
            stream=False,
            duration_ms=int((time.monotonic() - t0) * 1000),
        )
        return _validated_json(
            response_model,
            message.get("content") or "",
            choice.get("finish_reason"),
            provider="Gemini",
        )

    async def generate_stream(
        self,
        messages: list[dict],
        response_model: type[T],
        temperature: float = 0.3,
        thinking: bool = False,
        on_delta: DeltaCallback | None = None,
        on_reasoning: DeltaCallback | None = None,
        timeout_s: float | None = None,
    ) -> T:
        self._require_key()
        payload = self._payload(
            messages,
            temperature=temperature,
            thinking=thinking,
            stream=True,
            json_output=True,
        )
        call_id = trace_start(payload, "generate_stream", provider="gemini", model=self.model)
        t0 = time.monotonic()
        emitted = False
        last_exc: Exception | None = None
        accumulated = ""
        finish_reason: str | None = None
        usage: dict[str, Any] | None = None

        for attempt in range(3):
            if attempt:
                await asyncio.sleep(min(2**attempt, 10))
            accumulated = ""
            finish_reason = None
            usage = None
            try:
                async with _pooled_client() as client:
                    async with client.stream(
                        "POST",
                        f"{self.base_url}/chat/completions",
                        headers=self._headers(),
                        json=payload,
                        timeout=timeout_s or 240.0,
                    ) as response:
                        if response.status_code != 200:
                            await response.aread()
                            _raise_for_status(response, provider="Gemini")
                        async for chunk in _iter_sse_json(response):
                            if chunk.get("usage"):
                                usage = chunk["usage"]
                            choices = chunk.get("choices") or []
                            if not choices:
                                continue
                            choice = choices[0]
                            if choice.get("finish_reason"):
                                finish_reason = choice["finish_reason"]
                            delta = choice.get("delta") or {}
                            reasoning = delta.get("reasoning_content")
                            if reasoning and on_reasoning is not None:
                                res = on_reasoning(reasoning)
                                if res is not None:
                                    await res
                            fragment = delta.get("content")
                            if fragment:
                                accumulated += fragment
                                if on_delta is not None:
                                    emitted = True
                                    res = on_delta(fragment)
                                    if res is not None:
                                        await res
            except (httpx.TransportError, LLMError, json.JSONDecodeError) as exc:
                last_exc = exc
                if emitted or attempt == 2 or not _retryable_provider_error(exc):
                    trace_finish(call_id, provider="gemini", model=self.model, error=exc)
                    if isinstance(exc, LLMError):
                        raise
                    raise LLMError(str(exc), user_key="provider_unreachable") from exc
                continue
            break
        else:
            if isinstance(last_exc, LLMError):
                raise last_exc
            raise LLMError(str(last_exc), user_key="provider_unreachable")

        trace_finish(
            call_id,
            provider="gemini",
            model=self.model,
            response={"content": accumulated, "finish_reason": finish_reason, "usage": usage},
        )
        await _record_usage(usage, model=self.model)
        logger.info(
            "llm_response",
            provider=self.provider,
            model=self.model,
            stream=True,
            duration_ms=int((time.monotonic() - t0) * 1000),
            content_chars=len(accumulated),
        )
        return _validated_json(response_model, accumulated, finish_reason, provider="Gemini")

    @retry(
        stop=stop_after_attempt(3),
        wait=wait_exponential(multiplier=1, min=2, max=10),
        retry=retry_if_exception(_retryable_provider_error),
        reraise=True,
    )
    async def generate_with_tools(
        self,
        messages: list[dict],
        tools: list[dict],
        temperature: float = 0.3,
        thinking: bool | None = None,
        tool_choice: str | dict = "auto",
    ) -> ToolGeneration:
        self._require_key()
        payload = self._payload(
            messages,
            temperature=temperature,
            thinking=thinking,
            stream=False,
            tools=tools,
            tool_choice=tool_choice,
        )
        call_id = trace_start(payload, "generate_with_tools", provider=self.provider, model=self.model)
        t0 = time.monotonic()
        try:
            async with _pooled_client() as client:
                response = await client.post(
                    f"{self.base_url}/chat/completions",
                    headers=self._headers(),
                    json=payload,
                    timeout=240.0,
                )
                _raise_for_status(response, provider="Gemini")
                data = response.json()
        except BaseException as exc:
            trace_finish(call_id, provider=self.provider, model=self.model, error=exc)
            raise
        trace_finish(call_id, provider=self.provider, model=self.model, response=data)
        await _record_usage(data.get("usage"), model=self.model)
        choice = (data.get("choices") or [{}])[0]
        message = choice.get("message") or {}
        finish_reason = choice.get("finish_reason")
        content = (message.get("content") or "").strip()
        raw_tool_calls = message.get("tool_calls") or []
        calls = [_tool_call_from_object(tc, finish_reason) for tc in raw_tool_calls]
        assistant_message: dict[str, Any] = {"role": "assistant", "content": content}
        if raw_tool_calls:
            # Preserves extra_content.google.thought_signature verbatim for multi-turn tool replay.
            assistant_message["tool_calls"] = raw_tool_calls
        logger.info(
            "llm_response",
            provider=self.provider,
            model=self.model,
            stream=False,
            tool_calls=True,
            duration_ms=int((time.monotonic() - t0) * 1000),
        )
        if not content and not calls:
            logger.warning("gemini_empty_generation", finish_reason=finish_reason, usage=data.get("usage"))
        return ToolGeneration(
            content=content,
            tool_calls=calls,
            assistant_message=assistant_message,
            prompt_tokens=(data.get("usage") or {}).get("prompt_tokens"),
        )

    async def generate_stream_with_tools(
        self,
        messages: list[dict],
        tools: list[dict],
        temperature: float = 0.3,
        thinking: bool | None = None,
        tool_choice: str | dict = "auto",
        on_delta: DeltaCallback | None = None,
        on_reasoning: DeltaCallback | None = None,
        on_tool_call: DeltaCallback | None = None,
    ) -> ToolGeneration:
        self._require_key()
        payload = self._payload(
            messages,
            temperature=temperature,
            thinking=thinking,
            stream=True,
            tools=tools,
            tool_choice=tool_choice,
        )
        call_id = trace_start(payload, "generate_stream_with_tools", provider="gemini", model=self.model)
        t0 = time.monotonic()
        emitted = False
        last_exc: Exception | None = None
        accumulated = ""
        usage: dict[str, Any] | None = None
        finish_reason: str | None = None
        accumulator = _ToolCallAccumulator()

        for attempt in range(3):
            if attempt:
                await asyncio.sleep(min(2**attempt, 10))
            accumulated = ""
            usage = None
            finish_reason = None
            accumulator = _ToolCallAccumulator()
            try:
                async with _pooled_client() as client:
                    async with client.stream(
                        "POST",
                        f"{self.base_url}/chat/completions",
                        headers=self._headers(),
                        json=payload,
                        timeout=httpx.Timeout(120, read=600),
                    ) as response:
                        if response.status_code != 200:
                            await response.aread()
                            _raise_for_status(response, provider="Gemini")
                        async for chunk in _iter_sse_json(response):
                            if chunk.get("usage"):
                                usage = chunk["usage"]
                            choices = chunk.get("choices") or []
                            if not choices:
                                continue
                            choice = choices[0]
                            if choice.get("finish_reason"):
                                finish_reason = choice["finish_reason"]
                            delta = choice.get("delta") or {}
                            reasoning = delta.get("reasoning_content")
                            if reasoning and on_reasoning is not None:
                                res = on_reasoning(reasoning)
                                if res is not None:
                                    await res
                            fragment = delta.get("content")
                            if fragment:
                                accumulated += fragment
                                if on_delta is not None:
                                    emitted = True
                                    res = on_delta(fragment)
                                    if res is not None:
                                        await res
                            tool_deltas = delta.get("tool_calls") or []
                            if tool_deltas:
                                names = accumulator.feed(tool_deltas)
                                if names and on_tool_call is not None:
                                    for name in names:
                                        emitted = True
                                        res = on_tool_call(name)
                                        if res is not None:
                                            await res
            except (httpx.TransportError, LLMError, json.JSONDecodeError) as exc:
                last_exc = exc
                if emitted or attempt == 2 or not _retryable_provider_error(exc):
                    trace_finish(call_id, provider="gemini", model=self.model, error=exc)
                    if isinstance(exc, LLMError):
                        raise
                    raise LLMError(str(exc), user_key="provider_unreachable") from exc
                continue
            break
        else:
            if isinstance(last_exc, LLMError):
                raise last_exc
            raise LLMError(str(last_exc), user_key="provider_unreachable")

        trace_finish(
            call_id,
            provider="gemini",
            model=self.model,
            response={
                "content": accumulated,
                "tool_calls": accumulator.raw_calls(),
                "finish_reason": finish_reason,
                "usage": usage,
            },
        )
        calls = accumulator.finish(finish_reason)
        await _record_usage(usage, model=self.model)
        logger.info(
            "llm_response",
            provider=self.provider,
            model=self.model,
            stream=True,
            tool_calls=True,
            duration_ms=int((time.monotonic() - t0) * 1000),
            content_chars=len(accumulated),
        )
        content = accumulated.strip()
        assistant_message: dict[str, Any] = {"role": "assistant", "content": content}
        if calls:
            assistant_message["tool_calls"] = accumulator.wire_calls()
        if not content and not calls:
            logger.warning("gemini_empty_generation", finish_reason=finish_reason, usage=usage)
        return ToolGeneration(
            content=content,
            tool_calls=calls,
            assistant_message=assistant_message,
            prompt_tokens=(usage or {}).get("prompt_tokens"),
        )


gemini_client = GeminiClient()
