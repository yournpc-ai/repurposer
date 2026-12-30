"""Regression tests for RAM-4 dark-scene telemetry, SFX storyboard readout,
local-vacuum voice guards, and style-frame anti-PPT schema/telemetry fixes.
"""
from __future__ import annotations

from uuid import uuid4

import numpy as np

from app.chat.media_guards import voice_generation_forbidden
from app.chat.style_frames import _detect_repeated_layout_template
from app.editing.affective_analysis import (
    analyze_rgb_frame_oklab,
    compute_visual_valence_series,
    summarize_color_telemetry,
)
from app.editing.director_score import _build_affective_model
from app.editing.schemas import (
    AudioObject,
    Clip,
    CompositionContent,
    LayoutBox,
    ProgramObject,
    Scene,
    SubtitleCue,
    SubtitleTrack,
    Timeline,
    TimeRange,
    Track,
    VersionSettings,
)
from app.editing.storyboard import storyboard_payload
from app.tools.video.style_frames import StyleFrameItem


def test_voice_guard_allows_local_silent_breath_clause():
    turn1 = "帮我做一支 45 秒科普短片，带克制英文男声旁白和有层次的配乐。"
    turn2 = "保留第 0:37 那段 2.6 秒的无旁白曲线留白吧，这个呼吸感很棒！整体方案我认可，直接开工导出吧。"
    assert voice_generation_forbidden(turn2, statements=[turn1, turn2]) is False

    turn2_en = "Keep the 2.6s silent no-narration pause at 0:37, love that breath. Proceed!"
    assert voice_generation_forbidden(turn2_en, statements=[turn1, turn2_en]) is False


def test_voice_guard_still_blocks_global_voice_bans():
    turn1 = "帮我做一支 45 秒科普短片，带英文男声旁白。"
    assert voice_generation_forbidden("不要旁白，只要配乐", statements=[turn1, "不要旁白，只要配乐"]) is True
    assert voice_generation_forbidden("全片无旁白，保留曲线留白", statements=[turn1, "全片无旁白，保留曲线留白"]) is True
    assert voice_generation_forbidden("No voiceover, music_only", statements=[turn1, "No voiceover, music_only"]) is True


def test_style_frame_empty_subtitle_lines_normalizes_to_none():
    item = StyleFrameItem(
        at_seconds=37.5,
        intent="00:37 · Silent lifetime curve",
        source="export function render(){ return '<div></div>'; }",
        subtitle_lines=[],
    )
    assert item.subtitle_lines is None

    item_blank = StyleFrameItem(
        at_seconds=37.5,
        intent="00:37 · Silent lifetime curve",
        source="export function render(){ return '<div></div>'; }",
        subtitle_lines=["   "],
    )
    assert item_blank.subtitle_lines is None


def test_repeated_layout_template_catches_minimalist_two_block_side_lock():
    entries = [
        {"index": 1, "telemetry": {"_layout_probe": {"blocks": 2, "x_center": 0.74}}},
        {"index": 2, "telemetry": {"_layout_probe": {"blocks": 3, "x_center": 0.71}}},
        {"index": 3, "telemetry": {"_layout_probe": {"blocks": 2, "x_center": 0.68}}},
        {"index": 4, "telemetry": {"_layout_probe": {"blocks": 2, "x_center": 0.50}}},
        {"index": 5, "telemetry": {"_layout_probe": {"blocks": 1, "x_center": 0.75}}},
    ]
    res = _detect_repeated_layout_template(entries)
    assert res is not None
    assert res["warning"] == "repeated_layout_template"
    assert res["side"] == "right"
    assert res["frame_indices"] == [1, 2, 3]


def test_storyboard_counts_sfx_and_ambience_track_roles():
    tb = 90000
    content = CompositionContent(
        settings=VersionSettings(width=1920, height=1080, fps={"num": 60, "den": 1}, timebase=tb),
        timeline=Timeline(
            tracks=[
                Track(
                    track_id="main",
                    kind="visual",
                    role="main",
                    order=0,
                    clips=[
                        Clip(
                            clip_id="c1",
                            scene_id="s1",
                            range=TimeRange(start=0, end=5 * tb),
                            object=ProgramObject(
                                kind="program",
                                object_id="p1",
                                label="Act 1",
                                source="export function render(){return '<div/>'}",
                                sha256="a" * 64,
                                layout=LayoutBox(x=0, y=0, width=1920, height=1080),
                            ),
                        )
                    ],
                ),
                Track(
                    track_id="sfx",
                    kind="audio",
                    role="sfx",
                    order=1,
                    clips=[
                        Clip(
                            clip_id="sfx1",
                            range=TimeRange(start=1 * tb, end=2 * tb),
                            object=AudioObject(kind="audio", object_id="a1", gain_db=-4.0),
                        ),
                        Clip(
                            clip_id="sfx2",
                            range=TimeRange(start=3 * tb, end=4 * tb),
                            object=AudioObject(kind="audio", object_id="a2", gain_db=-6.0),
                        ),
                    ],
                ),
            ]
        ),
        scenes=[Scene(scene_id="s1", range=TimeRange(start=0, end=5 * tb), intent="Act 1")],
    )
    sb = storyboard_payload(
        content,
        composition_id=uuid4(),
        version_id=uuid4(),
        version=1,
        content_digest="d" * 64,
    )
    assert sb["audio_mix"]["sfx"] is not None
    assert sb["audio_mix"]["sfx"]["count"] == 2
    assert sb["scenes"][0]["sfx_count"] == 2


def test_dark_obsidian_frames_stay_valence_centered_and_detect_hue_clusters():
    # 90% black void + 10% glowing subject (cool cyan vs warm amber)
    cool_frame = np.zeros((100, 100, 3), dtype=np.uint8)
    cool_frame[35:65, 25:55] = [110, 195, 235]  # icy blue

    warm_frame = np.zeros((100, 100, 3), dtype=np.uint8)
    warm_frame[35:65, 25:55] = [255, 138, 61]  # ember amber

    cool_stat = analyze_rgb_frame_oklab(cool_frame)
    warm_stat = analyze_rgb_frame_oklab(warm_frame)

    assert cool_stat["dominant_hue_bin"] is not None
    assert warm_stat["dominant_hue_bin"] is not None
    assert cool_stat["dominant_hue_bin"] != warm_stat["dominant_hue_bin"]
    assert warm_stat["warmth"] > 0.25
    assert cool_stat["warmth"] < -0.15

    # Summarize color telemetry across 6 dark frames -> 2 hue clusters (not 0)
    col = summarize_color_telemetry([cool_stat, cool_stat, cool_stat, warm_stat, warm_stat, warm_stat])
    assert col is not None
    assert col["hue_cluster_count"] == 2

    # Guardrail #2: dark film must NOT be permanently negative; warm frames > 0, cool frames < 0
    vals = compute_visual_valence_series([cool_stat, cool_stat, warm_stat, warm_stat])
    assert vals[0] < 0.0
    assert vals[-1] > 0.2


def test_director_score_arousal_calibration_and_silent_breath_plan_isolation():
    tb = 90000
    content = CompositionContent(
        settings=VersionSettings(width=1920, height=1080, fps={"num": 60, "den": 1}, timebase=tb),
        timeline=Timeline(
            tracks=[
                Track(
                    track_id="main",
                    kind="visual",
                    role="main",
                    order=0,
                    clips=[
                        Clip(
                            clip_id="c1",
                            scene_id="s1",
                            range=TimeRange(start=0, end=4 * tb),
                            object=ProgramObject(
                                kind="program",
                                object_id="p1",
                                label="Act 5a Climax",
                                source="export function render(){return '<div/>'}",
                                sha256="a" * 64,
                                layout=LayoutBox(x=0, y=0, width=1920, height=1080),
                            ),
                        ),
                        Clip(
                            clip_id="c2",
                            scene_id="s2",
                            range=TimeRange(start=4 * tb, end=7 * tb),
                            object=ProgramObject(
                                kind="program",
                                object_id="p2",
                                label="Act 5b Silent Curve",
                                source="export function render(){return '<div/>'}",
                                sha256="b" * 64,
                                layout=LayoutBox(x=0, y=0, width=1920, height=1080),
                            ),
                        ),
                    ],
                ),
            ],
            subtitles=SubtitleTrack(
                cues=[SubtitleCue(cue_id="q1", start_s=0.3, end_s=3.6, text="Skating effortlessly at 250 degrees.")],
            ),
        ),
    )
    beats = [
        {"scene_id": "s1", "number": 1, "start_s": 0.0, "end_s": 4.0, "title": "Act 5a Climax"},
        {"scene_id": "s2", "number": 2, "start_s": 4.0, "end_s": 7.0, "title": "Act 5b Silent Curve"},
    ]
    plans = [
        {
            "time_window": "0:00-0:07",
            "story_role": "climax",
            "emotion_energy": 8.0,
            "emotion_valence": 0.5,
            "breath_or_vacuum_s": 2.6,
        }
    ]
    music_arc = {
        "sections": [
            {"start_s": 0.0, "end_s": 4.0, "role": "climax", "drums": 0.92, "bass": 0.85, "melodic": 0.80},
            {"start_s": 4.0, "end_s": 7.0, "role": "breath", "drums": 0.05, "bass": 0.15, "melodic": 0.35},
        ],
    }
    tel = {
        "duration_s": 7.0,
        "samples_t": [0.5, 1.5, 2.5, 3.5, 4.5, 5.5, 6.5],
        "motion_series": [0.16, 0.18, 0.20, 0.18, 0.04, 0.04, 0.03],
        "luma_series": [0.08] * 7,
        "warmth_series": [0.5, 0.5, 0.5, 0.5, 0.2, 0.2, 0.2],
        "chroma_series": [0.03] * 7,
        "visual_valence_series": [0.4, 0.4, 0.4, 0.4, 0.1, 0.1, 0.1],
        "barcode_hexes": ["#6b3e1f"] * 7,
    }
    model = _build_affective_model(
        content,
        beats,
        plans,
        duration_s=7.0,
        music_arc=music_arc,
        affective_telemetry=tel,
    )
    # 1. Sibling silent curve beat (s2) is isolated as calm breath pocket, not cloned as arousal=0.80!
    pb_by_id = {b["scene_id"]: b for b in model["planned_beats"]}
    assert pb_by_id["s1"]["arousal"] == 0.8
    assert pb_by_id["s2"]["story_role"] == "breath"
    assert pb_by_id["s2"]["arousal"] <= 0.35

    # 2. Climax beat with drums=0.92 + moderate camera motion reaches realistic arousal (>=0.65)
    climax_samples = [s["arousal"] for s in model["measured_samples"] if s["t"] < 4.0]
    assert max(climax_samples) >= 0.65
    assert not any(d["kind"] == "arousal_underdelivered" for d in model["diagnostics"])


def test_extract_preview_focus_frames_from_mp4_decodes_in_memory():
    import io
    import av
    from app.tools.video.preview import extract_preview_focus_frames_from_mp4

    # Synthesize a tiny 10-frame 160x90 MP4 in memory
    buf = io.BytesIO()
    with av.open(buf, mode="w", format="mp4") as container:
        stream = container.add_stream("mpeg4", rate=10)
        stream.width = 160
        stream.height = 90
        stream.pix_fmt = "yuv420p"
        for i in range(10):
            arr = np.full((90, 160, 3), min(255, 20 + i * 20), dtype=np.uint8)
            frame = av.VideoFrame.from_ndarray(arr, format="rgb24")
            for pkt in stream.encode(frame):
                container.mux(pkt)
        for pkt in stream.encode():
            container.mux(pkt)

    preview = {
        "video_spec": {
            "width": 160,
            "height": 90,
            "fps": {"num": 10, "den": 1},
            "duration_frames": 10,
            "background": "#000000",
            "tracks": [],
        },
        "scope": {"source_range_seconds": {"start": 0.0, "end": 1.0}},
    }
    res = extract_preview_focus_frames_from_mp4(buf.getvalue(), preview, uuid4(), [0.2, 0.7], max_dimension=128)
    assert res is not None
    media, evidence = res
    assert len(media) == 2
    assert evidence["visual_evidence_mode"] == "microscope_frames"
    assert len(evidence["sample_seconds"]) == 2

