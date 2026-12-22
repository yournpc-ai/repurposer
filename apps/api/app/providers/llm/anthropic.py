"""Native Anthropic Messages API client for Claude models (cloud & Desktop BYOK).

Speaks ``POST /v1/messages`` natively with:
- Exact tool schema translation (``input_schema`` / ``tool_use`` / ``tool_result``)
- Native image support inside both user messages and ``tool_result`` blocks
- Explicit ephemeral prompt caching on system prompts and tool definitions
- Extended thinking block round-trip preservation on multi-turn tool calls
  (never leaked into visible prose; ``on_reasoning`` serves strictly as liveness)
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
from pydantic import BaseModel, ValidationError
from tenacity import retry, retry_if_exception, stop_after_attempt, wait_exponential

from app.config import settings
from app.providers.llm.base import (
    DeltaCallback,
    LLMError,
    LLMSchemaError,
    ProviderCapabilities,
    ToolCall,
    ToolGeneration,
    current_reasoning_effort,
)
from app.providers.llm.openai_chat import (
    _parse_tool_arguments,
    _pooled_client,
    _raise_for_status,
    _retryable_provider_error,
    _validated_json,
)
from app.providers.llm.trace import trace_finish, trace_start

logger = structlog.get_logger()
T = TypeVar("T", bound=BaseModel)

_ANTHROPIC_VERSION = "2023-06-01"
_STRUCTURED_TOOL_NAME = "emit_structured_output"

# Public list rates (USD per 1M tokens): (input, output, cache_read).
_PRICING_USD_PER_M: dict[str, tuple[float, float, float]] = {
    "claude-opus-4-6": (15.0, 75.0, 1.50),
    "claude-opus-4-5": (15.0, 75.0, 1.50),
    "claude-opus-4-1": (15.0, 75.0, 1.50),
    "claude-opus-4": (15.0, 75.0, 1.50),
    "claude-sonnet-4-6": (3.0, 15.0, 0.30),
    "claude-sonnet-4-5": (3.0, 15.0, 0.30),
    "claude-sonnet-4": (3.0, 15.0, 0.30),
    "claude-3-7-sonnet": (3.0, 15.0, 0.30),
    "claude-3-5-sonnet": (3.0, 15.0, 0.30),
    "claude-haiku-4-5": (1.0, 5.0, 0.10),
    "claude-3-5-haiku": (0.80, 4.0, 0.08),
}

_THINKING_BUDGET_BY_EFFORT: dict[str, int] = {
    "medium": 4096,
    "high": 10240,
    "xhigh": 16384,
    "max": 24576,
}


def _match_pricing(model: str) -> tuple[float, float, float]:
    lowered = model.lower()
    for prefix, rates in _PRICING_USD_PER_M.items():
        if lowered.startswith(prefix):
            return rates
    if "opus" in lowered:
        return (15.0, 75.0, 1.50)
    if "haiku" in lowered:
        return (1.0, 5.0, 0.10)
    return (3.0, 15.0, 0.30)


def price_tokens(
    prompt_tokens: int,
    completion_tokens: int,
    *,
    model: str | None = None,
    cached_tokens: int = 0,
) -> float:
    in_rate, out_rate, cache_rate = _match_pricing(model or settings.anthropic_model)
    uncached = max(prompt_tokens - cached_tokens, 0)
    return (
        uncached * in_rate
        + cached_tokens * cache_rate
        + completion_tokens * out_rate
    ) / 1_000_000.0


async def _record_usage(usage: dict[str, Any] | None, *, model: str) -> None:
    if not usage:
        return
    from app.metering import record_usage

    input_tokens = int(usage.get("input_tokens") or 0)
    cache_creation = int(usage.get("cache_creation_input_tokens") or 0)
    cache_read = int(usage.get("cache_read_input_tokens") or 0)
    output_tokens = int(usage.get("output_tokens") or 0)
    total_prompt = input_tokens + cache_creation + cache_read
    if not total_prompt and not output_tokens:
        return
    normalized: dict[str, int] = {
        "prompt_tokens": total_prompt,
        "completion_tokens": output_tokens,
    }
    if cache_read:
        normalized["cached_tokens"] = cache_read
    logger.info(
        "anthropic_usage",
        prompt_tokens=total_prompt,
        completion_tokens=output_tokens,
        cache_read_input_tokens=cache_read,
        cache_creation_input_tokens=cache_creation,
    )
    cost_usd = price_tokens(
        total_prompt,
        output_tokens,
        model=model,
        cached_tokens=cache_read,
    )
    await record_usage(
        normalized,
        provider="anthropic",
        model=model,
        cost_usd=cost_usd,
    )


def _image_part_to_anthropic(part: dict[str, Any]) -> dict[str, Any]:
    image_url = part.get("image_url")
    url = image_url.get("url") if isinstance(image_url, dict) else (image_url if isinstance(image_url, str) else "")
    url = str(url or "").strip()
    if url.startswith("data:") and ";base64," in url:
        header, encoded = url.split(",", 1)
        media_type = header[5:].split(";", 1)[0] or "image/png"
        return {
            "type": "image",
            "source": {"type": "base64", "media_type": media_type, "data": encoded},
        }
    if url.startswith(("https://", "http://")):
        return {
            "type": "image",
            "source": {"type": "url", "url": url},
        }
    return {"type": "text", "text": "[Unsupported image reference]"}


def _content_to_blocks(content: Any) -> list[dict[str, Any]]:
    if isinstance(content, str):
        return [{"type": "text", "text": content}] if content else []
    if not isinstance(content, list):
        return [{"type": "text", "text": str(content)}] if content else []
    blocks: list[dict[str, Any]] = []
    for part in content:
        if isinstance(part, str):
            if part:
                blocks.append({"type": "text", "text": part})
            continue
        if not isinstance(part, dict):
            continue
        ptype = part.get("type")
        if ptype == "text":
            text = str(part.get("text") or "")
            if text:
                blocks.append({"type": "text", "text": text})
        elif ptype == "image_url":
            blocks.append(_image_part_to_anthropic(part))
        elif ptype in {"video_url", "input_audio", "audio_url"}:
            blocks.append({"type": "text", "text": f"[Unsupported media part: {ptype}]"})
    return blocks


def _append_coalesced(target: list[dict[str, Any]], role: str, blocks: list[dict[str, Any]]) -> None:
    if not blocks:
        return
    if target and target[-1]["role"] == role:
        target[-1]["content"].extend(blocks)
    else:
        target.append({"role": role, "content": list(blocks)})


def _translate_messages(messages: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Convert OpenAI-format messages into Anthropic ``(system_blocks, messages)``."""
    system_blocks: list[dict[str, Any]] = []
    out: list[dict[str, Any]] = []

    for msg in messages:
        role = str(msg.get("role") or "user")
        content = msg.get("content")

        if role in {"system", "developer"}:
            if isinstance(content, str):
                if content.strip():
                    system_blocks.append({"type": "text", "text": content})
            elif isinstance(content, list):
                for part in content:
                    if isinstance(part, dict) and part.get("type") == "text" and part.get("text"):
                        system_blocks.append({"type": "text", "text": str(part["text"])})
            continue

        if role == "tool":
            tool_use_id = str(msg.get("tool_call_id") or "")
            tool_blocks = _content_to_blocks(content)
            tool_result_content: Any
            if not tool_blocks:
                tool_result_content = ""
            elif len(tool_blocks) == 1 and tool_blocks[0].get("type") == "text":
                tool_result_content = tool_blocks[0]["text"]
            else:
                tool_result_content = tool_blocks
            _append_coalesced(
                out,
                "user",
                [
                    {
                        "type": "tool_result",
                        "tool_use_id": tool_use_id,
                        "content": tool_result_content,
                    }
                ],
            )
            continue

        if role == "assistant":
            blocks: list[dict[str, Any]] = []
            # Replay preserved extended-thinking blocks first when continuing a tool turn.
            preserved_thinking = msg.get("_anthropic_thinking_blocks")
            if isinstance(preserved_thinking, list):
                for tb in preserved_thinking:
                    if isinstance(tb, dict) and tb.get("type") in {"thinking", "redacted_thinking"}:
                        blocks.append(tb)
            blocks.extend(_content_to_blocks(content))
            for tc in msg.get("tool_calls") or []:
                if not isinstance(tc, dict):
                    continue
                fn = tc.get("function") or {}
                name = str(fn.get("name") or "")
                if not name:
                    continue
                raw_args = fn.get("arguments")
                if isinstance(raw_args, dict):
                    parsed_input = raw_args
                elif isinstance(raw_args, str) and raw_args.strip():
                    try:
                        loaded = json.loads(raw_args)
                        parsed_input = loaded if isinstance(loaded, dict) else {}
                    except json.JSONDecodeError:
                        parsed_input = {}
                else:
                    parsed_input = {}
                blocks.append(
                    {
                        "type": "tool_use",
                        "id": str(tc.get("id") or f"toolu_{len(blocks)}"),
                        "name": name,
                        "input": parsed_input,
                    }
                )
            _append_coalesced(out, "assistant", blocks)
            continue

        # Default: user message
        blocks = _content_to_blocks(content)
        if not blocks:
            blocks = [{"type": "text", "text": " "}]
        _append_coalesced(out, "user", blocks)

    if system_blocks:
        system_blocks[-1] = {**system_blocks[-1], "cache_control": {"type": "ephemeral"}}

    if not out or out[0]["role"] != "user":
        out.insert(0, {"role": "user", "content": [{"type": "text", "text": "Continue."}]})

    return system_blocks, out


def _translate_tools(tools: list[dict[str, Any]]) -> list[dict[str, Any]]:
    translated: list[dict[str, Any]] = []
    for item in tools:
        if not isinstance(item, dict):
            continue
        fn = item.get("function") if item.get("type") == "function" else item
        if not isinstance(fn, dict) or not fn.get("name"):
            continue
        schema = fn.get("parameters") or fn.get("input_schema") or {"type": "object", "properties": {}}
        if not isinstance(schema, dict):
            schema = {"type": "object", "properties": {}}
        if "type" not in schema:
            schema = {"type": "object", **schema}
        entry: dict[str, Any] = {
            "name": str(fn["name"]),
            "input_schema": schema,
        }
        if fn.get("description"):
            entry["description"] = str(fn["description"])
        translated.append(entry)
    if translated:
        translated[-1] = {**translated[-1], "cache_control": {"type": "ephemeral"}}
    return translated


def _translate_tool_choice(tool_choice: str | dict[str, Any]) -> dict[str, Any]:
    if isinstance(tool_choice, dict):
        if tool_choice.get("type") == "function":
            fn = tool_choice.get("function") or {}
            if isinstance(fn, dict) and fn.get("name"):
                return {"type": "tool", "name": str(fn["name"])}
        if tool_choice.get("type") in {"auto", "any", "none", "tool"}:
            return tool_choice
        return {"type": "auto"}
    if tool_choice == "required":
        return {"type": "any"}
    if tool_choice == "none":
        return {"type": "none"}
    return {"type": "auto"}


async def _iter_anthropic_sse(response: httpx.Response) -> AsyncIterator[tuple[str, dict[str, Any]]]:
    """Yield ``(event_name, parsed_data)`` tuples from an Anthropic Messages SSE stream."""
    event_name = ""
    async for line in response.aiter_lines():
        if not line:
            event_name = ""
            continue
        if line.startswith("event:"):
            event_name = line[6:].strip()
            continue
        if not line.startswith("data:"):
            continue
        raw = line[5:].strip()
        if not raw:
            continue
        data = json.loads(raw)
        yield (event_name or str(data.get("type") or ""), data)


def _supports_extended_thinking(model: str) -> bool:
    lowered = model.lower()
    return any(
        token in lowered
        for token in ("claude-opus-4", "claude-sonnet-4", "claude-haiku-4-5", "claude-3-7-sonnet", "claude-5")
    )


class AnthropicClient:
    """First-class native Anthropic Messages API client implementing ``LLMClient``."""

    provider = "anthropic"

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
            reasoning_dialect="thinking_blocks",
            supports_constrained_decoding=False,
            prompt_cache="explicit_ephemeral",
            supports_image_input=True,
            supports_video_input=False,
            supports_tool_result_images=True,
            understands_video_audio=False,
        )

    @property
    def api_key(self) -> str:
        return self._api_key if self._api_key is not None else settings.anthropic_api_key

    @property
    def base_url(self) -> str:
        return (self._base_url or settings.anthropic_base_url).rstrip("/")

    @property
    def model(self) -> str:
        return self._model or settings.anthropic_model

    def _require_key(self) -> None:
        if not self.api_key:
            raise LLMError("ANTHROPIC_API_KEY not configured")

    def _headers(self) -> dict[str, str]:
        return {
            "x-api-key": self.api_key,
            "anthropic-version": _ANTHROPIC_VERSION,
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
    ) -> dict[str, Any]:
        system_blocks, wire_messages = _translate_messages(messages)
        translated_choice = _translate_tool_choice(tool_choice) if tools else None
        effort = current_reasoning_effort()

        # Anthropic forbids extended thinking when tool_choice forces a specific/any tool.
        choice_allows_thinking = translated_choice is None or translated_choice.get("type") in {"auto", "none"}
        thinking_budget = 0
        if (
            thinking is not False
            and choice_allows_thinking
            and _supports_extended_thinking(self.model)
            and effort in _THINKING_BUDGET_BY_EFFORT
        ):
            thinking_budget = _THINKING_BUDGET_BY_EFFORT[effort]

        max_tokens = settings.anthropic_max_output_tokens
        if thinking_budget > 0:
            max_tokens = max(max_tokens, thinking_budget + 8192)

        payload: dict[str, Any] = {
            "model": self.model,
            "messages": wire_messages,
            "max_tokens": max_tokens,
            "stream": stream,
        }
        if system_blocks:
            payload["system"] = system_blocks
        if thinking_budget > 0:
            # Anthropic requires temperature to be omitted (or 1) when thinking is enabled.
            payload["thinking"] = {"type": "enabled", "budget_tokens": thinking_budget}
        else:
            payload["temperature"] = min(max(temperature, 0.0), 1.0)
        if tools:
            translated_tools = _translate_tools(tools)
            if translated_tools:
                payload["tools"] = translated_tools
                if translated_choice is not None:
                    payload["tool_choice"] = translated_choice
        return payload

    def _parse_non_stream_response(self, data: dict[str, Any]) -> ToolGeneration:
        stop_reason = data.get("stop_reason")
        finish_reason = "length" if stop_reason == "max_tokens" else stop_reason
        text_parts: list[str] = []
        thinking_blocks: list[dict[str, Any]] = []
        calls: list[ToolCall] = []
        wire_calls: list[dict[str, Any]] = []

        for block in data.get("content") or []:
            if not isinstance(block, dict):
                continue
            btype = block.get("type")
            if btype == "text":
                text = str(block.get("text") or "")
                if text:
                    text_parts.append(text)
            elif btype in {"thinking", "redacted_thinking"}:
                thinking_blocks.append(block)
            elif btype == "tool_use":
                name = str(block.get("name") or "")
                call_id = str(block.get("id") or f"toolu_{len(calls)}")
                raw_input = block.get("input")
                if isinstance(raw_input, dict):
                    arguments = raw_input
                elif isinstance(raw_input, str):
                    arguments = _parse_tool_arguments(name, raw_input, finish_reason)
                else:
                    arguments = {}
                calls.append(ToolCall(id=call_id, name=name, arguments=arguments))
                wire_calls.append(
                    {
                        "id": call_id,
                        "type": "function",
                        "function": {
                            "name": name,
                            "arguments": json.dumps(arguments, ensure_ascii=False),
                        },
                    }
                )

        content = "".join(text_parts).strip()
        assistant_message: dict[str, Any] = {"role": "assistant", "content": content}
        if wire_calls:
            assistant_message["tool_calls"] = wire_calls
        if thinking_blocks:
            assistant_message["_anthropic_thinking_blocks"] = thinking_blocks

        usage = data.get("usage") or {}
        prompt_tokens = (
            int(usage.get("input_tokens") or 0)
            + int(usage.get("cache_creation_input_tokens") or 0)
            + int(usage.get("cache_read_input_tokens") or 0)
        ) or None
        return ToolGeneration(
            content=content,
            tool_calls=calls,
            assistant_message=assistant_message,
            prompt_tokens=prompt_tokens,
        )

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
        schema = response_model.model_json_schema()
        structured_tool = [
            {
                "type": "function",
                "function": {
                    "name": _STRUCTURED_TOOL_NAME,
                    "description": "Emit the final structured JSON response matching the required schema.",
                    "parameters": schema,
                },
            }
        ]
        payload = self._payload(
            messages,
            temperature=temperature,
            thinking=False,
            stream=False,
            tools=structured_tool,
            tool_choice={"type": "function", "function": {"name": _STRUCTURED_TOOL_NAME}},
        )
        call_id = trace_start(payload, "generate", provider="anthropic", model=self.model)
        t0 = time.monotonic()
        try:
            async with _pooled_client() as client:
                response = await client.post(
                    f"{self.base_url}/messages",
                    headers=self._headers(),
                    json=payload,
                    **({"timeout": timeout_s} if timeout_s is not None else {}),
                )
                _raise_for_status(response, provider="Anthropic")
                data = response.json()
        except Exception as exc:
            trace_finish(call_id, provider="anthropic", model=self.model, error=exc)
            raise
        trace_finish(call_id, provider="anthropic", model=self.model, response=data)
        await _record_usage(data.get("usage"), model=self.model)
        logger.info(
            "llm_response",
            provider=self.provider,
            model=self.model,
            stream=False,
            duration_ms=int((time.monotonic() - t0) * 1000),
        )
        parsed = self._parse_non_stream_response(data)
        for tc in parsed.tool_calls:
            if tc.name == _STRUCTURED_TOOL_NAME:
                try:
                    return response_model.model_validate(tc.arguments)
                except ValidationError as exc:
                    raise LLMSchemaError(
                        f"Anthropic structured tool response failed validation: {exc}"
                    ) from exc
        stop_reason = "length" if data.get("stop_reason") == "max_tokens" else data.get("stop_reason")
        return _validated_json(response_model, parsed.content, stop_reason, provider="Anthropic")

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
        del on_delta, on_reasoning
        return await self.generate(
            messages,
            response_model,
            temperature=temperature,
            thinking=thinking,
            timeout_s=timeout_s,
        )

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
        call_id = trace_start(payload, "generate_with_tools", provider="anthropic", model=self.model)
        t0 = time.monotonic()
        try:
            async with _pooled_client() as client:
                response = await client.post(
                    f"{self.base_url}/messages",
                    headers=self._headers(),
                    json=payload,
                )
                _raise_for_status(response, provider="Anthropic")
                data = response.json()
        except Exception as exc:
            trace_finish(call_id, provider="anthropic", model=self.model, error=exc)
            raise
        trace_finish(call_id, provider="anthropic", model=self.model, response=data)
        await _record_usage(data.get("usage"), model=self.model)
        logger.info(
            "llm_response",
            provider=self.provider,
            model=self.model,
            stream=False,
            tool_calls=True,
            duration_ms=int((time.monotonic() - t0) * 1000),
        )
        gen = self._parse_non_stream_response(data)
        if not gen.content and not gen.tool_calls:
            logger.warning(
                "anthropic_empty_generation",
                stop_reason=data.get("stop_reason"),
                usage=data.get("usage"),
            )
        return gen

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
        call_id = trace_start(payload, "generate_stream_with_tools", provider="anthropic", model=self.model)
        t0 = time.monotonic()
        emitted = False
        last_exc: Exception | None = None

        text_parts: list[str] = []
        usage: dict[str, Any] = {}
        stop_reason: str | None = None
        blocks_by_index: dict[int, dict[str, Any]] = {}

        for attempt in range(3):
            if attempt:
                await asyncio.sleep(min(2**attempt, 10))
            text_parts = []
            usage = {}
            stop_reason = None
            blocks_by_index = {}
            try:
                async with _pooled_client() as client:
                    async with client.stream(
                        "POST",
                        f"{self.base_url}/messages",
                        headers=self._headers(),
                        json=payload,
                    ) as response:
                        if response.status_code != 200:
                            await response.aread()
                            _raise_for_status(response, provider="Anthropic")
                        async for event_name, data in _iter_anthropic_sse(response):
                            if event_name == "error":
                                err = data.get("error") or {}
                                err_type = str(err.get("type") or "")
                                err_msg = str(err.get("message") or "Anthropic stream error")
                                user_key = (
                                    "provider_rate_limited"
                                    if err_type in {"rate_limit_error", "overloaded_error"}
                                    else "provider_unavailable"
                                )
                                raise LLMError(f"Anthropic {err_type}: {err_msg}", user_key=user_key)
                            elif event_name == "message_start":
                                msg_usage = (data.get("message") or {}).get("usage")
                                if isinstance(msg_usage, dict):
                                    usage.update(msg_usage)
                            elif event_name == "content_block_start":
                                idx = int(data.get("index") or 0)
                                block = data.get("content_block") or {}
                                btype = str(block.get("type") or "")
                                if btype == "tool_use":
                                    name = str(block.get("name") or "")
                                    blocks_by_index[idx] = {
                                        "type": "tool_use",
                                        "id": str(block.get("id") or f"toolu_{idx}"),
                                        "name": name,
                                        "arg_parts": [],
                                    }
                                    if name and on_tool_call is not None:
                                        emitted = True
                                        res = on_tool_call(name)
                                        if res is not None:
                                            await res
                                elif btype == "thinking":
                                    blocks_by_index[idx] = {
                                        "type": "thinking",
                                        "thinking_parts": [str(block.get("thinking") or "")],
                                        "signature_parts": [str(block.get("signature") or "")],
                                    }
                                elif btype == "redacted_thinking":
                                    blocks_by_index[idx] = {
                                        "type": "redacted_thinking",
                                        "data": block.get("data"),
                                    }
                                elif btype == "text":
                                    initial = str(block.get("text") or "")
                                    blocks_by_index[idx] = {"type": "text"}
                                    if initial:
                                        text_parts.append(initial)
                                        if on_delta is not None:
                                            emitted = True
                                            res = on_delta(initial)
                                            if res is not None:
                                                await res
                            elif event_name == "content_block_delta":
                                idx = int(data.get("index") or 0)
                                delta = data.get("delta") or {}
                                dtype = str(delta.get("type") or "")
                                if dtype == "text_delta":
                                    chunk = str(delta.get("text") or "")
                                    if chunk:
                                        text_parts.append(chunk)
                                        if on_delta is not None:
                                            emitted = True
                                            res = on_delta(chunk)
                                            if res is not None:
                                                await res
                                elif dtype == "input_json_delta":
                                    partial = delta.get("partial_json")
                                    if partial and idx in blocks_by_index:
                                        blocks_by_index[idx]["arg_parts"].append(str(partial))
                                elif dtype == "thinking_delta":
                                    thought = str(delta.get("thinking") or "")
                                    if thought:
                                        if idx in blocks_by_index:
                                            blocks_by_index[idx]["thinking_parts"].append(thought)
                                        # Liveness pulse only — never surfaced as prose.
                                        if on_reasoning is not None:
                                            res = on_reasoning(thought)
                                            if res is not None:
                                                await res
                                elif dtype == "signature_delta":
                                    sig = str(delta.get("signature") or "")
                                    if sig and idx in blocks_by_index:
                                        blocks_by_index[idx]["signature_parts"].append(sig)
                            elif event_name == "message_delta":
                                delta = data.get("delta") or {}
                                if delta.get("stop_reason"):
                                    stop_reason = str(delta["stop_reason"])
                                delta_usage = data.get("usage")
                                if isinstance(delta_usage, dict):
                                    usage.update(delta_usage)
            except (httpx.TransportError, LLMError, json.JSONDecodeError) as exc:
                last_exc = exc
                if emitted or attempt == 2 or not _retryable_provider_error(exc):
                    trace_finish(call_id, provider="anthropic", model=self.model, error=exc)
                    if isinstance(exc, LLMError):
                        raise
                    raise LLMError(str(exc), user_key="provider_unreachable") from exc
                continue
            break
        else:
            if isinstance(last_exc, LLMError):
                raise last_exc
            raise LLMError(str(last_exc), user_key="provider_unreachable")

        finish_reason = "length" if stop_reason == "max_tokens" else stop_reason
        raw_calls: list[dict[str, Any]] = []
        thinking_blocks: list[dict[str, Any]] = []
        for idx in sorted(blocks_by_index):
            blk = blocks_by_index[idx]
            if blk["type"] == "tool_use":
                raw_calls.append(
                    {
                        "id": blk["id"],
                        "name": blk["name"],
                        "arguments": "".join(blk["arg_parts"]),
                    }
                )
            elif blk["type"] == "thinking":
                tb: dict[str, Any] = {
                    "type": "thinking",
                    "thinking": "".join(blk["thinking_parts"]),
                }
                sig = "".join(blk["signature_parts"])
                if sig:
                    tb["signature"] = sig
                thinking_blocks.append(tb)
            elif blk["type"] == "redacted_thinking":
                thinking_blocks.append({"type": "redacted_thinking", "data": blk.get("data")})

        accumulated = "".join(text_parts)
        trace_finish(
            call_id,
            provider="anthropic",
            model=self.model,
            response={
                "content": accumulated,
                "tool_calls": raw_calls,
                "stop_reason": stop_reason,
                "usage": usage,
            },
        )
        await _record_usage(usage, model=self.model)

        calls: list[ToolCall] = []
        wire_calls: list[dict[str, Any]] = []
        for item in raw_calls:
            if not item["name"]:
                raise LLMSchemaError(
                    f"Anthropic tool call {item['id']!r} carried no function name (stop_reason={stop_reason})"
                )
            args = _parse_tool_arguments(item["name"], item["arguments"], finish_reason)
            calls.append(ToolCall(id=item["id"], name=item["name"], arguments=args))
            wire_calls.append(
                {
                    "id": item["id"],
                    "type": "function",
                    "function": {"name": item["name"], "arguments": item["arguments"] or "{}"},
                }
            )

        content = accumulated.strip()
        assistant_message: dict[str, Any] = {"role": "assistant", "content": content}
        if wire_calls:
            assistant_message["tool_calls"] = wire_calls
        if thinking_blocks:
            assistant_message["_anthropic_thinking_blocks"] = thinking_blocks

        logger.info(
            "llm_response",
            provider=self.provider,
            model=self.model,
            stream=True,
            tool_calls=True,
            duration_ms=int((time.monotonic() - t0) * 1000),
            content_chars=len(accumulated),
        )
        if not content and not calls:
            logger.warning(
                "anthropic_empty_generation",
                stop_reason=stop_reason,
                usage=usage,
            )

        prompt_tokens = (
            int(usage.get("input_tokens") or 0)
            + int(usage.get("cache_creation_input_tokens") or 0)
            + int(usage.get("cache_read_input_tokens") or 0)
        ) or None
        return ToolGeneration(
            content=content,
            tool_calls=calls,
            assistant_message=assistant_message,
            prompt_tokens=prompt_tokens,
        )


anthropic_client = AnthropicClient()
