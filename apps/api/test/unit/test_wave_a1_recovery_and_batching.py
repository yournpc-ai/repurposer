from __future__ import annotations

import json
from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import pytest

from app.agents.tool_loop import ChatTool, ToolLoopAgent, ToolObservation
from app.providers.llm.base import ToolCall, ToolGeneration
from app.chat.creative_review import Review, begin_review, decide, record_decision
from app.chat.editor import InsertAudioArgs, _inspect_clip_audio, _stage_track_items
from app.chat.routes import _turn_decision_committed
from app.chat.turn_tools import _REVIEW_VIDEO_TOOL, _video_project_tools
from app.editing.schemas import CompositionContent
from app.editing.timing import SOURCE_TIMEBASE
from app.models.schemas import CreativeCommitments, CreativeDecision, ProposalRef
from app.tools.video.preview import inspect_preview_frames


def _proposal_ref(*, conversation_id, message_id, document_id="doc-A", base_version_id=None):
    return ProposalRef(
        conversation_id=conversation_id,
        message_id=message_id,
        document_id=document_id,
        scope="script",
        base_version_id=base_version_id,
        digest="a" * 64,
    )


def _approved_state(*, project_id, conv_id, work_id, prior_id, version_id=None, turn_state="failed", prior_text="可以，开始制作"):
    ref = _proposal_ref(conversation_id=conv_id, message_id=uuid4(), base_version_id=version_id)
    basis = CreativeCommitments(
        project_id=project_id,
        conversation_id=conv_id,
        work_id=work_id,
        composition_id=work_id,
        user_messages=[prior_id],
        approved=ref,
        approved_by=prior_id,
        limit="delivery",
    )
    prior_review = Review(
        basis=basis,
        composition_id=work_id,
        version_id=version_id,
        pending=None,
        decision=CreativeDecision(kind="approve", document_id=ref.document_id, quote=prior_text),
        status="approved",
    )
    prior = SimpleNamespace(
        id=prior_id,
        conversation_id=conv_id,
        role="user",
        seq=2,
        content=prior_text,
        turn_state=turn_state,
        mentions=[],
        attachments=[],
        question=None,
        intent={"creative_review": prior_review.model_dump(mode="json")},
    )
    return ref, prior, prior_review


def _fake_db(work, version):
    db = MagicMock()
    scalars_result = MagicMock()
    scalars_result.all.return_value = [work]
    db.scalars = AsyncMock(return_value=scalars_result)
    db.scalar = AsyncMock(return_value=None)
    db.get = AsyncMock(side_effect=lambda model, key: version if key == version.id else None)
    return db


def _empty_work_and_version(project_id, owner_id):
    work_id = uuid4()
    version_id = uuid4()
    work = SimpleNamespace(
        id=work_id,
        origin_project_id=project_id,
        owner_id=owner_id,
        current_version_id=version_id,
        name="Draft",
    )
    version = SimpleNamespace(
        id=version_id,
        composition_id=work_id,
        version=2,
        timeline={"tracks": []},
        creative_state={},
    )
    return work, version


@pytest.mark.unit
@pytest.mark.asyncio
async def test_begin_review_inherits_approved_after_failed_turn_on_empty_timeline():
    project_id, owner_id, conv_id, prior_id = uuid4(), uuid4(), uuid4(), uuid4()
    project = SimpleNamespace(id=project_id, user_id=owner_id)
    work, version = _empty_work_and_version(project_id, owner_id)
    _, prior, _ = _approved_state(
        project_id=project_id, conv_id=conv_id, work_id=work.id, prior_id=prior_id,
        version_id=version.id, turn_state="failed",
    )
    opening = SimpleNamespace(
        id=uuid4(), conversation_id=conv_id, role="user", seq=4,
        content="继续从当前草稿接着完成剩余制作、审片并导出完整成片",
        mentions=[], attachments=[], intent={},
    )
    review = await begin_review(_fake_db(work, version), project, opening, [prior], None)
    assert review.status == "approved"
    assert review.can_make is True


@pytest.mark.unit
@pytest.mark.asyncio
async def test_begin_review_retry_same_approval_after_failed_or_cancelled_not_duplicate():
    project_id, owner_id, conv_id, prior_id = uuid4(), uuid4(), uuid4(), uuid4()
    project = SimpleNamespace(id=project_id, user_id=owner_id)
    work, version = _empty_work_and_version(project_id, owner_id)
    for state in ("failed", "cancelled"):
        _, prior, _ = _approved_state(
            project_id=project_id, conv_id=conv_id, work_id=work.id, prior_id=prior_id,
            version_id=version.id, turn_state=state, prior_text="按方案开工",
        )
        opening = SimpleNamespace(
            id=uuid4(), conversation_id=conv_id, role="user", seq=4,
            content="按方案开工", mentions=[], attachments=[], intent={},
        )
        review = await begin_review(_fake_db(work, version), project, opening, [prior], None)
        assert review.status == "approved"
        assert review.can_make is True

    # Settled turn with identical approval text remains marked duplicate.
    _, settled_prior, _ = _approved_state(
        project_id=project_id, conv_id=conv_id, work_id=work.id, prior_id=prior_id,
        version_id=version.id, turn_state="settled", prior_text="按方案开工",
    )
    opening = SimpleNamespace(
        id=uuid4(), conversation_id=conv_id, role="user", seq=4,
        content="按方案开工", mentions=[], attachments=[], intent={},
    )
    dup = await begin_review(_fake_db(work, version), project, opening, [settled_prior], None)
    assert dup.status == "duplicate"


@pytest.mark.unit
@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("text", "expected_status", "expected_limit"),
    [
        ("取消", "discussion", "preview"),
        ("先聊聊方向", "discussion", "preview"),
        ("继续，只出草稿不导出", "approved", "preview"),
        ("只看脚本", "discussion", "script"),
        ("帮我做一个新的宣传片", "discussion", "delivery"),
    ],
)
async def test_begin_review_respects_cancel_draft_only_script_only_and_new_video(
    text, expected_status, expected_limit
):
    project_id, owner_id, conv_id, prior_id = uuid4(), uuid4(), uuid4(), uuid4()
    project = SimpleNamespace(id=project_id, user_id=owner_id)
    work, version = _empty_work_and_version(project_id, owner_id)
    _, prior, _ = _approved_state(
        project_id=project_id, conv_id=conv_id, work_id=work.id, prior_id=prior_id,
        version_id=version.id, turn_state="failed",
    )
    opening = SimpleNamespace(
        id=uuid4(), conversation_id=conv_id, role="user", seq=4,
        content=text, mentions=[], attachments=[], intent={},
    )
    review = await begin_review(_fake_db(work, version), project, opening, [prior], None)
    assert review.status == expected_status
    assert review.basis.limit == expected_limit


@pytest.mark.unit
def test_decide_treats_matching_reapprove_as_idempotent_and_rejects_mismatch():
    project_id, conv_id, work_id, prior_id = uuid4(), uuid4(), uuid4(), uuid4()
    ref, _, review = _approved_state(
        project_id=project_id, conv_id=conv_id, work_id=work_id, prior_id=prior_id,
    )
    review.decision = None
    opening = SimpleNamespace(id=uuid4(), content="继续制作，节奏再稳一点", intent={})
    decide(
        review,
        CreativeDecision(kind="approve", document_id=ref.document_id, quote="继续制作", change=["节奏再稳一点"]),
        opening,
    )
    assert review.status == "approved"
    assert review.decision is not None
    assert review.decision.document_id == ref.document_id
    assert review.decision.change == ["节奏再稳一点"]
    assert review.basis.approved_by == prior_id

    review.decision = None
    with pytest.raises(ValueError, match="not the current proposal"):
        decide(
            review,
            CreativeDecision(kind="approve", document_id="doc-OTHER", quote="继续制作"),
            opening,
        )


@pytest.mark.unit
@pytest.mark.asyncio
async def test_record_decision_idempotent_when_already_approved():
    project_id, owner_id, conv_id, prior_id, turn_id = uuid4(), uuid4(), uuid4(), uuid4(), uuid4()
    ref, _, review = _approved_state(
        project_id=project_id, conv_id=conv_id, work_id=uuid4(), prior_id=prior_id,
    )
    review.decision = None
    opening = SimpleNamespace(
        id=turn_id,
        conversation_id=conv_id,
        role="user",
        seq=4,
        content="继续",
        turn_state="in_flight",
        intent={"creative_review": review.model_dump(mode="json")},
    )
    fake_db = MagicMock()
    fake_db.__aenter__ = AsyncMock(return_value=fake_db)
    fake_db.__aexit__ = AsyncMock(return_value=False)
    fake_db.commit = AsyncMock()
    turn = SimpleNamespace(
        turn_id=turn_id,
        conversation_id=conv_id,
        project=SimpleNamespace(id=project_id, user_id=owner_id),
        db=MagicMock(),
        pending_q=None,
        creative_question=None,
        working={},
    )
    with (
        patch("app.models.database.AsyncSessionLocal", return_value=fake_db),
        patch("app.chat.service._lock_turn_for_transcript_write", AsyncMock(return_value=opening)),
        patch("app.chat.creative_review.ensure_current_opening", AsyncMock()),
        patch("app.chat.creative_review.review_facts", AsyncMock(return_value={"ok": True})),
    ):
        await record_decision(turn, CreativeDecision(kind="approve", quote="继续"))

    assert turn.creative_review.status == "approved"
    assert turn.creative_review.decision.document_id == ref.document_id
    fake_db.commit.assert_awaited_once()


@pytest.mark.unit
@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("intent", "has_media", "expected"),
    [
        ({"creative_review": {"status": "approved"}}, False, True),
        ({"creative_review": {"status": "direct"}}, False, True),
        ({"editor_commits": [{"tool": "configure_timeline"}]}, False, True),
        ({}, True, True),
        ({"creative_review": {"status": "discussion"}}, False, False),
    ],
)
async def test_turn_decision_committed_reads_persisted_state(intent, has_media, expected):
    turn_id = uuid4()
    opening = SimpleNamespace(id=turn_id, intent=intent)
    fake_db = MagicMock()
    fake_db.__aenter__ = AsyncMock(return_value=fake_db)
    fake_db.__aexit__ = AsyncMock(return_value=False)
    fake_db.get = AsyncMock(return_value=opening)
    fake_db.scalar = AsyncMock(return_value=uuid4() if has_media else None)
    with patch("app.models.database.AsyncSessionLocal", return_value=fake_db):
        assert await _turn_decision_committed(turn_id) is expected


@pytest.mark.unit
@pytest.mark.asyncio
async def test_stage_track_items_resolves_music_duration_after_narration_on_empty_timeline():
    project_id, owner_id = uuid4(), uuid4()
    music_id, music_snap_id = uuid4(), uuid4()
    align_id, narr_snap_id = uuid4(), uuid4()
    project = SimpleNamespace(id=project_id, user_id=owner_id)
    narr_snap = SimpleNamespace(
        id=narr_snap_id,
        owner_id=owner_id,
        origin_project_id=project_id,
        kind="audio",
        storage_key="audio/narr.mp3",
        digest="1" * 64,
        duration_ticks=5 * SOURCE_TIMEBASE,
        meta={"origin": {"video_narration_hash": "abc"}},
    )
    music_snap = SimpleNamespace(
        id=music_snap_id,
        owner_id=owner_id,
        origin_project_id=project_id,
        kind="audio",
        storage_key="audio/music.mp3",
        digest="2" * 64,
        duration_ticks=60 * SOURCE_TIMEBASE,
        meta={"music": {"music_id": str(music_id), "title": "Bed"}},
    )
    alignment = SimpleNamespace(
        id=align_id,
        audio_snapshot_id=narr_snap_id,
        audio_digest=narr_snap.digest,
        content_digest="3" * 64,
        status="READY",
        payload={
            "source_timebase": SOURCE_TIMEBASE,
            "duration_ticks": 5 * SOURCE_TIMEBASE,
            "sentences": [
                {
                    "sentence_id": "s1",
                    "text": "Hello world",
                    "text_start": 0,
                    "text_end": 11,
                    "start_tick": 0,
                    "end_tick": 4 * SOURCE_TIMEBASE,
                    "match": 1.0,
                    "status": "aligned",
                    "words": [
                        {"word_id": "w1", "text": "Hello", "text_start": 0, "text_end": 5, "start_tick": 0, "end_tick": 2 * SOURCE_TIMEBASE, "timing": "anchored"},
                        {"word_id": "w2", "text": "world", "text_start": 6, "text_end": 11, "start_tick": 2 * SOURCE_TIMEBASE, "end_tick": 4 * SOURCE_TIMEBASE, "timing": "anchored"},
                    ],
                }
            ],
        },
    )

    async def fake_source(db, proj, item, sources):
        snap = music_snap if item.music_id else narr_snap
        sources[(type(item), item.source_id, item.music_id or item.narration_alignment_id)] = snap
        return snap

    content = CompositionContent(settings={"width": 1920, "height": 1080})
    items = [
        InsertAudioArgs(music_id=music_id, role="music", start_seconds=0.0),
        InsertAudioArgs(narration_alignment_id=align_id, role="dialogue", start_seconds=0.0),
    ]
    with (
        patch("app.chat.editor._track_insert_source", side_effect=fake_source),
        patch("app.tools.video.alignment_store.ready_alignment", AsyncMock(return_value=(alignment, narr_snap, None))),
    ):
        staged = await _stage_track_items(AsyncMock(), project, content, items, uuid4())

    music_track = next(t for t in staged.timeline.tracks if t.role == "music")
    dialogue_track = next(t for t in staged.timeline.tracks if t.role == "dialogue")
    assert music_track.clips[0].range.end == dialogue_track.clips[0].range.end
    assert music_track.clips[0].range.end == 5 * content.settings.timebase


@pytest.mark.unit
@pytest.mark.asyncio
async def test_inspect_clip_audio_handles_null_audio_profile():
    owner_id, snap_id = uuid4(), uuid4()
    project = SimpleNamespace(user_id=owner_id)
    clip = SimpleNamespace(
        object=SimpleNamespace(kind="audio"),
        audio_override=None,
        source=SimpleNamespace(snapshot_id=snap_id, snapshot_digest="d" * 64),
    )
    snap = SimpleNamespace(owner_id=owner_id, digest="d" * 64, meta={"audio_profile": None})
    db = MagicMock()
    db.get = AsyncMock(return_value=snap)
    assert await _inspect_clip_audio(db, project, SimpleNamespace(), clip, SimpleNamespace()) == {
        "status": "unavailable"
    }


@pytest.mark.unit
def test_render_style_frames_and_review_video_are_batchable():
    tools = {t.name: t for t in _video_project_tools()}
    assert tools["render_style_frames"].batchable is True
    assert tools["review_video"].batchable is True
    assert _REVIEW_VIDEO_TOOL.batchable is True


@pytest.mark.unit
@pytest.mark.asyncio
async def test_tool_loop_batch_priority_order():
    order: list[str] = []

    class DummyLLM:
        capabilities = SimpleNamespace(
            supports_native_tools=True,
            supports_tool_result_images=False,
            supports_video_input=False,
        )

        def __init__(self):
            self.step = 0

        async def generate_with_tools(self, **kwargs):
            self.step += 1
            if self.step == 1:
                return ToolGeneration(
                    content="",
                    tool_calls=[
                        ToolCall(id="c1", name="export_video", arguments={}),
                        ToolCall(id="c2", name="review_video", arguments={}),
                        ToolCall(id="c3", name="preview", arguments={}),
                        ToolCall(id="c4", name="insert_program", arguments={}),
                        ToolCall(id="c5", name="record_creative_decision", arguments={}),
                        ToolCall(id="c6", name="update_focus", arguments={}),
                    ],
                )
            return ToolGeneration(content="done", tool_calls=[])

    from copy import copy
    from app.chat.intent import intent_router

    tools = [
        ChatTool(name=n, description=n, params_model=None, terminal=False, batchable=(n != "export_video"))
        for n in ("update_focus", "record_creative_decision", "insert_program", "preview", "review_video", "export_video")
    ]
    agent = copy(intent_router)
    agent.client = DummyLLM()
    agent.service_per_call = True
    agent.assemble = lambda **_: ({}, tools)
    agent.tools = tools

    async def execute(name, _params, _speech):
        order.append(name)
        return ToolObservation(json.dumps({"ok": True}), version_saved=(name == "insert_program"))

    await agent.call_loop(execute, tools=tools, message="go")
    assert order == [
        "update_focus",
        "record_creative_decision",
        "insert_program",
        "preview",
        "review_video",
    ]


@pytest.mark.unit
@pytest.mark.asyncio
async def test_inspect_preview_frames_forwards_picture_only_flag():
    import base64

    png_b64 = base64.b64encode(b"\x89PNG\r\n\x1a\n" + b"\x00" * 16).decode("ascii")
    calls: list[dict] = []

    async def fake_request(route, spec, **fields):
        calls.append({"route": route, **fields})
        resp = MagicMock()
        resp.json.return_value = {"frames": [{"frame": 0, "png": png_b64}], "audio": {"peak_db": -6}}
        return resp

    preview = {
        "video_spec": {
            "fps": {"num": 30, "den": 1},
            "duration_frames": 90,
            "background": "#000000",
            "width": 1920,
            "height": 1080,
            "tracks": [],
        },
        "scope": {"source_range_seconds": {"start": 0.0, "end": 3.0}},
    }
    fake_caps = SimpleNamespace(supports_tool_result_images=True)
    with (
        patch("app.providers.llm.get_llm_client", return_value=SimpleNamespace(capabilities=fake_caps)),
        patch("app.tools.video.preview._preview_request", side_effect=fake_request),
        patch("app.tools.video.preview.sampled_frame_facts", return_value=[]),
        patch("app.tools.video.preview.pixel_readchecks", return_value=[]),
    ):
        await inspect_preview_frames(preview, uuid4(), [0.0])
        await inspect_preview_frames(preview, uuid4(), [0.0], picture_only=True)

    assert "picture_only" not in calls[0]
    assert calls[1]["picture_only"] is True


@pytest.mark.unit
def test_post_ask_user_discussion_blocks_zero_tool_bare_promise():
    from app.chat.prompts import assemble_video_round

    review = SimpleNamespace(status="discussion", can_make=False, unresolved=[], pending=None)
    snapshot = SimpleNamespace(
        resources=[
            ("project", {"kind": "project", "project_id": str(uuid4()), "title": "AI Explainer"}),
        ]
    )
    base_facts = {
        "user_text": "从一团噪声里显影",
        "tools": [],
        "snapshot": snapshot,
        "resumed_from_ask_user": True,
        "working_context": {
            "user_decisions": [],
            "active_goal": {"wants_delivery": True},
            "latest_preview": None,
        },
        "creative_review": review,
        "creative_facts": {"user_history": ["make an AI explainer"]},
        "iteration": 0,
    }
    first = assemble_video_round(base_facts)
    assert first.allow_bare_reply is False
    assert first.missing_tool_feedback is not None
    assert "render_style_frames" in first.missing_tool_feedback

    # After 1 iteration (or when not resuming from ask_user), discussion allows a direct reply again.
    second = assemble_video_round({**base_facts, "iteration": 1})
    assert second.allow_bare_reply is True
    assert second.missing_tool_feedback is None


@pytest.mark.unit
def test_streaming_tool_live_label_and_parallel_style_frame_contract():
    from app.chat.turn_projection import active_action_label, turn_changes

    assert active_action_label("render_style_frames", True) == "正在绘制风格帧…"
    assert active_action_label("submit_proposal", True) == "正在整理编导方案…"
    assert active_action_label("render_style_frames", False) == "Composing style frame…"

    tools = {t.name: t for t in _video_project_tools()}
    assert tools["render_style_frames"].batchable is True
    assert tools["render_style_frames"].snapshot_read is True

    from app.tools.video.style_frames import RenderStyleFramesArgs

    batch = RenderStyleFramesArgs(
        width=1920,
        height=1080,
        frames=[
            {"at_seconds": 3.0, "intent": "00:03 · Hook", "source": "export function render(ctx){}"},
            {"at_seconds": 14.0, "intent": "00:14 · Core", "source": "export function render(ctx){}"},
            {"at_seconds": 28.0, "intent": "00:28 · Loop", "source": "export function render(ctx){}"},
            {"at_seconds": 42.0, "intent": "00:42 · Climax", "source": "export function render(ctx){}"},
            {"at_seconds": 52.0, "intent": "00:52 · Finale", "source": "export function render(ctx){}"},
        ],
    )
    singles = batch.to_single_args()
    assert len(singles) == 5
    assert [s.at_seconds for s in singles] == [3.0, 14.0, 28.0, 42.0, 52.0]

    prev = {"status": "working", "work": {"collapsed": False, "elapsed_ms": 0, "items": []}}
    curr = {
        "status": "working",
        "work": {"collapsed": False, "elapsed_ms": 0, "live_label": "正在绘制风格帧…", "items": []},
    }
    events = list(turn_changes(prev, curr))
    assert events and events[0][1]["work_meta"]["live_label"] == "正在绘制风格帧…"

    cleared = {"status": "working", "work": {"collapsed": False, "elapsed_ms": 100, "items": []}}
    clear_events = list(turn_changes(curr, cleared))
    assert clear_events and clear_events[0][1]["work_meta"]["live_label"] is None


