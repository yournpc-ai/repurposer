"""Unit tests for first-class SubtitleTrack, set_subtitles, batch inspect_clip, and scrub projection."""
from __future__ import annotations

from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.chat.editor import InspectClipArgs, SetSubtitlesArgs
from app.editing.edits import apply_op_in_place
from app.editing.narration_audio import align_subtitle_cues_across_dialogue
from app.editing.revisions import set_subtitles_ops
from app.editing.schemas import (
    AudioObject,
    Clip,
    ClipSource,
    CompositionContent,
    SourceBinding,
    SubtitleCue,
    TimeRange,
    Track,
)
from app.editing.validators import validate_content
from app.editing.video_spec import compile_video_spec
from app.models.schemas import VideoRangeScrubTarget
from app.tools.video.preview import project_video_scrub


def _build_word_ruler(tokens: list[tuple[str, float, float]], *, clip_offset_s: float = 0.0) -> dict:
    words = []
    offset = 0
    for i, (tok, start_s, end_s) in enumerate(tokens):
        words.append({
            "word_id": f"w{i}",
            "text": tok,
            "text_offset": offset,
            "timing": "asr",
            "source_start_tick": int(round(start_s * 90000)),
            "source_end_tick": int(round(end_s * 90000)),
            "start_s": clip_offset_s + start_s,
            "end_s": clip_offset_s + end_s,
            "gap_before_s": 0.0,
        })
        offset += len(tok)
    return {"sentences": [{"sentence_id": "s1", "words": words}]}


def test_set_subtitles_args_validation():
    args = SetSubtitlesArgs(
        preset_id="glass",
        highlight_color="#F5C451",
        lines=["Our **3-day** reset\n我们的**三天**重启计划"],
    )
    assert args.preset_id == "glass"
    assert args.highlight_color == "#F5C451"

    with pytest.raises(ValidationError):
        SetSubtitlesArgs(clear=True, lines=["Should fail"])

    with pytest.raises(ValidationError):
        SetSubtitlesArgs(
            lines=["Hello"],
            cues=[{"start_s": 0.0, "end_s": 1.0, "text": "Hello"}],
        )

    with pytest.raises(ValidationError):
        SetSubtitlesArgs(cues=[{"start_s": 2.0, "end_s": 1.0, "text": "Bad range"}])


def test_inspect_clip_args_single_and_batch():
    single = InspectClipArgs(clip_id="clp_1")
    assert single.clip_id == "clp_1" and single.clip_ids is None

    batch = InspectClipArgs(clip_ids=["clp_1", "clp_2", "clp_3"])
    assert batch.clip_ids == ["clp_1", "clp_2", "clp_3"]

    with pytest.raises(ValidationError):
        InspectClipArgs()


def test_align_subtitle_cues_across_multiple_dialogue_clips_bilingual_and_highlights():
    snap_1, snap_2 = uuid4(), uuid4()
    dig_1, dig_2 = "a" * 64, "b" * 64

    clip_1 = Clip(
        clip_id="clp_vo_1",
        range=TimeRange(start=0, end=120000),  # 0.0s .. 4.0s at 30000 timebase
        source=ClipSource(snapshot_id=snap_1, snapshot_digest=dig_1, source_range=TimeRange(start=0, end=360000)),
        object=AudioObject(kind="audio", object_id="obj_vo_1"),
    )
    clip_2 = Clip(
        clip_id="clp_vo_2",
        range=TimeRange(start=180000, end=270000),  # 6.0s .. 9.0s at 30000 timebase
        source=ClipSource(snapshot_id=snap_2, snapshot_digest=dig_2, source_range=TimeRange(start=0, end=270000)),
        object=AudioObject(kind="audio", object_id="obj_vo_2"),
    )
    ruler_1 = _build_word_ruler([
        ("Our", 0.0, 0.4),
        ("three-day", 0.4, 1.0),
        ("sprint", 1.0, 1.6),
        ("changed", 1.8, 2.5),
        ("everything.", 2.5, 3.4),
    ])
    ruler_2 = _build_word_ruler([
        ("Ship", 0.2, 0.9),
        ("now.", 0.9, 1.8),
    ], clip_offset_s=6.0)

    lines = [
        "Our **3-day** sprint\n我们的**三天**冲刺",
        "Changed **everything**\n改变了一切",
        "**Ship** now\n立即**发布**",
    ]
    cues = align_subtitle_cues_across_dialogue(
        [(clip_2, ruler_2), (clip_1, ruler_1)],  # intentionally unsorted input
        timebase=30000,
        lines=lines,
        portrait=True,
    )
    assert len(cues) == 3

    # Strictly monotonic, non-overlapping across the two separate dialogue clips.
    assert cues[0].start_s == pytest.approx(0.0, abs=1e-3)
    assert cues[0].end_s == pytest.approx(1.6, abs=1e-3)
    assert cues[1].start_s >= cues[0].end_s
    assert cues[1].end_s == pytest.approx(3.4, abs=1e-3)
    assert cues[2].start_s == pytest.approx(6.2, abs=1e-3)
    assert cues[2].end_s == pytest.approx(7.8, abs=1e-3)

    # Inline **keyword** markers preserved in cue text, while words track line-1 spoken words.
    assert "**3-day**" in cues[0].text
    assert "**三天**" in cues[0].text
    assert cues[0].words is not None and len(cues[0].words) >= 2
    assert cues[2].words is not None and cues[2].words[0].start_s == pytest.approx(6.2, abs=1e-3)

    # Apply via set_subtitles_ops -> validate -> compile_video_spec -> project_video_scrub.
    content = CompositionContent(
        settings={"width": 1080, "height": 1920, "timebase": 30000},
        sources=[
            SourceBinding(snapshot_id=snap_1, snapshot_digest=dig_1),
            SourceBinding(snapshot_id=snap_2, snapshot_digest=dig_2),
        ],
        timeline={
            "tracks": [
                Track(track_id="trk_vo", kind="audio", role="dialogue", order=0, clips=[clip_1, clip_2]),
            ]
        },
    )
    ops, summary = set_subtitles_ops(
        content,
        cues=cues,
        preset_id="glass",
        highlight_color="#F5C451",
        karaoke=True,
    )
    assert summary["cue_count"] == 3
    assert summary["render_mode"] == "builtin"
    for op in ops:
        apply_op_in_place(content, op, {})

    snap_facts = {
        snap_1: {"kind": "audio", "digest": dig_1, "duration_ticks": 360000, "storage_key": "k1.wav", "meta": {"acoustics": {"lufs": -16.5}}},
        snap_2: {"kind": "audio", "digest": dig_2, "duration_ticks": 270000, "storage_key": "k2.wav", "meta": {"acoustics": {"lufs": -16.2}}},
    }
    validate_content(content, snap_facts)
    spec = compile_video_spec(
        content,
        snap_facts,
        composition_id=uuid4(),
        version_id=uuid4(),
        content_digest="c" * 64,
    )
    assert spec["subtitles"] is not None
    assert spec["subtitles"]["render_mode"] == "builtin"
    assert spec["subtitles"]["style"]["background_mode"] == "box"
    assert spec["subtitles"]["style"]["highlight_color"] == "#F5C451"
    assert len(spec["subtitles"]["cues"]) == 3
    assert spec.get("rhythm") is not None
    assert len(spec["rhythm"]["speech_words"]) >= 4

    # Scrub window [5.0s, 9.0s] rebases only cue 3 into [1.2s, 2.8s].
    projected, _ = project_video_scrub(
        content,
        VideoRangeScrubTarget(start_seconds=5.0, end_seconds=9.0),
    )
    assert projected.timeline.subtitles is not None
    assert len(projected.timeline.subtitles.cues) == 1
    assert projected.timeline.subtitles.cues[0].start_s == pytest.approx(1.2, abs=1e-3)
    assert projected.timeline.subtitles.cues[0].end_s == pytest.approx(2.8, abs=1e-3)
    assert projected.timeline.subtitles.cues[0].words is not None
    assert projected.timeline.subtitles.cues[0].words[0].start_s == pytest.approx(1.2, abs=1e-3)


def test_set_subtitles_program_render_mode_and_clear():
    content = CompositionContent(settings={"width": 1080, "height": 1920, "timebase": 30000})
    cues = [SubtitleCue(cue_id="sub_001", start_s=0.5, end_s=2.0, text="Hello\n你好")]

    ops, _ = set_subtitles_ops(content, cues=cues, render_mode="program", preset_id="clean")
    for op in ops:
        apply_op_in_place(content, op, {})
    assert content.timeline.subtitles is not None
    assert content.timeline.subtitles.render_mode == "program"

    # Style-only update preserves cues and render_mode.
    ops2, _ = set_subtitles_ops(content, font_size=48, position="top")
    for op in ops2:
        apply_op_in_place(content, op, {})
    assert content.timeline.subtitles.render_mode == "program"
    assert content.timeline.subtitles.style.font_size == 48
    assert content.timeline.subtitles.style.position == "top"
    assert len(content.timeline.subtitles.cues) == 1

    # Clear removes SubtitleTrack cleanly.
    ops3, summary3 = set_subtitles_ops(content, clear=True)
    for op in ops3:
        apply_op_in_place(content, op, {})
    assert content.timeline.subtitles is None
    assert summary3["cleared"] is True
