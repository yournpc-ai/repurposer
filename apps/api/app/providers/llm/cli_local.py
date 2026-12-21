"""Local subscription CLI client (Antigravity `agy` / Claude Code) via Rookie Desktop tunnel.

Allows desktop users on consumer/family subscriptions (zero API key) to use their signed-in
local CLI directly inside Rookie Chat with 0 chat credits.
"""

from __future__ import annotations

import json
import re
from typing import Any, TypeVar
from uuid import UUID

from pydantic import BaseModel, ValidationError

from app.metering import record_usage
from app.platform.desktop_relay import desktop_relay_hub
from app.providers.llm.base import (
    DeltaCallback,
    LLMSchemaError,
    ProviderCapabilities,
    ToolCall,
    ToolGeneration,
    current_reasoning_effort,
)

T = TypeVar("T", bound=BaseModel)

_JSON_BLOCK_RE = re.compile(r"```(?:json)?\s*([\s\S]*?)\s*```", re.IGNORECASE)


def _flatten_content(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: list[str] = []
        for item in content:
            if isinstance(item, dict):
                if item.get("type") == "text" and item.get("text"):
                    parts.append(str(item["text"]))
                elif item.get("type") in {"image_url", "video_url", "audio_url"}:
                    parts.append(f"[{item.get('type')}]")
        return "\n".join(parts)
    return str(content or "")


def _summarize_tool_params(params: Any) -> str:
    if not isinstance(params, dict):
        return "{}"
    props = params.get("properties")
    if not isinstance(props, dict) or not props:
        return "{}"
    required = set(params.get("required") or [])
    parts = []
    for key, spec in list(props.items())[:12]:
        t = spec.get("type", "any") if isinstance(spec, dict) else "any"
        mark = "*" if key in required else ""
        parts.append(f"{key}{mark}:{t}")
    return "{" + ", ".join(parts) + "}"


def _render_messages_prompt(messages: list[dict], *, tools: list[dict] | None = None) -> str:
    sections: list[str] = []
    if tools:
        tool_summaries = []
        for t in tools[:32]:
            fn = t.get("function") if isinstance(t, dict) else None
            if isinstance(fn, dict) and fn.get("name"):
                desc = str(fn.get("description") or "").splitlines()[0][:160]
                sig = _summarize_tool_params(fn.get("parameters"))
                tool_summaries.append(f"- {fn['name']}{sig}: {desc}")
        if tool_summaries:
            sections.append(
                "[AVAILABLE ROOKIE TOOLS]\n"
                "Answer directly in natural prose when replying, greeting, or discussing ideas.\n"
                "If you need to invoke one or more Rookie tools, reply with ONLY a JSON object:\n"
                '{"tool_calls": [{"name": "<tool_name>", "arguments": { ... }}]}\n'
                + "\n".join(tool_summaries)
            )

    for msg in messages:
        role = str(msg.get("role") or "user").upper()
        body = _flatten_content(msg.get("content")).strip()
        if role == "ASSISTANT" and msg.get("tool_calls"):
            calls_json = json.dumps(msg["tool_calls"], ensure_ascii=False)
            body = f"{body}\n[Tool calls: {calls_json}]".strip()
        if role == "TOOL":
            tool_name = msg.get("name") or msg.get("tool_call_id") or "tool"
            if body:
                sections.append(f"### TOOL RESULT ({tool_name})\n{body}")
            continue
        if body:
            sections.append(f"### {role}\n{body}")
    return "\n\n".join(sections)


def _extract_json(raw: str) -> str:
    trimmed = raw.strip()
    m = _JSON_BLOCK_RE.search(trimmed)
    if m:
        return m.group(1).strip()
    return trimmed


def _parse_optional_tool_calls(text: str) -> list[ToolCall]:
    candidate = _extract_json(text)
    if not candidate.startswith("{"):
        return []
    try:
        parsed = json.loads(candidate)
    except json.JSONDecodeError:
        return []
    if not isinstance(parsed, dict) or not isinstance(parsed.get("tool_calls"), list):
        return []
    out: list[ToolCall] = []
    for idx, item in enumerate(parsed["tool_calls"]):
        if not isinstance(item, dict) or not isinstance(item.get("name"), str):
            continue
        args = item.get("arguments")
        if isinstance(args, str):
            try:
                args = json.loads(args)
            except json.JSONDecodeError:
                args = {}
        out.append(ToolCall(id=f"cli_call_{idx}", name=item["name"], arguments=args if isinstance(args, dict) else {}))
    return out


class LocalCliClient:
    """Routes Rookie Chat LLM calls through the user's signed-in desktop CLI (agy / claude-code)."""

    def __init__(self, *, user_id: UUID, cli: str, model: str) -> None:
        self._user_id = user_id
        self.provider = cli
        self._model = model
        self.capabilities = ProviderCapabilities(
            supports_native_tools=True,
            supports_json_schema=True,
            reasoning_dialect=None,
            supports_constrained_decoding=False,
            prompt_cache=None,
            supports_image_input=False,
            supports_video_input=False,
            supports_tool_result_images=False,
            understands_video_audio=False,
        )

    @property
    def model(self) -> str:
        return self._model

    async def _meter(self, usage: dict[str, Any] | None) -> None:
        if not usage:
            return
        prompt_tokens = int(usage.get("inputTokens") or usage.get("prompt_tokens") or 0)
        completion_tokens = int(usage.get("outputTokens") or usage.get("completion_tokens") or 0)
        cached_tokens = int(usage.get("cacheReadTokens") or usage.get("cached_tokens") or 0)
        if prompt_tokens or completion_tokens:
            payload: dict[str, int] = {
                "prompt_tokens": prompt_tokens,
                "completion_tokens": completion_tokens,
            }
            if cached_tokens:
                payload["cached_tokens"] = cached_tokens
            await record_usage(
                payload,
                provider=self.provider,
                model=f"cli:{self.provider}:{self._model}",
                cost_usd=0.0,
            )

    async def generate(
        self,
        messages: list[dict],
        response_model: type[T],
        temperature: float = 0.3,
        thinking: bool = False,
        timeout_s: float | None = None,
    ) -> T:
        return await self.generate_stream(
            messages,
            response_model,
            temperature=temperature,
            thinking=thinking,
            timeout_s=timeout_s,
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
        del temperature, thinking, on_reasoning
        schema = response_model.model_json_schema()
        prompt = (
            _render_messages_prompt(messages)
            + "\n\nRespond with ONLY valid JSON matching the required schema."
        )
        result = await desktop_relay_hub.run_cli_turn(
            self._user_id,
            cli=self.provider,
            model=self._model,
            prompt=prompt,
            effort=current_reasoning_effort(),
            json_schema=schema,
            on_delta=on_delta,
            timeout_s=timeout_s or 240.0,
        )
        await self._meter(result.get("usage"))
        structured = result.get("structured")
        try:
            if structured is not None:
                return response_model.model_validate(structured)
            return response_model.model_validate_json(_extract_json(str(result.get("text") or "")))
        except ValidationError as exc:
            raise LLMSchemaError(f"Local CLI structured response failed validation: {exc}") from exc

    async def generate_with_tools(
        self,
        messages: list[dict],
        tools: list[dict],
        temperature: float = 0.3,
        thinking: bool | None = None,
        tool_choice: str | dict = "auto",
    ) -> ToolGeneration:
        return await self.generate_stream_with_tools(
            messages,
            tools,
            temperature=temperature,
            thinking=thinking,
            tool_choice=tool_choice,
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
        del temperature, thinking, tool_choice, on_reasoning, on_tool_call
        prompt = _render_messages_prompt(messages, tools=tools)

        # Buffer leading deltas if the reply starts with '{' or '`' so JSON tool calls never
        # leak into visible user prose; plain prose streams immediately after the first character.
        buf: list[str] = []
        mode: list[str] = ["pending"]  # "pending" | "stream" | "hold"

        async def _guarded_delta(chunk: str) -> None:
            if on_delta is None or not chunk:
                return
            if mode[0] == "stream":
                res = on_delta(chunk)
                if hasattr(res, "__await__"):
                    await res
                return
            if mode[0] == "hold":
                buf.append(chunk)
                return
            buf.append(chunk)
            joined = "".join(buf)
            stripped = joined.lstrip()
            if not stripped:
                return
            if tools and stripped[0] in {"{", "`"}:
                mode[0] = "hold"
                return
            mode[0] = "stream"
            buf.clear()
            res = on_delta(joined)
            if hasattr(res, "__await__"):
                await res

        result = await desktop_relay_hub.run_cli_turn(
            self._user_id,
            cli=self.provider,
            model=self._model,
            prompt=prompt,
            effort=current_reasoning_effort(),
            on_delta=_guarded_delta if on_delta is not None else None,
            timeout_s=240.0,
        )
        await self._meter(result.get("usage"))
        text = str(result.get("text") or "").strip()
        parsed_calls = _parse_optional_tool_calls(text) if tools else []
        usage = result.get("usage") if isinstance(result.get("usage"), dict) else None
        prompt_tokens = int(usage.get("inputTokens") or 0) if usage else None
        if parsed_calls:
            wire_calls = [
                {
                    "id": tc.id,
                    "type": "function",
                    "function": {"name": tc.name, "arguments": json.dumps(tc.arguments, ensure_ascii=False)},
                }
                for tc in parsed_calls
            ]
            return ToolGeneration(
                content="",
                tool_calls=parsed_calls,
                assistant_message={"role": "assistant", "content": "", "tool_calls": wire_calls},
                prompt_tokens=prompt_tokens,
            )
        if on_delta is not None and mode[0] != "stream" and text:
            flush_text = "".join(buf) or text
            res = on_delta(flush_text)
            if hasattr(res, "__await__"):
                await res
        return ToolGeneration(
            content=text,
            tool_calls=[],
            assistant_message={"role": "assistant", "content": text},
            prompt_tokens=prompt_tokens,
        )
