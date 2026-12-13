"""Chat observation and side chat — unit contracts."""
from __future__ import annotations

from copy import copy
from types import SimpleNamespace
from uuid import UUID

import pytest

from app.agents.tool_loop import BatchDeclared, ContextSnapshot, ReadExecuting
from app.chat.editor import _remember_labels, project_editor_reply
from app.chat.intent import intent_router
from app.chat.prompts import assemble_video_round
from app.providers.llm.base import ToolCall, ToolGeneration

pytestmark = pytest.mark.unit


def test_h4_h5_redaction_catalog_guidance_and_local_storage(tmp_path, monkeypatch):
    turn = SimpleNamespace()
    comp_id = UUID("27c839ec-1111-4222-8333-444455556666")
    ver_id = UUID("88aa99bb-1111-4222-8333-444455556666")
    _remember_labels(turn, [], ver_id, "abcdef1234567890", 1, composition_id=comp_id)

    leaked = f"已为你创建作品 `27c839ec`（完整 ID {comp_id}），当前版本 `88aa99bb`。"
    redacted = project_editor_reply(leaked, turn._editor_labels, "帮我做个视频")
    assert "27c839ec" not in redacted
    assert str(comp_id) not in redacted
    assert "88aa99bb" not in redacted
    assert "当前作品" in redacted
    assert "第 1 版" in redacted

    assembly = assemble_video_round({
        "tools": intent_router.tools,
        "snapshot": ContextSnapshot("empty"),
        "user_text": "帮我做个视频",
        "version_saved": True,
        "editor_labels": turn._editor_labels,
    })
    assert '"has_composition": false' in assembly.context
    assert assembly.project_reply is not None
    assert "27c839ec" not in assembly.project_reply("组合 27c839ec 已保存")



class _PendingSideScriptedClient:
    capabilities = SimpleNamespace(supports_native_tools=True, supports_streaming=False)

    def __init__(self, generations: list[ToolGeneration]):
        self._generations = list(generations)
        self.calls: list[dict] = []

    async def generate_with_tools(self, **kwargs):
        self.calls.append(kwargs)
        assert self._generations, "Unexpected extra LLM iteration"
        return self._generations.pop(0)


def test_assemble_video_round_preserves_editor_context_when_pending_without_works():
    pending_card = SimpleNamespace(
        question={
            "kind": "question",
            "question": "允许为「封面」生成图片吗？最多使用 4 积分。",
            "options": [{"id": "approve", "label": "允许"}, {"id": "decline", "label": "取消"}],
        },
        intent={"media_permission": {"quote": {"total": [4, 4]}}},
    )
    assembly = assemble_video_round({
        "tools": intent_router.tools,
        "snapshot": ContextSnapshot("empty"),
        "user_text": "顺便问一下，导出 1080p 要多久？",
        "pending_question": pending_card,
    })
    tool_names = {t.name for t in assembly.tools}
    assert "configure_timeline" in tool_names
    assert "answer" in tool_names
    assert "update_focus" in tool_names
    assert assembly.allow_bare_reply is True
    assert '"awaiting_media_authorization": true' in assembly.context
    assert '"video_target": "unresolved"' not in assembly.context


@pytest.mark.asyncio
async def test_update_focus_batched_with_editor_tool_omits_focus_from_batch_declared():
    from app.agents.tool_loop import ToolObservation

    client = _PendingSideScriptedClient([
        ToolGeneration(
            content="",
            tool_calls=[
                ToolCall(id="c_focus", name="update_focus", arguments={"focus": "正在编排 Vox 风格开场幕"}),
                ToolCall(id="c_style", name="configure_timeline", arguments={"style_preset": "vox_editorial"}),
            ],
        ),
        ToolGeneration(
            content="已切换为 Vox 报刊风格。",
            tool_calls=[ToolCall(id="c_done", name="answer", arguments={"pending_disposition": "none"})],
        ),
    ])
    agent = copy(intent_router)
    agent.client = client
    events = []
    executed = []

    async def execute(name, _params, _speech):
        executed.append(name)
        if name == "answer":
            return None
        return ToolObservation("ok", ok=True, context_lifetime="call", persist=False)

    result = await agent.call_loop(
        execute,
        on_loop_event=events.append,
        message="换成 Vox 风格",
    )
    assert result.calls == ["update_focus", "configure_timeline", "answer"]
    assert executed == ["update_focus", "configure_timeline", "answer"]
    declared = [e for e in events if isinstance(e, BatchDeclared)]
    assert len(declared) == 1
    assert [m.tool_name for m in declared[0].members] == ["configure_timeline"]
    executing_tools = [e.tool_name for e in events if isinstance(e, ReadExecuting)]
    assert executing_tools == ["update_focus", "configure_timeline"]


@pytest.mark.asyncio
@pytest.mark.parametrize("export_first", [False, True])
async def test_export_waits_for_iteration_after_batched_edit(export_first):
    from app.agents.tool_loop import ToolObservation

    edit = ToolCall(id="edit", name="configure_timeline", arguments={"style_preset": "vox_editorial"})
    export = ToolCall(id="old", name="export_video", arguments={})
    agent = copy(intent_router)
    agent.client = _PendingSideScriptedClient([
        ToolGeneration("Starting export", [export, edit] if export_first else [edit, export]),
        ToolGeneration("", [ToolCall(id="new", name="export_video", arguments={})]),
        ToolGeneration("Done", [ToolCall(id="answer", name="answer", arguments={})]),
    ])
    executed, events, prose = [], [], []
    async def execute(name, params, speech):
        executed.append(name)
        if name != "answer":
            return ToolObservation("Saved", version_saved=name == edit.name)
    result = await agent.call_loop(execute, on_loop_event=events.append, on_interim_prose=prose.append, message="Edit and export")
    assert result.iterations == 3 and executed == [edit.name, export.name, "answer"]
    assert not prose
    assert any(m.get("tool_call_id") == "old" and "deferred" in m["content"]
               for m in agent.client.calls[1]["messages"])
    assert all(member.tool_name != "export_video" for event in events if isinstance(event, BatchDeclared)
               for member in event.members)


@pytest.mark.asyncio
async def test_slow_provider_settles_loop_with_saved_edits():
    import asyncio
    from app.agents.tool_loop import ToolObservation

    agent = copy(intent_router)
    class SlowClient(_PendingSideScriptedClient):
        async def generate_with_tools(self, **kwargs):
            if not self._generations:
                await asyncio.Event().wait()
            return await super().generate_with_tools(**kwargs)
    agent.client = SlowClient([ToolGeneration("", [ToolCall(id="edit", name="configure_timeline",
                                                           arguments={"style_preset": "vox_editorial"})])])
    agent.turn_timeout_seconds = 0.2
    async def execute(name, params, speech):
        return ToolObservation("Saved", version_saved=True)
    result = await agent.call_loop(execute, message="Edit the film")
    assert result.exhausted and result.version_saved and result.iterations == 2


@pytest.mark.asyncio
@pytest.mark.parametrize("large_text", [False, True])
async def test_observation_prefix_is_append_only_until_media_budget(large_text):
    from app.agents.tool_loop import ToolObservation
    from app.models.schemas import MediaInput

    def call(name, index, **args):
        return ToolCall(id=str(index), name=name, arguments=args)

    count = 3 if large_text else 4
    generations = [ToolGeneration("", [
        call("update_focus", "focus", focus="检查镜头"),
        call("update_steps", "steps", steps=[{"title": "检查镜头", "status": "in_progress"}, {"title": "复核结果", "status": "pending"}]),
    ])]
    generations.extend(ToolGeneration("", [call("preview", i, ranges=[{"start_seconds": i, "end_seconds": i+1}])])
                       for i in range(count))
    generations.append(ToolGeneration("Done", [call("answer", "end")]))
    agent = copy(intent_router)
    agent.client = _PendingSideScriptedClient(generations)
    image = MediaInput(type="image", mime="image/png", data_url="data:image/png;base64,AA==")

    async def execute(name, args, _speech):
        if name == "preview":
            text = "观" * 120_001 if large_text and args.ranges[0].start_seconds == 0 else "Preview"
            return ToolObservation(text, images=(image,), project_text="Observed window")
        if name != "answer":
            return ToolObservation(name, context_lifetime="call", persist=False)
        return None

    result = await agent.call_loop(execute, message="Preview the cut")
    assert result.tool_name == "answer"
    tails = [[m for m in request["messages"] if m.get("tool_calls") or m["role"] == "tool"]
             for request in agent.client.calls]
    # Every fresh preview must be visible, even if the pixels match an older preview.
    assert [sum(part.get("type") == "image_url" for m in tail
                if isinstance(m.get("content"), list) for part in m["content"])
            for tail in tails] == [0, 0] + [1] * count
    for previous, current in zip(tails, tails[1:]):
        # The protocol prefix and text stay fixed when stale image parts are folded.
        for old, new in zip(previous, current):
            if isinstance(old.get("content"), list) and new.get("content") == "Observed window":
                assert old["tool_call_id"] == new["tool_call_id"]
            else:
                assert new == old
        assert sum(isinstance(m.get("content"), list) for m in current) <= 2
    final = {m["tool_call_id"]: m["content"] for m in tails[-1] if m["role"] == "tool"}
    assert final["focus"] == "update_focus" and final["steps"] == "update_steps"
    assert all(final[str(i)] == "Observed window" for i in range(count - 1))
    assert all(isinstance(final[str(i)], list) for i in range(count - 1, count))


def test_short_source_observation_reuses_only_this_opening_and_requested_window():
    import json
    from uuid import uuid4
    from app.chat.editor import InspectSourceFramesArgs
    from app.chat.plan_turn import PlanTurn
    from app.models.schemas import PrepareVideoMaterialsArgs

    opening, source, asset = uuid4(), uuid4(), uuid4()
    resource = {"snapshot_id": str(source), "asset_id": str(asset),
                "model_evidence": {"mode": "contact_sheet", "scope": "full_source"}}
    receipts = [
        {"tool": "prepare_video_materials", "arguments": {"material_asset_ids": [str(asset)]},
         "text": json.dumps({"resources": [resource]})},
        {"tool": "inspect_source_frames", "arguments": {"source_id": str(source), "timestamps_seconds": [2, 1]}},
    ]
    conversation = SimpleNamespace(id=uuid4(), context={"schema_version": 1, "items": [
        {**entry, "ok": True, "turn_id": str(opening), "media_refs": [{"type": "image"}]} for entry in receipts
    ]})
    def turn(turn_id):
        return PlanTurn(None, uuid4(), conversation, None, None, turn_id=turn_id)

    resumed = turn(opening)
    assert resumed.observed_source("prepare_video_materials", PrepareVideoMaterialsArgs(material_asset_ids=[asset]))
    def inspect(timestamps=None):
        return InspectSourceFramesArgs(source_id=source, timestamps_seconds=timestamps)
    assert resumed.observed_source("inspect_source_frames", inspect()).persist is False
    assert resumed.observed_source("inspect_source_frames", inspect([1, 2]))
    assert resumed.observed_source("inspect_source_frames", inspect([3])) is None
    assert turn(uuid4()).observed_source("inspect_source_frames", inspect()) is None


def test_music_lookup_rejects_incomplete_ids_before_dispatch():
    from pydantic import ValidationError
    from app.chat.perception.executes import SearchMusicParams

    canonical = "c5bf8cd6-1a56-5d07-8b1d-fb1e966bf429"
    assert SearchMusicParams(ids=[canonical]).model_dump(mode="json")["ids"] == [canonical]
    with pytest.raises(ValidationError):
        SearchMusicParams(ids=["c5bf8cd6-1a56-5d07-8b1d-966bf429"])


@pytest.mark.asyncio
async def test_reopening_same_material_includes_pixels_after_first_observation_folds():
    from uuid import uuid4
    from app.agents.tool_loop import ToolObservation
    from app.models.schemas import MediaInput

    image = MediaInput(type="image", mime="image/png", data_url="data:image/png;base64,AA==")
    args = {"material_asset_ids": [str(uuid4())]}
    agent = copy(intent_router)
    agent.client = _PendingSideScriptedClient([
        ToolGeneration("", [ToolCall(id="first", name="prepare_video_materials", arguments=args)]),
        ToolGeneration("", [ToolCall(id="reopen", name="prepare_video_materials", arguments=args)]),
        ToolGeneration("Done", [ToolCall(id="done", name="answer", arguments={})]),
    ])

    async def execute(name, params, speech):
        if name == "prepare_video_materials":
            return ToolObservation("Two identical stills", images=(image, image), project_text="Summary")
        return None

    result = await agent.call_loop(execute, message="Check the screenshot again")
    assert result.tool_name == "answer"
    for request, latest in zip(agent.client.calls[1:], ["first", "reopen"], strict=True):
        receipts = {m["tool_call_id"]: m["content"] for m in request["messages"] if m["role"] == "tool"}
        if latest == "reopen":
            assert receipts["first"] == "Summary"
        images = [p["image_url"]["url"] for p in receipts[latest] if p["type"] == "image_url"]
        assert images == [image.data_url]
