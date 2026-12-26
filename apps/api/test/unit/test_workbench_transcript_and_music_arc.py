"""Unit tests for proofread caption-first word projection and multi-clip music_arc alignment."""

from uuid import uuid4

from app.editing.output_transcript import composition_words
from app.editing.schemas import (
    AudioObject,
    Clip,
    ClipSource,
    CompositionContent,
    LayoutBox,
    SubtitleCue,
    SubtitleTrack,
    SubtitleWord,
    TimeRange,
    Timeline,
    Track,
    VersionSettings,
    VideoObject,
)
from app.editing.service import _music_arc_projection
from app.editing.timing import SOURCE_TIMEBASE


def test_composition_words_prioritizes_proofread_subtitles_over_raw_asr_typos():
    owner_id = uuid4()
    snap_id = uuid4()
    timebase = 90000

    content = CompositionContent(
        settings=VersionSettings(width=1080, height=1920, fps={"num": 30, "den": 1}, timebase=timebase),
        sources=[],
        scenes=[],
        timeline=Timeline(
            tracks=[
                Track(
                    track_id="trk_vid",
                    kind="visual",
                    role="main",
                    order=0,
                    clips=[
                        Clip(
                            clip_id="clp_v1",
                            scene_id="sc_1",
                            range=TimeRange(start=0, end=6 * timebase),
                            source=ClipSource(
                                snapshot_id=snap_id,
                                snapshot_digest="a" * 64,
                                source_range=TimeRange(start=0, end=6 * SOURCE_TIMEBASE),
                            ),
                            object=VideoObject(
                                kind="video",
                                object_id="obj_v1",
                                layout=LayoutBox(x=0, y=0, width=1080, height=1920),
                                muted=False,
                            ),
                        )
                    ],
                )
            ],
            subtitles=SubtitleTrack(
                cues=[
                    # Case 1: Proofread cue text diverges from raw ASR words ("越可越喝" -> "越渴越喝")
                    SubtitleCue(
                        cue_id="cue_1",
                        start_s=1.0,
                        end_s=3.0,
                        text="**越渴越喝**，越喝越渴",
                        words=[
                            SubtitleWord(text="越可", start_s=1.0, end_s=1.5),
                            SubtitleWord(text="越喝", start_s=1.5, end_s=2.0),
                        ],
                    ),
                    # Case 2: Exact match retains original word timings cleanly
                    SubtitleCue(
                        cue_id="cue_2",
                        start_s=3.5,
                        end_s=5.0,
                        text="I paused.",
                        words=[
                            SubtitleWord(text="I", start_s=3.5, end_s=3.8),
                            SubtitleWord(text="paused.", start_s=3.8, end_s=4.9),
                        ],
                    ),
                ]
            ),
        ),
    )

    facts = {
        snap_id: {
            "owner_id": owner_id,
            "duration_ticks": 6 * SOURCE_TIMEBASE,
            "meta": {
                "words": [
                    {"word": "越可", "start": 1.0, "end": 1.5},
                    {"word": "大牢", "start": 1.5, "end": 2.0},
                ]
            },
        }
    }

    words = composition_words(content, facts, owner_id)
    joined = "".join(w["text"] for w in words)
    assert "越渴越喝" in joined
    assert "越可" not in joined
    assert "大牢" not in joined
    assert all(w.get("cue_id") in {"cue_1", "cue_2"} for w in words)
    paused_word = next(w for w in words if w["text"] == "paused.")
    assert paused_word["start"] == 3.8
    assert paused_word["end"] == 4.9


def test_composition_words_falls_back_to_snapshot_words_for_live_draft_without_subtitles():
    owner_id = uuid4()
    snap_id = uuid4()
    timebase = 90000

    content = CompositionContent(
        settings=VersionSettings(width=1080, height=1920, fps={"num": 30, "den": 1}, timebase=timebase),
        sources=[],
        scenes=[],
        timeline=Timeline(
            tracks=[
                Track(
                    track_id="trk_vid",
                    kind="visual",
                    role="main",
                    order=0,
                    clips=[
                        Clip(
                            clip_id="clp_v1",
                            scene_id="sc_1",
                            range=TimeRange(start=1 * timebase, end=5 * timebase),
                            source=ClipSource(
                                snapshot_id=snap_id,
                                snapshot_digest="b" * 64,
                                source_range=TimeRange(start=2 * SOURCE_TIMEBASE, end=6 * SOURCE_TIMEBASE),
                            ),
                            object=VideoObject(
                                kind="video",
                                object_id="obj_v1",
                                layout=LayoutBox(x=0, y=0, width=1080, height=1920),
                                muted=False,
                            ),
                        )
                    ],
                )
            ]
        ),
    )

    facts = {
        snap_id: {
            "owner_id": owner_id,
            "duration_ticks": 8 * SOURCE_TIMEBASE,
            "meta": {
                "words": [
                    {"word": "Souled", "start": 2.5, "end": 3.0},
                    {"word": "Store", "start": 3.0, "end": 3.6},
                ]
            },
        }
    }

    words = composition_words(content, facts, owner_id)
    assert words == [
        {"text": "Souled", "start": 1.5, "end": 2.0, "clip_id": "clp_v1"},
        {"text": "Store", "start": 2.0, "end": 2.6, "clip_id": "clp_v1"},
    ]


def test_music_arc_projection_merges_multiple_music_clips_chronologically():
    owner_id = uuid4()
    snap_a = uuid4()
    snap_b = uuid4()
    timebase = 90000

    content = CompositionContent(
        settings=VersionSettings(width=1080, height=1920, fps={"num": 30, "den": 1}, timebase=timebase),
        sources=[],
        scenes=[],
        timeline=Timeline(
            tracks=[
                Track(
                    track_id="trk_music",
                    kind="audio",
                    role="music",
                    order=1,
                    clips=[
                        Clip(
                            clip_id="clp_bgm_2",
                            scene_id="sc_2",
                            range=TimeRange(start=15 * timebase, end=30 * timebase),
                            source=ClipSource(
                                snapshot_id=snap_b,
                                snapshot_digest="d" * 64,
                                source_range=TimeRange(start=0, end=15 * SOURCE_TIMEBASE),
                            ),
                            object=AudioObject(kind="audio", object_id="obj_bgm_2", gain_db=0.0),
                        ),
                        Clip(
                            clip_id="clp_bgm_1",
                            scene_id="sc_1",
                            range=TimeRange(start=0, end=15 * timebase),
                            source=ClipSource(
                                snapshot_id=snap_a,
                                snapshot_digest="c" * 64,
                                source_range=TimeRange(start=0, end=15 * SOURCE_TIMEBASE),
                            ),
                            object=AudioObject(kind="audio", object_id="obj_bgm_1", gain_db=0.0),
                        ),
                    ],
                )
            ]
        ),
    )

    facts = {
        snap_a: {
            "owner_id": owner_id,
            "meta": {
                "music": {"title": "Act 1", "stems_available": True},
                "sections": [{"role": "sparse_intro", "start_s": 0.0, "end_s": 15.0}],
                "beat_grid": {"bpm": 118, "beats": [1.0, 2.0]},
            },
        },
        snap_b: {
            "owner_id": owner_id,
            "meta": {
                "music": {"title": "Act 2", "stems_available": True},
                "sections": [{"role": "climax", "start_s": 0.0, "end_s": 15.0}],
                "beat_grid": {"bpm": 124, "beats": [1.0, 2.0]},
            },
        },
    }

    arc = _music_arc_projection(content, facts, owner_id)
    assert arc is not None
    assert len(arc["music_clips"]) == 2
    assert [s["role"] for s in arc["sections"]] == ["sparse_intro", "climax"]
    assert arc["sections"][1]["start_s"] == 15.0
    assert arc["beats"] == [1.0, 2.0, 16.0, 17.0]
