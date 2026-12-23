"""Unit tests for deterministic step-gated interim_prose reporting on roadmap turns."""

from __future__ import annotations

import json
from uuid import uuid4

import pytest
from pydantic import BaseModel

from app.agents.base import AGENTS
from app.agents.tool_loop import (
    ChatTool,
    RoundAssembly,
    RoundSpeech,
    ToolLoopAgent,
    ToolObservation,
    ToolPresentation,
)
from app.providers.llm.base import ProviderCapabilities, ToolCall, ToolGeneration


class _StepsArgs(BaseModel):
    steps: list[str] | None = None
    updates: list[dict] | None = None


class _ReadArgs(BaseModel):
    target: str


class _InsertArgs(BaseModel):
    code: str


class _PreviewArgs(BaseModel):
    version: str = "latest"


def _make_tools() -> list[ChatTool]:
    return [
        ChatTool(
            name="update_steps",
            description="Create or update roadmap steps",
            params_model=_StepsArgs,
            terminal=False,
            batchable=True,
            presentation=ToolPresentation(kind="steps", active_key="chat.steps"),
        ),
        ChatTool(
            name="read_project",
            description="Read project metadata",
            params_model=_ReadArgs,
            terminal=False,
            batchable=True,
            presentation=ToolPresentation(kind="read", active_key="chat.read", done_key="chat.readDone"),
        ),
        ChatTool(
            name="insert_program",
            description="Insert program scene",
            params_model=_InsertArgs,
            terminal=False,
            batchable=False,
            presentation=ToolPresentation(kind="read", active_key="chat.insert", done_key="chat.insertDone"),
        ),
        ChatTool(
            name="preview",
            description="Preview current cut",
            params_model=_PreviewArgs,
            terminal=False,
            batchable=False,
            presentation=ToolPresentation(kind="read", active_key="chat.preview", done_key="chat.previewDone"),
        ),
    ]


class _ScriptedClient:
    capabilities = ProviderCapabilities(supports_native_tools=True)
    model = "fake-step-gate"
    provider = "fake"

    def __init__(self, turns: list[tuple[str, list[ToolCall]]]) -> None:
        self.turns = turns
        self.calls = 0

    async def generate_with_tools(
        self,
        *,
        messages,
        tools,
        temperature=None,
        thinking=None,
    ):
        prose, tool_calls = self.turns[self.calls]
        self.calls += 1
        return ToolGeneration(content=prose, tool_calls=tool_calls)

    async def generate_stream_with_tools(
        self,
        *,
        messages,
        tools,
        temperature=None,
        thinking=None,
        on_delta=None,
        on_reasoning=None,
        on_tool_call=None,
    ):
        prose, tool_calls = self.turns[self.calls]
        self.calls += 1
        if prose and on_delta is not None:
            await on_delta(prose)
        if on_tool_call is not None:
            for call in tool_calls:
                await on_tool_call(call.name)
        return ToolGeneration(content=prose, tool_calls=tool_calls)


async def _run_turn(
    turns: list[tuple[str, list[ToolCall]]],
    *,
    streaming: bool,
    context: str = "make a promo video",
    on_interim_prose: bool = True,
    execute_fn=None,
):
    tools = _make_tools()
    notes: list[str] = []
    deltas: list[str] = []
    agent_name = f"test_step_gate_{uuid4().hex[:8]}"

    async def execute(name, params, speech):
        if execute_fn is not None:
            return await execute_fn(name, params, speech)
        return ToolObservation(f"{name} ok")

    try:
        agent = ToolLoopAgent(
            name=agent_name,
            prompt="chat/video_editor.j2",
            system="test",
            assemble=lambda **_: ({}, []),
            client=_ScriptedClient(turns),
            tools=tools,
            max_iterations=8,
            service_per_call=True,
        )
        result = await agent.call_loop(
            execute,
            round_assembler=lambda **_: RoundAssembly(
                tools=tools,
                system="test",
                context=context,
                allow_bare_reply=True,
            ),
            on_interim_prose=(notes.append if on_interim_prose else None),
            on_delta=(deltas.append if streaming else None),
        )
    finally:
        AGENTS.pop(agent_name, None)

    return result, notes, deltas


@pytest.mark.asyncio
async def test_round_speech_require_step_update_flag():
    tools = _make_tools()
    emitted_notes: list[str] = []
    seen_tools: list[str] = []
    seen_stream: list[str] = []

    async def note(text: str) -> None:
        emitted_notes.append(text)

    async def on_tool(name: str) -> None:
        seen_tools.append(name)

    async def on_tool_stream(name: str) -> None:
        seen_stream.append(name)

    # Default (require_step_update=False): emits note on ordinary read tool.
    default_speech = RoundSpeech(
        working=False,
        project=None,
        emit=None,
        on_tool=on_tool,
        on_tool_stream=on_tool_stream,
        note=note,
        tools=tools,
    )
    await default_speech.delta("Checking project first.")
    await default_speech.tool("read_project")
    assert emitted_notes == ["Checking project first."]
    assert seen_tools == ["read_project"]
    assert seen_stream == ["read_project"]

    # Gated (require_step_update=True): ignores read/edit tools, emits only on update_steps.
    emitted_notes.clear()
    seen_tools.clear()
    seen_stream.clear()
    gated_speech = RoundSpeech(
        working=True,
        project=None,
        emit=None,
        on_tool=on_tool,
        on_tool_stream=on_tool_stream,
        note=note,
        tools=tools,
        require_step_update=True,
    )
    await gated_speech.delta("Now inserting scene 1.")
    await gated_speech.tool("insert_program")
    assert emitted_notes == []
    assert seen_tools == ["insert_program"]
    assert seen_stream == ["insert_program"]

    # Even if preview arrives before update_steps, note emits only once update_steps arrives.
    emitted_notes.clear()
    seen_tools.clear()
    seen_stream.clear()
    transition_speech = RoundSpeech(
        working=True,
        project=None,
        emit=None,
        on_tool=on_tool,
        on_tool_stream=on_tool_stream,
        note=note,
        tools=tools,
        require_step_update=True,
    )
    await transition_speech.delta("Scene inserted, moving to preview.")
    await transition_speech.tool("preview")
    assert emitted_notes == []
    await transition_speech.tool("update_steps")
    assert emitted_notes == ["Scene inserted, moving to preview."]
    assert seen_tools == ["preview", "update_steps"]
    assert seen_stream == ["preview", "update_steps"]


@pytest.mark.asyncio
@pytest.mark.parametrize("streaming", [False, True])
async def test_non_roadmap_turn_emits_interim_prose_normally(streaming: bool):
    turns = [
        (
            "Let me inspect the project first.",
            [ToolCall(id="c1", name="read_project", arguments={"target": "meta"})],
        ),
        (
            "Now rendering a quick preview.",
            [ToolCall(id="c2", name="preview", arguments={"version": "v1"})],
        ),
        ("All set.", []),
    ]

    result, notes, _ = await _run_turn(turns, streaming=streaming)

    assert notes == [
        "Let me inspect the project first.",
        "Now rendering a quick preview.",
    ]
    assert result.prose == "All set."


@pytest.mark.asyncio
@pytest.mark.parametrize("streaming", [False, True])
async def test_roadmap_turn_gates_intra_step_prose_and_prevents_final_leak(streaming: bool):
    turns = [
        (
            "Setting up the plan and reading the project.",
            [
                ToolCall(id="c1", name="update_steps", arguments={"steps": ["Draft", "Preview"]}),
                ToolCall(id="c2", name="read_project", arguments={"target": "meta"}),
            ],
        ),
        (
            "Chatty intra-step prose that must be suppressed.",
            [ToolCall(id="c3", name="insert_program", arguments={"code": "scene_1"})],
        ),
        (
            "Draft is done; switching to preview.",
            [
                ToolCall(id="c4", name="update_steps", arguments={"updates": [{"index": 1, "status": "done"}]}),
                ToolCall(id="c5", name="preview", arguments={"version": "v2"}),
            ],
        ),
        ("Finished the promo.", []),
    ]

    result, notes, _ = await _run_turn(turns, streaming=streaming)

    assert notes == [
        "Setting up the plan and reading the project.",
        "Draft is done; switching to preview.",
    ]
    assert "Chatty intra-step prose" not in result.prose
    assert result.prose == "Finished the promo."


@pytest.mark.asyncio
@pytest.mark.parametrize("streaming", [False, True])
async def test_preexisting_current_roadmap_in_context_enforces_gating_from_iter_0(streaming: bool):
    context = json.dumps({
        "current_roadmap": {
            "steps": [{"title": "Draft", "status": "in_progress"}, {"title": "Preview", "status": "pending"}],
        }
    })
    turns = [
        (
            "Intra-step chatter on iteration 0 must stay silent.",
            [ToolCall(id="c1", name="insert_program", arguments={"code": "scene_2"})],
        ),
        (
            "Advancing to preview now.",
            [
                ToolCall(id="c2", name="update_steps", arguments={"updates": [{"index": 1, "status": "done"}]}),
                ToolCall(id="c3", name="preview", arguments={"version": "v3"}),
            ],
        ),
        ("Preview ready.", []),
    ]

    result, notes, _ = await _run_turn(turns, streaming=streaming, context=context)

    assert notes == ["Advancing to preview now."]
    assert "Intra-step chatter" not in result.prose
    assert result.prose == "Preview ready."


@pytest.mark.asyncio
async def test_batched_reads_under_active_roadmap_suppress_pre_batch_note():
    context = json.dumps({"current_roadmap": {"steps": [{"title": "Inspect", "status": "in_progress"}]}})
    turns = [
        (
            "Batch chatter that must not emit.",
            [
                ToolCall(id="c1", name="read_project", arguments={"target": "a"}),
                ToolCall(id="c2", name="read_project", arguments={"target": "b"}),
            ],
        ),
        ("Done inspecting.", []),
    ]

    result, notes, _ = await _run_turn(turns, streaming=True, context=context)

    assert notes == []
    assert "Batch chatter" not in result.prose
    assert result.prose == "Done inspecting."


@pytest.mark.asyncio
async def test_suppressed_prose_does_not_leak_when_on_interim_prose_is_none():
    context = json.dumps({"current_roadmap": {"steps": [{"title": "Draft", "status": "in_progress"}]}})
    turns = [
        (
            "Suppressed chatter with no interim hook.",
            [ToolCall(id="c1", name="insert_program", arguments={"code": "scene_3"})],
        ),
        ("Final answer.", []),
    ]

    result, notes, _ = await _run_turn(turns, streaming=False, context=context, on_interim_prose=False)

    assert notes == []
    assert "Suppressed chatter" not in result.prose
    assert result.prose == "Final answer."


@pytest.mark.asyncio
@pytest.mark.parametrize("streaming", [False, True])
async def test_recovery_retry_suppresses_interim_prose_and_preserves_subsequent_notes(streaming: bool):
    turns = [
        (
            "Opening note before style frames.",
            [ToolCall(id="c1", name="insert_program", arguments={"code": "bad"})],
        ),
        (
            "First render failed, retrying with a safer init.",
            [ToolCall(id="c2", name="insert_program", arguments={"code": "fixed"})],
        ),
        (
            "Three frames landed well; polishing two frames next.",
            [ToolCall(id="c3", name="preview", arguments={"version": "v1"})],
        ),
        ("All frames ready.", []),
    ]

    async def execute(name, params, speech):
        if name == "insert_program" and params.code == "bad":
            return ToolObservation("Program runtime error: setPixelRatio", ok=False)
        return ToolObservation(f"{name} ok", ok=True)

    result, notes, _ = await _run_turn(turns, streaming=streaming, execute_fn=execute)

    assert notes == [
        "Opening note before style frames.",
        "Three frames landed well; polishing two frames next.",
    ]
    assert "First render failed" not in result.prose
    assert result.prose == "All frames ready."


@pytest.mark.asyncio
@pytest.mark.parametrize("streaming", [False, True])
async def test_recovery_retry_bare_final_reply_still_reaches_user(streaming: bool):
    turns = [
        (
            "Trying render.",
            [ToolCall(id="c1", name="insert_program", arguments={"code": "bad"})],
        ),
        ("Could not render after error.", []),
    ]

    async def execute(name, params, speech):
        return ToolObservation("fatal error", ok=False)

    result, notes, deltas = await _run_turn(turns, streaming=streaming, execute_fn=execute)

    assert notes == ["Trying render."]
    assert result.prose == "Could not render after error."
    if streaming:
        assert "".join(deltas) == "Could not render after error."


def test_action_run_stays_single_row_and_shows_new_tool_after_failure():
    from app.chat.turn_projection import append_call

    items: list[dict] = []
    append_call(
        items,
        "m1",
        {"tool_name": "render_style_frames", "status": "failed", "duration_ms": 500},
        1000,
        zh=True,
        run_id="run:1",
    )
    assert len(items) == 1
    assert items[0]["status"] == "thinking"

    append_call(
        items,
        "m2",
        {"tool_name": "render_style_frames", "status": "active"},
        2000,
        zh=True,
        run_id="run:1",
    )
    assert len(items) == 1
    assert items[0]["status"] == "running"
    assert items[0]["active_label"] == "正在绘制风格帧…"
    assert [c["status"] for c in items[0]["calls"]] == ["failed", "active"]

    append_call(
        items,
        "m3",
        {"tool_name": "submit_proposal", "status": "active"},
        3000,
        zh=True,
        run_id="run:1",
    )
    assert len(items) == 1
    assert items[0]["active_label"] == "正在整理编导方案…"
    assert [c["tool_name"] for c in items[0]["calls"]] == [
        "render_style_frames",
        "render_style_frames",
        "submit_proposal",
    ]
