"""Comprehensive unit tests for Anthropic, Gemini, OpenAI, and unleashed LocalCliClient."""

from __future__ import annotations

import base64
import json
from uuid import uuid4

import httpx
import pytest
from pydantic import BaseModel

from app.platform.desktop_relay import DesktopRelayHub
from app.providers.llm import get_llm_client, price_text_tokens
from app.providers.llm.anthropic import (
    AnthropicClient,
    _translate_messages,
    _translate_tools,
)
from app.providers.llm.base import (
    bind_chat_model,
    bind_reasoning_effort,
    parse_local_chat_model,
    validate_chat_model,
)
from app.providers.llm.cli_local import (
    LocalCliClient,
    _extract_tool_calls_and_prose,
    _render_messages_prompt,
)
from app.providers.llm.gemini import GeminiClient, _project_messages as _gemini_project
from app.providers.llm.openai import OpenAIClient


class _SampleOut(BaseModel):
    title: str
    score: int


class _FakeWebSocket:
    def __init__(self) -> None:
        self.sent: list[dict] = []
        self.on_send = None

    async def send_text(self, text: str) -> None:
        msg = json.loads(text)
        self.sent.append(msg)
        if self.on_send:
            await self.on_send(msg)


# ---------------------------------------------------------------------------
# Routing & validation across all 5 API providers + CLI
# ---------------------------------------------------------------------------


def test_routing_and_pricing_for_all_providers():
    uid = uuid4()
    assert validate_chat_model("local:anthropic:claude-sonnet-4-6") == "local:anthropic:claude-sonnet-4-6"
    assert parse_local_chat_model("local:anthropic:claude-opus-4-6") == ("api_key", "anthropic", "claude-opus-4-6")

    with bind_chat_model("local:anthropic:claude-sonnet-4-6", user_id=uid):
        c = get_llm_client()
        assert isinstance(c, AnthropicClient)
        assert c.provider == "anthropic"
        assert c.model == "claude-sonnet-4-6"
        assert c.capabilities.supports_tool_result_images is True

    with bind_chat_model("local:gemini:gemini-2.5-pro", user_id=uid):
        c = get_llm_client()
        assert isinstance(c, GeminiClient)
        assert c.provider == "gemini"
        assert c.capabilities.supports_video_input is True
        assert c.capabilities.understands_video_audio is True

    with bind_chat_model("local:openai:gpt-5", user_id=uid):
        c = get_llm_client()
        assert isinstance(c, OpenAIClient)
        assert c.provider == "openai"
        assert c.model == "gpt-5"

    assert price_text_tokens(1_000_000, 1_000_000, model="claude-sonnet-4-6") > 0
    assert price_text_tokens(1_000_000, 1_000_000, model="gpt-5") > 0
    assert price_text_tokens(1_000_000, 1_000_000, model="gemini-2.5-pro") > 0


# ---------------------------------------------------------------------------
# Anthropic native Messages API tests
# ---------------------------------------------------------------------------


def test_anthropic_translation_coalescing_multimodal_and_caching():
    messages = [
        {"role": "system", "content": "You are Rookie."},
        {"role": "user", "content": [
            {"type": "text", "text": "Inspect this frame"},
            {"type": "image_url", "image_url": {"url": "data:image/png;base64,AAAA"}},
        ]},
        {
            "role": "assistant",
            "content": "Checking.",
            "_anthropic_thinking_blocks": [{"type": "thinking", "thinking": "plan", "signature": "sig1"}],
            "tool_calls": [
                {"id": "call_1", "type": "function", "function": {"name": "inspect_frame", "arguments": '{"at": 2.5}'}},
                {"id": "call_2", "type": "function", "function": {"name": "get_state", "arguments": "{}"}},
            ],
        },
        {
            "role": "tool",
            "tool_call_id": "call_1",
            "content": [
                {"type": "text", "text": "Frame captured"},
                {"type": "image_url", "image_url": {"url": "https://cdn.example.com/frame.jpg"}},
            ],
        },
        {"role": "tool", "tool_call_id": "call_2", "content": '{"ok": true}'},
    ]
    sys_blocks, wire = _translate_messages(messages)
    assert len(sys_blocks) == 1
    assert sys_blocks[0]["cache_control"] == {"type": "ephemeral"}

    # User -> Assistant -> Coalesced User (2 tool_results)
    assert [m["role"] for m in wire] == ["user", "assistant", "user"]
    # User message image block
    assert wire[0]["content"][1] == {
        "type": "image",
        "source": {"type": "base64", "media_type": "image/png", "data": "AAAA"},
    }
    # Assistant preserves thinking block first, then text, then 2 tool_use blocks
    assert [b["type"] for b in wire[1]["content"]] == ["thinking", "text", "tool_use", "tool_use"]
    assert wire[1]["content"][0]["signature"] == "sig1"
    assert wire[1]["content"][2]["input"] == {"at": 2.5}
    # Coalesced tool results preserve image block natively inside tool_result!
    tr1, tr2 = wire[2]["content"]
    assert tr1["type"] == "tool_result" and tr1["tool_use_id"] == "call_1"
    assert tr1["content"][1] == {"type": "image", "source": {"type": "url", "url": "https://cdn.example.com/frame.jpg"}}
    assert tr2["type"] == "tool_result" and tr2["tool_use_id"] == "call_2"

    tools = _translate_tools([
        {"type": "function", "function": {"name": "t1", "description": "d1", "parameters": {"type": "object", "properties": {}}}},
        {"type": "function", "function": {"name": "t2", "description": "d2", "parameters": {"type": "object", "properties": {}}}},
    ])
    assert "cache_control" not in tools[0]
    assert tools[1]["cache_control"] == {"type": "ephemeral"}


def test_anthropic_extended_thinking_omits_temperature():
    client = AnthropicClient(api_key="sk-ant-test", model="claude-sonnet-4-6")
    with bind_reasoning_effort("high"):
        payload = client._payload(
            [{"role": "user", "content": "hi"}],
            temperature=0.3,
            thinking=True,
            stream=True,
            tools=[{"type": "function", "function": {"name": "ping", "parameters": {"type": "object"}}}],
            tool_choice="auto",
        )
    assert payload["thinking"] == {"type": "enabled", "budget_tokens": 10240}
    assert "temperature" not in payload
    assert payload["max_tokens"] >= 10240 + 8192

    # Forced tool choice disables thinking so Anthropic won't 400.
    with bind_reasoning_effort("high"):
        forced = client._payload(
            [{"role": "user", "content": "hi"}],
            temperature=0.3,
            thinking=True,
            stream=False,
            tools=[{"type": "function", "function": {"name": "ping", "parameters": {"type": "object"}}}],
            tool_choice={"type": "function", "function": {"name": "ping"}},
        )
    assert "thinking" not in forced
    assert forced["temperature"] == 0.3


@pytest.mark.asyncio
async def test_anthropic_stream_with_tools_via_desktop_relay_strips_x_api_key():
    hub = DesktopRelayHub()
    uid = uuid4()
    ws = _FakeWebSocket()
    conn = hub.register(uid, ws)  # type: ignore[arg-type]

    sse_payload = (
        'event: message_start\n'
        'data: {"type":"message_start","message":{"usage":{"input_tokens":500,"cache_read_input_tokens":300}}}\n\n'
        'event: content_block_start\n'
        'data: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}\n\n'
        'event: content_block_delta\n'
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"secret plan"}}\n\n'
        'event: content_block_delta\n'
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"sig_abc"}}\n\n'
        'event: content_block_start\n'
        'data: {"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}\n\n'
        'event: content_block_delta\n'
        'data: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Opening timeline."}}\n\n'
        'event: content_block_start\n'
        'data: {"type":"content_block_start","index":2,"content_block":{"type":"tool_use","id":"toolu_99","name":"read_timeline","input":{}}}\n\n'
        'event: content_block_delta\n'
        'data: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"{\\"track\\":"}}\n\n'
        'event: content_block_delta\n'
        'data: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"\\"v1\\"}"}}\n\n'
        'event: message_delta\n'
        'data: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":42}}\n\n'
    ).encode("utf-8")

    async def respond(msg: dict) -> None:
        if msg["type"] != "llm_request":
            return
        req_id = msg["requestId"]
        lower_headers = {k.lower() for k in msg["headers"]}
        assert "x-api-key" not in lower_headers
        assert "authorization" not in lower_headers
        assert "anthropic-version" in lower_headers
        assert msg["provider"] == "anthropic"
        conn.handle_message({
            "type": "llm_response_head",
            "requestId": req_id,
            "status": 200,
            "headers": {"content-type": "text/event-stream"},
        })
        conn.handle_message({
            "type": "llm_response_chunk",
            "requestId": req_id,
            "dataBase64": base64.b64encode(sse_payload).decode("ascii"),
        })
        conn.handle_message({"type": "llm_response_end", "requestId": req_id})

    ws.on_send = respond

    # Patch desktop_relay_hub inside desktop_relay module for this test.
    import app.platform.desktop_relay as relay_mod

    orig_hub = relay_mod.desktop_relay_hub
    relay_mod.desktop_relay_hub = hub
    try:
        deltas: list[str] = []
        reasoning_pulses: list[str] = []
        tool_names: list[str] = []
        with bind_chat_model("local:anthropic:claude-sonnet-4-6", user_id=uid):
            client = get_llm_client()
            gen = await client.generate_stream_with_tools(
                messages=[{"role": "user", "content": "Check track v1"}],
                tools=[{"type": "function", "function": {"name": "read_timeline", "parameters": {"type": "object"}}}],
                on_delta=lambda d: deltas.append(d),
                on_reasoning=lambda r: reasoning_pulses.append(r),
                on_tool_call=lambda n: tool_names.append(n),
            )
    finally:
        relay_mod.desktop_relay_hub = orig_hub

    assert "".join(deltas) == "Opening timeline."
    assert gen.content == "Opening timeline."  # Thinking NEVER leaked to content
    assert reasoning_pulses == ["secret plan"]
    assert tool_names == ["read_timeline"]
    assert len(gen.tool_calls) == 1
    assert gen.tool_calls[0].id == "toolu_99"
    assert gen.tool_calls[0].arguments == {"track": "v1"}
    assert gen.assistant_message is not None
    assert gen.assistant_message["_anthropic_thinking_blocks"] == [
        {"type": "thinking", "thinking": "secret plan", "signature": "sig_abc"}
    ]
    assert gen.prompt_tokens == 800


@pytest.mark.asyncio
async def test_anthropic_generate_uses_structured_tool(monkeypatch):
    captured: dict = {}

    async def handler(request: httpx.Request) -> httpx.Response:
        captured["body"] = json.loads(request.content)
        return httpx.Response(
            200,
            json={
                "content": [
                    {
                        "type": "tool_use",
                        "id": "toolu_1",
                        "name": "emit_structured_output",
                        "input": {"title": "Cut A", "score": 9},
                    }
                ],
                "stop_reason": "tool_use",
                "usage": {"input_tokens": 100, "output_tokens": 20},
            },
        )

    transport = httpx.MockTransport(handler)
    from contextlib import asynccontextmanager

    @asynccontextmanager
    async def fake_pooled():
        async with httpx.AsyncClient(transport=transport) as c:
            yield c

    monkeypatch.setattr("app.providers.llm.anthropic._pooled_client", fake_pooled)
    client = AnthropicClient(api_key="sk-ant-test", model="claude-sonnet-4-6")
    out = await client.generate([{"role": "user", "content": "Rate"}], _SampleOut)
    assert out == _SampleOut(title="Cut A", score=9)
    assert captured["body"]["tool_choice"] == {"type": "tool", "name": "emit_structured_output"}


# ---------------------------------------------------------------------------
# Gemini client tests (SSE + thought_signature round-trip + multimodal)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_gemini_stream_preserves_thought_signature_and_fixes_accumulator(monkeypatch):
    sse_lines = (
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_g1",'
        '"extra_content":{"google":{"thought_signature":"sig_xyz_123"}},'
        '"function":{"name":"write_timeline","arguments":"{\\"fps\\":"}}]}}]}\n\n'
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"30}"}}]},"finish_reason":"tool_calls"}]}\n\n'
        'data: {"choices":[],"usage":{"prompt_tokens":1200,"completion_tokens":50}}\n\n'
        "data: [DONE]\n\n"
    ).encode("utf-8")

    async def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        assert body["reasoning_effort"] == "high"
        return httpx.Response(200, content=sse_lines, headers={"content-type": "text/event-stream"})

    transport = httpx.MockTransport(handler)
    from contextlib import asynccontextmanager

    @asynccontextmanager
    async def fake_pooled():
        async with httpx.AsyncClient(transport=transport) as c:
            yield c

    monkeypatch.setattr("app.providers.llm.gemini._pooled_client", fake_pooled)
    client = GeminiClient(api_key="AIza-test", model="gemini-2.5-pro")
    seen_tools: list[str] = []
    with bind_reasoning_effort("xhigh"):
        gen = await client.generate_stream_with_tools(
            messages=[{"role": "user", "content": "Set 30fps"}],
            tools=[{"type": "function", "function": {"name": "write_timeline", "parameters": {"type": "object"}}}],
            on_tool_call=lambda n: seen_tools.append(n),
        )

    assert seen_tools == ["write_timeline"]
    assert len(gen.tool_calls) == 1
    assert gen.tool_calls[0].arguments == {"fps": 30}
    assert gen.assistant_message is not None
    tc_wire = gen.assistant_message["tool_calls"][0]
    assert tc_wire["extra_content"] == {"google": {"thought_signature": "sig_xyz_123"}}
    # Ensure _project_messages preserves extra_content verbatim on next turn
    projected = _gemini_project([gen.assistant_message])
    assert projected[0]["tool_calls"][0]["extra_content"] == {"google": {"thought_signature": "sig_xyz_123"}}


# ---------------------------------------------------------------------------
# OpenAI standalone client tests
# ---------------------------------------------------------------------------


def test_openai_payload_handles_reasoning_vs_standard_models():
    std = OpenAIClient(api_key="sk-test", model="gpt-4.1")
    std_payload = std._payload(
        [{"role": "user", "content": "hi"}],
        temperature=0.4,
        thinking=True,
        stream=True,
    )
    assert std_payload["temperature"] == 0.4
    assert "max_tokens" in std_payload
    assert "reasoning_effort" not in std_payload

    gpt5 = OpenAIClient(api_key="sk-test", model="gpt-5")
    with bind_reasoning_effort("xhigh"):
        gpt5_payload = gpt5._payload(
            [{"role": "user", "content": "hi"}],
            temperature=0.4,
            thinking=True,
            stream=True,
        )
    assert "temperature" not in gpt5_payload
    assert "max_completion_tokens" in gpt5_payload
    assert "max_tokens" not in gpt5_payload
    assert gpt5_payload["reasoning_effort"] == "high"


# ---------------------------------------------------------------------------
# Unleashed LocalCliClient tests (zero truncation + hardened parsing/buffering)
# ---------------------------------------------------------------------------


def test_cli_prompt_has_zero_tool_or_param_truncation():
    # 50 tools, each with 20 parameters, nested objects, enums, and long descriptions
    tools = []
    for i in range(50):
        props = {
            f"param_{j}": {
                "type": "string",
                "enum": [f"val_{i}_{j}_a", f"val_{i}_{j}_b"],
                "description": f"Detailed parameter {j} for tool {i}",
            }
            for j in range(20)
        }
        tools.append(
            {
                "type": "function",
                "function": {
                    "name": f"rookie_tool_{i}",
                    "description": f"Full multi-line description for tool {i}.\nSecond line must not be dropped.",
                    "parameters": {"type": "object", "properties": props, "required": ["param_0", "param_19"]},
                },
            }
        )

    prompt = _render_messages_prompt(
        [{"role": "user", "content": "Edit my video"}],
        tools=tools,
        tool_choice="required",
    )
    assert "rookie_tool_0" in prompt
    assert "rookie_tool_49" in prompt  # No 32-tool cap!
    assert "param_19" in prompt  # No 12-param cap!
    assert "val_49_19_b" in prompt  # Full enum preserved!
    assert "Second line must not be dropped." in prompt  # Full description preserved!
    assert "REQUIRED IN THIS TURN" in prompt


def test_cli_prompt_real_editor_tools_fit_well_under_agy_limit_and_compact_old_history():
    from app.chat.editor import EDITOR_TOOLS

    specs = [
        {
            "type": "function",
            "function": {
                "name": t.name,
                "description": t.description,
                "parameters": t.params_model.model_json_schema() if t.params_model else {"type": "object", "properties": {}},
            },
        }
        for t in EDITOR_TOOLS
    ]
    prompt = _render_messages_prompt(
        [
            {"role": "system", "content": "S" * 35_000},
            {"role": "user", "content": "hello"},
        ],
        tools=specs,
    )
    # Every single real Rookie editor tool must be present AND total stays well under 148 KB!
    for t in EDITOR_TOOLS:
        assert f"`{t.name}(" in prompt
    assert "hello" in prompt
    assert len(prompt.encode("utf-8")) < 100_000

    # When old tool results would blow past max_bytes, only old tool results are compacted;
    # the latest user turn and tool catalog remain untouched.
    huge_old = "Z" * 80_000
    compacted = _render_messages_prompt(
        [
            {"role": "system", "content": "System prompt"},
            {"role": "tool", "name": "old_tool", "tool_call_id": "c1", "content": huge_old},
            {"role": "assistant", "content": "Done checking."},
            {"role": "user", "content": "FINAL_USER_MESSAGE"},
        ],
        tools=specs,
        max_bytes=70_000,
    )
    assert "FINAL_USER_MESSAGE" in compacted
    assert "earlier tool output compacted" in compacted
    assert len(compacted.encode("utf-8")) <= 70_000


def test_cli_extract_tool_calls_handles_bare_fenced_and_preamble_hybrid():
    # 1. Pure JSON
    prose, calls = _extract_tool_calls_and_prose('{"tool_calls":[{"name":"get_timeline","arguments":{"v":1}}]}')
    assert prose == ""
    assert len(calls) == 1 and calls[0].name == "get_timeline" and calls[0].arguments == {"v": 1}

    # 2. Preamble + fenced JSON
    prose, calls = _extract_tool_calls_and_prose(
        '我先检查当前轨道。\n```json\n{"tool_calls":[{"name":"inspect","arguments":{"a":1,}}]}\n```'
    )
    assert prose == "我先检查当前轨道。"
    assert len(calls) == 1 and calls[0].name == "inspect" and calls[0].arguments == {"a": 1}

    # 3. Preamble + unfenced JSON
    prose, calls = _extract_tool_calls_and_prose(
        'Checking assets now:\n{"tool_calls":[{"name":"list_assets","arguments":{}},{"name":"get_state","arguments":{}}]}'
    )
    assert prose == "Checking assets now:"
    assert [c.name for c in calls] == ["list_assets", "get_state"]
    assert calls[0].id != calls[1].id

    # 4. Plain markdown with code block (NOT a tool call)
    prose, calls = _extract_tool_calls_and_prose('Here is an example:\n```json\n{"hello": "world"}\n```')
    assert calls == []
    assert '{"hello": "world"}' in prose


@pytest.mark.asyncio
async def test_cli_stream_guards_midstream_tool_json_and_flushes_normal_markdown():
    hub = DesktopRelayHub()
    uid = uuid4()
    ws = _FakeWebSocket()
    conn = hub.register(uid, ws)  # type: ignore[arg-type]

    chunks_to_send = [
        "我先看一下",
        "时间线。\n```json\n",
        '{"tool_calls":[{"name":"read_timeline","arguments":{}}]}\n```',
    ]

    async def respond(msg: dict) -> None:
        if msg["type"] != "cli_request":
            return
        req_id = msg["requestId"]
        for c in chunks_to_send:
            conn.handle_message({"type": "cli_delta", "requestId": req_id, "text": c})
        conn.handle_message({
            "type": "cli_end",
            "requestId": req_id,
            "text": "".join(chunks_to_send),
            "usage": {"inputTokens": 200, "outputTokens": 30},
        })

    ws.on_send = respond

    import app.providers.llm.cli_local as cli_mod

    orig_hub = cli_mod.desktop_relay_hub
    cli_mod.desktop_relay_hub = hub
    try:
        streamed: list[str] = []
        called: list[str] = []
        client = LocalCliClient(user_id=uid, cli="agy", model="gemini-4-neon-high")
        gen = await client.generate_stream_with_tools(
            messages=[{"role": "user", "content": "Check timeline"}],
            tools=[{"type": "function", "function": {"name": "read_timeline", "parameters": {"type": "object"}}}],
            on_delta=lambda d: streamed.append(d),
            on_tool_call=lambda n: called.append(n),
        )
    finally:
        cli_mod.desktop_relay_hub = orig_hub

    assert "".join(streamed) == "我先看一下时间线。\n"
    assert "tool_calls" not in "".join(streamed)
    assert called == ["read_timeline"]
    assert gen.content == "我先看一下时间线。"
    assert len(gen.tool_calls) == 1
    assert gen.tool_calls[0].name == "read_timeline"
