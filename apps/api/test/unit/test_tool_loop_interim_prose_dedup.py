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
            tool_calls=[],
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
    ]
    notes: list[str] = []
    agent_name = f"test_dedup_{uuid4().hex[:8]}"

    async def execute(name, params, speech):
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


@pytest.mark.asyncio
async def test_proposal_on_last_tool_iteration_streams_only_the_following_direct_reply():
    from copy import copy
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    from app.chat.editor import project_editor_reply
    from app.chat.intent import intent_router
    from app.chat.plan_turn import PlanTurn
    from app.chat.turn_tools import PLAN_TOOLS

    turn = object.__new__(PlanTurn)
    turn._submitted_proposal = None
    turn.document_ids = set()
    turn.creative_review = None
    turn.text = "请写一份短片脚本。"
    turn._absorb = AsyncMock()
    turn._settle_pending_by_disposition = AsyncMock()
    notes, deltas = [], []
    submission = next(t for t in PLAN_TOOLS if t.name == "submit_proposal")
    assert not submission.terminal and not submission.batchable
    assert [t.name for t in PLAN_TOOLS if t.terminal] == ["ask_user"]
    secret = str(uuid4())

    async def stream(*, tools, on_delta, on_tool_call, **kwargs):
        if turn._submitted_proposal is None:
            assert tools
            await on_delta("提交时附带的文字")
            await on_tool_call("submit_proposal")
            return ToolGeneration("提交时附带的文字", [ToolCall(
                id="submit", name="submit_proposal",
                arguments={"document": {"title": "夜色", "content": "开场的暖白渐入深咖，远处有一声钟响，字标随着最后一声余音落下。"}},
            )])
        assert tools and not notes and not deltas
        prose = "请看[稿名](##workbench:document/current)"
        await on_delta(prose[:-5])
        await on_delta(prose[-5:])
        await on_delta("。这一拍 " + secret[:9])
        await on_delta(secret[9:] + " 留给钟声。")
        return ToolGeneration(prose + "。这一拍 " + secret + " 留给钟声。", [])

    def assemble(**facts):
        return RoundAssembly(
            tools=[submission], system="test",
            project_reply=lambda text: project_editor_reply(text, {}, turn.text),
            project_final=turn._proposal_reply if turn._submitted_proposal else None,
            validate_bare_reply=turn._document_feedback, defer_prose=turn._defer_prose,
        )

    agent = copy(intent_router)
    agent.max_iterations = 1
    agent.client = SimpleNamespace(
        capabilities=ProviderCapabilities(supports_native_tools=True), generate_stream_with_tools=stream,
    )
    result = await agent.call_loop(turn.execute, message=turn.text, tools=[submission], round_assembler=assemble,
                                   on_interim_prose=notes.append, on_delta=deltas.append)
    assert result.iterations == 2 and result.calls == ["submit_proposal"] and not result.rejections
    assert not notes and len(deltas) >= 2
    assert "".join(deltas) == turn._proposal_reply(result.prose)
    assert secret not in "".join(deltas) and secret[:9] not in "".join(deltas)
