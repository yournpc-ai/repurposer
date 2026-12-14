from __future__ import annotations

from uuid import uuid4

import pytest
from pydantic import BaseModel

from app.agents.base import AGENTS
from app.agents.tool_loop import (
    ChatTool,
    RoundAssembly,
    ToolLoopAgent,
    ToolObservation,
    ToolPresentation,
)
from app.providers.llm.base import ProviderCapabilities, ToolCall, ToolGeneration


class _FocusArgs(BaseModel):
    focus: str


class _FrameArgs(BaseModel):
    intent: str


class _AnswerArgs(BaseModel):
    reply: str


class _FakeStreamClient:
    capabilities = ProviderCapabilities(supports_native_tools=True)
    model = "fake-stream"
    provider = "fake"

    def __init__(self) -> None:
        self.calls = 0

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
        self.calls += 1
        if self.calls == 1:
            prose = "Everything is ready. Now composing the style frame."
            if on_delta is not None:
                await on_delta(prose)
            if on_tool_call is not None:
                await on_tool_call("update_focus")
                await on_tool_call("render_style_frame")
            return ToolGeneration(
                content=prose,
                tool_calls=[
                    ToolCall(id="c1", name="update_focus", arguments={"focus": "Designing style frame"}),
                    ToolCall(id="c2", name="render_style_frame", arguments={"intent": "Hero frame"}),
                ],
            )
        return ToolGeneration(
            content="Done.",
            tool_calls=[ToolCall(id="c3", name="answer", arguments={"reply": "Done."})],
        )


@pytest.mark.asyncio
async def test_status_paired_non_batchable_tool_emits_interim_prose_only_once():
    tools = [
        ChatTool(
            name="update_focus",
            description="Update status",
            params_model=_FocusArgs,
            terminal=False,
            batchable=True,
            presentation=ToolPresentation(kind="focus", active_key="chat.focus"),
        ),
        ChatTool(
            name="render_style_frame",
            description="Render one style frame",
            params_model=_FrameArgs,
            terminal=False,
            batchable=False,
            presentation=ToolPresentation(kind="read", active_key="chat.frame", done_key="chat.frameDone"),
        ),
        ChatTool(
            name="answer",
            description="Finish turn",
            params_model=_AnswerArgs,
            terminal=True,
            batchable=False,
        ),
    ]
    notes: list[str] = []
    agent_name = f"test_dedup_{uuid4().hex[:8]}"

    async def execute(name, params, speech):
        if name == "answer":
            return None
        return ToolObservation(f"{name} ok")

    try:
        agent = ToolLoopAgent(
            name=agent_name,
            prompt="chat/video_editor.j2",
            system="test",
            assemble=lambda **_: ({}, []),
            client=_FakeStreamClient(),
            tools=tools,
            max_iterations=4,
            service_per_call=True,
        )
        await agent.call_loop(
            execute,
            round_assembler=lambda **_: RoundAssembly(
                tools=tools,
                system="test",
                context="make a promo",
            ),
            on_interim_prose=lambda text: notes.append(text),
            on_delta=lambda _chunk: None,
        )
    finally:
        AGENTS.pop(agent_name, None)

    assert notes == ["Everything is ready. Now composing the style frame."]
