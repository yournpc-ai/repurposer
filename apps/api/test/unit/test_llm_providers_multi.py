"""Comprehensive unit tests for Anthropic, Gemini, OpenAI, and unleashed LocalCliClient."""

from __future__ import annotations

import base64
import json
from uuid import uuid4

import httpx
import pytest
from pydantic import BaseModel

from app.platform.desktop_relay import DesktopRelayHub
from app.platform import direct_mcp, studio_mcp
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
# Studio MCP zero-credit tool catalog tests (for Desktop ACP / Claude Code)
# ---------------------------------------------------------------------------


def test_studio_mcp_tools_are_registered_in_direct_mcp_and_read_skills():
    class _FakeKey:
        key_prefix = "rookie_mcp_12345"

    tool_names = {t["name"] for t in direct_mcp.tools_for(_FakeKey())}
    for required in (
        "rookie_read_timeline",
        "rookie_write_timeline",
        "rookie_preview_timeline",
        "rookie_read_media",
        "rookie_editor_schema",
        "rookie_project_info",
        "rookie_list_skills",
        "rookie_read_skill",
        "rookie_search_music",
        "rookie_search_stickers",
        "rookie_search_stock_media",
        "rookie_list_outputs",
    ):
        assert required in tool_names

    skills_res = studio_mcp.list_skills()
    assert len(skills_res["skills"]) > 0
    first_id = skills_res["skills"][0]["skill_id"]
    manual = studio_mcp.read_skill(studio_mcp.ReadSkillArgs(skill_id=first_id))
    assert manual["skill_id"] == first_id
    assert len(manual["body"]) > 50


def test_editor_mcp_bridge_exposes_all_zero_credit_tools_without_duplicates_or_paid_tools():
    from app.agents.tool_loop import ToolObservation
    from app.chat.editor import EDITOR_TOOLS
    from app.models.schemas import MediaInput
    from app.platform import api_keys, editor_mcp_bridge

    class _FakeKey:
        key_prefix = "rookie_mcp_12345"

    restricted_tools = direct_mcp.tools_for(_FakeKey())
    restricted_names = [t["name"] for t in restricted_tools]
    assert len(restricted_names) == len(set(restricted_names)), "Duplicate tool names in restricted MCP catalog"

    account_combined = api_keys._MCP_TOOLS + direct_mcp.account_tools()
    account_names = [t["name"] for t in account_combined]
    assert len(account_names) == len(set(account_names)), "Duplicate tool names in account MCP catalog"

    restricted_set = set(restricted_names)
    # Every non-excluded EDITOR_TOOL is bridged as rookie_<name>
    expected_bridged = {
        f"rookie_{t.name}" for t in EDITOR_TOOLS if t.name not in editor_mcp_bridge.EXCLUDED_EDITOR_TOOLS
    }
    assert len(expected_bridged) == 28  # 38 EDITOR_TOOLS - 10 excluded
    assert expected_bridged.issubset(restricted_set)

    # Deterministic material & export-quote tools are bridged
    for extra in (
        "rookie_capture_web",
        "rookie_search_sfx_library",
        "rookie_search_voices",
        "rookie_probe_reference_video",
        "rookie_quote_export",
    ):
        assert extra in restricted_set

    # Paid / queued / silently-billing tools are strictly excluded
    for forbidden in (
        "rookie_export_video",
        "rookie_generate_image",
        "rookie_generate_video",
        "rookie_generate_voice",
        "rookie_design_voice",
        "rookie_extract_subject",
        "rookie_generate_music",
        "rookie_insert_sfx",
        "rookie_instantiate_template",
    ):
        assert forbidden not in restricted_set

    # _observation_to_mcp converts data URL images and synthesizes version_ref for live Studio hot-reload
    obs = ToolObservation(
        json.dumps(
            {
                "composition_id": "11111111-1111-1111-1111-111111111111",
                "version_id": "22222222-2222-2222-2222-222222222222",
                "content_digest": "abc123",
                "changed_clips": [],
            }
        ),
        images=(
            MediaInput(
                type="image",
                mime="image/jpeg",
                data_url="data:image/jpeg;base64,/9j/4AAQ",
            ),
        ),
    )
    payload, images = editor_mcp_bridge._observation_to_mcp(obs)
    assert payload["version_ref"] == {
        "composition_id": "11111111-1111-1111-1111-111111111111",
        "composition_version_id": "22222222-2222-2222-2222-222222222222",
        "content_digest": "abc123",
    }
    assert images == [{"type": "image", "mimeType": "image/jpeg", "data": "/9j/4AAQ"}]
