"""Desktop local CLI loop (agy / claude-code) bridged onto the shared Rookie Chat layer.

Keeps Rookie's canonical system prompt (``video_editor.j2``), ``round_assembler``,
``tools`` (verbatim names and schemas), ``turn.execute()``, ``on_interim_prose``,
``on_delta``, and ``on_loop_event`` semantics identical to ``ToolLoopAgent.call_loop``.
MCP is strictly the wire protocol between the Desktop CLI process and this turn.
"""

from __future__ import annotations

import asyncio
import inspect
import time
import uuid
from contextlib import contextmanager
from collections import deque
from collections.abc import Awaitable, Callable
from typing import Any
from uuid import UUID

import structlog
from pydantic import BaseModel, ValidationError

from app.agents.tool_loop import (
    ChatTool,
    ContextSnapshot,
    ContextUsage,
    LoopExecute,
    LoopResult,
    ReadAccepted,
    ReadExecuting,
    RoundAssembly,
    TerminalAccepted,
    TerminalRefusal,
    ToolObservation,
    ToolRejected,
    _context_capacity,
    _loop_echo,
    _parse_observation_json,
    _tool_span_debug,
    _unwrap_item_dialect,
    compact_json_schema,
)
from app.agents.tool_progress import bind_progress
from app.metering import (
    _current_conversation_ledger,
    _current_conversation_trace,
    record_usage,
)
from app.platform.desktop_relay import (
    DesktopRelayHub,
    desktop_relay_hub,
    register_cli_mcp,
    unregister_cli_mcp,
)
from app.providers.llm import turn_trace
from app.providers.llm.base import (
    LLMError,
    LocalLlmBinding,
    bind_media_models,
    bind_reasoning_effort,
    current_media_models,
)

logger = structlog.get_logger()

_Hook = Callable[..., Awaitable[None] | None]

_PRIOR_DIALOGUE_CHAR_BUDGET = 8000
# Inactivity timeout when zero CLI events arrive AND zero MCP tools are actively running
# on the server. Prevents healthy multi-render/review/export turns from being killed at
# an arbitrary 30m wall-clock mark while still catching genuinely wedged CLI sessions.
_TURN_END_TIMEOUT_SECONDS = 900.0
_TURN_MAX_WALL_SECONDS = 5400.0
_TURN_POLL_INTERVAL_SECONDS = 30.0
_REFRESH_AFTER_TOOLS = frozenset(
    {
        "load_skill",
        "submit_proposal",
        "render_style_frames",
        "record_creative_decision",
        "freeze_director_ledger",
        "configure_timeline",
        "set_sequence",
        "insert_program",
        "insert_visual",
        "update_visual",
        "set_subtitles",
        "remove_clip",
        "set_color_grade",
        "set_post_process",
        "insert_adjustment",
        "set_transition",
        "set_clip_speed",
        "set_mask",
        "animate_object",
        "set_layer_order",
        "edit_audio_clip",
        "insert_audio",
        "arrange_music",
        "insert_sfx",
        "prepare_video_materials",
        "import_stock_media",
        "capture_web",
        "resolve_pending_question",
        "update_steps",
    }
)


async def _invoke(hook: _Hook | None, *args: Any) -> None:
    if hook is None:
        return
    result = hook(*args)
    if inspect.isawaitable(result):
        await result


async def _maybe_await(value: Any) -> Any:
    if inspect.isawaitable(value):
        return await value
    return value


def _parse_data_url(data_url: str | None) -> tuple[str, str] | None:
    if not isinstance(data_url, str) or not data_url.startswith("data:") or ";base64," not in data_url:
        return None
    header, b64 = data_url.split(";base64,", 1)
    mime = header[5:] or "image/jpeg"
    if not b64:
        return None
    return mime, b64


def _extract_images(media_items: tuple[Any, ...] | list[Any]) -> list[dict[str, str]]:
    images: list[dict[str, str]] = []
    for item in media_items or ():
        parsed = _parse_data_url(getattr(item, "data_url", None))
        if parsed is None:
            continue
        mime, b64 = parsed
        if not mime.startswith("image/"):
            continue
        entry: dict[str, str] = {"mimeType": mime, "dataBase64": b64}
        caption = getattr(item, "caption", None)
        if isinstance(caption, str) and caption.strip():
            entry["caption"] = caption.strip()
        images.append(entry)
    return images


def _content_to_text(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: list[str] = []
        for item in content:
            if isinstance(item, dict) and item.get("type") == "text" and isinstance(item.get("text"), str):
                parts.append(item["text"])
        return "\n".join(parts)
    return str(content) if content is not None else ""


def _build_user_prompt(
    snapshot: ContextSnapshot | None,
    assembly: RoundAssembly,
    dialogue: list[dict[str, Any]] | None,
) -> str:
    sections: list[str] = []
    if snapshot is not None and assembly.include_project_context and snapshot.text:
        sections.append(snapshot.text.strip())
    if assembly.context:
        sections.append(assembly.context.strip())

    messages = dialogue or []
    if len(messages) > 1:
        prior = messages[:-1]
        recap_lines: list[str] = []
        remaining = _PRIOR_DIALOGUE_CHAR_BUDGET
        for msg in reversed(prior):
            role = str(msg.get("role") or "user").upper()
            text = _content_to_text(msg.get("content")).strip()
            if not text:
                continue
            clipped = text if len(text) <= 1200 else f"{text[:1197]}..."
            line = f"{role}: {clipped}"
            if len(line) > remaining:
                break
            recap_lines.append(line)
            remaining -= len(line)
        if recap_lines:
            recap_lines.reverse()
            sections.append("## Prior Conversation\n" + "\n".join(recap_lines))

    if messages:
        current_text = _content_to_text(messages[-1].get("content")).strip()
        if current_text:
            sections.append(current_text)

    return "\n\n".join(part for part in sections if part)


def _inline_json_schema_refs(schema: Any) -> Any:
    """Resolve local ``#/$defs/...`` pointers inline so MCP CLI hosts see nested option fields directly."""
    if not isinstance(schema, dict):
        return schema
    defs = schema.get("$defs")
    if not isinstance(defs, dict) or not defs:
        return schema

    def _resolve(node: Any, seen: frozenset[str]) -> Any:
        if isinstance(node, list):
            return [_resolve(item, seen) for item in node]
        if not isinstance(node, dict):
            return node
        ref = node.get("$ref")
        if isinstance(ref, str) and ref.startswith("#/$defs/"):
            def_name = ref[len("#/$defs/"):]
            if def_name in defs and def_name not in seen:
                target = _resolve(defs[def_name], seen | {def_name})
                extras = {k: _resolve(v, seen) for k, v in node.items() if k != "$ref"}
                if isinstance(target, dict):
                    return {**target, **extras}
                return target
        return {k: _resolve(v, seen) for k, v in node.items() if k != "$defs"}

    resolved = _resolve(schema, frozenset())
    return resolved


def _mcp_tool_specs(tools: list[ChatTool]) -> list[dict[str, Any]]:
    specs: list[dict[str, Any]] = []
    for tool in tools:
        schema = (
            _inline_json_schema_refs(compact_json_schema(tool.params_model.model_json_schema()))
            if tool.params_model is not None
            else {"type": "object", "properties": {}}
        )
        specs.append(
            {
                "name": tool.name,
                "description": tool.description,
                "inputSchema": schema,
            }
        )
    return specs


def _observation_to_mcp_content(obs: ToolObservation) -> list[dict[str, Any]]:
    blocks: list[dict[str, Any]] = [{"type": "text", "text": obs.text or ("ok" if obs.ok else "failed")}]
    for img in getattr(obs, "images", ()) or ():
        parsed = _parse_data_url(getattr(img, "data_url", None))
        if parsed is None:
            continue
        mime, b64 = parsed
        if not mime.startswith("image/"):
            continue
        blocks.append({"type": "image", "mimeType": mime, "data": b64})
        caption = getattr(img, "caption", None)
        if isinstance(caption, str) and caption.strip():
            blocks.append({"type": "text", "text": caption.strip()})
    return blocks


def _jsonrpc_ok(req_id: Any, result: dict[str, Any]) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": req_id, "result": result}


def _jsonrpc_err(req_id: Any, code: int, message: str) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": req_id, "error": {"code": code, "message": message}}


def _format_validation_error(exc: ValidationError) -> str:
    errors = exc.errors(include_input=False, include_context=False, include_url=False)[:8]
    parts = []
    for err in errors:
        loc = ".".join(str(p) for p in err.get("loc") or ())
        msg = err.get("msg") or "invalid value"
        parts.append(f"{loc}: {msg}" if loc else str(msg))
    return "; ".join(parts) or str(exc)


def _summarize_args(arguments: dict[str, Any]) -> Any:
    """Compact trace-safe argument summary (never dumps giant code/document blobs)."""
    summary: dict[str, Any] = {}
    for key, val in arguments.items():
        if isinstance(val, (bool, int, float)) or val is None:
            summary[key] = val
        elif isinstance(val, str):
            summary[key] = val if len(val) <= 120 else f"<{len(val)} chars>"
        elif isinstance(val, list):
            if all(isinstance(x, (str, int, float, bool)) and len(str(x)) <= 64 for x in val[:12]):
                summary[key] = val[:12] if len(val) <= 12 else [*val[:12], f"...+{len(val) - 12}"]
            else:
                summary[key] = f"<list:{len(val)}>"
        elif isinstance(val, dict):
            summary[key] = f"<dict:{','.join(sorted(val.keys())[:8])}>"
        else:
            summary[key] = f"<{type(val).__name__}>"
    return summary


def _record_prompt_assembly_trace(
    iteration: int,
    assembly: RoundAssembly,
    offered_tools: list[ChatTool],
    local_binding: LocalLlmBinding,
    user_prompt_bytes: int | None = None,
) -> None:
    if turn_trace.collector() is None:
        return
    trace_meta = assembly.trace if isinstance(assembly.trace, dict) else {}
    context_sources = dict(trace_meta.get("context_sources") or {})
    if user_prompt_bytes is not None:
        context_sources.setdefault("cli_user_prompt", user_prompt_bytes)
    diagnostics = dict(trace_meta.get("diagnostics") or {})
    diagnostics["channel"] = "desktop_cli"
    diagnostics["cli_provider"] = local_binding.provider
    diagnostics["cli_model"] = local_binding.full_id
    turn_trace.record_prompt_assembly(
        iteration=iteration,
        agent="desktop_cli_loop",
        template_files=list(trace_meta.get("template_files") or []),
        context_sources=context_sources,
        project_resources=dict(trace_meta.get("project_resources") or {}),
        offered_tools=[tool.name for tool in offered_tools],
        diagnostics=diagnostics,
    )


def _extract_receipt_ids(obs: ToolObservation) -> tuple[str | None, str | None]:
    receipt = obs.receipt if isinstance(obs.receipt, dict) else {}
    version_id = receipt.get("version_id") or receipt.get("composition_version_id")
    output_id = receipt.get("output_id")
    return (
        str(version_id) if version_id else None,
        str(output_id) if output_id else None,
    )


async def run_desktop_cli_loop(
    execute: LoopExecute,
    *,
    dialogue: list[dict[str, Any]] | None = None,
    tools: list[ChatTool],
    round_assembler: Callable[..., RoundAssembly],
    local_binding: LocalLlmBinding,
    reasoning_effort: str | None = None,
    conversation_id: UUID | None = None,
    project_id: UUID | None = None,
    on_delta: _Hook | None = None,
    on_reasoning: _Hook | None = None,
    on_tool_call: _Hook | None = None,
    on_tool_stream: _Hook | None = None,
    on_interim_prose: _Hook | None = None,
    on_loop_event: _Hook | None = None,
    refresh_context: Callable[[], Awaitable[ContextSnapshot]] | None = None,
    on_context_event: _Hook | None = None,
    relay_hub: DesktopRelayHub | None = None,
) -> LoopResult:
    """Execute one Rookie Chat turn via the user's Desktop local CLI over MCP."""
    del on_reasoning, on_context_event  # Accepted for signature parity with call_loop.

    hub = relay_hub if relay_hub is not None else desktop_relay_hub
    snapshot: ContextSnapshot | None = (
        await _maybe_await(refresh_context()) if refresh_context is not None else None
    )

    iterations = 0
    interim_proses_sent = 0
    version_saved = False

    assembly: RoundAssembly = await _maybe_await(
        round_assembler(
            tools=tools,
            snapshot=snapshot,
            iteration=0,
            interim_prose_count=0,
            new_result=False,
            new_result_tool=None,
            version_saved=False,
        )
    )

    # Expose the full superset of turn tools in MCP tools/list so persistent CLI sessions
    # (which cache tools/list on session/new) never lose access to tools gated on Turn 1
    # (e.g., resolve_pending_question, record_creative_decision) on subsequent turns;
    # PlanTurn.execute() still enforces phase-level guardrails dynamically.
    offered_tools: list[ChatTool] = []
    seen_tool_names: set[str] = set()
    for tool in (*assembly.tools, *tools):
        if tool.name not in seen_tool_names:
            offered_tools.append(tool)
            seen_tool_names.add(tool.name)
    tools_by_name: dict[str, ChatTool] = {tool.name: tool for tool in offered_tools}
    mcp_tools = _mcp_tool_specs(offered_tools)
    roadmap_established = isinstance(assembly.context, str) and '"current_roadmap"' in assembly.context

    media_items: list[Any] = []
    if snapshot is not None and assembly.include_project_context and snapshot.images:
        media_items.extend(snapshot.images)
    if assembly.media:
        media_items.extend(assembly.media)
    images = _extract_images(media_items)
    user_prompt = _build_user_prompt(snapshot, assembly, dialogue)

    calls: list[str] = []
    observations: list[tuple[str, bool]] = []
    rejections: list[ToolRejected] = []
    context_usage: ContextUsage | None = None
    terminal_tool: str | None = None
    terminal_params: BaseModel | None = None
    ended_by: str | None = None
    refusal_facts: dict[str, Any] | None = None

    turn_started = time.monotonic()
    accrued_input_tokens = 0
    accrued_output_tokens = 0
    accrued_cached_tokens: int | None = None
    best_input_tokens = 0
    best_output_tokens = 0
    best_cached_tokens: int | None = None
    saw_final_usage = False

    # Capture turn-scoped ContextVars so FastAPI HTTP callbacks on `/desktop/cli-mcp/{token}`
    # execute with the exact same turn_trace, usage ledger, media model picks, and effort.
    captured_trace_identity = _current_conversation_trace.get()
    captured_trace_collector = turn_trace.collector()
    captured_conv_ledger = _current_conversation_ledger.get()
    captured_media_models = current_media_models()

    @contextmanager
    def _bind_turn_context():
        t_trace = _current_conversation_trace.set(captured_trace_identity) if captured_trace_identity is not None else None
        t_col = turn_trace._current.set(captured_trace_collector) if captured_trace_collector is not None else None
        t_led = _current_conversation_ledger.set(captured_conv_ledger) if captured_conv_ledger is not None else None
        try:
            with bind_media_models(captured_media_models), bind_reasoning_effort(reasoning_effort):
                yield
        finally:
            if t_led is not None:
                _current_conversation_ledger.reset(t_led)
            if t_col is not None:
                turn_trace._current.reset(t_col)
            if t_trace is not None:
                _current_conversation_trace.reset(t_trace)

    _record_prompt_assembly_trace(
        0,
        assembly,
        offered_tools,
        local_binding,
        user_prompt_bytes=len(user_prompt.encode("utf-8")),
    )

    segment_prose = ""
    emitted_prose = ""
    stop_requested = False
    finished = False
    request_id: str | None = None
    pending_turn: Any = None
    buffered_events: deque[dict[str, Any] | Exception | None] = deque()
    tool_lock = asyncio.Lock()
    active_mcp_calls = 0
    last_activity = time.monotonic()
    cancel_tasks: set[asyncio.Task[None]] = set()

    def _drain_pending_deltas() -> None:
        nonlocal segment_prose
        if pending_turn is None or stop_requested:
            return
        while True:
            try:
                queued = pending_turn.events.get_nowait()
            except asyncio.QueueEmpty:
                break
            if isinstance(queued, dict) and queued.get("type") == "cli_text_delta":
                fragment = queued.get("text")
                if not isinstance(fragment, str):
                    fragment = queued.get("delta") if isinstance(queued.get("delta"), str) else ""
                if fragment:
                    segment_prose += fragment
            else:
                buffered_events.append(queued)

    def _schedule_cancel(delay_s: float = 0.0) -> None:
        target_request_id = request_id
        if target_request_id is None:
            return
        async def _do_cancel() -> None:
            if delay_s > 0:
                await asyncio.sleep(delay_s)
            if not finished and request_id == target_request_id:
                await hub.cancel_cli_turn(local_binding.user_id, target_request_id)

        task = asyncio.create_task(_do_cancel())
        cancel_tasks.add(task)
        task.add_done_callback(cancel_tasks.discard)

    async def _flush_interim_prose() -> str:
        nonlocal segment_prose, emitted_prose, interim_proses_sent
        note_text = segment_prose.strip()
        if not note_text:
            return ""
        if assembly.project_reply is not None:
            note_text = assembly.project_reply(note_text).strip()
        if note_text and on_interim_prose is not None:
            await _invoke(on_interim_prose, note_text)
            interim_proses_sent += 1
        segment_prose = ""
        emitted_prose = ""
        return note_text

    async def _refresh_assembly(new_result_tool: str, new_result_ok: bool) -> None:
        nonlocal snapshot, assembly, roadmap_established
        if refresh_context is not None:
            snapshot = await _maybe_await(refresh_context())
        assembly = await _maybe_await(
            round_assembler(
                tools=tools,
                snapshot=snapshot,
                iteration=iterations,
                interim_prose_count=interim_proses_sent,
                new_result=new_result_ok,
                new_result_tool=new_result_tool if new_result_ok else None,
                version_saved=version_saved,
            )
        )
        if isinstance(assembly.context, str) and '"current_roadmap"' in assembly.context:
            roadmap_established = True
        for t in assembly.tools:
            tools_by_name.setdefault(t.name, t)
        _record_prompt_assembly_trace(iterations, assembly, offered_tools, local_binding)

    async def _handle_mcp(body: dict[str, Any]) -> dict[str, Any] | None:
        nonlocal active_mcp_calls, last_activity
        last_activity = time.monotonic()
        is_tool_call = body.get("method") == "tools/call"
        if is_tool_call:
            active_mcp_calls += 1
        try:
            return await _handle_mcp_inner(body)
        finally:
            if is_tool_call:
                active_mcp_calls = max(0, active_mcp_calls - 1)
            last_activity = time.monotonic()

    async def _handle_mcp_inner(body: dict[str, Any]) -> dict[str, Any] | None:
        nonlocal iterations, version_saved, stop_requested, roadmap_established
        nonlocal segment_prose, emitted_prose
        nonlocal terminal_tool, terminal_params, ended_by, refusal_facts

        req_id = body.get("id")
        method = body.get("method")
        params = body.get("params") if isinstance(body.get("params"), dict) else {}

        if isinstance(method, str) and method.startswith("notifications/"):
            return None

        if method == "initialize":
            return _jsonrpc_ok(
                req_id,
                {
                    "protocolVersion": "2024-11-05",
                    "capabilities": {"tools": {}},
                    "serverInfo": {"name": "rookie-turn", "version": "1.0"},
                },
            )

        if method == "tools/list":
            return _jsonrpc_ok(req_id, {"tools": mcp_tools})

        if method == "ping":
            return _jsonrpc_ok(req_id, {})

        if method != "tools/call":
            return _jsonrpc_err(req_id, -32601, f"Method not found: {method}")

        tool_name = params.get("name")
        arguments = params.get("arguments")
        if not isinstance(tool_name, str) or not tool_name:
            return _jsonrpc_err(req_id, -32602, "Missing tool name")
        if arguments is None:
            arguments = {}
        if not isinstance(arguments, dict):
            return _jsonrpc_ok(
                req_id,
                {"content": [{"type": "text", "text": "Tool arguments must be a JSON object."}], "isError": True},
            )

        async with tool_lock:
          with _bind_turn_context():
            started = time.monotonic()
            if stop_requested:
                return _jsonrpc_ok(
                    req_id,
                    {
                        "content": [{"type": "text", "text": "Turn already completed. Stop calling tools."}],
                        "isError": True,
                    },
                )

            tool = tools_by_name.get(tool_name)
            _drain_pending_deltas()
            if tool is not None and segment_prose.strip():
                should_emit_note = (
                    tool.name == "update_steps"
                    if roadmap_established
                    else (not tool.terminal and tool.name != "submit_proposal")
                )
                if should_emit_note:
                    await _flush_interim_prose()
                elif not tool.terminal:
                    # Intra-step prose suppressed while roadmap is active (mirrors RoundSpeech.tool).
                    segment_prose = ""
                    emitted_prose = ""

            if tool is None:
                duration_ms = max(0, int((time.monotonic() - started) * 1000))
                rej = ToolRejected(
                    kind="unknown_tool",
                    tool_name=tool_name,
                    iteration=iterations,
                    detail=None,
                    duration_ms=duration_ms,
                )
                rejections.append(rej)
                await _invoke(on_loop_event, rej)
                turn_trace.record_tool_span(
                    iteration=iterations,
                    tool_call_id=f"cli_unknown_{uuid.uuid4().hex[:8]}",
                    tool_name=tool_name,
                    args_summary=_summarize_args(arguments),
                    duration_ms=duration_ms,
                    ok=False,
                    error={"type": "unknown_tool", "message": f"Unknown tool: {tool_name}"},
                )
                return _jsonrpc_ok(
                    req_id,
                    {
                        "content": [{"type": "text", "text": f"Unknown tool: {tool_name}"}],
                        "isError": True,
                    },
                )

            validated: BaseModel | None = None
            if tool.params_model is not None:
                schema = tool.params_model.model_json_schema()
                unwrapped = _unwrap_item_dialect(arguments, schema)
                try:
                    validated = tool.params_model.model_validate(unwrapped)
                except ValidationError as exc:
                    duration_ms = max(0, int((time.monotonic() - started) * 1000))
                    detail = _format_validation_error(exc)
                    rej = ToolRejected(
                        kind="params_validation",
                        tool_name=tool.name,
                        iteration=iterations,
                        detail=detail,
                        duration_ms=duration_ms,
                    )
                    rejections.append(rej)
                    await _invoke(on_loop_event, rej)
                    turn_trace.record_tool_span(
                        iteration=iterations,
                        tool_call_id=f"cli_invalid_{uuid.uuid4().hex[:8]}",
                        tool_name=tool.name,
                        args_summary=_summarize_args(arguments),
                        duration_ms=duration_ms,
                        ok=False,
                        error={"type": "params_validation", "message": detail},
                    )
                    return _jsonrpc_ok(
                        req_id,
                        {
                            "content": [{"type": "text", "text": f"Invalid arguments for {tool.name}: {detail}"}],
                            "isError": True,
                        },
                    )

            call_id = f"cli_{uuid.uuid4().hex[:12]}"
            iterations += 1
            if (active_trace := turn_trace.collector()) is not None:
                active_trace.iterations = iterations
            calls.append(tool.name)
            await _invoke(on_tool_call, tool.name)
            if not tool.terminal:
                await _invoke(
                    on_loop_event,
                    ReadExecuting(tool_name=tool.name, params=validated, call_id=call_id),
                )

            speech_arg = segment_prose.strip() if tool.terminal else ""
            with bind_progress(call_id, None):
                raw_res = await execute(tool.name, validated, speech_arg)

            duration_ms = max(0, int((time.monotonic() - started) * 1000))
            args_summary = _summarize_args(arguments)

            if isinstance(raw_res, TerminalRefusal):
                rej = ToolRejected(
                    kind="execute_guardrail",
                    tool_name=tool.name,
                    iteration=iterations - 1,
                    detail=raw_res.reason,
                    duration_ms=duration_ms,
                )
                rejections.append(rej)
                await _invoke(on_loop_event, rej)
                turn_trace.record_tool_span(
                    iteration=iterations - 1,
                    tool_call_id=call_id,
                    tool_name=tool.name,
                    args_summary=args_summary,
                    duration_ms=duration_ms,
                    ok=False,
                    error={"type": "terminal_refusal", "message": raw_res.reason},
                )
                ended_by = tool.name
                refusal_facts = raw_res.facts
                stop_requested = True
                _schedule_cancel()
                return _jsonrpc_ok(
                    req_id,
                    {
                        "content": [{"type": "text", "text": raw_res.reason}],
                        "isError": True,
                    },
                )

            if raw_res is None:
                await _invoke(on_loop_event, TerminalAccepted(tool_name=tool.name))
                turn_trace.record_tool_span(
                    iteration=iterations - 1,
                    tool_call_id=call_id,
                    tool_name=tool.name,
                    args_summary=args_summary,
                    duration_ms=duration_ms,
                    ok=True,
                )
                terminal_tool = tool.name
                terminal_params = validated
                stop_requested = True
                _schedule_cancel(delay_s=0.15)
                return _jsonrpc_ok(
                    req_id,
                    {
                        "content": [
                            {
                                "type": "text",
                                "text": '{"ok": true, "turn_complete": true, "note": "Accepted. End your turn now without further output."}',
                            }
                        ],
                        "isError": False,
                    },
                )

            if isinstance(raw_res, str):
                rej = ToolRejected(
                    kind="execute_guardrail",
                    tool_name=tool.name,
                    iteration=iterations - 1,
                    detail=raw_res[:500],
                    duration_ms=duration_ms,
                )
                rejections.append(rej)
                await _invoke(on_loop_event, rej)
                turn_trace.record_tool_span(
                    iteration=iterations - 1,
                    tool_call_id=call_id,
                    tool_name=tool.name,
                    args_summary=args_summary,
                    duration_ms=duration_ms,
                    ok=False,
                    error={"type": "execute_guardrail", "message": raw_res[:500]},
                )
                return _jsonrpc_ok(
                    req_id,
                    {
                        "content": [{"type": "text", "text": raw_res}],
                        "isError": True,
                    },
                )

            if isinstance(raw_res, ToolObservation):
                await _invoke(
                    on_loop_event,
                    ReadAccepted(
                        tool_name=tool.name,
                        ok=raw_res.ok,
                        awaiting_authorization=raw_res.awaiting_authorization,
                        receipt=raw_res.receipt,
                    ),
                )
                produced_version, produced_output_id = _extract_receipt_ids(raw_res)
                fields = _parse_observation_json(raw_res.text)
                if produced_version is None:
                    fallback_ver = fields.get("version_id") or fields.get("composition_version_id")
                    if fallback_ver:
                        produced_version = str(fallback_ver)
                if produced_output_id is None and fields.get("output_id"):
                    produced_output_id = str(fields["output_id"])
                turn_trace.record_tool_span(
                    iteration=iterations - 1,
                    tool_call_id=call_id,
                    tool_name=tool.name,
                    args_summary=args_summary,
                    duration_ms=duration_ms,
                    ok=raw_res.ok,
                    produced_version=produced_version,
                    produced_output_id=produced_output_id,
                    debug=_tool_span_debug(tool.name, validated, fields),
                    error=(
                        {"type": "tool_error", "message": (raw_res.user_error or raw_res.text)[:500]}
                        if not raw_res.ok
                        else None
                    ),
                )
                observations.append((tool.name, raw_res.ok))
                if tool.name == "update_steps" and raw_res.ok:
                    roadmap_established = True
                if raw_res.version_saved:
                    version_saved = True
                if raw_res.version_saved or tool.name in _REFRESH_AFTER_TOOLS:
                    await _refresh_assembly(tool.name, raw_res.ok)
                if raw_res.stop_after_observation:
                    stop_requested = True
                    _schedule_cancel()
                return _jsonrpc_ok(
                    req_id,
                    {
                        "content": _observation_to_mcp_content(raw_res),
                        "isError": not raw_res.ok,
                    },
                )

            return _jsonrpc_ok(
                req_id,
                {"content": [{"type": "text", "text": str(raw_res)}], "isError": False},
            )

    turn_token = register_cli_mcp(_handle_mcp)
    turn_error: dict[str, Any] | None = None
    bare_reply_repairs = 0
    current_prompt = user_prompt
    current_images = images
    async with turn_trace.trace_loop():
        try:
            while True:
                payload: dict[str, Any] = {
                    "provider": local_binding.provider,
                    "model": local_binding.model,
                    "effort": reasoning_effort,
                    "reasoningEffort": reasoning_effort,
                    "systemPrompt": assembly.system,
                    "userPrompt": current_prompt,
                    "images": current_images,
                    "mcpToken": turn_token,
                    "mcpPath": f"/api/v1/desktop/cli-mcp/{turn_token}",
                    "toolNames": [t["name"] for t in mcp_tools],
                    "conversationId": str(conversation_id) if conversation_id is not None else None,
                    "projectId": str(project_id) if project_id is not None else None,
                }
                finished = False
                sub_turn_clean_end = False
                request_id, pending = await hub.start_cli_turn(local_binding.user_id, payload)
                pending_turn = pending
                last_activity = time.monotonic()

                while True:
                    if buffered_events:
                        event = buffered_events.popleft()
                    else:
                        now = time.monotonic()
                        if (now - turn_started) >= _TURN_MAX_WALL_SECONDS:
                            raise TimeoutError("Exceeded maximum Desktop CLI turn duration.")
                        if active_mcp_calls == 0 and (now - last_activity) >= _TURN_END_TIMEOUT_SECONDS:
                            raise TimeoutError("Timed out waiting for Rookie Desktop local CLI response.")
                        remaining_wall = max(0.05, _TURN_MAX_WALL_SECONDS - (now - turn_started))
                        if active_mcp_calls > 0:
                            wait_s = min(_TURN_POLL_INTERVAL_SECONDS, remaining_wall)
                        else:
                            remaining_idle = max(0.05, _TURN_END_TIMEOUT_SECONDS - (now - last_activity))
                            wait_s = min(_TURN_POLL_INTERVAL_SECONDS, remaining_idle, remaining_wall)
                        try:
                            async with asyncio.timeout(wait_s):
                                event = await pending.events.get()
                        except TimeoutError:
                            if active_mcp_calls > 0:
                                last_activity = time.monotonic()
                            continue
                    last_activity = time.monotonic()
                    if event is None:
                        finished = True
                        break
                    if isinstance(event, Exception):
                        if stop_requested:
                            finished = True
                            break
                        turn_error = {"type": type(event).__name__, "message": str(event)[:500]}
                        raise event

                    ev_type = event.get("type")
                    if ev_type == "cli_text_delta":
                        if stop_requested:
                            continue
                        fragment = event.get("text")
                        if not isinstance(fragment, str):
                            fragment = event.get("delta") if isinstance(event.get("delta"), str) else ""
                        if not fragment:
                            continue
                        segment_prose += fragment
                        # Mirror RoundSpeech: only stream live via on_delta when the round is
                        # unambiguously final (after submit_proposal sets project_final or when
                        # no tools and no bare-reply validation gate are active). Pre-tool or
                        # unvalidated prose buffers until promoted or approved on turn completion.
                        if assembly.project_final is not None or (
                            not offered_tools and assembly.validate_bare_reply is None
                        ):
                            safe = assembly.project_reply(segment_prose) if assembly.project_reply is not None else segment_prose
                            if assembly.project_final is not None:
                                safe = assembly.project_final(safe, False)
                            if safe.startswith(emitted_prose) and len(safe) > len(emitted_prose):
                                await _invoke(on_delta, safe[len(emitted_prose):])
                                emitted_prose = safe
                    elif ev_type == "cli_usage":
                        raw_ctx = event.get("contextTokens")
                        if not isinstance(raw_ctx, (int, float)):
                            raw_ctx = event.get("context_tokens")
                        raw_input = event.get("inputTokens")
                        if not isinstance(raw_input, (int, float)):
                            raw_input = event.get("input_tokens") or 0
                        raw_output = event.get("outputTokens")
                        if not isinstance(raw_output, (int, float)):
                            raw_output = event.get("output_tokens") or 0
                        raw_cached = event.get("cachedTokens")
                        if not isinstance(raw_cached, (int, float)):
                            raw_cached = event.get("cached_tokens")
                        if not isinstance(raw_cached, (int, float)):
                            raw_cached = event.get("cachedReadTokens")
                        ctx_toks = max(0, int(raw_ctx)) if isinstance(raw_ctx, (int, float)) else None
                        in_toks = max(0, int(raw_input))
                        out_toks = max(0, int(raw_output))
                        cached_toks = max(0, int(raw_cached)) if isinstance(raw_cached, (int, float)) else None
                        is_final = bool(event.get("final"))
                        # Defensive normalization for older Desktop binaries where `inputTokens`
                        # only carries uncached tokens while `cachedTokens` carries cache hits.
                        prompt_total = (
                            in_toks + cached_toks
                            if is_final and cached_toks is not None and cached_toks > in_toks
                            else in_toks
                        )
                        if is_final:
                            saw_final_usage = True
                            best_input_tokens = max(prompt_total, best_input_tokens) if prompt_total == 0 else prompt_total
                            best_output_tokens = out_toks
                            if cached_toks is not None:
                                best_cached_tokens = cached_toks
                        elif not saw_final_usage:
                            best_input_tokens = max(best_input_tokens, prompt_total)
                            best_output_tokens = max(best_output_tokens, out_toks)
                            if cached_toks is not None:
                                best_cached_tokens = max(best_cached_tokens or 0, cached_toks)
                        # ContextRing displays live context-window occupancy (`usage_update.used`).
                        # Never let a cumulative turn-end billing summary (`final=True`) overwrite
                        # a live context watermark; only fall back to `final` when no live update arrived.
                        live_ctx_toks: int | None = None
                        if ctx_toks is not None and ctx_toks > 0:
                            live_ctx_toks = ctx_toks
                        elif not is_final and in_toks > 0:
                            live_ctx_toks = in_toks
                        elif is_final and context_usage is None and prompt_total > 0:
                            live_ctx_toks = prompt_total
                        if live_ctx_toks is not None and live_ctx_toks > 0:
                            raw_cap = event.get("capacity")
                            capacity = int(raw_cap) if isinstance(raw_cap, (int, float)) else _context_capacity(local_binding.model)
                            context_usage = ContextUsage(
                                input_tokens=min(live_ctx_toks, capacity),
                                estimated=False,
                                capacity=capacity,
                            )
                            await _invoke(on_loop_event, context_usage)
                    elif ev_type == "cli_tool_event":
                        phase = event.get("phase")
                        ev_name = event.get("name")
                        if phase == "start" and isinstance(ev_name, str) and ev_name in tools_by_name:
                            await _invoke(on_tool_stream, ev_name)
                        logger.debug(
                            "desktop_cli_tool_event",
                            request_id=request_id,
                            provider=local_binding.provider,
                            phase=phase,
                            tool=ev_name,
                        )
                    elif ev_type == "cli_turn_end":
                        err = event.get("error")
                        finished = True
                        if err and not stop_requested:
                            turn_error = {"type": "cli_turn_error", "message": str(err)[:500]}
                            raise LLMError(str(err), user_key="provider_unavailable")
                        sub_turn_clean_end = True
                        break

                # Parity with ToolLoopAgent.call_loop: when the CLI finishes cleanly
                # with bare prose while `validate_bare_reply` requires a missing tool
                # (e.g. rendered style frames without `submit_proposal`), grant at most
                # one bounded repair round on the same persistent CLI session.
                if (
                    sub_turn_clean_end
                    and not stop_requested
                    and terminal_tool is None
                    and ended_by is None
                    and bare_reply_repairs < 1
                    and assembly.validate_bare_reply is not None
                ):
                    candidate_prose = (
                        assembly.project_reply(segment_prose)
                        if assembly.project_reply is not None
                        else segment_prose
                    ).strip()
                    repair_feedback = assembly.validate_bare_reply(candidate_prose)
                    if repair_feedback:
                        bare_reply_repairs += 1
                        rej = ToolRejected(
                            kind="execute_guardrail",
                            tool_name=None,
                            iteration=max(0, iterations),
                            detail=repair_feedback[:200],
                            duration_ms=0,
                        )
                        rejections.append(rej)
                        await _invoke(on_loop_event, rej)
                        logger.info(
                            "desktop_cli_bare_reply_repair",
                            request_id=request_id,
                            provider=local_binding.provider,
                            attempt=bare_reply_repairs,
                            detail=repair_feedback[:200],
                        )
                        accrued_input_tokens += best_input_tokens
                        accrued_output_tokens += best_output_tokens
                        if best_cached_tokens is not None:
                            accrued_cached_tokens = (accrued_cached_tokens or 0) + best_cached_tokens
                        best_input_tokens = 0
                        best_output_tokens = 0
                        best_cached_tokens = None
                        saw_final_usage = False
                        segment_prose = ""
                        emitted_prose = ""
                        buffered_events.clear()
                        current_prompt = _loop_echo(repair_feedback)
                        current_images = []
                        continue
                break
        except TimeoutError as exc:
            turn_error = {"type": "TimeoutError", "message": "Timed out waiting for Rookie Desktop local CLI response."}
            raise LLMError(
                "Timed out waiting for Rookie Desktop local CLI response.",
                user_key="provider_unavailable",
            ) from exc
        finally:
            unregister_cli_mcp(turn_token)
            if not finished and request_id is not None:
                await hub.cancel_cli_turn(local_binding.user_id, request_id)
            if cancel_tasks:
                await asyncio.gather(*cancel_tasks, return_exceptions=True)
            total_input_tokens = accrued_input_tokens + best_input_tokens
            total_output_tokens = accrued_output_tokens + best_output_tokens
            if accrued_cached_tokens is None and best_cached_tokens is None:
                total_cached_tokens = None
            else:
                total_cached_tokens = (accrued_cached_tokens or 0) + (best_cached_tokens or 0)
            turn_duration_ms = max(0, int((time.monotonic() - turn_started) * 1000))
            if turn_trace.collector() is not None:
                turn_trace.record_llm_exchange(
                    iteration=max(0, iterations - 1),
                    model_call_id=request_id or f"cli_{uuid.uuid4().hex[:12]}",
                    provider=local_binding.provider,
                    model=local_binding.full_id,
                    prompt_tokens=total_input_tokens,
                    cached_tokens=total_cached_tokens,
                    completion_tokens=total_output_tokens,
                    duration_ms=turn_duration_ms,
                    tool_calls=[{"name": name} for name in calls],
                    error=turn_error,
                )
            if total_input_tokens > 0 or total_output_tokens > 0:
                usage_payload: dict[str, Any] = {
                    "prompt_tokens": total_input_tokens,
                    "completion_tokens": total_output_tokens,
                }
                if total_cached_tokens is not None:
                    usage_payload["cached_tokens"] = total_cached_tokens
                await record_usage(
                    usage_payload,
                    provider=local_binding.provider,
                    model=local_binding.full_id,
                    cost_usd=0.0,
                )

        final_prose = segment_prose.strip()
        if not stop_requested:
            projected = assembly.project_reply(segment_prose) if assembly.project_reply is not None else segment_prose
            if assembly.project_final is not None:
                projected = assembly.project_final(projected, True)
            if projected.startswith(emitted_prose) and len(projected) > len(emitted_prose):
                await _invoke(on_delta, projected[len(emitted_prose):])
                emitted_prose = projected
            final_prose = projected.strip()

        outcome = terminal_tool or ended_by or "bare_reply"
        turn_trace.finalize_turn_trace(outcome=outcome, total_iterations=max(1, iterations))

        return LoopResult(
            prose=final_prose,
            tool_name=terminal_tool,
            params=terminal_params,
            iterations=max(1, iterations),
            calls=calls,
            exhausted=False,
            version_saved=version_saved,
            ended_by=ended_by,
            refusal_facts=refusal_facts,
            context_usage=context_usage,
            observations=observations,
            rejections=rejections,
        )
