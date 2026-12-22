"""Unit tests for per-model context capacity, on-demand load_audio_profiles, and style-frame resilience."""
from __future__ import annotations

import asyncio
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import httpx
import pytest


def test_context_capacity_gives_deepseek_flash_and_v4_one_million():
    from app.agents.tool_loop import _context_capacity

    assert _context_capacity("DeepSeek-Flash") == 1_000_000
    assert _context_capacity("deepseek-v4.1-flash") == 1_000_000
    assert _context_capacity("deepseek-v4-pro") == 1_000_000
    assert _context_capacity("deepseek-chat") == 128_000
    assert _context_capacity("claude-sonnet-5.5") == 200_000
    assert _context_capacity("gpt-5.2") == 400_000
    assert _context_capacity("MiniMax-M4") == 1_000_000
    assert _context_capacity("gemini-4-neon") == 1_000_000


def test_project_context_projects_lightweight_audio_summary_instead_of_full_profile():
    from app.agents.tool_loop import ContextSnapshot
    from app.chat.intent import intent_router
    from app.chat.prompts import assemble_video_round
    from app.tools.project_context import source_context

    snap = SimpleNamespace(
        id=uuid4(),
        kind="audio",
        digest="a" * 64,
        duration_ticks=4_500_000,
        origin_project_id=uuid4(),
        asset_id=None,
        captured_at=None,
        meta={
            "title": "Pulse Bed",
            "audio_profile": {
                "duration_s": 50.0,
                "bpm": 124.2,
                "lufs": -14.1,
                "onsets": [{"t": i * 0.5, "strength": 0.8} for i in range(100)],
                "sections": [{"start": 0.0, "end": 25.0, "energy": "high"}],
            },
        },
    )
    projected = source_context(snap)
    assert "audio_profile" not in projected
    assert projected["has_audio_profile"] is True
    assert projected["audio_summary"] == {
        "duration_s": 50.0,
        "bpm": 124.2,
        "lufs": -14.1,
        "onset_count": 100,
        "section_count": 1,
    }

    round_ctx = assemble_video_round({
        "tools": intent_router.tools,
        "snapshot": ContextSnapshot("fresh", resources=((f"source:{snap.id}", projected),)),
        "user_text": "Make a fast-paced explainer",
    })
    ctx_json = json.loads(round_ctx.context)
    assert len(ctx_json["fixed_media"]) == 1
    assert "audio_profile" not in ctx_json["fixed_media"][0]
    assert ctx_json["fixed_media"][0]["has_audio_profile"] is True
    assert ctx_json["fixed_media"][0]["audio_summary"]["onset_count"] == 100
    assert "load_audio_profiles" in {t.name for t in round_ctx.tools}


def test_load_audio_profiles_args_validation():
    from app.models.schemas import LoadAudioProfilesArgs

    with pytest.raises(ValueError, match="Provide at least one ID"):
        LoadAudioProfilesArgs()

    sid = uuid4()
    deduped = LoadAudioProfilesArgs(snapshot_ids=[sid, sid])
    assert deduped.snapshot_ids == [sid]

    with pytest.raises(ValueError, match="At most 8"):
        LoadAudioProfilesArgs(snapshot_ids=[uuid4() for _ in range(5)], music_ids=[uuid4() for _ in range(4)])

    with pytest.raises(ValueError, match="end_seconds must be greater"):
        LoadAudioProfilesArgs(snapshot_ids=[sid], start_seconds=10.0, end_seconds=10.0)


@pytest.mark.asyncio
async def test_load_audio_profiles_seat_batches_and_enforces_access():
    from app.chat.video_turn_seats import load_audio_profiles_seat
    from app.models.schemas import LoadAudioProfilesArgs

    owner_id = uuid4()
    project_id = uuid4()
    project = SimpleNamespace(id=project_id, user_id=owner_id)

    ok_snap_id = uuid4()
    foreign_snap_id = uuid4()
    ok_music_id = uuid4()
    profile = {
        "duration_s": 30.0,
        "bpm": 120.0,
        "lufs": -15.0,
        "onsets": [{"t": 0.5, "strength": 0.9}, {"t": 1.5, "strength": 0.4}, {"t": 2.5, "strength": 0.85}],
        "sections": [{"start": 0.0, "end": 30.0, "energy": "medium"}],
        "valleys": [],
        "silences": [],
    }
    ok_snap = SimpleNamespace(
        id=ok_snap_id,
        owner_id=owner_id,
        origin_project_id=project_id,
        kind="audio",
        asset_id=None,
        meta={"title": "Voiceover", "audio_profile": profile},
    )
    foreign_snap = SimpleNamespace(
        id=foreign_snap_id,
        owner_id=uuid4(),
        origin_project_id=uuid4(),
        kind="audio",
        asset_id=None,
        meta={"title": "Secret", "audio_profile": profile},
    )
    ok_music = SimpleNamespace(
        id=ok_music_id,
        title="Workshop Pulse",
        is_public=True,
        generated_by_user_id=None,
        meta={"audio_profile": profile},
    )

    class _FakeScalars:
        def __init__(self, rows):
            self._rows = rows

        def all(self):
            return self._rows

    db = MagicMock()
    db.scalars = AsyncMock(
        side_effect=[
            _FakeScalars([ok_snap, foreign_snap]),
            _FakeScalars([ok_music]),
        ]
    )

    args = LoadAudioProfilesArgs(
        snapshot_ids=[ok_snap_id, foreign_snap_id],
        music_ids=[ok_music_id],
        start_seconds=0.0,
        end_seconds=3.0,
        min_strength=0.5,
    )
    obs = await load_audio_profiles_seat(db, project, args)
    assert obs.ok is True
    data = json.loads(obs.text)
    assert len(data["profiles"]) == 2
    assert data["profiles"][0]["snapshot_id"] == str(ok_snap_id)
    assert [o["idx"] for o in data["profiles"][0]["audio_profile"]["onsets"]] == [0, 2]
    assert data["profiles"][1]["music_id"] == str(ok_music_id)
    assert data["unavailable"] == [{"kind": "snapshot", "id": str(foreign_snap_id), "reason": "not_accessible"}]


@pytest.mark.asyncio
async def test_ensure_font_resources_memoizes_and_deduplicates_concurrent_calls(monkeypatch):
    from app.tools.video import preparation

    font = preparation.FONT_FILES[0]
    calls = 0

    async def slow_exists(_key):
        nonlocal calls
        calls += 1
        await asyncio.sleep(0.02)
        return True

    monkeypatch.setattr(preparation.storage, "exists", slow_exists)
    results = await asyncio.gather(
        preparation.ensure_font_resources({font["digest"]}),
        preparation.ensure_font_resources({font["digest"]}),
        preparation.ensure_font_resources({font["digest"]}),
    )
    assert calls == 1
    assert all(r == {"item_count": 1, "reused_count": 1} for r in results)

    # Subsequent call in the same storage scope hits process cache directly.
    again = await preparation.ensure_font_resources({font["digest"]})
    assert calls == 1
    assert again == {"item_count": 1, "reused_count": 1}


@pytest.mark.asyncio
async def test_style_frame_batch_surfaces_exception_type_when_message_is_empty():
    from app.chat import style_frames as chat_sf
    from app.tools.video.style_frames import RenderStyleFramesArgs, StyleFrameItem

    args = RenderStyleFramesArgs(
        width=1080,
        height=1920,
        frames=[
            StyleFrameItem(at_seconds=1.0, intent="00:01 · Hook", source="export function render() {}"),
            StyleFrameItem(at_seconds=10.0, intent="00:10 · Mechanism", source="export function render() {}"),
        ],
    )
    turn = SimpleNamespace(
        turn_id=uuid4(),
        conversation_id=uuid4(),
        project=SimpleNamespace(id=uuid4(), user_id=uuid4()),
        creative_review=SimpleNamespace(
            status="ready",
            version_id=None,
            basis=SimpleNamespace(work_id=uuid4()),
        ),
        frame_resume_seq=None,
        frame_failed=False,
    )

    fake_opening = SimpleNamespace(turn_state="in_flight", intent={})
    fake_db = MagicMock()
    fake_db.__aenter__ = AsyncMock(return_value=fake_db)
    fake_db.__aexit__ = AsyncMock(return_value=False)
    fake_db.get = AsyncMock(return_value=fake_opening)
    fake_db.scalars = AsyncMock(return_value=SimpleNamespace(all=lambda: []))

    with (
        patch("app.models.database.AsyncSessionLocal", return_value=fake_db),
        patch.object(chat_sf, "ensure_current_opening", new=AsyncMock()),
        patch.object(chat_sf, "check_base", new=AsyncMock()),
        patch.object(chat_sf, "render_png", new=AsyncMock(side_effect=httpx.ReadTimeout(""))),
    ):
        obs = await chat_sf.execute_style_frame(turn, args)

    assert obs.ok is False
    assert "ReadTimeout" in obs.text
    assert ": ;" not in obs.text


def test_per_tool_stream_timing_is_independent_and_never_accumulates():
    from app.chat.routes import TurnStream
    from app.chat.turn_projection import append_call, milliseconds, seal

    stream = TurnStream()
    stream.streaming_tool_started_at["insert_program"] = "2026-12-22T17:38:24.000000+00:00"
    first_start = stream.consume_stream_start("insert_program")
    assert first_start == "2026-12-22T17:38:24.000000+00:00"
    # Second consume without a new stream returns None — never reuses or accumulates.
    assert stream.consume_stream_start("insert_program") is None

    items: list[dict] = []
    append_call(
        items,
        "row-1",
        {
            "tool_name": "insert_program",
            "status": "completed",
            "stream_started_at": "2026-12-22T17:38:24.000000+00:00",
            "settled_at": "2026-12-22T17:38:40.000000+00:00",
            "duration_ms": 280,
        },
        milliseconds("2026-12-22T17:38:39.720000+00:00"),
        True,
        run_id="run:act1",
    )
    seal(items)
    items.append({"kind": "note", "id": "note-2", "text": "Act 1 done, starting Act 2."})
    append_call(
        items,
        "row-2",
        {
            "tool_name": "insert_program",
            "status": "completed",
            "stream_started_at": "2026-12-22T17:39:30.000000+00:00",
            "settled_at": "2026-12-22T17:39:53.000000+00:00",
            "duration_ms": 250,
        },
        milliseconds("2026-12-22T17:39:52.750000+00:00"),
        True,
        run_id="run:act2",
    )

    assert items[0]["elapsed_ms"] == 16_000
    assert items[0]["calls"][0]["duration_ms"] == 16_000
    assert items[2]["elapsed_ms"] == 23_000
    assert items[2]["calls"][0]["duration_ms"] == 23_000
