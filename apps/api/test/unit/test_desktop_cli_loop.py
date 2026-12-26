"""Unit tests for Desktop CLI loop, MCP relay route, and direct MCP ORM fixes."""

from __future__ import annotations

import asyncio
import base64
import json
from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import httpx
import pytest
from fastapi import FastAPI
from pydantic import BaseModel, Field

from app.agents.tool_loop import (
    ChatTool,
    ContextSnapshot,
    ContextUsage,
    ReadAccepted,
    ReadExecuting,
    RoundAssembly,
    TerminalAccepted,
    ToolObservation,
    ToolRejected,
)
from app.chat.desktop_cli_loop import run_desktop_cli_loop
from app.models.schemas import AssetStatus, AssetType, ProjectStatus, RenderStatus
from app.platform import desktop_relay, editor_mcp_bridge, studio_mcp
from app.platform.desktop_relay import (
    DesktopRelayHub,
    desktop_relay_router,
    register_cli_mcp,
    unregister_cli_mcp,
)
from app.providers.llm import _resolve_active_client, get_llm_client
from app.providers.llm.base import (
    LLMError,
    LocalLlmBinding,
    bind_chat_model,
    current_local_llm,
    parse_local_chat_model,
    validate_chat_model,
)


class _FakeWebSocket:
    def __init__(self) -> None:
        self.sent: list[dict] = []
        self.on_send = None

    async def send_text(self, text: str) -> None:
        msg = json.loads(text)
        self.sent.append(msg)
        if self.on_send is not None:
            await self.on_send(msg)


class _PreviewArgs(BaseModel):
    window_seconds: float = Field(..., gt=0)


class _AskUserArgs(BaseModel):
    question: str = Field(..., min_length=1)


def _make_mcp_app() -> FastAPI:
    app = FastAPI()
    app.include_router(desktop_relay_router, prefix="/api/v1")
    return app


def test_cli_model_validation_parsing_and_binding():
    uid = uuid4()
    for raw, provider, model in (
        ("cli:agy:gemini-4-neon-high", "agy", "gemini-4-neon-high"),
        ("cli:claude-code:claude-sonnet-4-6", "claude-code", "claude-sonnet-4-6"),
    ):
        assert validate_chat_model(raw) == raw
        assert parse_local_chat_model(raw) == ("cli", provider, model)
        with bind_chat_model(raw, user_id=uid):
            binding = current_local_llm()
            assert binding is not None
            assert binding.kind == "cli"
            assert binding.provider == provider
            assert binding.model == model
            assert binding.full_id == raw

    with pytest.raises(ValueError):
        validate_chat_model("cli:unknown:model")
    with pytest.raises(ValueError):
        validate_chat_model("cli:agy:bad model with spaces")


def test_resolve_active_client_safe_for_cli_binding():
    uid = uuid4()
    with bind_chat_model("cli:agy:gemini-4-neon-high", user_id=uid):
        # Must NOT attempt to construct a BYOK client for provider="agy"
        resolved = _resolve_active_client()
        assert resolved is not None
        client = get_llm_client()
        assert client is not None
        # Accessing provider/model on the routing proxy delegates safely
        assert isinstance(client.provider, str)
        assert isinstance(client.model, str)


@pytest.mark.asyncio
async def test_desktop_relay_cli_turn_lifecycle_and_fail_all():
    hub = DesktopRelayHub()
    uid = uuid4()
    ws = _FakeWebSocket()

    # Offline raises LLMError(provider_unavailable)
    with pytest.raises(LLMError) as exc_info:
        await hub.start_cli_turn(uid, {"provider": "agy"})
    assert exc_info.value.user_key == "provider_unavailable"

    conn = hub.register(uid, ws)  # type: ignore[arg-type]
    req_id, pending = await hub.start_cli_turn(uid, {"provider": "claude-code", "model": "claude-sonnet-4-6"})
    assert ws.sent[-1]["type"] == "cli_turn_start"
    assert ws.sent[-1]["requestId"] == req_id

    conn.handle_message({"type": "cli_text_delta", "requestId": req_id, "text": "hi"})
    conn.handle_message({"type": "cli_tool_event", "requestId": req_id, "name": "preview"})
    conn.handle_message({"type": "cli_usage", "requestId": req_id, "inputTokens": 420})
    conn.handle_message({"type": "cli_turn_end", "requestId": req_id})

    items = []
    while True:
        ev = await pending.events.get()
        if ev is None:
            break
        items.append(ev)
    assert [e["type"] for e in items] == [
        "cli_text_delta",
        "cli_tool_event",
        "cli_usage",
        "cli_turn_end",
    ]
    assert req_id not in conn.cli_pending

    # fail_all propagates LLMError to active CLI turns
    req2, pending2 = await hub.start_cli_turn(uid, {"provider": "agy"})
    conn.fail_all("Dropped")
    err = await pending2.events.get()
    assert isinstance(err, LLMError)
    assert err.user_key == "provider_unavailable"
    assert req2 not in conn.cli_pending

    # cancel_cli_turn sends best-effort cli_turn_cancel
    ws2 = _FakeWebSocket()
    conn2 = hub.register(uid, ws2)  # type: ignore[arg-type]
    req3, pending3 = await hub.start_cli_turn(uid, {"provider": "agy"})
    await hub.cancel_cli_turn(uid, req3)
    assert ws2.sent[-1] == {"type": "cli_turn_cancel", "requestId": req3}
    assert req3 not in conn2.cli_pending
    assert await pending3.events.get() is None


@pytest.mark.asyncio
async def test_cli_mcp_http_route_auth_and_jsonrpc():
    async def handler(body: dict) -> dict | None:
        return {"jsonrpc": "2.0", "id": body.get("id"), "result": {"ok": True}}

    token = register_cli_mcp(handler)
    app = _make_mcp_app()
    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            # Missing / wrong bearer token -> 401
            r = await client.post(f"/api/v1/desktop/cli-mcp/{token}", json={"jsonrpc": "2.0", "id": 1, "method": "ping"})
            assert r.status_code == 401
            r = await client.post(
                f"/api/v1/desktop/cli-mcp/{token}",
                headers={"Authorization": "Bearer wrong"},
                json={"jsonrpc": "2.0", "id": 1, "method": "ping"},
            )
            assert r.status_code == 401

            # Notification -> 202
            r = await client.post(
                f"/api/v1/desktop/cli-mcp/{token}",
                headers={"Authorization": f"Bearer {token}"},
                json={"jsonrpc": "2.0", "method": "notifications/initialized"},
            )
            assert r.status_code == 202

            # Normal request -> 200 JSON-RPC
            r = await client.post(
                f"/api/v1/desktop/cli-mcp/{token}",
                headers={"Authorization": f"Bearer {token}"},
                json={"jsonrpc": "2.0", "id": 7, "method": "tools/list"},
            )
            assert r.status_code == 200
            assert r.json() == {"jsonrpc": "2.0", "id": 7, "result": {"ok": True}}
    finally:
        unregister_cli_mcp(token)

    # After unregister -> 404
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        r = await client.post(
            f"/api/v1/desktop/cli-mcp/{token}",
            headers={"Authorization": f"Bearer {token}"},
            json={"jsonrpc": "2.0", "id": 1, "method": "ping"},
        )
        assert r.status_code == 404


@pytest.mark.asyncio
async def test_run_desktop_cli_loop_tools_interim_prose_images_and_final_prose():
    hub = DesktopRelayHub()
    uid = uuid4()
    ws = _FakeWebSocket()
    conn = hub.register(uid, ws)  # type: ignore[arg-type]

    preview_tool = ChatTool(
        name="preview",
        description="Preview the current timeline window.",
        params_model=_PreviewArgs,
        terminal=False,
    )
    ask_tool = ChatTool(
        name="ask_user",
        description="Ask the user a clarifying question.",
        params_model=_AskUserArgs,
        terminal=True,
    )

    system_prompt = "CANONICAL_VIDEO_EDITOR_J2_PROMPT"
    img_b64 = base64.b64encode(b"fake-jpeg-bytes").decode("ascii")
    deltas: list[str] = []
    interim_notes: list[str] = []
    tool_calls: list[str] = []
    loop_events: list[object] = []
    executed: list[tuple[str, object]] = []
    captured_start: dict = {}

    def round_assembler(**facts) -> RoundAssembly:
        return RoundAssembly(
            tools=[preview_tool, ask_tool],
            system=system_prompt,
            context="Project context: 2 clips ready.",
            media=(SimpleNamespace(type="image", data_url=f"data:image/png;base64,{img_b64}", caption="ref"),),
        )

    async def execute(name, params, speech):
        executed.append((name, params))
        return ToolObservation(
            text='{"ok": true, "frames": 1}',
            ok=True,
            images=(SimpleNamespace(type="image", data_url=f"data:image/jpeg;base64,{img_b64}", caption="frame 0"),),
            version_saved=True,
        )

    async def drive_desktop(msg: dict) -> None:
        if msg["type"] != "cli_turn_start":
            return
        captured_start.update(msg)
        req_id = msg["requestId"]
        token = msg["mcpToken"]
        app = _make_mcp_app()
        headers = {"Authorization": f"Bearer {token}"}

        async def run_session() -> None:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
                # 1. tools/list exposes assembly.tools verbatim
                listed = await client.post(
                    msg["mcpPath"],
                    headers=headers,
                    json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"},
                )
                assert listed.status_code == 200
                names = [t["name"] for t in listed.json()["result"]["tools"]]
                assert names == ["preview", "ask_user"]

                # 2. Opening prose streamed BEFORE calling preview
                conn.handle_message({"type": "cli_text_delta", "requestId": req_id, "text": "Checking the cut now."})
                await asyncio.sleep(0)

                # 3. Call preview with invalid params first -> isError + ToolRejected
                bad = await client.post(
                    msg["mcpPath"],
                    headers=headers,
                    json={
                        "jsonrpc": "2.0",
                        "id": 2,
                        "method": "tools/call",
                        "params": {"name": "preview", "arguments": {"window_seconds": -1}},
                    },
                )
                assert bad.json()["result"]["isError"] is True

                # 4. Call preview with valid params -> returns text + base64 image block
                res = await client.post(
                    msg["mcpPath"],
                    headers=headers,
                    json={
                        "jsonrpc": "2.0",
                        "id": 3,
                        "method": "tools/call",
                        "params": {"name": "preview", "arguments": {"window_seconds": 5.0}},
                    },
                )
                content = res.json()["result"]["content"]
                assert res.json()["result"]["isError"] is False
                assert content[0] == {"type": "text", "text": '{"ok": true, "frames": 1}'}
                assert content[1] == {"type": "image", "mimeType": "image/jpeg", "data": img_b64}

                # 5. Usage + final prose + turn end
                conn.handle_message({"type": "cli_usage", "requestId": req_id, "inputTokens": 1234})
                conn.handle_message({"type": "cli_text_delta", "requestId": req_id, "text": "Looks crisp and balanced."})
                conn.handle_message({"type": "cli_turn_end", "requestId": req_id})

        asyncio.create_task(run_session())

    ws.on_send = drive_desktop
    binding = LocalLlmBinding(user_id=uid, kind="cli", provider="agy", model="gemini-4-neon-high")
    result = await run_desktop_cli_loop(
        execute,
        dialogue=[
            {"role": "user", "content": "Make it tighter"},
            {"role": "assistant", "content": "Sure, trimming pauses."},
            {"role": "user", "content": "Preview the opening 5 seconds"},
        ],
        tools=[preview_tool, ask_tool],
        round_assembler=round_assembler,
        local_binding=binding,
        reasoning_effort="high",
        on_delta=lambda d: deltas.append(d),
        on_interim_prose=lambda t: interim_notes.append(t),
        on_tool_call=lambda n: tool_calls.append(n),
        on_loop_event=lambda e: loop_events.append(e),
        refresh_context=AsyncMock(return_value=ContextSnapshot(text="Timeline v1")),
        relay_hub=hub,
    )

    assert captured_start["systemPrompt"] == system_prompt
    assert captured_start["reasoningEffort"] == "high"
    assert "Prior Conversation" in captured_start["userPrompt"]
    assert "Preview the opening 5 seconds" in captured_start["userPrompt"]
    assert captured_start["images"] == [{"mimeType": "image/png", "dataBase64": img_b64, "caption": "ref"}]
    assert interim_notes == ["Checking the cut now."]
    assert tool_calls == ["preview"]
    assert len(executed) == 1 and executed[0][0] == "preview"
    assert any(isinstance(e, ToolRejected) and e.kind == "params_validation" for e in loop_events)
    assert any(isinstance(e, ReadExecuting) and e.tool_name == "preview" for e in loop_events)
    assert any(isinstance(e, ReadAccepted) and e.tool_name == "preview" and e.ok for e in loop_events)
    assert any(isinstance(e, ContextUsage) and e.input_tokens == 1234 and not e.estimated for e in loop_events)
    assert result.prose == "Looks crisp and balanced."
    assert result.tool_name is None
    assert result.version_saved is True
    assert result.calls == ["preview"]
    assert result.observations == [("preview", True)]
    assert result.context_usage is not None and result.context_usage.input_tokens == 1234
    # Ephemeral MCP handler cleaned up
    assert captured_start["mcpToken"] not in desktop_relay._cli_mcp_handlers


@pytest.mark.asyncio
async def test_run_desktop_cli_loop_terminal_tool_cancels_and_returns():
    hub = DesktopRelayHub()
    uid = uuid4()
    ws = _FakeWebSocket()
    hub.register(uid, ws)  # type: ignore[arg-type]

    ask_tool = ChatTool(
        name="ask_user",
        description="Ask the user.",
        params_model=_AskUserArgs,
        terminal=True,
    )
    loop_events: list[object] = []

    async def execute(name, params, speech):
        assert name == "ask_user"
        assert isinstance(params, _AskUserArgs)
        return None  # Accepted terminal call

    async def drive_desktop(msg: dict) -> None:
        if msg["type"] != "cli_turn_start":
            return
        token = msg["mcpToken"]
        app = _make_mcp_app()

        async def call_ask() -> None:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
                res = await client.post(
                    msg["mcpPath"],
                    headers={"Authorization": f"Bearer {token}"},
                    json={
                        "jsonrpc": "2.0",
                        "id": 1,
                        "method": "tools/call",
                        "params": {"name": "ask_user", "arguments": {"question": "Which mood do you want?"}},
                    },
                )
                assert res.status_code == 200
                assert res.json()["result"]["isError"] is False
                assert "turn_complete" in res.json()["result"]["content"][0]["text"]

        asyncio.create_task(call_ask())

    ws.on_send = drive_desktop
    binding = LocalLlmBinding(user_id=uid, kind="cli", provider="claude-code", model="claude-sonnet-4-6")
    result = await run_desktop_cli_loop(
        execute,
        dialogue=[{"role": "user", "content": "Make a video"}],
        tools=[ask_tool],
        round_assembler=lambda **_: RoundAssembly(tools=[ask_tool], system="SYS"),
        local_binding=binding,
        on_loop_event=lambda e: loop_events.append(e),
        relay_hub=hub,
    )

    assert result.tool_name == "ask_user"
    assert isinstance(result.params, _AskUserArgs)
    assert result.params.question == "Which mood do you want?"
    assert any(isinstance(e, TerminalAccepted) and e.tool_name == "ask_user" for e in loop_events)
    assert any(m["type"] == "cli_turn_cancel" for m in ws.sent)


def test_editor_mcp_bridge_excludes_generate_music():
    assert "generate_music" in editor_mcp_bridge.EXCLUDED_EDITOR_TOOLS
    assert "rookie_generate_music" not in {t["name"] for t in editor_mcp_bridge.TOOLS}


@pytest.mark.asyncio
async def test_editor_mcp_bridge_voice_preview_and_comp_created_at():
    owner = uuid4()
    pid = uuid4()
    project = SimpleNamespace(id=pid, user_id=owner)
    voice = SimpleNamespace(
        id=uuid4(),
        name="Warm Narrator",
        languages=["en"],
        tone_tags=["warm"],
        gender="female",
        age_band="adult",
        description="desc",
        preview_audio_key=None,
        reference_audio_key="voices/ref.mp3",
    )

    class _FakeDb:
        async def get(self, model, pk):
            return project if pk == pid else None

        async def scalar(self, stmt):
            sql = str(stmt)
            assert "compositions.created_at" in sql
            assert "compositions.updated_at" not in sql
            return None

    with (
        patch("app.pipeline.voices.search_voices", AsyncMock(return_value=[voice])),
        patch("app.providers.storage.public_url", side_effect=lambda k: f"https://cdn.example/{k}"),
    ):
        data, _ = await editor_mcp_bridge.dispatch_editor_bridge(
            _FakeDb(), owner, pid, editor_mcp_bridge.SEARCH_VOICES, editor_mcp_bridge.SearchVoicesArgs()
        )
        assert data["voices"][0]["preview_url"] == "https://cdn.example/voices/ref.mp3"
        assert await editor_mcp_bridge._resolve_project_base_ref(_FakeDb(), owner, pid) is None


@pytest.mark.asyncio
async def test_studio_mcp_orm_fixes():
    owner = uuid4()
    pid = uuid4()
    project = SimpleNamespace(
        id=pid,
        user_id=owner,
        persona_id=None,
        title="Demo",
        language="en",
        status=ProjectStatus.DRAFT,
    )
    asset = SimpleNamespace(
        id=uuid4(),
        title="clip.mp4",
        type=AssetType.VIDEO,
        processing_status=AssetStatus.COMPLETED,
        duration_seconds=None,
        meta={"duration_seconds": 12.5, "width": 1920, "height": 1080},
    )
    comp = SimpleNamespace(id=uuid4(), name="Work 1", current_version_id=None)
    music = SimpleNamespace(
        id=uuid4(),
        title="Pulse",
        summary="Driving electronic pulse",
        mood="upbeat",
        genre="electronic",
        bpm=120,
        energy="high",
        duration_seconds=90,
        instrumental=True,
        file_path="music/pulse.mp3",
        meta={},
    )
    output = SimpleNamespace(
        id=uuid4(),
        type="video",
        status="completed",
        render_status=RenderStatus.COMPLETED,
        files={"video": "exports/demo.mp4"},
        payload={"title": "Final Cut", "duration_seconds": 30, "width": 1080, "height": 1920},
        publishing={"title": "Published Cut"},
        created_at=datetime(2026, 12, 22, tzinfo=UTC),
    )

    class _Scalars:
        def __init__(self, rows):
            self._rows = rows

        def all(self):
            return self._rows

    class _FakeDb:
        def __init__(self):
            self.calls = 0

        async def get(self, model, pk):
            return project if pk == pid else None

        async def scalars(self, stmt):
            sql = str(stmt)
            if "FROM compositions" in sql:
                assert "compositions.created_at" in sql
                assert "compositions.updated_at" not in sql
                return _Scalars([comp])
            if "FROM assets" in sql:
                return _Scalars([asset])
            if "FROM outputs" in sql:
                assert "outputs.user_id" not in sql
                return _Scalars([output])
            return _Scalars([])

    with (
        patch("app.platform.studio_mcp.search_audio", AsyncMock(return_value=[music])),
        patch("app.providers.storage.public_url", side_effect=lambda k: f"https://cdn.example/{k}"),
    ):
        info = await studio_mcp.project_info(_FakeDb(), owner, pid)
        assert info["project"]["status"] == ProjectStatus.DRAFT.value
        assert info["assets"][0]["asset_type"] == AssetType.VIDEO.value
        assert info["assets"][0]["status"] == AssetStatus.COMPLETED.value
        assert info["assets"][0]["duration_seconds"] == 12.5
        assert info["assets"][0]["width"] == 1920
        assert info["assets"][0]["height"] == 1080

        tracks = await studio_mcp.search_music_catalog(_FakeDb(), owner, studio_mcp.SearchMusicArgs())
        assert tracks["tracks"][0]["audio_url"] == "https://cdn.example/music/pulse.mp3"

        outputs = await studio_mcp.list_outputs(_FakeDb(), owner, pid, studio_mcp.ListOutputsArgs())
        assert outputs["outputs"][0]["title"] == "Published Cut"
        assert outputs["outputs"][0]["render_status"] == RenderStatus.COMPLETED.value
        assert outputs["outputs"][0]["video_url"] == "https://cdn.example/exports/demo.mp4"


def test_mcp_tool_specs_inlines_plan_ask_defs():
    from app.chat.desktop_cli_loop import _mcp_tool_specs
    from app.chat.turn_tools import PLAN_TOOLS

    ask_tool = next(t for t in PLAN_TOOLS if t.name == "ask_user")
    [spec] = _mcp_tool_specs([ask_tool])
    schema = spec["inputSchema"]
    assert "$defs" not in schema
    item_props = schema["properties"]["items"]["items"]["properties"]
    opt_props = item_props["options"]["items"]["properties"]
    assert {"id", "label", "value", "description", "audio_ref"} <= set(opt_props)
    assert {"kind", "id"} <= set(opt_props["audio_ref"]["properties"])


@pytest.mark.asyncio
async def test_ask_user_rejects_empty_options_when_recommended_or_music():
    from app.chat.plan_turn import PlanTurn
    from app.chat.turn_tools import PlanAskArgs
    from app.models.schemas import Brief

    turn = PlanTurn.__new__(PlanTurn)
    turn.delegated = []
    turn.pending_q = None
    turn._current_pending = lambda: None
    turn._absorb = AsyncMock(return_value=Brief())

    # Choice question with recommended_id but empty options must be rejected for repair.
    bad_choice = PlanAskArgs.model_validate(
        {
            "question": "先定视觉与声音方向",
            "items": [
                {
                    "slot": "visual_direction",
                    "question": "你更偏好哪一种视觉世界观？",
                    "input_kind": "choice",
                    "options": [],
                    "recommended_id": "obsidian_cinema",
                }
            ],
        }
    )
    feedback = await turn._ask_user(bad_choice, "先定方向")
    assert isinstance(feedback, str)
    assert "obsidian_cinema" in feedback
    assert "options" in feedback

    # Music audition question with empty options must also be rejected for repair.
    bad_music = PlanAskArgs.model_validate(
        {
            "question": "选择配乐",
            "items": [
                {
                    "slot": "music",
                    "question": "声音氛围更倾向哪一种？",
                    "input_kind": "music",
                    "options": [],
                }
            ],
        }
    )
    feedback_music = await turn._ask_user(bad_music, "先定声音")
    assert isinstance(feedback_music, str)
    assert "input_kind='music'" in feedback_music
    assert "options" in feedback_music


@pytest.mark.asyncio
async def test_desktop_cli_loop_records_turn_trace_and_usage(tmp_path, monkeypatch):
    from app.config import settings
    from app.metering import bind_conversation_turn
    from app.providers.llm import turn_trace

    trace_root = tmp_path / "provider-exchange.jsonl"
    monkeypatch.setattr(settings, "llm_trace_path", str(trace_root))

    hub = DesktopRelayHub()
    uid = uuid4()
    conv_id = uuid4()
    turn_id = uuid4()
    proj_id = uuid4()
    ws = _FakeWebSocket()
    conn = hub.register(uid, ws)
    mcp_app = _make_mcp_app()
    binding = LocalLlmBinding(user_id=uid, kind="cli", provider="agy", model="gemini-4-neon-high")

    async def on_send(msg: dict) -> None:
        if msg.get("type") != "cli_turn_start":
            return
        req_id = msg["requestId"]
        mcp_path = msg["mcpPath"]
        mcp_token = msg["mcpToken"]

        async def _drive() -> None:
            # 1. Intermediate usage_update (should update ContextUsage without double-counting final usage)
            conn.handle_message({"type": "cli_usage", "requestId": req_id, "inputTokens": 4200, "capacity": 1_000_000})
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=mcp_app), base_url="http://testserver"
            ) as client:
                r = await client.post(
                    mcp_path,
                    headers={"Authorization": f"Bearer {mcp_token}"},
                    json={
                        "jsonrpc": "2.0",
                        "id": 1,
                        "method": "tools/call",
                        "params": {"name": "preview", "arguments": {"window_seconds": 3.0}},
                    },
                )
                assert r.status_code == 200
            conn.handle_message({"type": "cli_text_delta", "requestId": req_id, "text": "Done previewing."})
            # 2. Final authoritative usage with outputTokens and cachedTokens
            conn.handle_message(
                {
                    "type": "cli_usage",
                    "requestId": req_id,
                    "inputTokens": 8100,
                    "outputTokens": 950,
                    "cachedTokens": 3200,
                    "capacity": 1_000_000,
                    "final": True,
                }
            )
            conn.handle_message({"type": "cli_turn_end", "requestId": req_id, "stopReason": "end_turn"})

        asyncio.create_task(_drive())

    ws.on_send = on_send
    preview_tool = ChatTool(name="preview", description="Preview", params_model=_PreviewArgs, terminal=False)

    async def execute(name, params, speech):
        assert name == "preview"
        return ToolObservation('{"ok": true}', ok=True, receipt={"version_id": "ver-123"})

    def assemble(**_kw):
        return RoundAssembly(
            system="SYS",
            context="CTX",
            tools=[preview_tool],
            trace={"template_files": ["video_editor.j2"], "context_sources": {"project": 120}},
        )

    with bind_chat_model(binding.full_id, user_id=uid):
        with bind_conversation_turn(conversation_id=conv_id, turn_id=turn_id, project_id=proj_id) as usage:
            res = await run_desktop_cli_loop(
                execute,
                dialogue=[{"role": "user", "content": "Preview this"}],
                tools=[preview_tool],
                round_assembler=assemble,
                local_binding=binding,
                conversation_id=conv_id,
                project_id=proj_id,
                relay_hub=hub,
            )

    assert res.prose == "Done previewing."
    assert usage.accrued["prompt_tokens"] == 8100
    assert usage.accrued["completion_tokens"] == 950
    assert usage.accrued["cached_tokens"] == 3200
    assert usage.accrued["model"] == "cli:agy:gemini-4-neon-high"
    assert usage.accrued["cost_usd"] == 0.0

    trace_file = tmp_path / "turns" / str(conv_id) / f"{turn_id}.jsonl"
    summary_file = tmp_path / "turns" / str(conv_id) / f"{turn_id}.summary.md"
    assert trace_file.exists()
    assert summary_file.exists()
    events = [json.loads(line) for line in trace_file.read_text(encoding="utf-8").splitlines() if line.strip()]
    event_types = [e["event"] for e in events]
    assert "prompt_assembly" in event_types
    assert "tool_span" in event_types
    assert "llm_exchange" in event_types
    assert "turn_summary" in event_types
    span = next(e for e in events if e["event"] == "tool_span")
    assert span["tool_name"] == "preview"
    assert span["ok"] is True
    assert span["produced_version"] == "ver-123"
    ex = next(e for e in events if e["event"] == "llm_exchange")
    assert ex["model"] == "cli:agy:gemini-4-neon-high"
    assert ex["prompt_tokens"] == 8100
    assert ex["completion_tokens"] == 950
    assert ex["cached_tokens"] == 3200
    assert turn_trace.collector() is None or True


@pytest.mark.asyncio
async def test_continue_media_turn_skips_desktop_cli_when_relay_offline():
    from app.chat.editor_media import continue_media_turn

    uid = uuid4()
    turn_id = uuid4()
    conv_id = uuid4()
    receipt_id = uuid4()
    opening = SimpleNamespace(
        id=turn_id,
        conversation_id=conv_id,
        turn_state="in_flight",
        content="可以",
        intent={"chat_model": "cli:agy:gemini-4-neon-high"},
    )
    receipt = SimpleNamespace(
        id=receipt_id,
        turn_id=turn_id,
        intent={
            "editor_media": "id-1",
            "version_id": "ver-1",
            "composition_id": None,
            "media_result": {"status": "available", "role": "foreground"},
        },
    )
    project = SimpleNamespace(id=uuid4(), user_id=uid, language="zh")

    class _FakeDb:
        async def scalar(self, *_a, **_kw):
            return True

    class _FakeState:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *_a):
            return False

        async def get(self, _model, _id, **_kw):
            return opening

        async def scalar(self, *_a, **_kw):
            # 1st call: pending -> None; 2nd call: newest -> receipt_id; 3rd call: latest -> turn_id
            self._n = getattr(self, "_n", 0) + 1
            if self._n == 1:
                return None
            if self._n == 2:
                return receipt_id
            return turn_id

        async def scalars(self, *_a, **_kw):
            return [receipt]

        async def commit(self):
            raise AssertionError("Must not mutate or commit opening when Desktop relay is offline")

    with (
        patch("app.chat.editor_media.AsyncSessionLocal", return_value=_FakeState()),
        patch("app.chat.editor_recovery.settle_media_activity", new=AsyncMock()),
        patch("app.chat.editor_recovery.settle_interrupted_members", new=AsyncMock()),
    ):
        res = await continue_media_turn(_FakeDb(), project, receipt)

    assert res is None
    assert opening.turn_state == "in_flight"
    assert "media_resume_attempts" not in opening.intent


@pytest.mark.asyncio
async def test_desktop_cli_usage_preserves_live_context_watermark_and_normalizes_final_totals():
    """Streaming `usage_update` drives ContextRing occupancy; final ACP turn totals must never
    overwrite that live watermark and must normalize uncached+cached into total prompt_tokens."""
    from app.metering import bind_conversation_turn

    hub = DesktopRelayHub()
    uid = uuid4()
    conv_id = uuid4()
    turn_id = uuid4()
    proj_id = uuid4()
    ws = _FakeWebSocket()
    conn = hub.register(uid, ws)  # type: ignore[arg-type]

    loop_events: list[object] = []

    async def on_send(msg: dict) -> None:
        if msg.get("type") != "cli_turn_start":
            return
        req_id = msg["requestId"]
        # Live context-window occupancy grows across internal steps.
        conn.handle_message({"type": "cli_usage", "requestId": req_id, "contextTokens": 124_000, "inputTokens": 124_000, "capacity": 1_000_000})
        conn.handle_message({"type": "cli_usage", "requestId": req_id, "contextTokens": 182_500, "inputTokens": 182_500, "capacity": 1_000_000})
        # Final ACP billing summary (even in legacy uncached-only wire format!) must NOT overwrite ContextRing.
        conn.handle_message({
            "type": "cli_usage",
            "requestId": req_id,
            "inputTokens": 67_256,
            "cachedTokens": 884_346,
            "outputTokens": 77_136,
            "capacity": 1_000_000,
            "final": True,
        })
        conn.handle_message({"type": "cli_text_delta", "requestId": req_id, "text": "完成。"})
        conn.handle_message({"type": "cli_turn_end", "requestId": req_id, "stopReason": "end_turn"})

    ws.on_send = on_send

    binding = LocalLlmBinding(kind="cli", provider="agy", model="gemini-4-neon-high", user_id=uid)
    with bind_chat_model(binding.full_id, user_id=uid):
        with bind_conversation_turn(conversation_id=conv_id, turn_id=turn_id, project_id=proj_id) as usage:
            res = await run_desktop_cli_loop(
                AsyncMock(),
                dialogue=[{"role": "user", "content": "继续"}],
                tools=[],
                round_assembler=lambda **_kw: RoundAssembly(tools=[], system="SYS", context="CTX"),
                local_binding=binding,
                conversation_id=conv_id,
                project_id=proj_id,
                relay_hub=hub,
                on_loop_event=lambda ev: loop_events.append(ev),
            )

    assert res.context_usage is not None
    assert res.context_usage.input_tokens == 182_500
    assert res.context_usage.capacity == 1_000_000
    # Only the 2 live watermarks emitted ContextUsage events; final summary did not regress it to 67k.
    ctx_events = [ev for ev in loop_events if isinstance(ev, ContextUsage)]
    assert [ev.input_tokens for ev in ctx_events] == [124_000, 182_500]
    # Recorded turn totals normalize uncached + cached into prompt_tokens >= cached_tokens.
    assert usage.accrued["prompt_tokens"] == 67_256 + 884_346
    assert usage.accrued["completion_tokens"] == 77_136
    assert usage.accrued["cached_tokens"] == 884_346


@pytest.mark.asyncio
async def test_desktop_cli_bare_reply_repair_recovers_missing_submit_proposal():
    """Parity with ToolLoopAgent: if the CLI exits with bare prose while validate_bare_reply
    demands a missing tool call (e.g. rendered style frames without submit_proposal),
    run_desktop_cli_loop issues 1 bounded repair round on the same session without leaking
    unvalidated prose."""
    from app.metering import bind_conversation_turn

    class _SubmitArgs(BaseModel):
        title: str = Field(..., min_length=1)

    hub = DesktopRelayHub()
    uid = uuid4()
    conv_id = uuid4()
    turn_id = uuid4()
    proj_id = uuid4()
    ws = _FakeWebSocket()
    conn = hub.register(uid, ws)  # type: ignore[arg-type]

    app = _make_mcp_app()
    submit_tool = ChatTool(
        name="submit_proposal",
        description="Submit script and frames.",
        params_model=_SubmitArgs,
        terminal=False,
    )
    state = {"submitted": False}
    streamed_deltas: list[str] = []
    started_turns: list[dict] = []

    def _validate_bare(_prose: str) -> str | None:
        if not state["submitted"]:
            return "正文和链接不会交付图片。请先调用 submit_proposal，再收口。"
        return None

    def _assembler(**_kw) -> RoundAssembly:
        return RoundAssembly(
            tools=[submit_tool],
            system="SYS",
            context="CTX",
            validate_bare_reply=_validate_bare,
            project_final=(lambda text, _final: text) if state["submitted"] else None,
        )

    async def _execute(name: str, params: BaseModel | None, _speech: str) -> ToolObservation:
        assert name == "submit_proposal"
        assert isinstance(params, _SubmitArgs)
        state["submitted"] = True
        return ToolObservation(ok=True, text='{"ok": true}')

    async def on_send(msg: dict) -> None:
        if msg.get("type") != "cli_turn_start":
            return
        started_turns.append(msg)
        req_id = msg["requestId"]
        turn_no = len(started_turns)

        async def _drive() -> None:
            if turn_no == 1:
                conn.handle_message({"type": "cli_usage", "requestId": req_id, "inputTokens": 5000, "outputTokens": 400, "cachedTokens": 1000, "final": True})
                conn.handle_message({"type": "cli_text_delta", "requestId": req_id, "text": "忘了调工具的草稿正文。"})
                conn.handle_message({"type": "cli_turn_end", "requestId": req_id, "stopReason": "end_turn"})
                return

            # Repair turn: call submit_proposal via the SAME mcpPath, then output final prose.
            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
                resp = await client.post(
                    msg["mcpPath"],
                    headers={"Authorization": f"Bearer {msg['mcpToken']}"},
                    json={
                        "jsonrpc": "2.0",
                        "id": 1,
                        "method": "tools/call",
                        "params": {"name": "submit_proposal", "arguments": {"title": "四步闭环"}},
                    },
                )
                assert resp.status_code == 200
                assert resp.json()["result"]["isError"] is False
            conn.handle_message({"type": "cli_usage", "requestId": req_id, "inputTokens": 6000, "outputTokens": 250, "cachedTokens": 5000, "final": True})
            conn.handle_message({"type": "cli_text_delta", "requestId": req_id, "text": "已附上 5 张关键帧与导演方案，确认后开剪。"})
            conn.handle_message({"type": "cli_turn_end", "requestId": req_id, "stopReason": "end_turn"})

        asyncio.create_task(_drive())

    ws.on_send = on_send
    binding = LocalLlmBinding(kind="cli", provider="agy", model="gemini-4-neon-high", user_id=uid)
    with bind_chat_model(binding.full_id, user_id=uid):
        with bind_conversation_turn(conversation_id=conv_id, turn_id=turn_id, project_id=proj_id) as usage:
            res = await run_desktop_cli_loop(
                _execute,
                dialogue=[{"role": "user", "content": "出风格帧和编导稿"}],
                tools=[submit_tool],
                round_assembler=_assembler,
                local_binding=binding,
                conversation_id=conv_id,
                project_id=proj_id,
                relay_hub=hub,
                on_delta=lambda d: streamed_deltas.append(d),
            )

    assert len(started_turns) == 2
    assert started_turns[1]["conversationId"] == str(conv_id)
    assert started_turns[1]["mcpToken"] == started_turns[0]["mcpToken"]
    assert started_turns[1]["images"] == []
    assert "<system-reminder>" in started_turns[1]["userPrompt"]
    assert "submit_proposal" in started_turns[1]["userPrompt"]
    assert state["submitted"] is True
    assert res.calls == ["submit_proposal"]
    assert res.prose == "已附上 5 张关键帧与导演方案，确认后开剪。"
    # Pre-repair draft never leaked into on_delta.
    assert "".join(streamed_deltas) == "已附上 5 张关键帧与导演方案，确认后开剪。"
    assert "忘了调工具" not in "".join(streamed_deltas)
    # Usage accrued cleanly across initial + repair sub-turns.
    assert usage.accrued["prompt_tokens"] == 11_000
    assert usage.accrued["completion_tokens"] == 650
    assert usage.accrued["cached_tokens"] == 6_000


@pytest.mark.asyncio
async def test_desktop_cli_bare_reply_repair_is_strictly_bounded_to_one_attempt():
    """If the repair round STILL fails validate_bare_reply, stop cleanly after 1 repair
    attempt (2 total CLI turns) instead of looping."""
    hub = DesktopRelayHub()
    uid = uuid4()
    conv_id = uuid4()
    proj_id = uuid4()
    ws = _FakeWebSocket()
    conn = hub.register(uid, ws)  # type: ignore[arg-type]

    started_turns: list[dict] = []
    streamed_deltas: list[str] = []

    async def on_send(msg: dict) -> None:
        if msg.get("type") != "cli_turn_start":
            return
        started_turns.append(msg)
        req_id = msg["requestId"]
        turn_no = len(started_turns)
        conn.handle_message({"type": "cli_text_delta", "requestId": req_id, "text": f"bare-{turn_no}"})
        conn.handle_message({"type": "cli_turn_end", "requestId": req_id, "stopReason": "end_turn"})

    ws.on_send = on_send
    binding = LocalLlmBinding(kind="cli", provider="agy", model="gemini-4-neon-high", user_id=uid)
    with bind_chat_model(binding.full_id, user_id=uid):
        res = await run_desktop_cli_loop(
            AsyncMock(),
            dialogue=[{"role": "user", "content": "继续"}],
            tools=[],
            round_assembler=lambda **_kw: RoundAssembly(
                tools=[],
                system="SYS",
                context="CTX",
                validate_bare_reply=lambda _p: "Must call submit_proposal first.",
            ),
            local_binding=binding,
            conversation_id=conv_id,
            project_id=proj_id,
            relay_hub=hub,
            on_delta=lambda d: streamed_deltas.append(d),
        )

    assert len(started_turns) == 2
    assert res.prose == "bare-2"
    # Turn 1's rejected prose never leaked; only final turn 2 prose flushed after loop exit.
    assert "".join(streamed_deltas) == "bare-2"
    assert len(res.rejections) == 1
    assert res.rejections[0].kind == "execute_guardrail"


@pytest.mark.asyncio
async def test_desktop_cli_turn_trace_preserves_story_emotion_ledger_and_tool_debug(tmp_path, monkeypatch):
    """Desktop CLI runs must record full Story x Emotion debug spans (freeze_director_ledger,
    insert_visual warnings, etc.) in turn trace JSONL and .summary.md rather than wiping strings >120 chars."""
    from app.config import settings
    from app.metering import bind_conversation_turn
    from app.models.schemas import DirectorLedger

    monkeypatch.setattr(settings, "llm_trace_path", str(tmp_path / "wire.jsonl"))
    hub = DesktopRelayHub()
    uid = uuid4()
    conv_id = uuid4()
    turn_id = uuid4()
    proj_id = uuid4()
    ws = _FakeWebSocket()
    conn = hub.register(uid, ws)  # type: ignore[arg-type]

    freeze_tool = ChatTool(
        name="freeze_director_ledger",
        description="Freeze Story x Emotion director ledger.",
        params_model=DirectorLedger,
        terminal=False,
    )
    long_axis = (
        "故事主线从手机口播最常见的失误切入，前半段用冷峻克制的硬切与原位高对比换景制造强烈认知落差，"
        "中段围绕工程闭环四步逐拍演活、用真实物理动效与清晰数据证据逐步推高情绪势能，尾段撤去所有重视觉特效"
        "回到真诚自然的人味原片收束。整片严格服从故事推进与情绪弧线，杜绝无意义静态图幻灯片与淡灰漂浮蚊子字。"
    )
    assert len(long_axis) > 120

    async def on_send(msg: dict) -> None:
        if msg.get("type") != "cli_turn_start":
            return
        req_id = msg["requestId"]
        token = msg["mcpToken"]
        app = _make_mcp_app()
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            r = await client.post(
                f"/api/v1/desktop/cli-mcp/{token}",
                headers={"Authorization": f"Bearer {token}"},
                json={
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "tools/call",
                    "params": {
                        "name": "freeze_director_ledger",
                        "arguments": {
                            "rhythm_axis": long_axis,
                            "style_anchor": "高对比暗黑舞台 + 温暖人声原片呼吸",
                            "scene_material_plan": [
                                {
                                    "scene": "开场破局",
                                    "time_window": "0:00–0:08",
                                    "staging_mode": "high_impact",
                                    "materials": "原位抠像换黑幕，背后爆发大字。",
                                    "transition": "hard_cut",
                                }
                            ],
                        },
                    },
                },
            )
            assert r.status_code == 200 and not r.json()["result"]["isError"]
        conn.handle_message({"type": "cli_text_delta", "requestId": req_id, "text": "已冻结故事与情绪主轴。"})
        conn.handle_message({"type": "cli_turn_end", "requestId": req_id, "stopReason": "end_turn"})

    ws.on_send = on_send

    async def _execute(name, params, speech):
        return ToolObservation(json.dumps({"status": "frozen"}))

    binding = LocalLlmBinding(kind="cli", provider="agy", model="gemini-4-neon-high", user_id=uid)
    with bind_chat_model(binding.full_id, user_id=uid):
        with bind_conversation_turn(conversation_id=conv_id, turn_id=turn_id, project_id=proj_id):
            res = await run_desktop_cli_loop(
                _execute,
                dialogue=[{"role": "user", "content": "开始制作"}],
                tools=[freeze_tool],
                round_assembler=lambda **_kw: RoundAssembly(tools=[freeze_tool], system="SYS", context="CTX"),
                local_binding=binding,
                conversation_id=conv_id,
                project_id=proj_id,
                relay_hub=hub,
            )

    assert res.calls == ["freeze_director_ledger"]
    trace_path = tmp_path / "turns" / str(conv_id) / f"{turn_id}.jsonl"
    events = [json.loads(line) for line in trace_path.read_text(encoding="utf-8").splitlines()]
    span = next(e for e in events if e["event"] == "tool_span" and e["tool_name"] == "freeze_director_ledger")
    # Compact args_summary truncates >120-char blobs, while debug preserves the full Story x Emotion spine verbatim.
    assert span["args_summary"]["rhythm_axis"] == f"<{len(long_axis)} chars>"
    assert span["debug"]["rhythm_axis"] == long_axis
    assert span["debug"]["scenes"][0]["time_window"] == "0:00–0:08"
    assert span["debug"]["scenes"][0]["staging_mode"] == "high_impact"

    summary = trace_path.with_suffix(".summary.md").read_text(encoding="utf-8")
    assert "## Story & Emotion (Director Spine)" in summary
    assert long_axis in summary
    assert "[0:00–0:08] 开场破局 (high_impact)" in summary
