"""Unified b.ai multi-model gateway client (Chat + Image + Video) and USD pricing.

Speaks the OpenAI-compatible ``https://api.b.ai/v1`` surface for chat completions,
16-multiple image generation (``gpt-image-2``), and 3-step async video generation
(``seedance-2.0-mini``). All USD amounts feed Rookie's single ``credits_for_usd``
conversion seam. Strictly reads ``settings.bai_api_key`` from env.
"""

from __future__ import annotations

import asyncio
import base64
import json
import time
from collections.abc import AsyncIterator
from typing import Any, TypeVar

import httpx
import structlog
from pydantic import BaseModel, ValidationError
from tenacity import retry, retry_if_exception, stop_after_attempt, wait_exponential

from app.config import settings
from app.providers.llm.base import (
    DeltaCallback,
    LLMError,
    LLMSchemaError,
    ProviderCapabilities,
    ToolGeneration,
    current_reasoning_effort,
)
from app.providers.llm.openai_chat import (
    _ToolCallAccumulator,
    _loads_with_comma_repair,
    _pooled_client,
    _raise_for_status,
    _retryable_provider_error,
    _tool_call_from_object,
)
from app.providers.llm.trace import trace_finish, trace_start

logger = structlog.get_logger()
T = TypeVar("T", bound=BaseModel)

# ---- Official b.ai USD pricing tables ----------------------------------------

# USD per 1M tokens.
BAI_CHAT_PRICING: dict[str, dict[str, float]] = {
    "deepseek-v4.1-flash": {
        "prompt": 0.15,
        "completion": 0.60,
        "cache_read": 0.003,
    },
    "claude-sonnet-5.5": {
        "prompt": 2.00,
        "completion": 10.00,
        "cache_read": 0.20,
    },
    "claude-opus-5.5": {
        "prompt": 4.00,
        "completion": 20.00,
        "cache_read": 0.20,
    },
    "gpt-5.2": {
        "prompt": 1.75,
        "completion": 14.00,
        "cache_read": 0.175,
    },
    "gpt-6.3-astra": {
        "prompt": 8.00,
        "completion": 40.00,
        "cache_read": 0.40,
    },
    "gpt-6.2-astra": {
        "prompt": 8.00,
        "completion": 40.00,
        "cache_read": 0.40,
    },
    "gpt-6.2-sol": {
        "prompt": 2.00,
        "completion": 10.00,
        "cache_read": 0.10,
    },
    "gemini-4-neon": {
        "prompt": 3.00,
        "completion": 15.00,
        "cache_read": 0.15,
    },
}

BAI_CHAT_CAPABILITIES: dict[str, ProviderCapabilities] = {
    "deepseek-v4.1-flash": ProviderCapabilities(
        supports_native_tools=True,
        supports_json_schema=True,
        reasoning_dialect="reasoning_content",
        supports_constrained_decoding=False,
        prompt_cache="passive_prefix",
        supports_image_input=True,
        supports_video_input=False,
        supports_tool_result_images=True,
        understands_video_audio=False,
    ),
    "claude-sonnet-5.5": ProviderCapabilities(
        supports_native_tools=True,
        supports_json_schema=True,
        reasoning_dialect="reasoning_content",
        supports_constrained_decoding=False,
        prompt_cache="passive_prefix",
        supports_image_input=True,
        supports_video_input=False,
        supports_tool_result_images=True,
        understands_video_audio=False,
    ),
    "claude-opus-5.5": ProviderCapabilities(
        supports_native_tools=True,
        supports_json_schema=True,
        reasoning_dialect="reasoning_content",
        supports_constrained_decoding=False,
        prompt_cache="passive_prefix",
        supports_image_input=True,
        supports_video_input=False,
        supports_tool_result_images=True,
        understands_video_audio=False,
    ),
    "gpt-5.2": ProviderCapabilities(
        supports_native_tools=True,
        supports_json_schema=True,
        reasoning_dialect="reasoning_content",
        supports_constrained_decoding=False,
        prompt_cache="passive_prefix",
        supports_image_input=True,
        supports_video_input=False,
        supports_tool_result_images=True,
        understands_video_audio=False,
    ),
    "gpt-6.3-astra": ProviderCapabilities(
        supports_native_tools=True,
        supports_json_schema=True,
        reasoning_dialect="reasoning_content",
        supports_constrained_decoding=False,
        prompt_cache="passive_prefix",
        supports_image_input=True,
        supports_video_input=False,
        supports_tool_result_images=True,
        understands_video_audio=False,
    ),
    "gpt-6.2-astra": ProviderCapabilities(
        supports_native_tools=True,
        supports_json_schema=True,
        reasoning_dialect="reasoning_content",
        supports_constrained_decoding=False,
        prompt_cache="passive_prefix",
        supports_image_input=True,
        supports_video_input=False,
        supports_tool_result_images=True,
        understands_video_audio=False,
    ),
    "gpt-6.2-sol": ProviderCapabilities(
        supports_native_tools=True,
        supports_json_schema=True,
        reasoning_dialect="reasoning_content",
        supports_constrained_decoding=False,
        prompt_cache="passive_prefix",
        supports_image_input=True,
        supports_video_input=False,
        supports_tool_result_images=True,
        understands_video_audio=False,
    ),
    "gemini-4-neon": ProviderCapabilities(
        supports_native_tools=True,
        supports_json_schema=True,
        reasoning_dialect="reasoning_content",
        supports_constrained_decoding=False,
        prompt_cache="passive_prefix",
        supports_image_input=True,
        supports_video_input=True,
        supports_tool_result_images=True,
        understands_video_audio=True,
    ),
}

# CRITICAL 16-multiple image dimensions for gpt-image-2.
BAI_IMAGE_SIZE_MAP: dict[str, str] = {
    "16:9": "1920x1088",
    "9:16": "1088x1920",
    "1:1": "1024x1024",
    "3:4": "1152x1536",
    "4:3": "1536x1152",
}

BAI_IMAGE_PRICING: dict[str, dict[str, Any]] = {
    "minimax-h3-image": {
        "text_input_per_mtoken": 2.30,
        "image_input_per_mtoken": 1.50,
        "image_output_per_mtoken": 3.80,
        "fallback_usd": 0.03,
        "quote_range_usd": (0.02, 0.07),
    },
    "gpt-image-2": {
        "text_input_per_mtoken": 5.00,
        "image_input_per_mtoken": 8.00,
        "image_output_per_mtoken": 30.00,
        "fallback_usd": 0.08,
        "quote_range_usd": (0.04, 0.15),
    },
}

BAI_VIDEO_PRICING: dict[str, dict[str, Any]] = {
    "seedance-2.6": {
        "video_output_per_mtoken": 11.70,
        "video_with_input_per_mtoken": 7.00,
        "fallback_usd_per_second": 0.18,
        "quote_low_per_second": 0.12,
        "quote_high_per_second": 0.36,
        "allowed_durations": (4, 5, 6, 8),
        "resolution": "720p",
    },
    "seedance-2.0": {
        "video_output_per_mtoken": 7.00,
        "video_with_input_per_mtoken": 4.30,
        "fallback_usd_per_second": 0.11,
        "quote_low_per_second": 0.07,
        "quote_high_per_second": 0.22,
        "allowed_durations": (4, 5, 6, 8),
        "resolution": "720p",
    },
    "seedance-2.0-mini": {
        "video_output_per_mtoken": 3.50,
        "video_with_input_per_mtoken": 2.10,
        "fallback_usd_per_second": 0.06,
        "quote_low_per_second": 0.04,
        "quote_high_per_second": 0.12,
        "allowed_durations": (4, 5, 6, 8),
        "resolution": "720p",
    },
}


# ---- Model classification helpers -------------------------------------------


def is_bai_chat_model(model: str | None) -> bool:
    return bool(model and model in BAI_CHAT_PRICING)


def is_bai_image_model(model: str | None) -> bool:
    return bool(model and model in BAI_IMAGE_PRICING)


def is_bai_video_model(model: str | None) -> bool:
    return bool(model and model in BAI_VIDEO_PRICING)


def is_bai_model(model: str | None) -> bool:
    return is_bai_chat_model(model) or is_bai_image_model(model) or is_bai_video_model(model)


def image_size_for_ratio(aspect_ratio: str) -> str:
    return BAI_IMAGE_SIZE_MAP.get(aspect_ratio, BAI_IMAGE_SIZE_MAP["16:9"])


def _cached_tokens_from_usage(usage: dict[str, Any]) -> int:
    direct = usage.get("prompt_cache_hit_tokens")
    if direct is None:
        direct = usage.get("cached_tokens")
    if direct is not None:
        return int(direct)
    details = usage.get("prompt_tokens_details")
    if isinstance(details, dict) and details.get("cached_tokens") is not None:
        return int(details["cached_tokens"])
    return 0


def _explicit_cost_usd(payload: dict[str, Any] | None) -> float | None:
    """Read provider-reported actual USD cost if included in a response or usage block."""
    if not isinstance(payload, dict):
        return None
    if payload.get("cost_usd") is not None:
        try:
            return max(0.0, float(payload["cost_usd"]))
        except (TypeError, ValueError):
            pass
    usage = payload.get("usage")
    if isinstance(usage, dict) and usage.get("cost_usd") is not None:
        try:
            return max(0.0, float(usage["cost_usd"]))
        except (TypeError, ValueError):
            pass
    return None


def _cache_write_tokens_from_usage(usage: dict[str, Any]) -> tuple[int, int]:
    """Return ``(write_5m_tokens, write_1h_tokens)`` reported by Claude on b.ai."""
    write_5m = int(usage.get("claude_cache_creation_5_m_tokens") or 0)
    write_1h = int(usage.get("claude_cache_creation_1_h_tokens") or 0)
    if write_5m or write_1h:
        return max(0, write_5m), max(0, write_1h)
    details = usage.get("prompt_tokens_details")
    if isinstance(details, dict):
        cw = details.get("cache_write_tokens")
        if cw is None:
            cw = details.get("cached_creation_tokens")
        if cw is not None:
            return max(0, int(cw)), 0
    return 0, 0


def model_discount(model: str | None) -> float:
    """Return active promotional multiplier in (0, 1.0] for any cloud model ID."""
    if not model:
        return 1.0
    try:
        from app.platform.configs import peek_config

        table = peek_config("billing.model_discounts")
    except Exception:
        return 1.0
    if not isinstance(table, dict):
        return 1.0
    raw = table.get(model)
    try:
        val = float(raw)
    except (TypeError, ValueError):
        return 1.0
    if 0.0 < val < 1.0:
        return val
    return 1.0


chat_model_discount = model_discount


def active_model_discounts(models: list[str] | tuple[str, ...]) -> dict[str, float]:
    """Return only models with an active discount multiplier (< 1.0)."""
    out: dict[str, float] = {}
    for model in models:
        mult = model_discount(model)
        if 0.0 < mult < 1.0:
            out[model] = round(mult, 4)
    return out


active_chat_model_discounts = active_model_discounts


def price_tokens(
    prompt_tokens: int,
    completion_tokens: int,
    *,
    model: str | None = None,
    cached_tokens: int = 0,
    cache_write_5m_tokens: int = 0,
    cache_write_1h_tokens: int = 0,
    apply_discount: bool = True,
) -> float:
    """Price chat token counts against ``BAI_CHAT_PRICING`` (USD)."""
    key = model or (settings.bai_chat_models[0] if settings.bai_chat_models else "deepseek-v4.1-flash")
    line = BAI_CHAT_PRICING.get(key)
    if line is None:
        raise ValueError(f"no b.ai chat pricing line for model {key!r}")
    total_prompt = max(0, int(prompt_tokens or 0))
    cached = max(0, min(int(cached_tokens or 0), total_prompt))
    remaining = max(0, total_prompt - cached)
    write_5m = max(0, min(int(cache_write_5m_tokens or 0), remaining))
    write_1h = max(0, min(int(cache_write_1h_tokens or 0), max(0, remaining - write_5m)))
    uncached = max(0, remaining - write_5m - write_1h)
    completion = max(0, int(completion_tokens or 0))
    base_usd = (
        uncached * line["prompt"]
        + write_5m * (line["prompt"] * 1.25)
        + write_1h * (line["prompt"] * 2.0)
        + cached * line["cache_read"]
        + completion * line["completion"]
    ) / 1_000_000.0
    return base_usd * (chat_model_discount(key) if apply_discount else 1.0)


def price_chat_usage(usage: dict[str, Any], *, model: str) -> float:
    """Price one actual b.ai chat completion usage block (USD)."""
    explicit = _explicit_cost_usd(usage)
    if explicit is not None:
        return explicit
    prompt = int(usage.get("prompt_tokens") or usage.get("input_tokens") or 0)
    completion = int(usage.get("completion_tokens") or usage.get("output_tokens") or 0)
    cached = _cached_tokens_from_usage(usage)
    write_5m, write_1h = _cache_write_tokens_from_usage(usage)
    return price_tokens(
        prompt,
        completion,
        model=model,
        cached_tokens=cached,
        cache_write_5m_tokens=write_5m,
        cache_write_1h_tokens=write_1h,
    )


def image_quote_range_usd(model: str = "gpt-image-2") -> tuple[float, float]:
    spec = BAI_IMAGE_PRICING.get(model)
    if spec is None:
        raise ValueError(f"no b.ai image pricing line for model {model!r}")
    low, high = spec["quote_range_usd"]
    mult = model_discount(model)
    return round(float(low) * mult, 6), round(float(high) * mult, 6)


def price_image_response(body: dict[str, Any] | None, *, model: str = "gpt-image-2") -> float:
    """Compute exact actual USD for a token-billed b.ai image response."""
    spec = BAI_IMAGE_PRICING.get(model)
    if spec is None:
        raise ValueError(f"no b.ai image pricing line for model {model!r}")
    explicit = _explicit_cost_usd(body)
    if explicit is not None:
        return explicit
    mult = model_discount(model)
    usage = body.get("usage") if isinstance(body, dict) else None
    if not isinstance(usage, dict) or not usage:
        return round(float(spec["fallback_usd"]) * mult, 6)

    details = usage.get("input_tokens_details")
    text_in = 0
    image_in = 0
    if isinstance(details, dict):
        text_in = int(details.get("text_tokens") or 0)
        image_in = int(details.get("image_tokens") or 0)
    if not text_in and not image_in:
        if usage.get("text_tokens") is not None or usage.get("image_tokens") is not None:
            text_in = int(usage.get("text_tokens") or 0)
            image_in = int(usage.get("image_tokens") or 0)
        else:
            text_in = int(usage.get("input_tokens") or usage.get("prompt_tokens") or 0)

    output_tokens = int(
        usage.get("output_tokens")
        or usage.get("completion_tokens")
        or (usage.get("output_tokens_details") or {}).get("image_tokens")
        or 0
    )
    if text_in == 0 and image_in == 0 and output_tokens == 0:
        return round(float(spec["fallback_usd"]) * mult, 6)

    return round(
        (
            (
                text_in * spec["text_input_per_mtoken"]
                + image_in * spec["image_input_per_mtoken"]
                + output_tokens * spec["image_output_per_mtoken"]
            )
            / 1_000_000.0
        )
        * mult,
        6,
    )


def video_quote_range_usd(duration: int, model: str = "seedance-2.0-mini") -> tuple[float, float]:
    spec = BAI_VIDEO_PRICING.get(model)
    if spec is None:
        raise ValueError(f"no b.ai video pricing line for model {model!r}")
    dur = float(duration)
    return round(spec["quote_low_per_second"] * dur, 6), round(spec["quote_high_per_second"] * dur, 6)


def price_video_response(
    body: dict[str, Any] | None,
    *,
    duration: int,
    has_video_input: bool = False,
    model: str = "seedance-2.0-mini",
) -> float:
    """Compute exact actual USD for a token-billed ``seedance-2.0-mini`` task."""
    spec = BAI_VIDEO_PRICING.get(model)
    if spec is None:
        raise ValueError(f"no b.ai video pricing line for model {model!r}")
    explicit = _explicit_cost_usd(body)
    if explicit is not None:
        return explicit
    usage = body.get("usage") if isinstance(body, dict) else None
    if not isinstance(usage, dict) or not usage:
        return round(float(spec["fallback_usd_per_second"]) * float(duration), 6)

    video_tokens = int(
        usage.get("completion_tokens")
        or usage.get("video_tokens")
        or usage.get("total_tokens")
        or 0
    )
    if video_tokens <= 0:
        return round(float(spec["fallback_usd_per_second"]) * float(duration), 6)

    rate = (
        spec["video_with_input_per_mtoken"]
        if has_video_input
        else spec["video_output_per_mtoken"]
    )
    return round(video_tokens * rate / 1_000_000.0, 6)


# ---- Chat wire helpers -------------------------------------------------------


def _clean_json(raw: str) -> str:
    cleaned = raw.strip()
    if cleaned.startswith("```"):
        lines = cleaned.splitlines()
        if lines and lines[0].startswith("```"):
            lines = lines[1:]
        if lines and lines[-1].strip() == "```":
            lines = lines[:-1]
        cleaned = "\n".join(lines).strip()
    return cleaned


def _validated_json(response_model: type[T], raw: str, finish_reason: str | None) -> T:
    if finish_reason == "length":
        raise LLMSchemaError("b.ai JSON output was truncated (finish_reason=length)")
    content = _clean_json(raw)
    if not content:
        raise LLMSchemaError("b.ai returned empty JSON output")
    try:
        parsed = _loads_with_comma_repair(content)
    except json.JSONDecodeError as exc:
        raise LLMSchemaError(f"Failed to parse b.ai JSON output: {exc}\nRaw: {content[:500]}") from exc
    try:
        return response_model.model_validate(parsed)
    except ValidationError as exc:
        logger.error("bai_json_validation_failed", error=str(exc), raw_content=content[:1000])
        raise LLMSchemaError(f"Failed to validate b.ai response: {exc}\nRaw: {content[:500]}") from exc


async def _iter_sse_json(response: httpx.Response) -> AsyncIterator[dict[str, Any]]:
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
            raise LLMError(f"Malformed b.ai SSE JSON chunk: {exc}") from exc
        if isinstance(event, dict):
            yield event


async def _record_chat_usage(usage: dict[str, Any] | None, *, model: str) -> None:
    if not usage:
        return
    from app.metering import record_usage

    logger.info(
        "bai_usage",
        model=model,
        **{k: v for k, v in usage.items() if "token" in k or "cache" in k or k in {"cost_usd", "credits"}},
    )
    try:
        actual_usd = price_chat_usage(usage, model=model)
    except Exception as exc:  # noqa: BLE001 — metering must never break generation
        logger.warning("bai_usage_price_failed", model=model, error=str(exc))
        actual_usd = None
    await record_usage(usage, provider="bai", model=model, cost_usd=actual_usd)


def _headers(api_key: str) -> dict[str, str]:
    return {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
    }


def _require_key(api_key: str) -> None:
    if not api_key:
        raise LLMError("BAI_API_KEY not configured", user_key="provider_unavailable")


def _project_messages(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Lift tool-role ``image_url`` parts into a following user message.

    OpenAI-compatible gateways (including b.ai's Claude & GPT bridges) reject
    ``image_url`` blocks inside ``role="tool"`` messages. Keeping contiguous
    tool results text-only and placing their images right after the group in a
    ``role="user"`` message lets every b.ai model see style frames & previews
    without HTTP 400 failures.
    """
    projected: list[dict[str, Any]] = []
    pending_evidence: list[dict[str, Any]] = []

    def flush_evidence() -> None:
        nonlocal pending_evidence
        if pending_evidence:
            projected.append({"role": "user", "content": pending_evidence})
            pending_evidence = []

    for message in messages:
        content = message.get("content")
        if message.get("role") != "tool" or not isinstance(content, list):
            flush_evidence()
            projected.append(message)
            continue
        has_images = any(
            isinstance(part, dict) and part.get("type") == "image_url"
            for part in content
        )
        if not has_images:
            projected.append(message)
            continue
        tool_text: list[str] = []
        evidence_started = False
        for part in content:
            if not isinstance(part, dict):
                continue
            if part.get("type") == "image_url":
                evidence_started = True
                pending_evidence.append(part)
            elif part.get("type") == "text":
                if evidence_started:
                    pending_evidence.append(part)
                else:
                    tool_text.append(part.get("text") or "")
            else:
                tool_text.append(f"Unsupported tool media part: {part.get('type')}")
        projected.append({**message, "content": "\n".join(tool_text)})
    flush_evidence()
    return projected


def _tag_message_ephemeral(message: dict[str, Any]) -> dict[str, Any] | None:
    """Attach Anthropic ``cache_control: ephemeral`` to a message without mutating input."""
    content = message.get("content")
    if isinstance(content, str):
        if not content:
            return None
        return {
            **message,
            "content": [
                {
                    "type": "text",
                    "text": content,
                    "cache_control": {"type": "ephemeral"},
                }
            ],
        }
    if isinstance(content, list) and content:
        parts = [dict(part) if isinstance(part, dict) else part for part in content]
        for idx in range(len(parts) - 1, -1, -1):
            if isinstance(parts[idx], dict):
                parts[idx] = {**parts[idx], "cache_control": {"type": "ephemeral"}}
                return {**message, "content": parts}
    return None


def _apply_claude_cache_control(
    messages: list[dict[str, Any]],
    tools: list[dict[str, Any]] | None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]] | None]:
    """Place explicit Anthropic ephemeral cache breakpoints on the stable prefix.

    Without explicit breakpoints, b.ai's Claude bridge marks only the volatile
    final message, causing 0% cache hits and 1.25x cache-write charges on every
    tool iteration. Marking ``tools[-1]``, ``system``, and the last stable
    message before the final turn message locks 85–95% of prompt tokens in cache.
    """
    out_tools: list[dict[str, Any]] | None = tools
    if tools:
        out_tools = list(tools)
        out_tools[-1] = {**out_tools[-1], "cache_control": {"type": "ephemeral"}}

    out_msgs = list(messages)
    tagged_indices: set[int] = set()
    if out_msgs and out_msgs[0].get("role") == "system":
        tagged = _tag_message_ephemeral(out_msgs[0])
        if tagged is not None:
            out_msgs[0] = tagged
            tagged_indices.add(0)

    # Tag the last stable non-empty message before the final (volatile state) message.
    for idx in range(len(out_msgs) - 2, 0, -1):
        if idx in tagged_indices:
            continue
        tagged = _tag_message_ephemeral(out_msgs[idx])
        if tagged is not None:
            out_msgs[idx] = tagged
            tagged_indices.add(idx)
            break

    return out_msgs, out_tools


# ---- Unified Chat Client -----------------------------------------------------


class BAIChatClient:
    """OpenAI-compatible Chat Completions client for all b.ai chat models."""

    provider = "bai"

    def __init__(
        self,
        model: str | None = None,
        api_key: str | None = None,
        base_url: str | None = None,
    ) -> None:
        self._model = model or (settings.bai_chat_models[0] if settings.bai_chat_models else "deepseek-v4.1-flash")
        self._api_key = api_key
        self._base_url = base_url
        self.capabilities = BAI_CHAT_CAPABILITIES.get(
            self._model,
            ProviderCapabilities(
                supports_native_tools=True,
                supports_json_schema=True,
                reasoning_dialect="reasoning_content",
                prompt_cache="passive_prefix",
                supports_image_input=True,
                supports_tool_result_images=True,
            ),
        )

    @property
    def model(self) -> str:
        return self._model

    @property
    def api_key(self) -> str:
        return self._api_key if self._api_key is not None else settings.bai_api_key

    @property
    def base_url(self) -> str:
        return (self._base_url or settings.bai_base_url).rstrip("/")

    def _payload(
        self,
        messages: list[dict],
        *,
        temperature: float,
        stream: bool,
        thinking: bool | None = None,
        tools: list[dict] | None = None,
        tool_choice: str | dict = "auto",
        json_output: bool = False,
    ) -> dict[str, Any]:
        wire_messages = _project_messages(messages)
        wire_tools = tools
        if self.model.startswith("claude-"):
            wire_messages, wire_tools = _apply_claude_cache_control(wire_messages, wire_tools)
        effort = current_reasoning_effort() or (
            settings.minimax_reasoning_effort if self.model.startswith("deepseek-") else None
        )
        is_thinking_deepseek = self.model.startswith("deepseek-") and (thinking is not False)
        payload: dict[str, Any] = {
            "model": self.model,
            "messages": wire_messages,
            "stream": stream,
        }
        # DeepSeek adaptive thinking models collapse visual creativity when pinned to low
        # tool-call temperatures (e.g. 0.2); omit temperature while thinking is active to
        # match the minimax/DeepSeek-Flash baseline.
        if not is_thinking_deepseek:
            payload["temperature"] = temperature
        if effort and (thinking is not False):
            payload["reasoning_effort"] = effort
        if stream:
            payload["stream_options"] = {"include_usage": True}
        if json_output:
            payload["response_format"] = {"type": "json_object"}
        if wire_tools is not None:
            payload["tools"] = wire_tools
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
        _require_key(self.api_key)
        payload = self._payload(
            messages,
            temperature=temperature,
            thinking=thinking,
            stream=False,
            json_output=True,
        )
        call_id = trace_start(payload, "generate", provider=self.provider, model=self.model)
        t0 = time.monotonic()
        try:
            async with _pooled_client() as client:
                response = await client.post(
                    f"{self.base_url}/chat/completions",
                    headers=_headers(self.api_key),
                    json=payload,
                    timeout=timeout_s or 180.0,
                )
                _raise_for_status(response, provider="b.ai")
                data = response.json()
        except Exception as exc:
            trace_finish(call_id, provider=self.provider, model=self.model, error=exc)
            raise
        trace_finish(call_id, provider=self.provider, model=self.model, response=data)
        await _record_chat_usage(data.get("usage"), model=self.model)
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
            response_model, message.get("content") or "", choice.get("finish_reason")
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
        _require_key(self.api_key)
        payload = self._payload(
            messages,
            temperature=temperature,
            thinking=thinking,
            stream=True,
            json_output=True,
        )
        call_id = trace_start(payload, "generate_stream", provider=self.provider, model=self.model)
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
                        headers=_headers(self.api_key),
                        json=payload,
                        timeout=timeout_s or httpx.Timeout(120, read=600),
                    ) as response:
                        if response.status_code != 200:
                            await response.aread()
                            _raise_for_status(response, provider="b.ai")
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
                    trace_finish(call_id, provider=self.provider, model=self.model, error=exc)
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
            provider=self.provider,
            model=self.model,
            response={"content": accumulated, "finish_reason": finish_reason, "usage": usage},
        )
        await _record_chat_usage(usage, model=self.model)
        logger.info(
            "llm_response",
            provider=self.provider,
            model=self.model,
            stream=True,
            duration_ms=int((time.monotonic() - t0) * 1000),
            content_chars=len(accumulated),
        )
        return _validated_json(response_model, accumulated, finish_reason)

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
        _require_key(self.api_key)
        payload = self._payload(
            messages,
            temperature=temperature,
            thinking=thinking,
            stream=False,
            tools=tools,
            tool_choice=tool_choice,
        )
        call_id = trace_start(payload, "generate_with_tools", provider=self.provider, model=self.model)
        try:
            async with _pooled_client() as client:
                response = await client.post(
                    f"{self.base_url}/chat/completions",
                    headers=_headers(self.api_key),
                    json=payload,
                    timeout=240.0,
                )
                _raise_for_status(response, provider="b.ai")
                data = response.json()
        except Exception as exc:
            trace_finish(call_id, provider=self.provider, model=self.model, error=exc)
            raise
        trace_finish(call_id, provider=self.provider, model=self.model, response=data)
        await _record_chat_usage(data.get("usage"), model=self.model)
        choice = (data.get("choices") or [{}])[0]
        message = choice.get("message") or {}
        finish_reason = choice.get("finish_reason")
        content = (message.get("content") or "").strip()
        calls = [
            _tool_call_from_object(tc, finish_reason)
            for tc in message.get("tool_calls") or []
        ]
        return ToolGeneration(
            content=content,
            tool_calls=calls,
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
        _require_key(self.api_key)
        payload = self._payload(
            messages,
            temperature=temperature,
            thinking=thinking,
            stream=True,
            tools=tools,
            tool_choice=tool_choice,
        )
        call_id = trace_start(
            payload, "generate_stream_with_tools", provider=self.provider, model=self.model
        )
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
                        headers=_headers(self.api_key),
                        json=payload,
                        timeout=httpx.Timeout(120, read=600),
                    ) as response:
                        if response.status_code != 200:
                            await response.aread()
                            _raise_for_status(response, provider="b.ai")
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
                    trace_finish(call_id, provider=self.provider, model=self.model, error=exc)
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
            provider=self.provider,
            model=self.model,
            response={
                "content": accumulated,
                "tool_calls": accumulator.raw_calls(),
                "finish_reason": finish_reason,
                "usage": usage,
            },
        )
        calls = accumulator.finish(finish_reason)
        await _record_chat_usage(usage, model=self.model)
        logger.info(
            "llm_response",
            provider=self.provider,
            model=self.model,
            stream=True,
            tool_calls=True,
            duration_ms=int((time.monotonic() - t0) * 1000),
            content_chars=len(accumulated),
        )
        return ToolGeneration(
            content=accumulated.strip(),
            tool_calls=calls,
            prompt_tokens=(usage or {}).get("prompt_tokens"),
        )


# ---- Image Generation (gpt-image-2) -----------------------------------------


async def generate_image(
    prompt: str,
    *,
    aspect_ratio: str = "16:9",
    model: str | None = None,
    api_key: str | None = None,
    base_url: str | None = None,
) -> dict[str, Any]:
    """Generate a single PNG image via b.ai ``POST /v1/images/generations``.

    Returns ``{"image_bytes": bytes, "b64_json": str, "size": str, "cost_usd": float, "usage": dict, "model": str}``.
    Handles both ``data[0]["b64_json"]`` and ``data[0]["url"]`` responses.
    """
    key = api_key if api_key is not None else settings.bai_api_key
    _require_key(key)
    root = (base_url or settings.bai_base_url).rstrip("/")
    chosen_model = model or settings.bai_image_model
    size = image_size_for_ratio(aspect_ratio)
    payload: dict[str, Any] = {
        "model": chosen_model,
        "prompt": prompt,
        "size": size,
        "n": 1,
    }
    if chosen_model.startswith("gpt-image"):
        payload.update(
            {
                "quality": "high",
                "output_format": "png",
                "background": "opaque",
                "moderation": "auto",
            }
        )
    from app.providers.llm.minimax import MediaGenerationRejected

    async with _pooled_client() as client:
        response = await client.post(
            f"{root}/images/generations",
            headers=_headers(key),
            json=payload,
            timeout=180.0,
        )
        if response.status_code >= 400:
            detail = response.text[:300]
            try:
                err_body = response.json()
                err_obj = err_body.get("error") if isinstance(err_body, dict) else None
                if isinstance(err_obj, dict) and err_obj.get("message"):
                    detail = str(err_obj["message"])[:300]
                elif isinstance(err_body, dict) and err_body.get("message"):
                    detail = str(err_body["message"])[:300]
            except ValueError:
                pass
            raise MediaGenerationRejected(
                f"b.ai image generation failed (HTTP {response.status_code}): {detail}"
            )
        body = response.json()
        items = body.get("data") or []
        if not items or not isinstance(items[0], dict):
            raise MediaGenerationRejected("b.ai image generation returned no image data")
        first = items[0]
        b64 = first.get("b64_json")
        if b64:
            image_bytes = base64.b64decode(b64)
        elif first.get("url"):
            dl = await client.get(first["url"], follow_redirects=True, timeout=120.0)
            _raise_for_status(dl, provider="b.ai")
            image_bytes = dl.content
            b64 = base64.b64encode(image_bytes).decode("ascii")
        else:
            raise MediaGenerationRejected("b.ai image generation response lacked both b64_json and url")
    cost_usd = price_image_response(body, model=chosen_model)
    return {
        "image_bytes": image_bytes,
        "b64_json": b64,
        "size": size,
        "cost_usd": cost_usd,
        "usage": body.get("usage") or {},
        "model": chosen_model,
        "raw": body,
    }


# ---- Async Video Generation (seedance-2.0-mini) ------------------------------


async def submit_video(
    shot: dict[str, Any],
    frames: list[dict[str, Any]] | None = None,
    *,
    api_key: str | None = None,
    base_url: str | None = None,
) -> str:
    """Step 1: create an async video task via ``POST /v1/videos``."""
    key = api_key if api_key is not None else settings.bai_api_key
    _require_key(key)
    root = (base_url or settings.bai_base_url).rstrip("/")
    model = shot.get("model") or settings.bai_video_model
    content: list[dict[str, Any]] = [{"type": "text", "text": str(shot.get("prompt") or "")}]
    for frame in frames or []:
        if not isinstance(frame, dict):
            continue
        role = frame.get("role")
        image_url = frame.get("image_url")
        if isinstance(image_url, str):
            image_url = {"url": image_url}
        if role in {"first_frame", "last_frame"} and isinstance(image_url, dict) and image_url.get("url"):
            content.append(
                {
                    "type": "image_url",
                    "image_url": {"url": image_url["url"]},
                    "role": role,
                }
            )
    payload: dict[str, Any] = {
        "model": model,
        "content": content,
        "duration": int(shot.get("duration") or 5),
        "resolution": "720p",
        "ratio": str(shot.get("ratio") or "16:9"),
        "generate_audio": bool(shot.get("generate_audio", True)),
        "watermark": False,
    }
    async with _pooled_client() as client:
        response = await client.post(
            f"{root}/videos",
            headers=_headers(key),
            json=payload,
            timeout=120.0,
        )
        _raise_for_status(response, provider="b.ai")
        body = response.json()
    task_id = body.get("id") or body.get("task_id")
    if not task_id:
        raise LLMError("b.ai video creation response lacked task id")
    return str(task_id)


async def query_video(
    task_id: str,
    *,
    duration: int = 5,
    has_video_input: bool = False,
    model: str | None = None,
    api_key: str | None = None,
    base_url: str | None = None,
) -> dict[str, Any]:
    """Step 2: poll ``GET /v1/videos/{task_id}``.

    A task is ``ready=True`` ONLY when ``status == "completed"`` AND
    ``billing_status`` is absent or ``"settled"``. A ``status == "failed"``
    payload raises ``LLMError`` even on HTTP 200.
    """
    key = api_key if api_key is not None else settings.bai_api_key
    _require_key(key)
    root = (base_url or settings.bai_base_url).rstrip("/")
    chosen_model = model or settings.bai_video_model
    async with _pooled_client() as client:
        response = await client.get(
            f"{root}/videos/{task_id}",
            headers=_headers(key),
            timeout=60.0,
        )
        _raise_for_status(response, provider="b.ai")
        body = response.json()
    status = str(body.get("status") or "").lower()
    billing_status = body.get("billing_status")
    if billing_status is not None:
        billing_status = str(billing_status).lower()
    if status == "failed":
        err = body.get("error")
        detail = err.get("message") if isinstance(err, dict) else (str(err) if err else "unknown error")
        raise LLMError(f"b.ai video task {task_id} failed: {detail}")
    ready = status == "completed" and (billing_status is None or billing_status == "settled")
    cost_usd = price_video_response(
        body,
        duration=duration,
        has_video_input=has_video_input,
        model=chosen_model,
    )
    return {
        "id": task_id,
        "status": status,
        "billing_status": billing_status,
        "ready": ready,
        "usage": body.get("usage") or {},
        "cost_usd": cost_usd,
        "model": body.get("model") or chosen_model,
        "raw": body,
    }


async def download_video(
    task_id: str,
    *,
    api_key: str | None = None,
    base_url: str | None = None,
) -> bytes:
    """Step 3: download MP4 bytes from ``GET /v1/videos/{task_id}/content``."""
    key = api_key if api_key is not None else settings.bai_api_key
    _require_key(key)
    root = (base_url or settings.bai_base_url).rstrip("/")
    async with _pooled_client() as client:
        response = await client.get(
            f"{root}/videos/{task_id}/content",
            headers={"Authorization": f"Bearer {key}"},
            follow_redirects=True,
            timeout=300.0,
        )
        _raise_for_status(response, provider="b.ai")
        data = response.content
    if not data or (len(data) < 12 or data[4:8] != b"ftyp"):
        raise LLMError(f"b.ai video task {task_id} content is not a valid MP4 payload")
    return data
