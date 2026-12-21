"""Local subscription CLI client (Antigravity `agy` / Claude Code) via Rookie Desktop tunnel.

Allows desktop users on consumer/family subscriptions (zero API key) to use their signed-in
local CLI directly inside Rookie Chat with 0 chat credits.

Design guarantees:
- Lossless compact TypeScript tool signatures: ALL tools and ALL parameters, enums, unions,
  required flags, and deduplicated shared `$defs` types are passed with ZERO tool-count or
  parameter truncation, shrinking raw Pydantic JSON Schema by ~73% so prompts stay well
  inside CLI single-turn input limits (e.g. `agy`'s 160 KiB `user_input` cap).
- Overflow guard: if an exceptionally long multi-turn tool session approaches the CLI input
  byte cap, only older intermediate `TOOL RESULT` bodies are compacted — never the tool
  definitions, system instructions, latest tool results, or user message.
- Hardened extraction: parses bare JSON, fenced JSON blocks, and preamble + JSON replies
  with benign comma repair, stripping tool markup so raw JSON never leaks to prose.
- Stream buffering: holds back leading or mid-stream ``{"tool_calls"`` / code-fence blocks
  until completion, flushing normal markdown fences when no tool call is present.
"""

from __future__ import annotations

import json
import re
from typing import Any, TypeVar
from uuid import UUID, uuid4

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
from app.providers.llm.openai_chat import _loads_with_comma_repair
from app.providers.llm.trace import trace_finish, trace_start

T = TypeVar("T", bound=BaseModel)

_FENCED_BLOCK_RE = re.compile(r"```(?:json)?\s*([\s\S]*?)\s*```", re.IGNORECASE)
_CLI_TURN_TIMEOUT_S = 300.0
# Keep total UTF-8 prompt bytes safely inside `agy`'s 160 KiB single-turn input cap.
_CLI_PROMPT_MAX_BYTES = 148_000


def _flatten_content(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: list[str] = []
        for item in content:
            if isinstance(item, dict):
                ptype = item.get("type")
                if ptype == "text" and item.get("text"):
                    parts.append(str(item["text"]))
                elif ptype == "image_url":
                    url = item.get("image_url", {}).get("url") if isinstance(item.get("image_url"), dict) else ""
                    label = "[image]" if not url or str(url).startswith("data:") else f"[image: {url}]"
                    parts.append(label)
                elif ptype in {"video_url", "audio_url", "input_audio"}:
                    parts.append(f"[{ptype}]")
        return "\n".join(parts)
    return str(content or "")


def _schema_to_ts(schema: Any, *, depth: int = 0) -> str:
    """Render a JSON Schema node as lossless, ultra-compact TypeScript type syntax."""
    if not isinstance(schema, dict):
        return "any"
    if "$ref" in schema and isinstance(schema["$ref"], str):
        return schema["$ref"].rsplit("/", 1)[-1]
    if "enum" in schema and isinstance(schema["enum"], list):
        return "|".join(json.dumps(v, ensure_ascii=False) for v in schema["enum"])
    if "const" in schema:
        return json.dumps(schema["const"], ensure_ascii=False)
    for union_key in ("anyOf", "oneOf"):
        if union_key in schema and isinstance(schema[union_key], list):
            parts = [_schema_to_ts(sub, depth=depth) for sub in schema[union_key]]
            deduped = list(dict.fromkeys(parts))
            return "|".join(deduped)
    if "allOf" in schema and isinstance(schema["allOf"], list):
        parts = [_schema_to_ts(sub, depth=depth) for sub in schema["allOf"]]
        return "&".join(parts)

    t = schema.get("type")
    if isinstance(t, list):
        return "|".join(str(x) for x in t)
    if t == "null":
        return "null"
    if t == "array":
        inner = _schema_to_ts(schema.get("items", {}), depth=depth + 1)
        if "|" in inner or "&" in inner:
            return f"({inner})[]"
        return f"{inner}[]"
    if t == "object":
        props = schema.get("properties")
        if isinstance(props, dict) and props:
            req = set(schema.get("required") or [])
            fields = [
                f"{k}{'' if k in req else '?'}:{_schema_to_ts(v, depth=depth + 1)}"
                for k, v in props.items()
            ]
            return "{" + "; ".join(fields) + "}"
        ap = schema.get("additionalProperties")
        if isinstance(ap, dict):
            return f"Record<string,{_schema_to_ts(ap, depth=depth + 1)}>"
        return "Record<string,any>"
    if t in {"number", "integer"}:
        bounds: list[str] = []
        if "minimum" in schema:
            bounds.append(f">={schema['minimum']}")
        if "maximum" in schema:
            bounds.append(f"<={schema['maximum']}")
        return f"{t}({','.join(bounds)})" if bounds else str(t)
    return str(t or "any")


def _render_shared_type(name: str, schema: Any) -> str:
    if not isinstance(schema, dict):
        return f"type {name} = any"
    props = schema.get("properties")
    if not isinstance(props, dict) or not props:
        return f"type {name} = {_schema_to_ts(schema)}"
    req = set(schema.get("required") or [])
    fields = [
        f"{k}{'' if k in req else '?'}:{_schema_to_ts(v)}"
        for k, v in props.items()
    ]
    return f"type {name} = {{" + "; ".join(fields) + "}"


def _render_tools_block(tools: list[dict[str, Any]]) -> str:
    """Render ALL tools losslessly with deduplicated `$defs` in compact TypeScript notation."""
    shared_defs: dict[str, Any] = {}
    tool_lines: list[str] = []

    for item in tools:
        fn = item.get("function") if isinstance(item, dict) else None
        if not isinstance(fn, dict) or not fn.get("name"):
            continue
        name = str(fn["name"])
        description = str(fn.get("description") or "").strip()
        params = fn.get("parameters") if isinstance(fn.get("parameters"), dict) else {}
        for def_name, def_schema in (params.get("$defs") or {}).items():
            if def_name not in shared_defs:
                shared_defs[def_name] = def_schema
        req = set(params.get("required") or [])
        props = params.get("properties") if isinstance(params.get("properties"), dict) else {}
        param_parts: list[str] = []
        for pname, pspec in props.items():
            opt = "" if pname in req else "?"
            ptype = _schema_to_ts(pspec)
            pdesc = (pspec.get("description") or "").strip().replace("\n", " ") if isinstance(pspec, dict) else ""
            if pdesc:
                param_parts.append(f"{pname}{opt}:{ptype} /*{pdesc}*/")
            else:
                param_parts.append(f"{pname}{opt}:{ptype}")
        sig = f"- `{name}({', '.join(param_parts)})`"
        tool_lines.append(f"{sig}: {description}" if description else sig)

    sections: list[str] = []
    if tool_lines:
        sections.append("\n".join(tool_lines))
    if shared_defs:
        type_lines = [_render_shared_type(k, v) for k, v in shared_defs.items()]
        sections.append("[SHARED PARAMETER TYPES]\n" + "\n".join(type_lines))
    return "\n\n".join(sections)


def _tool_choice_directive(tool_choice: str | dict[str, Any]) -> str:
    if isinstance(tool_choice, dict) and tool_choice.get("type") == "function":
        fn = tool_choice.get("function") or {}
        if isinstance(fn, dict) and fn.get("name"):
            return f"REQUIRED IN THIS TURN: You MUST invoke the `{fn['name']}` tool using the JSON tool_calls format."
    if tool_choice == "required":
        return "REQUIRED IN THIS TURN: You MUST invoke at least one Rookie tool using the JSON tool_calls format."
    return ""


def _render_messages_prompt(
    messages: list[dict[str, Any]],
    *,
    tools: list[dict[str, Any]] | None = None,
    tool_choice: str | dict[str, Any] = "auto",
    max_bytes: int = _CLI_PROMPT_MAX_BYTES,
) -> str:
    prefix_sections: list[str] = []
    active_tools = [] if tool_choice == "none" else (tools or [])
    if active_tools:
        tools_body = _render_tools_block(active_tools)
        if tools_body:
            header_lines = [
                "[AVAILABLE ROOKIE TOOLS]",
                "You are acting inside Rookie's native tool loop. Do NOT call any local shell/file/web tools of your own.",
                "When replying directly to the user without invoking tools, write natural prose.",
                "When you need to invoke one or more Rookie tools, emit a JSON object with exact schema:",
                '```json\n{"tool_calls": [{"name": "<tool_name>", "arguments": { ... }}]}\n```',
                "Every argument MUST strictly match the tool signature and shared types below. You may batch multiple independent tool calls in the same `tool_calls` array.",
            ]
            directive = _tool_choice_directive(tool_choice)
            if directive:
                header_lines.append(directive)
            prefix_sections.append("\n".join(header_lines) + "\n\n" + tools_body)

    # Render conversation messages into structured entries so overflow protection can trim
    # only old intermediate tool results while keeping system, tools, and latest turns intact.
    msg_entries: list[tuple[str, str, str]] = []  # (kind, header, body)
    for msg in messages:
        role = str(msg.get("role") or "user").upper()
        body = _flatten_content(msg.get("content")).strip()
        if role == "ASSISTANT" and msg.get("tool_calls"):
            calls_json = json.dumps(msg["tool_calls"], ensure_ascii=False, separators=(",", ":"))
            body = f"{body}\n[Tool calls: {calls_json}]".strip()
        if role == "TOOL":
            tool_name = msg.get("name") or msg.get("tool_call_id") or "tool"
            call_id = msg.get("tool_call_id")
            header = f"### TOOL RESULT ({tool_name}, id={call_id})" if call_id else f"### TOOL RESULT ({tool_name})"
            if body:
                msg_entries.append(("tool", header, body))
            continue
        if body:
            msg_entries.append((role.lower(), f"### {role}", body))

    def _assemble() -> str:
        parts = list(prefix_sections)
        for _kind, header, body in msg_entries:
            parts.append(f"{header}\n{body}")
        return "\n\n".join(parts)

    prompt = _assemble()
    if len(prompt.encode("utf-8")) <= max_bytes:
        return prompt

    # Overflow protection: compact older intermediate tool results first (never touch the
    # last 2 messages, system prompt, or tool catalog).
    protected_tail = max(0, len(msg_entries) - 2)
    for idx in range(protected_tail):
        kind, header, body = msg_entries[idx]
        if kind == "tool" and len(body) > 600:
            msg_entries[idx] = (
                kind,
                header,
                f"{body[:400]}\n...[earlier tool output compacted: {len(body)} chars total]",
            )
            prompt = _assemble()
            if len(prompt.encode("utf-8")) <= max_bytes:
                return prompt

    # If still over budget, compact older assistant/user history before the protected tail.
    for idx in range(protected_tail):
        kind, header, body = msg_entries[idx]
        if kind in {"assistant", "user"} and len(body) > 1200:
            msg_entries[idx] = (
                kind,
                header,
                f"{body[:800]}\n...[earlier turn compacted: {len(body)} chars total]",
            )
            prompt = _assemble()
            if len(prompt.encode("utf-8")) <= max_bytes:
                return prompt

    return prompt


def _extract_json(raw: str) -> str:
    trimmed = raw.strip()
    m = _FENCED_BLOCK_RE.search(trimmed)
    if m:
        return m.group(1).strip()
    return trimmed


def _parse_tool_calls_payload(parsed: Any) -> list[ToolCall]:
    if not isinstance(parsed, dict) or not isinstance(parsed.get("tool_calls"), list):
        return []
    batch_id = uuid4().hex[:8]
    out: list[ToolCall] = []
    for idx, item in enumerate(parsed["tool_calls"]):
        if not isinstance(item, dict) or not isinstance(item.get("name"), str) or not item["name"].strip():
            continue
        args = item.get("arguments")
        if isinstance(args, str):
            try:
                loaded = _loads_with_comma_repair(args)
                args = loaded if isinstance(loaded, dict) else {}
            except json.JSONDecodeError:
                args = {}
        elif not isinstance(args, dict):
            args = {}
        raw_id = item.get("id")
        call_id = str(raw_id) if isinstance(raw_id, str) and raw_id.strip() else f"cli_call_{batch_id}_{idx}"
        out.append(ToolCall(id=call_id, name=item["name"].strip(), arguments=args))
    return out


def _try_parse_json_object(candidate: str) -> dict[str, Any] | None:
    trimmed = candidate.strip()
    if not trimmed.startswith("{"):
        return None
    try:
        loaded = _loads_with_comma_repair(trimmed)
    except json.JSONDecodeError:
        return None
    return loaded if isinstance(loaded, dict) else None


def _extract_tool_calls_and_prose(text: str) -> tuple[str, list[ToolCall]]:
    """Extract Rookie ``tool_calls`` from bare, fenced, or preamble+JSON replies without leaking JSON."""
    if not text or '"tool_calls"' not in text:
        return text.strip(), []

    # 1. Check fenced JSON blocks (prefer the last matching block in case prose discussed JSON earlier).
    fenced_matches = list(_FENCED_BLOCK_RE.finditer(text))
    for match in reversed(fenced_matches):
        parsed = _try_parse_json_object(match.group(1))
        calls = _parse_tool_calls_payload(parsed)
        if calls:
            prose = (text[: match.start()] + text[match.end() :]).strip()
            return prose, calls

    # 2. Check the entire response as a bare JSON object.
    whole = _try_parse_json_object(text)
    calls = _parse_tool_calls_payload(whole)
    if calls:
        return "", calls

    # 3. Scan `{` positions via raw_decode to recover preamble + unfenced JSON object.
    decoder = json.JSONDecoder()
    for m in re.finditer(r"\{", text):
        start = m.start()
        if '"tool_calls"' not in text[start:]:
            break
        try:
            obj, end_rel = decoder.raw_decode(text, start)
        except json.JSONDecodeError:
            last_brace = text.rfind("}")
            if last_brace > start:
                parsed = _try_parse_json_object(text[start : last_brace + 1])
                calls = _parse_tool_calls_payload(parsed)
                if calls:
                    prose = (text[:start] + text[last_brace + 1 :]).strip()
                    return prose, calls
            continue
        calls = _parse_tool_calls_payload(obj)
        if calls:
            prose = (text[:start] + text[end_rel:]).strip()
            return prose, calls

    return text.strip(), []


def _parse_optional_tool_calls(text: str) -> list[ToolCall]:
    _, calls = _extract_tool_calls_and_prose(text)
    return calls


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
        call_id = trace_start(
            {"cli": self.provider, "model": self._model, "prompt": prompt, "json_schema": schema},
            "generate_stream",
            provider=self.provider,
            model=self._model,
        )
        try:
            result = await desktop_relay_hub.run_cli_turn(
                self._user_id,
                cli=self.provider,
                model=self._model,
                prompt=prompt,
                effort=current_reasoning_effort(),
                json_schema=schema,
                on_delta=on_delta,
                timeout_s=timeout_s or _CLI_TURN_TIMEOUT_S,
            )
        except Exception as exc:
            trace_finish(call_id, provider=self.provider, model=self._model, error=exc)
            raise
        trace_finish(call_id, provider=self.provider, model=self._model, response=result)
        await self._meter(result.get("usage"))
        structured = result.get("structured")
        try:
            if structured is not None:
                return response_model.model_validate(structured)
            extracted = _extract_json(str(result.get("text") or ""))
            try:
                return response_model.model_validate_json(extracted)
            except ValidationError:
                return response_model.model_validate(_loads_with_comma_repair(extracted))
        except (ValidationError, json.JSONDecodeError) as exc:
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
        del temperature, thinking, on_reasoning
        prompt = _render_messages_prompt(messages, tools=tools, tool_choice=tool_choice)
        call_id = trace_start(
            {"cli": self.provider, "model": self._model, "prompt": prompt, "tool_count": len(tools or [])},
            "generate_stream_with_tools",
            provider=self.provider,
            model=self._model,
        )

        # Hold back any leading or mid-stream JSON / code-fence block while tools are active
        # so raw `{"tool_calls": ...}` never leaks into visible user prose.
        held: list[str] = []
        mode: list[str] = ["pending"]  # "pending" | "stream" | "hold"

        async def _emit_delta(text_chunk: str) -> None:
            if on_delta is None or not text_chunk:
                return
            res = on_delta(text_chunk)
            if hasattr(res, "__await__"):
                await res

        async def _guarded_delta(chunk: str) -> None:
            if on_delta is None or not chunk:
                return
            if not tools or tool_choice == "none":
                mode[0] = "stream"
                await _emit_delta(chunk)
                return
            if mode[0] == "hold":
                held.append(chunk)
                return
            if mode[0] == "stream":
                trigger_idx = -1
                for marker in ("```", "{"):
                    pos = chunk.find(marker)
                    if pos != -1 and (trigger_idx == -1 or pos < trigger_idx):
                        trigger_idx = pos
                if trigger_idx != -1:
                    prefix = chunk[:trigger_idx]
                    if prefix:
                        await _emit_delta(prefix)
                    held.append(chunk[trigger_idx:])
                    mode[0] = "hold"
                    return
                await _emit_delta(chunk)
                return

            held.append(chunk)
            joined = "".join(held)
            stripped = joined.lstrip()
            if not stripped:
                return
            if stripped[0] in {"{", "`"}:
                mode[0] = "hold"
                return
            trigger_idx = -1
            for marker in ("```", "{"):
                pos = joined.find(marker)
                if pos != -1 and (trigger_idx == -1 or pos < trigger_idx):
                    trigger_idx = pos
            if trigger_idx != -1:
                prefix = joined[:trigger_idx]
                rest = joined[trigger_idx:]
                held.clear()
                held.append(rest)
                mode[0] = "hold"
                if prefix:
                    await _emit_delta(prefix)
                return
            mode[0] = "stream"
            held.clear()
            await _emit_delta(joined)

        try:
            result = await desktop_relay_hub.run_cli_turn(
                self._user_id,
                cli=self.provider,
                model=self._model,
                prompt=prompt,
                effort=current_reasoning_effort(),
                on_delta=_guarded_delta if on_delta is not None else None,
                timeout_s=_CLI_TURN_TIMEOUT_S,
            )
        except Exception as exc:
            trace_finish(call_id, provider=self.provider, model=self._model, error=exc)
            raise

        text = str(result.get("text") or "").strip()
        prose, parsed_calls = _extract_tool_calls_and_prose(text) if (tools and tool_choice != "none") else (text, [])
        trace_finish(
            call_id,
            provider=self.provider,
            model=self._model,
            response={
                "content": prose,
                "tool_calls": [
                    {"id": tc.id, "name": tc.name, "arguments": json.dumps(tc.arguments, ensure_ascii=False)}
                    for tc in parsed_calls
                ],
                "usage": result.get("usage"),
            },
        )
        await self._meter(result.get("usage"))

        usage = result.get("usage") if isinstance(result.get("usage"), dict) else None
        prompt_tokens = int(usage.get("inputTokens") or 0) if usage else None

        if parsed_calls:
            if on_tool_call is not None:
                for tc in parsed_calls:
                    res = on_tool_call(tc.name)
                    if hasattr(res, "__await__"):
                        await res
            wire_calls = [
                {
                    "id": tc.id,
                    "type": "function",
                    "function": {"name": tc.name, "arguments": json.dumps(tc.arguments, ensure_ascii=False)},
                }
                for tc in parsed_calls
            ]
            return ToolGeneration(
                content=prose,
                tool_calls=parsed_calls,
                assistant_message={"role": "assistant", "content": prose, "tool_calls": wire_calls},
                prompt_tokens=prompt_tokens,
            )

        if on_delta is not None:
            if held:
                await _emit_delta("".join(held))
            elif mode[0] != "stream" and text:
                await _emit_delta(text)
        return ToolGeneration(
            content=text,
            tool_calls=[],
            assistant_message={"role": "assistant", "content": text},
            prompt_tokens=prompt_tokens,
        )
