"""Shared OpenAI-compatible Chat Completions wire machinery.

Only provider-independent transport and tool-call framing live here. Model
selection, reasoning controls, content cleanup, media support and pricing stay
in each vendor's client.
"""

import asyncio
import json
import re
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from typing import Any, TypeVar

import httpx
from pydantic import BaseModel, ValidationError

from app.providers.llm.base import LLMError, LLMSchemaError, ToolCall

T = TypeVar("T", bound=BaseModel)


_client_pool: tuple[asyncio.AbstractEventLoop, httpx.AsyncClient] | None = None


def _shared_client() -> httpx.AsyncClient:
    """One connection pool per event loop, shared by compatible providers."""
    loop = asyncio.get_running_loop()
    global _client_pool
    if (
        _client_pool is None
        or _client_pool[0] is not loop
        or _client_pool[1].is_closed
    ):
        _client_pool = (
            loop,
            httpx.AsyncClient(
                timeout=httpx.Timeout(120, read=1800),
                limits=httpx.Limits(max_connections=20, max_keepalive_connections=10),
            ),
        )
    return _client_pool[1]


@asynccontextmanager
async def _pooled_client() -> AsyncIterator[httpx.AsyncClient]:
    """Yield the shared pool, or a Plan A local desktop transport when a turn uses a local key."""
    from app.providers.llm.base import current_local_llm

    local = current_local_llm()
    if local is not None and local.kind == "api_key":
        from app.platform.desktop_relay import desktop_relay_hub

        transport = desktop_relay_hub.transport_for(local.user_id, local.provider)
        async with httpx.AsyncClient(
            transport=transport,
            timeout=httpx.Timeout(120, read=600),
        ) as client:
            yield client
        return
    yield _shared_client()


def _payload_chars(messages: list[dict]) -> int:
    """Measure text and inline-media URL sizes without logging their content."""
    total = 0
    for message in messages:
        content = message.get("content")
        if isinstance(content, str):
            total += len(content)
        elif isinstance(content, list):
            for part in content:
                if not isinstance(part, dict):
                    continue
                total += len(part.get("text") or "")
                for key in ("image_url", "video_url", "audio_url"):
                    value = part.get(key)
                    if isinstance(value, dict) and value.get("url"):
                        total += len(value["url"])
    return total


def _is_content_blocked_response(status_code: int, body_text: str) -> bool:
    if status_code == 422:
        return True
    return re.search(
        r"\b(?:new_sensitive|content_filter|output_sensitive|input_sensitive)\b"
        r"""|\b(?:status_code|code|error|minimax)\b["']?\s*[:=]?\s*["']?102[67]\b"""
        r"|\(102[67]\)",
        body_text, re.IGNORECASE,
    ) is not None


def _raise_for_status(
    response: httpx.Response,
    *,
    provider: str = "MiniMax",
    unavailable_key: str = "provider_unavailable",
) -> None:
    """Translate HTTP failures into the provider-neutral error vocabulary."""
    try:
        response.raise_for_status()
    except httpx.HTTPStatusError as exc:
        if _is_content_blocked_response(response.status_code, response.text):
            raise LLMError(f"{provider} blocked the request", user_key="provider_content_blocked") from exc
        raise LLMError(
            f"{provider} HTTP {exc.response.status_code}: {exc.response.text[:300]}",
            user_key=(
                "provider_rate_limited"
                if exc.response.status_code == 429
                else "provider_quota_exhausted"
                if exc.response.status_code == 402
                else unavailable_key
            ),
        ) from exc


def _retryable_provider_error(exc: BaseException) -> bool:
    """Retry transient transport failures, never schema or deterministic 4xx."""
    if isinstance(exc, LLMSchemaError):
        return False
    if isinstance(exc, (asyncio.TimeoutError, asyncio.CancelledError)):
        return False
    if not isinstance(exc, LLMError):
        return True
    cause = exc.__cause__
    if isinstance(cause, httpx.HTTPStatusError):
        status = cause.response.status_code
        if 400 <= status < 500 and status not in {408, 429}:
            return False
    return exc.user_key not in {"provider_content_blocked", "provider_quota_exhausted"}


def _strip_trailing_commas(raw: str) -> str:
    """Remove trailing commas before '}' or ']' outside JSON string literals."""
    out: list[str] = []
    in_str = False
    escaped = False
    i = 0
    n = len(raw)
    while i < n:
        ch = raw[i]
        if in_str:
            out.append(ch)
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == '"':
                in_str = False
            i += 1
            continue
        if ch == '"':
            in_str = True
            out.append(ch)
            i += 1
            continue
        if ch == ",":
            j = i + 1
            while j < n and raw[j] in " \t\r\n":
                j += 1
            if j < n and raw[j] in "}]":
                i += 1
                continue
        out.append(ch)
        i += 1
    return "".join(out)


def _loads_with_comma_repair(raw: str) -> object:
    """Parse JSON; repair up to 8 benign missing/trailing commas without masking truncation."""
    try:
        return json.loads(raw)
    except json.JSONDecodeError as first_exc:
        candidate = _strip_trailing_commas(raw)
        for _ in range(8):
            try:
                return json.loads(candidate)
            except json.JSONDecodeError as exc:
                if exc.msg != "Expecting ',' delimiter" or not (0 < exc.pos < len(candidate)):
                    raise first_exc from None
                ch = candidate[exc.pos]
                if ch not in {'"', "{", "[", "-", "t", "f", "n"} and not ch.isdigit():
                    raise first_exc from None
                candidate = candidate[:exc.pos] + "," + candidate[exc.pos:]
        raise first_exc from None


def _parse_tool_arguments(name: str, raw: str, finish_reason: str | None) -> dict:
    """Parse complete argument text; malformed/truncated calls are schema errors."""
    if not raw:
        return {}
    try:
        arguments = _loads_with_comma_repair(raw)
    except json.JSONDecodeError as exc:
        raise LLMSchemaError(
            f"tool call {name!r} arguments did not parse "
            f"(finish_reason={finish_reason}; truncation or malformation): {exc}\n"
            f"Raw: {raw[:500]}",
            tool_name=name,
        ) from exc
    if not isinstance(arguments, dict):
        raise LLMSchemaError(
            f"tool call {name!r} arguments are not a JSON object: {raw[:200]}",
            tool_name=name,
        )
    return arguments


def _tool_call_from_object(tc: dict, finish_reason: str | None) -> ToolCall:
    """Parse one complete non-streaming tool call."""
    function = tc.get("function") or {}
    name = function.get("name") or ""
    if not name:
        raise LLMSchemaError(
            f"tool call {tc.get('id')!r} carried no function name "
            f"(finish_reason={finish_reason})"
        )
    return ToolCall(
        id=tc.get("id"),
        name=name,
        arguments=_parse_tool_arguments(
            name, function.get("arguments") or "", finish_reason
        ),
    )


def _clean_json_text(raw: str) -> str:
    """Strip markdown code fences around a JSON payload."""
    cleaned = raw.strip()
    if cleaned.startswith("```"):
        lines = cleaned.splitlines()
        if lines and lines[0].startswith("```"):
            lines = lines[1:]
        if lines and lines[-1].strip() == "```":
            lines = lines[:-1]
        cleaned = "\n".join(lines).strip()
    return cleaned


def _validated_json(
    response_model: type[T],
    raw: str,
    finish_reason: str | None,
    *,
    provider: str = "LLM",
) -> T:
    """Validate structured JSON output with benign comma repair; truncation stays a schema error."""
    if finish_reason == "length":
        raise LLMSchemaError(f"{provider} JSON output was truncated (finish_reason=length)")
    content = _clean_json_text(raw)
    if not content:
        raise LLMSchemaError(f"{provider} returned empty JSON output")
    try:
        return response_model.model_validate_json(content)
    except ValidationError:
        try:
            repaired = _loads_with_comma_repair(content)
            return response_model.model_validate(repaired)
        except (json.JSONDecodeError, ValidationError) as exc:
            raise LLMSchemaError(
                f"{provider} structured response failed validation: {exc}\nRaw: {content[:500]}"
            ) from exc


async def _iter_sse_json(response: httpx.Response) -> AsyncIterator[dict[str, Any]]:
    """Yield parsed JSON objects from an OpenAI-compatible Server-Sent Events stream."""
    async for line in response.aiter_lines():
        if not line.startswith("data:"):
            continue
        raw = line[5:].strip()
        if not raw or raw == "[DONE]":
            if raw == "[DONE]":
                break
            continue
        yield json.loads(raw)


@dataclass
class _AccCall:
    """One in-flight tool call inside the streaming accumulator."""

    id: str | None = None
    name: str | None = None
    arg_parts: list[str] = field(default_factory=list)
    extra_content: dict[str, Any] | None = None


class _ToolCallAccumulator:
    """Assemble OpenAI-compatible streaming tool-call argument fragments."""

    def __init__(self) -> None:
        self._calls: dict[int, _AccCall] = {}

    def feed(self, deltas: list[dict]) -> list[str]:
        """Consume deltas and return function names that became known."""
        named: list[str] = []
        for tool_call in deltas:
            index = int(tool_call.get("index") or 0)
            call = self._calls.setdefault(index, _AccCall())
            if tool_call.get("id"):
                call.id = tool_call["id"]
            if isinstance(tool_call.get("extra_content"), dict):
                call.extra_content = tool_call["extra_content"]
            function = tool_call.get("function") or {}
            if function.get("name"):
                if call.name is None:
                    named.append(function["name"])
                call.name = function["name"]
            fragment = function.get("arguments")
            if fragment:
                call.arg_parts.append(fragment)
        return named

    def raw_calls(self) -> list[dict]:
        """Return unparsed wire arguments in call order for full tracing."""
        out: list[dict] = []
        for _, call in sorted(self._calls.items()):
            entry: dict[str, Any] = {
                "id": call.id,
                "name": call.name,
                "arguments": "".join(call.arg_parts),
            }
            if call.extra_content is not None:
                entry["extra_content"] = call.extra_content
            out.append(entry)
        return out

    def wire_calls(self) -> list[dict]:
        """Return OpenAI-format assistant tool_calls preserving vendor extra_content (e.g. Gemini thought_signature)."""
        out: list[dict] = []
        for item in self.raw_calls():
            wire: dict[str, Any] = {
                "id": item["id"],
                "type": "function",
                "function": {
                    "name": item["name"],
                    "arguments": item["arguments"],
                },
            }
            if "extra_content" in item:
                wire["extra_content"] = item["extra_content"]
            out.append(wire)
        return out

    def finish(self, finish_reason: str | None) -> list[ToolCall]:
        """Return calls in wire order, validating every argument payload."""
        calls: list[ToolCall] = []
        for index in sorted(self._calls):
            call = self._calls[index]
            if not call.name:
                raise LLMSchemaError(
                    f"tool call #{index} never carried a function name "
                    f"(finish_reason={finish_reason})"
                )
            arguments = _parse_tool_arguments(
                call.name, "".join(call.arg_parts), finish_reason
            )
            calls.append(ToolCall(id=call.id, name=call.name, arguments=arguments))
        return calls
