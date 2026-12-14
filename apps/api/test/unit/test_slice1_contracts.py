"""Unit & contract tests for Slice 1 P0/P1 fixes."""
from __future__ import annotations

import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest

from copy import copy
from app.agents.tool_loop import ContextSnapshot, ToolObservation, ToolRejected
from app.chat.intent import intent_router
from app.providers.llm.base import ToolCall, ToolGeneration
from app.chat.conversation_context import ConversationContext
from app.chat.editor import EditTextArgs, InsertTextArgs
from app.chat.turn_tools import video_rejection_stop
from app.editing.advanced_ops import build_insert_visual_ops
from app.editing.schemas import (
    Clip,
    ClipSource,
    CompositionContent,
    ImageObject,
    LayoutBox,
    VersionSettings,
    TextSpan,
    TimeRange,
    Timeline,
    Track,
    Transition,
    VisualFrame,
)
from app.editing.transitions import transition_windows
from app.tools.music.beats import working_audio_profile_summary
from app.tools.video.preview import _layout_checks
from pydantic import BaseModel, ValidationError


def test_p0_1_text_scalar_coercion_and_bool_rejection():
    a = InsertTextArgs(text=500, start_seconds=0.0, end_seconds=2.0)
    assert a.text == "500"
    b = EditTextArgs(scope="clip", clip_id="t1", text=85.5)
    assert b.text == "85.5"
    c = TextSpan(text=2026)
    assert c.text == "2026"
    with pytest.raises(ValidationError):
        InsertTextArgs(text=True, start_seconds=0.0, end_seconds=2.0)


def test_p0_1_core_edit_params_validation_trips_on_third_identical():
    r1 = ToolRejected(kind="params_validation", tool_name="insert_text", iteration=1, detail="bad", duration_ms=10)
    r2 = ToolRejected(kind="params_validation", tool_name="insert_text", iteration=2, detail="bad", duration_ms=10)
    r3 = ToolRejected(kind="params_validation", tool_name="insert_text", iteration=3, detail="bad", duration_ms=10)
    assert video_rejection_stop(r1, ()) is False
    assert video_rejection_stop(r2, (r1,)) is False
    assert video_rejection_stop(r3, (r1, r2)) is True
    # Execute guardrail still stops on 2nd identical failure.
    g1 = ToolRejected(kind="execute_guardrail", tool_name="insert_text", iteration=1, detail="err", duration_ms=10)
    g2 = ToolRejected(kind="execute_guardrail", tool_name="insert_text", iteration=2, detail="err", duration_ms=10)
    assert video_rejection_stop(g2, (g1,)) is True


@pytest.mark.asyncio
async def test_p0_2_conversation_context_evicts_obsolete_preview_media():
    conv_id = uuid4()
    owner_id = uuid4()
    turn_id = uuid4()
    ctx = ConversationContext(conversation_id=conv_id, owner_id=owner_id, turn_id=turn_id)
    old_item = {
        "id": f"{turn_id}:1:0:c1",
        "turn_id": str(turn_id),
        "call_id": "c1",
        "tool": "preview",
        "arguments": {},
        "text": '{"windows": []}',
        "project_text": '{"frames_omitted": true}',
        "ok": True,
        "media_refs": [{"type": "video", "mime": "video/mp4", "storage_key": f"{owner_id}/chat-context/{conv_id}/abc", "digest": "abc", "size_bytes": 1000}],
        "resource_keys": [],
        "lifetime": "turn",
        "base_versions": ["composition:v1:old_digest"],
    }
    snapshot = ContextSnapshot(text="state", keys=frozenset({"composition:v2:new_digest"}))
    with patch.object(ctx, "_load", AsyncMock(return_value=([old_item], {str(turn_id): "make video"}, 100_000, []))):
        with patch.object(ctx, "_media", AsyncMock(return_value=((), []))) as mock_media:
            history = await ctx.restore(snapshot, assembled_messages=[])
            called_items = mock_media.call_args[0][0]
            assert called_items[0]["media_refs"] == []
            assert called_items[0]["text"] == '{"frames_omitted": true}'
            assert len(history.messages) > 0


def test_p0_4_transitions_allow_framed_contain_cards():
    s1, s2 = uuid4(), uuid4()
    content = CompositionContent(
        settings=VersionSettings(width=1920, height=1080),
        timeline=Timeline(
            tracks=[
                Track(
                    track_id="overlay_cards",
                    kind="visual",
                    role="overlay",
                    order=1,
                    clips=[
                        Clip(
                            clip_id="card_1",
                            range=TimeRange(start=0, end=90000 * 3),
                            source=ClipSource(snapshot_id=s1, snapshot_digest="1" * 64),
                            object=ImageObject(
                                kind="image",
                                object_id="o1",
                                layout=LayoutBox(x=120, y=140, width=1680, height=620),
                                fit="contain",
                                frame=VisualFrame(corner_radius=16, shadow="soft"),
                            ),
                        ),
                        Clip(
                            clip_id="card_2",
                            range=TimeRange(start=90000 * 3, end=90000 * 6),
                            source=ClipSource(snapshot_id=s2, snapshot_digest="2" * 64),
                            object=ImageObject(
                                kind="image",
                                object_id="o2",
                                layout=LayoutBox(x=120, y=140, width=1680, height=620),
                                fit="contain",
                                frame=VisualFrame(corner_radius=16, shadow="soft"),
                            ),
                        ),
                    ],
                )
            ],
            transitions=[
                Transition(transition_id="tr1", kind="whip_pan", from_clip_id="card_1", to_clip_id="card_2", duration=36000),
            ],
        ),
    )
    rows = transition_windows(content, {})
    assert len(rows) == 1
    assert rows[0]["kind"] == "whip_pan"


def test_p1_a_web_image_defaults_to_contain_and_tight_card_frame():
    content = CompositionContent(settings=VersionSettings(width=1920, height=1080))
    sid = uuid4()
    ops, extra = build_insert_visual_ops(
        content,
        source_id=sid,
        source_kind="image",
        source_digest="d" * 64,
        source_meta={"width": 2880, "height": 1620, "web_snapshot_id": str(uuid4()), "origin": "web_view"},
        source_duration_ticks=None,
        identity="a" * 32,
        start_seconds=0.0,
        end_seconds=4.0,
        layout_preset="custom",
        box={"x": 0.42, "y": 0.10, "width": 0.55, "height": 0.78},
        corner_radius=16,
        shadow="elevated",
    )
    clip = ops[-1].clip
    assert clip.object.fit == "contain"
    # Natural AR is 16:9 (1.778); requested box was 1056x842.4 (AR 1.254), so height shrinks to hug the screenshot cleanly.
    assert abs((clip.object.layout.width / clip.object.layout.height) - (2880 / 1620)) < 0.02
    assert "crop_warning" not in extra

    # Explicit cover on mismatched AR emits crop_warning.
    _, warn_extra = build_insert_visual_ops(
        content,
        source_id=sid,
        source_kind="image",
        source_digest="d" * 64,
        source_meta={"width": 2880, "height": 1620, "web_snapshot_id": str(uuid4()), "origin": "web_view"},
        source_duration_ticks=None,
        identity="b" * 32,
        start_seconds=0.0,
        end_seconds=4.0,
        layout_preset="custom",
        box={"x": 0.42, "y": 0.10, "width": 0.55, "height": 0.78},
        fit="cover",
    )
    assert "crop_warning" in warn_extra


def test_p1_a_layout_checks_detects_text_over_card():
    spec = {
        "width": 1920,
        "height": 1080,
        "transitions": [],
        "tracks": [
            {
                "clips": [
                    {
                        "clip_id": "card_1",
                        "start_frame": 0,
                        "end_frame": 90,
                        "object": {
                            "kind": "image",
                            "opacity": 1.0,
                            "layout": {"x": 800, "y": 100, "width": 1000, "height": 700},
                            "transform": {"x": 0, "y": 0, "scale": 1, "rotation": 0, "origin": "center"},
                        },
                    },
                    {
                        "clip_id": "txt_1",
                        "start_frame": 0,
                        "end_frame": 90,
                        "object": {
                            "kind": "text",
                            "opacity": 1.0,
                            "layout": {"x": 100, "y": 300, "width": 800, "height": 100},
                            "transform": {"x": 0, "y": 0, "scale": 1, "rotation": 0, "origin": "center"},
                        },
                    },
                ]
            }
        ],
    }
    checks = _layout_checks(spec)
    assert any(c["kind"] == "text_over_card" and set(c["clip_ids"]) == {"txt_1", "card_1"} for c in checks)

    # Spoken captions naturally float over cards/UI and must NOT trigger text_over_card.
    caption_spec = {
        "width": 1920,
        "height": 1080,
        "transitions": [],
        "tracks": [
            {"role": "overlay", "clips": [spec["tracks"][0]["clips"][0]]},
            {"role": "caption", "clips": [spec["tracks"][0]["clips"][1]]},
        ],
    }
    assert not any(c["kind"] == "text_over_card" for c in _layout_checks(caption_spec))


def test_p1_b_working_audio_profile_summary_front_45s_dense_onsets():
    onsets = [{"t": round(i * 0.5, 2), "strength": 0.5 + (i % 5) * 0.1} for i in range(214)]
    sections = [{"start": i * 10.0, "end": (i + 1) * 10.0, "energy": "medium"} for i in range(11)]
    profile = {"duration_s": 107.0, "onsets": onsets, "valleys": [], "silences": [], "sections": sections}
    summary = working_audio_profile_summary(profile, window_seconds=45.0, limit=24)
    assert len(summary["onsets"]) == 24
    assert all(p["t"] < 45.0 for p in summary["onsets"])
    assert summary["sections_count"] == 11
    assert summary["onset_window_seconds"] == [0.0, 45.0]


@pytest.mark.asyncio
async def test_p1_c_status_paired_batch_executes_export_video():
    executed = []

    async def fake_exec(name, _params, _speech):
        executed.append(name)
        if name == "answer":
            return None
        return ToolObservation(json.dumps({"ok": True, "tool": name}), ok=True, context_lifetime="call", persist=False)

    calls_seq = [
        ToolGeneration(
            content="",
            tool_calls=[
                ToolCall(id="c1", name="update_steps", arguments={"updates": [{"step": 5, "status": "in_progress"}]}),
                ToolCall(id="c2", name="export_video", arguments={}),
            ],
        ),
        ToolGeneration(
            content="已导出。",
            tool_calls=[ToolCall(id="c3", name="answer", arguments={"pending_disposition": "none"})],
        ),
    ]

    class FakeClient:
        capabilities = SimpleNamespace(
            supports_native_tools=True,
            supports_tool_result_images=False,
            supports_video_input=False,
        )

        async def generate_with_tools(self, **kwargs):
            return calls_seq.pop(0)

    agent = copy(intent_router)
    agent.client = FakeClient()
    res = await agent.call_loop(fake_exec, message="开始导出")
    assert executed == ["update_steps", "export_video", "answer"]
    assert res.prose == "已导出。"
