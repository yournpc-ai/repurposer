"""Regression tests for real-world bugs uncovered during Stage 3A (Phase B1) verification."""

from __future__ import annotations

from dataclasses import dataclass
from types import SimpleNamespace
from uuid import uuid4

import pytest
from pydantic import BaseModel

from app.agents.tool_loop import AGENTS, ChatTool, ToolLoopAgent, ToolObservation
from app.chat.editor import AnimateKeyframeArg, SetMaskArgs
from app.editing.advanced_ops import EASING_PRESETS, resolve_easing


def test_animate_object_supports_ease_in_and_set_mask_documents_bounds():
    assert "ease_in" in EASING_PRESETS
    easing = resolve_easing("ease_in")
    assert easing.kind == "cubic_bezier"
    assert easing.params == (0.42, 0.0, 1.0, 1.0)

    kf = AnimateKeyframeArg(at_seconds=0.5, value=1.2, easing="ease_in")
    assert kf.easing == "ease_in"
    assert "[0.0, 2.0]" in (SetMaskArgs.model_fields["size"].description or "")


class _ClipArg(BaseModel):
    clip: int


@dataclass
class _FakeMedia:
    type: str = "image"
    mime: str = "image/jpeg"
    data_url: str = "data:image/jpeg;base64,AA=="
    caption: str = "Source frame"


@pytest.mark.asyncio
async def test_tool_loop_never_compacts_fresh_parallel_inspect_source_frames_batch(monkeypatch):
    """4+ parallel inspect_source_frames calls in one batch must ALL reach the model with images."""
    from app.agents import tool_loop as tl_mod

    monkeypatch.setattr(
        tl_mod,
        "jinja_env",
        SimpleNamespace(get_template=lambda name: SimpleNamespace(render=lambda **kw: name)),
    )
    seen_image_counts: list[int] = []

    class _FakeLLM:
        capabilities = SimpleNamespace(supports_native_tools=True)

        def __init__(self) -> None:
            self.calls = 0

        async def generate_with_tools(self, *, messages, tools, **_kw):
            self.calls += 1
            img_count = sum(
                1
                for m in messages
                if m.get("role") == "tool" and isinstance(m.get("content"), list)
                for p in m["content"]
                if isinstance(p, dict) and p.get("type") == "image_url"
            )
            seen_image_counts.append(img_count)
            if self.calls == 1:
                return SimpleNamespace(
                    content="",
                    assistant_message=None,
                    tool_calls=[
                        SimpleNamespace(id=f"c{i}", name="inspect_source_frames", arguments={"clip": i})
                        for i in range(4)
                    ],
                    usage=None,
                )
            return SimpleNamespace(
                content="Seen all 4 clips cleanly.",
                assistant_message=None,
                tool_calls=[],
                usage=None,
            )

    async def _execute(name: str, params: _ClipArg, _speech: str):
        return ToolObservation(
            f'{{"clip": {params.clip}}}',
            images=(_FakeMedia(caption=f"clip {params.clip}", data_url=f"https://example.com/{params.clip}.jpg"),),
        )

    agent_name = f"test_stage3a_media_retention_{uuid4().hex[:8]}"
    agent = ToolLoopAgent(
        name=agent_name,
        prompt="user_prompt",
        system="system_prompt",
        assemble=lambda: ({}, []),
        client=_FakeLLM(),
        tools=[
            ChatTool(
                name="inspect_source_frames",
                description="Inspect frames",
                params_model=_ClipArg,
                terminal=False,
                batchable=True,
            )
        ],
        max_iterations=4,
    )
    try:
        res = await agent.call_loop(_execute)
    finally:
        AGENTS.pop(agent_name, None)

    assert res.prose == "Seen all 4 clips cleanly."
    # On call 2 (right after the 4 parallel inspect calls), ALL 4 images MUST be visible!
    assert seen_image_counts == [0, 4]
