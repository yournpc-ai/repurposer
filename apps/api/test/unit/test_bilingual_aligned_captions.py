"""Unit tests for native bilingual & director-segmented word-aligned captions."""
from __future__ import annotations

from types import SimpleNamespace
from uuid import uuid4

import pytest

from app.chat.editor import AlignedCaptionLineArgs, InsertTextArgs
from app.editing.edits import apply_op_in_place
from app.editing.narration_audio import align_custom_caption_lines
from app.editing.revisions import insert_aligned_captions_ops, text_safe_layout
from app.editing.schemas import (
    AudioObject,
    Clip,
    ClipSource,
    CompositionContent,
    NarrationAlignmentRef,
    SourceBinding,
    SpeechObject,
    TextSpan,
    TimeRange,
    Track,
)
from app.editing.text_presets import TEXT_STYLE_PRESETS
from app.editing.validators import validate_content


def _build_word_ruler(tokens: list[tuple[str, float, float]]) -> dict:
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
            "start_s": start_s,
            "end_s": end_s,
            "gap_before_s": 0.0,
        })
        offset += len(tok)
    return {"sentences": [{"sentence_id": "s1", "words": words}]}


def test_insert_text_args_lines_requires_from_audio_clip_id():
    with pytest.raises(ValueError, match="lines requires from_audio_clip_id"):
        InsertTextArgs(lines=[{"text": "Hello world\n你好世界"}])

    # Valid bilingual lines with keyword emphasis spans & automatic whitespace span repair.
    args = InsertTextArgs(
        from_audio_clip_id="clp_vo_1",
        preset_id="clean",
        lines=[
            {
                "text": "Our 3-day reset\n我们的三天重启计划",
                "spans": [
                    {"text": "Our"},
                    {"text": "3-day", "color": "#FACC15"},
                    {"text": "reset\n我们的三天重启计划"},
                ],
            },
        ],
    )
    assert args.lines is not None
    assert "".join(sp.text for sp in args.lines[0].spans) == args.lines[0].text
    assert any(sp.color == "#FACC15" and sp.text == "3-day" for sp in args.lines[0].spans)


def test_aligned_caption_line_args_plain_strings_and_repair():
    line = AlignedCaptionLineArgs(
        text="Build faster today\n今天构建更快",
        spans=["Build", {"text": "faster", "color": "#FACC15"}, "today\n今天构建更快"],
    )
    assert line.spans is not None
    assert "".join(s.text for s in line.spans) == line.text
    assert line.spans[2].color == "#FACC15"


def test_align_custom_caption_lines_empty_ruler_raises():
    snap_id = uuid4()
    clip = Clip(
        clip_id="clp_vo",
        range=TimeRange(start=0, end=120000),
        source=ClipSource(snapshot_id=snap_id, snapshot_digest="a" * 64, source_range=TimeRange(start=0, end=360000)),
        object=AudioObject(kind="audio", object_id="obj_vo"),
    )
    with pytest.raises(ValueError, match="no timed words"):
        align_custom_caption_lines(
            clip,
            {"sentences": []},
            [AlignedCaptionLineArgs(text="Hello\n你好")],
            timebase=30000,
        )


def test_align_custom_caption_lines_bilingual_number_match_karaoke_and_spans():
    snap_id = uuid4()
    digest = "d" * 64
    clip = Clip(
        clip_id="clp_vo",
        range=TimeRange(start=0, end=180000),
        source=ClipSource(
            snapshot_id=snap_id,
            snapshot_digest=digest,
            source_range=TimeRange(start=0, end=540000),
        ),
        object=AudioObject(kind="audio", object_id="obj_vo"),
    )
    ruler = _build_word_ruler([
        ("Our", 0.0, 0.4),
        (" three-day", 0.4, 1.0),
        (" sprint", 1.0, 1.5),
        (" changed", 1.6, 2.2),
        (" everything.", 2.2, 3.0),
        (" Ship", 3.5, 4.0),
        (" now", 4.0, 4.5),
    ])
    lines = [
        AlignedCaptionLineArgs(
            text="Our 3-day sprint\n我们的三天冲刺",
            spans=[
                TextSpan(text="Our "),
                TextSpan(text="3-day sprint", color="#FACC15"),
                TextSpan(text="\n我们的三天冲刺"),
            ],
        ),
        AlignedCaptionLineArgs(
            text="Changed everything\n改变了一切",
            spans=[
                TextSpan(text="Changed "),
                TextSpan(text="everything", color="#FACC15"),
                TextSpan(text="\n改变了一切"),
            ],
        ),
        # Unmatched line should be interpolated cleanly between neighbor end and clip end.
        AlignedCaptionLineArgs(text="Fin\n完"),
        AlignedCaptionLineArgs(text="Ship now\n立即发布"),
    ]
    cues = align_custom_caption_lines(clip, ruler, lines, timebase=30000)
    assert len(cues) == 4

    # Strictly sequential, valid non-overlapping timestamps inside clip bounds.
    prev_end = clip.range.start
    for cue in cues:
        assert cue["output_start"] >= prev_end
        assert cue["output_start"] < cue["output_end"] <= clip.range.end
        prev_end = cue["output_end"]

    # Digit "3" matched spoken "three-day" via number normalization; line 1 ends at 1.5s (45000 ticks).
    assert cues[0]["output_start"] == 0
    assert cues[0]["output_end"] == 45000

    # Karaoke word_timings strictly target line 1 (spoken language), never line 2 translation.
    line1_len = len("Our 3-day sprint")
    assert cues[0]["word_timings"]
    for wt in cues[0]["word_timings"]:
        assert 0 <= wt["text_start"] < wt["text_end"] <= line1_len
    assert cues[1]["word_timings"]
    for wt in cues[1]["word_timings"]:
        assert 0 <= wt["text_start"] < wt["text_end"] <= len("Changed everything")
    # Unmatched interpolated cue sits strictly between cue 1 (3.0s) and cue 3 (3.5s).
    assert cues[2]["output_start"] >= cues[1]["output_end"]
    assert cues[2]["output_end"] <= cues[3]["output_start"]
    assert cues[2]["word_timings"] == []

    # Per-line spans preserved into insert_aligned_captions_ops with one unified font_size/style.
    content = CompositionContent(
        settings={"width": 1080, "height": 1920, "timebase": 30000},
        sources=[SourceBinding(snapshot_id=snap_id, snapshot_digest=digest)],
        timeline={"tracks": [Track(track_id="trk_vo", kind="audio", role="dialogue", order=0, clips=[clip])]},
    )
    ops, summary = insert_aligned_captions_ops(
        content,
        audio_clip=clip,
        cues=cues,
        id_prefix="biling",
        preset_id="clean",
        karaoke=True,
    )
    assert len(summary["cues"]) == 4
    assert summary["cues"][0]["text"] == "Our 3-day sprint\n我们的三天冲刺"
    assert summary["cues"][0]["clip_id"] == summary["clip_ids"][0]
    assert summary["cues"][0]["start_seconds"] == 0.0
    assert summary["cues"][0]["end_seconds"] == 1.5

    for op in ops:
        apply_op_in_place(content, op, {})

    validate_content(content, {snap_id: {"kind": "audio", "digest": digest, "duration_ticks": 540000}})

    cap_track = next(t for t in content.timeline.tracks if t.track_id == summary["track_id"])
    font_sizes = {c.object.style.font_size for c in cap_track.clips}
    assert len(font_sizes) == 1
    assert cap_track.clips[0].object.spans is not None
    assert any(sp.color == "#FACC15" and sp.text == "3-day sprint" for sp in cap_track.clips[0].object.spans)
    assert cap_track.clips[1].object.spans is not None
    assert any(sp.color == "#FACC15" and sp.text == "everything" for sp in cap_track.clips[1].object.spans)
    assert cap_track.clips[2].object.spans is None


def test_align_custom_caption_lines_speech_object_rephrased_passes_validation():
    snap_id = uuid4()
    align_id = uuid4()
    digest = "e" * 64
    align_digest = "f" * 64
    script = "Our three-day sprint worked."
    clip = Clip(
        clip_id="clp_sp",
        range=TimeRange(start=0, end=90000),
        source=ClipSource(
            snapshot_id=snap_id,
            snapshot_digest=digest,
            source_range=TimeRange(start=0, end=270000),
        ),
        object=SpeechObject(
            kind="speech",
            object_id="obj_sp",
            text=script,
            provider=None,
            model=None,
            alignment=NarrationAlignmentRef(
                alignment_id=align_id,
                content_digest=align_digest,
                audio_snapshot_id=snap_id,
                audio_digest=digest,
            ),
        ),
    )
    fake_align = SimpleNamespace(
        id=align_id,
        algorithm="faster-whisper-script-v1",
        content_digest=align_digest,
    )
    ruler = _build_word_ruler([
        ("Our", 0.0, 0.5),
        (" three-day", 0.5, 1.3),
        (" sprint", 1.3, 2.0),
        (" worked.", 2.0, 2.8),
    ])
    cues = align_custom_caption_lines(
        clip,
        ruler,
        [AlignedCaptionLineArgs(text="Our 3-day sprint worked\n我们的三天冲刺成功了")],
        timebase=30000,
        alignment=fake_align,
    )
    assert cues[0]["caption"].state == "independent"

    content = CompositionContent(
        settings={"width": 1080, "height": 1920, "timebase": 30000},
        sources=[SourceBinding(snapshot_id=snap_id, snapshot_digest=digest)],
        timeline={"tracks": [Track(track_id="trk_sp", kind="audio", role="dialogue", order=0, clips=[clip])]},
    )
    ops, _ = insert_aligned_captions_ops(content, audio_clip=clip, cues=cues, id_prefix="sp_bi", preset_id="clean")
    for op in ops:
        apply_op_in_place(content, op, {})
    validate_content(content, {snap_id: {"kind": "audio", "digest": digest, "duration_ticks": 270000}})


def test_align_custom_caption_lines_cjk_monotonic():
    snap_id = uuid4()
    clip = Clip(
        clip_id="clp_zh",
        range=TimeRange(start=0, end=120000),
        source=ClipSource(
            snapshot_id=snap_id,
            snapshot_digest="1" * 64,
            source_range=TimeRange(start=0, end=360000),
        ),
        object=AudioObject(kind="audio", object_id="obj_zh"),
    )
    ruler = _build_word_ruler([
        ("我们", 0.0, 0.8),
        ("用三天", 0.8, 1.8),
        ("完成了", 1.8, 2.8),
        ("全部重构", 2.8, 3.8),
    ])
    cues = align_custom_caption_lines(
        clip,
        ruler,
        [
            AlignedCaptionLineArgs(text="我们用三天\nIn three days"),
            AlignedCaptionLineArgs(text="完成了全部重构\nWe finished the full rewrite"),
        ],
        timebase=30000,
    )
    assert len(cues) == 2
    assert cues[0]["output_start"] == 0
    assert cues[0]["output_end"] == 54000
    assert cues[1]["output_start"] == 54000
    assert cues[1]["output_end"] == 114000


def test_portrait_caption_layout_symmetric_and_presets_polished():
    cap = text_safe_layout(1080, 1920, "bottom", role="caption")
    assert cap.x == 152.0
    assert cap.width == 776.0
    assert cap.x == 1080 - (cap.x + cap.width)
    assert cap.height == 221.0
    assert cap.y == 1920 - 432.0 - 221.0
    assert cap.y + cap.height <= 1920 * 0.78
    assert cap.x + cap.width <= 1080 * 0.86

    # Verify polished dark presets for bilingual proportions.
    assert TEXT_STYLE_PRESETS["glass"]["background_padding"] == [26, 12]
    assert TEXT_STYLE_PRESETS["glass"]["background_radius"] == 16
    assert TEXT_STYLE_PRESETS["glass"]["weight"] == 600
    assert TEXT_STYLE_PRESETS["subtitle_box"]["background_padding"] == [24, 12]
    assert TEXT_STYLE_PRESETS["subtitle_box"]["background_radius"] == 14
    assert TEXT_STYLE_PRESETS["subtitle_box"]["weight"] == 600
