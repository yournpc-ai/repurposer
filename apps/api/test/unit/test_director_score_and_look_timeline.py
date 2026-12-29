"""Unit tests for Director's Score read projection, subtitle emphasis, Beat Spine, and configure_timeline(look_id)."""

from __future__ import annotations

from types import SimpleNamespace
from uuid import uuid4

from app.chat.editor import (
    ConfigureTimelineArgs,
    InsertProgramArgs,
    _build_configure_timeline_ops,
)
from app.editing.director_score import (
    build_director_score,
    classify_stem_shift,
    strip_heavy_program_sources,
)
from app.editing.output_transcript import subtitle_words_from_content
from app.editing.schemas import (
    Animation,
    AudioObject,
    AudioVacuumWindow,
    CameraTrack,
    Clip,
    CompositionContent,
    Fps,
    Keyframe,
    LayoutBox,
    ProgramBeat,
    ProgramObject,
    Scene,
    SubtitleCue,
    SubtitleTrack,
    SubtitleWord,
    TimeRange,
    Timeline,
    Track,
    VersionSettings,
    VideoObject,
)
from app.editing.storyboard import storyboard_payload
from app.models.schemas import DirectorLedger, SceneMaterialPlan


def _base_settings() -> VersionSettings:
    return VersionSettings(width=1080, height=1920, fps=Fps(num=60, den=1), timebase=600)


def test_subtitle_words_preserve_emphasis_for_cjk_and_latin():
    content = CompositionContent(
        settings=_base_settings(),
        timeline=Timeline(
            subtitles=SubtitleTrack(
                cues=[
                    SubtitleCue(
                        cue_id="c1",
                        start_s=1.0,
                        end_s=3.0,
                        text="越渴越喝，**越喝越渴**。",
                        words=[
                            SubtitleWord(text="越", start_s=1.0, end_s=1.2),
                            SubtitleWord(text="渴", start_s=1.2, end_s=1.4),
                            SubtitleWord(text="越", start_s=1.4, end_s=1.6),
                            SubtitleWord(text="喝", start_s=1.6, end_s=1.8),
                            SubtitleWord(text="，", start_s=1.8, end_s=1.9),
                            SubtitleWord(text="越", start_s=2.0, end_s=2.2),
                            SubtitleWord(text="喝", start_s=2.2, end_s=2.4),
                            SubtitleWord(text="越", start_s=2.4, end_s=2.6),
                            SubtitleWord(text="渴", start_s=2.6, end_s=2.8),
                            SubtitleWord(text="。", start_s=2.8, end_s=2.9),
                        ],
                    ),
                    SubtitleCue(
                        cue_id="c2",
                        start_s=3.5,
                        end_s=5.0,
                        text="The **gap** is gone.",
                    ),
                ]
            )
        ),
    )

    words = subtitle_words_from_content(content)
    by_cue1 = [w for w in words if w.get("cue_id") == "c1"]
    assert [w["text"] for w in by_cue1[:4]] == ["越", "渴", "越", "喝"]
    assert all("emphasis" not in w for w in by_cue1[:4])
    emphasized_c1 = [w["text"] for w in by_cue1 if w.get("emphasis")]
    assert emphasized_c1 == ["越", "喝", "越", "渴"]

    by_cue2 = [w for w in words if w.get("cue_id") == "c2"]
    assert [w["text"] for w in by_cue2 if w.get("emphasis")] == ["gap"]
    assert all("emphasis" not in w for w in by_cue2 if w["text"] != "gap")


def test_director_ledger_accepts_optional_beat_spine_and_look_id():
    ledger = DirectorLedger(
        rhythm_axis="先压后放：0:47 真空留白后推满鼓点",
        style_anchor="孔版蓝图拼贴",
        look_id="risograph-zine",
        scene_material_plan=[
            SceneMaterialPlan(
                scene="01 · 金句反转",
                time_window="0:45–0:51",
                staging_mode="high_impact",
                story_role="climax",
                emotion_energy=9,
                breath_or_vacuum_s=0.35,
                sound_role="climax",
                motion_beats=["左侧对比浮卡弹入", "镜头微推 1.12×"],
                materials="实拍原位换景 + 鼓点爆发",
            )
        ],
    )
    dumped = ledger.model_dump(mode="json")
    assert dumped["look_id"] == "risograph-zine"
    assert dumped["scene_material_plan"][0]["story_role"] == "climax"
    assert dumped["scene_material_plan"][0]["emotion_energy"] == 9


def test_configure_timeline_args_validates_look_id_and_insert_program_accepts_beats():
    args = ConfigureTimelineArgs(aspect="9:16", look_id="risograph-zine")
    assert args.look_id == "risograph-zine"

    prog_args = InsertProgramArgs(
        start_seconds=0.0,
        end_seconds=6.0,
        label="Act 3 · Desktop & Terminal",
        source="export function render(ctx) {}",
        beats=[
            {"at_s": 0.4, "label": "终端代码逐行高亮", "kind": "motion"},
            {"at_s": 3.2, "label": "性能对比卡弹簧弹入", "kind": "accent", "trigger_word": "0ms"},
        ],
    )
    assert len(prog_args.beats or []) == 2


def test_classify_stem_shift_detects_drums_drop_and_vocal_pocket():
    sec0 = {"drums": 0.85, "bass": 0.7, "melodic": 0.6}
    sec1 = {"drums": 0.0, "bass": 0.25, "melodic": 0.55}
    sec2 = {"drums": 0.05, "bass": 0.2, "melodic": 0.5}
    assert classify_stem_shift(sec0, None) == "climax_full"
    assert classify_stem_shift(sec1, sec0) == "drums_drop"
    assert classify_stem_shift(sec2, sec1) == "vocal_pocket"


def test_build_director_score_and_strip_heavy_program_sources():
    tb = 600
    prog_obj = ProgramObject(
        kind="program",
        object_id="obj_act1",
        label="Act 1 · The Bottleneck",
        source="export function render(ctx) { /* big code */ return null; }",
        sha256="a" * 64,
        layout=LayoutBox(x=0, y=0, width=1080, height=1920),
        beats=[
            ProgramBeat(at_s=0.5, label="终端日志逐行跑出", kind="reveal"),
            ProgramBeat(at_s=3.0, label="指标卡片弹簧入场", kind="accent", trigger_word="0延迟"),
        ],
    )
    vid_obj = VideoObject(
        kind="video",
        object_id="obj_v1",
        layout=LayoutBox(x=0, y=0, width=1080, height=1920),
        audio_lead_seconds=0.4,
    )
    music_obj = AudioObject(
        kind="audio",
        object_id="obj_m1",
        vacuum_windows=[AudioVacuumWindow(start_s=2.6, end_s=2.95, mode="hard_stop_keep_tail")],
    )
    content = CompositionContent(
        settings=_base_settings(),
        scenes=[
            Scene(scene_id="sc1", range=TimeRange(start=0, end=6 * tb), intent="开场痛点"),
        ],
        camera=CameraTrack(
            animations=[
                Animation(
                    animation_id="cam_zoom",
                    target_object_id="camera",
                    property="camera.zoom",
                    keyframes=[
                        Keyframe(at=0, value=1.0),
                        Keyframe(at=3 * tb, value=1.14),
                    ],
                )
            ]
        ),
        timeline=Timeline(
            tracks=[
                Track(
                    track_id="t_main",
                    kind="visual",
                    role="main",
                    order=0,
                    clips=[
                        Clip(clip_id="clp_v1", scene_id="sc1", range=TimeRange(start=0, end=6 * tb), object=vid_obj),
                    ],
                ),
                Track(
                    track_id="t_prog",
                    kind="visual",
                    role="overlay",
                    order=1,
                    clips=[
                        Clip(clip_id="clp_p1", scene_id="sc1", range=TimeRange(start=0, end=6 * tb), object=prog_obj),
                    ],
                ),
                Track(
                    track_id="t_music",
                    kind="audio",
                    role="music",
                    order=2,
                    clips=[
                        Clip(clip_id="clp_m1", range=TimeRange(start=0, end=6 * tb), object=music_obj),
                    ],
                ),
            ]
        ),
    )

    payload = storyboard_payload(
        content,
        composition_id=uuid4(),
        version_id=uuid4(),
        version=2,
        content_digest="b" * 64,
    )
    creative_state = {
        "director_ledger": {
            "rhythm_axis": "悬念→真空停顿→爆发",
            "style_anchor": "孔版蓝图拼贴",
            "look_id": "risograph-zine",
            "scene_material_plan": [
                {
                    "scene": "01 · 痛点钩子",
                    "time_window": "0:00–0:06",
                    "staging_mode": "living_stage",
                    "story_role": "hook",
                    "emotion_energy": 8,
                    "materials": "终端报错与指标浮卡交替切入",
                }
            ],
        }
    }
    music_arc = {
        "sections": [{"start_s": 0.0, "end_s": 6.0, "drums": 0.0, "bass": 0.3, "melodic": 0.6, "stem_shift": "vocal_pocket"}],
        "vacuum_windows": [{"start_s": 2.6, "end_s": 2.95, "mode": "hard_stop_keep_tail"}],
    }

    score = build_director_score(
        content,
        payload,
        creative_state=creative_state,
        music_arc=music_arc,
    )
    assert score["rhythm_axis"] == "悬念→真空停顿→爆发"
    assert score["visual_look"]["look_id"] == "risograph-zine"
    assert len(score["visual_look"]["swatches"]) >= 3
    assert len(score["camera_moves"]) == 1
    assert score["camera_moves"][0]["kind"] == "zoom_in"
    beat = score["beats"][0]
    assert beat["story_role"] == "hook"
    assert beat["emotion_energy"] == 8
    assert beat["sound_cue"]["stem_shift"] == "vocal_pocket"
    labels = [sb["label"] for sb in beat["sub_beats"]]
    assert "终端日志逐行跑出" in labels
    assert "指标卡片弹簧入场" in labels
    assert any(sb["kind"] == "camera" for sb in beat["sub_beats"])
    assert any(sb["kind"] == "j_cut" for sb in beat["sub_beats"])

    read = {"storyboard": payload}
    strip_heavy_program_sources(read)
    prog_clip = next(c for c in read["storyboard"]["scenes"][0]["clips"] if c["clip_id"] == "clp_p1")
    assert "source" not in prog_clip["clip"]["object"]
    assert prog_clip["clip"]["object"]["source_bytes"] > 0


def test_configure_timeline_with_look_id_seeds_l1_palette_optics_and_font_with_override_precedence():
    content = CompositionContent(settings=_base_settings(), timeline=Timeline())
    args = ConfigureTimelineArgs(aspect="9:16", look_id="risograph-zine", accent_color="#D9483B")
    ops, extra = _build_configure_timeline_ops(content, args, composition_name="Demo")

    assert ops and ops[0].op == "set_settings"
    new_settings = ops[0].settings
    assert extra["look_id"] == "risograph-zine"
    assert new_settings.style is not None
    # Explicit accent_color overrides the look default while inheriting look palette + optics + subtitle font.
    assert new_settings.style.accent_color.lower() == "#d9483b"
    assert new_settings.style.canvas_bg.lower() == "#f3ede0"
    assert new_settings.style.theme == "light"
    assert new_settings.color_grade is not None
    assert new_settings.post_process is not None
    assert new_settings.caption_font_id is not None


def test_chroma_valence_distinguishes_major_and_minor_chords():
    import numpy as np
    from app.editing.affective_analysis import analyze_pcm_chroma_valence

    sr = 11025
    t = np.arange(sr * 3, dtype=np.float32) / float(sr)
    # C major triad (C4=261.63, E4=329.63, G4=392.00) + C5 octave
    major_pcm = (
        0.30 * np.sin(2 * np.pi * 261.63 * t)
        + 0.28 * np.sin(2 * np.pi * 329.63 * t)
        + 0.28 * np.sin(2 * np.pi * 392.00 * t)
        + 0.14 * np.sin(2 * np.pi * 523.25 * t)
    ).astype(np.float32)
    # A minor triad (A3=220.00, C4=261.63, E4=329.63) + A4 octave
    minor_pcm = (
        0.30 * np.sin(2 * np.pi * 220.00 * t)
        + 0.28 * np.sin(2 * np.pi * 261.63 * t)
        + 0.28 * np.sin(2 * np.pi * 329.63 * t)
        + 0.14 * np.sin(2 * np.pi * 440.00 * t)
    ).astype(np.float32)

    maj = analyze_pcm_chroma_valence(major_pcm, sr, sample_times=[1.5])
    mn = analyze_pcm_chroma_valence(minor_pcm, sr, sample_times=[1.5])
    assert maj["confidence"][0] > 0.35
    assert mn["confidence"][0] > 0.35
    assert maj["values"][0] > 0.25
    assert mn["values"][0] < -0.15
    assert maj["values"][0] > mn["values"][0] + 0.4


def test_affective_model_vacuum_sync_motion_norm_pure_visual_story_and_chroma():
    from app.editing.director_score import build_director_score

    # 20s pure-visual film (no voice/words/subtitles) with music clip, vacuum window, off-beat cut, and Chroma profile
    box = LayoutBox(x=0, y=0, width=1080, height=1920)
    prog_a = ProgramObject(kind="program", object_id="p1", label="Intro", source="export function render(ctx){}", sha256="a" * 64, layout=box)
    prog_b = ProgramObject(kind="program", object_id="p2", label="Climax", source="export function render(ctx){}", sha256="b" * 64, layout=box)
    clip_a = Clip(clip_id="c1", range=TimeRange(start=0, end=10 * 600), object=prog_a)
    clip_b = Clip(clip_id="c2", range=TimeRange(start=10 * 600, end=20 * 600), object=prog_b)
    content = CompositionContent(
        settings=_base_settings(),
        timeline=Timeline(tracks=[Track(track_id="v1", kind="visual", role="main", order=0, clips=[clip_a, clip_b])]),
    )
    storyboard = {
        "duration_seconds": 20.0,
        "scenes": [
            {"scene_id": "s1", "number": 1, "range_seconds": {"start": 0.0, "end": 10.0}, "label": "Act 1"},
            {"scene_id": "s2", "number": 2, "range_seconds": {"start": 10.0, "end": 20.0}, "label": "Act 2"},
        ],
    }
    samples_t = [float(i) for i in range(20)]
    aff_tel = {
        "duration_s": 20.0,
        "samples_t": samples_t,
        "motion_series": [0.30] * 20,
        "luma_series": [0.50] * 20,
        "warmth_series": [0.0] * 20,
        "chroma_series": [0.10] * 20,
        "visual_valence_series": [-0.5] * 10 + [0.6] * 10,
        "barcode_hexes": ["#203040"] * 10 + ["#c09050"] * 10,
    }
    music_arc = {
        "music_clips": [{"snapshot_id": "mus1", "start_s": 0.0, "end_s": 20.0, "source_in_s": 0.0}],
        "beats": [0.25, 1.25, 2.25, 3.25, 9.75, 10.75, 11.75],  # cut at 10.0 is 250ms off beat!
        "vacuum_windows": [{"start_s": 5.0, "end_s": 6.5, "mode": "full_vacuum"}],
        "sections": [],
    }
    chroma_profiles = {
        "mus1": {
            "step_s": 1.0,
            "values": [-0.75] * 10 + [0.80] * 10,
            "confidence": [0.85] * 20,
        }
    }
    creative_state = {
        "director_ledger": {
            "rhythm_axis": "Cold buildup -> warm breakthrough",
            "style_anchor": "Dark optics",
            "scene_material_plan": [
                {
                    "scene": "Act 1",
                    "time_window": "0:00-0:10",
                    "story_role": "tension",
                    "causal_shift": "Pressure mounts -> structure yields",
                    "emotion_energy": 6,
                    "emotion_valence": -0.6,
                    "materials": "Graphite layers",
                },
                {
                    "scene": "Act 2",
                    "time_window": "0:10-0:20",
                    "story_role": "climax",
                    "causal_shift": "Tetrahedral lock -> diamond resists",
                    "emotion_energy": 9,
                    "emotion_valence": 0.7,
                    "breath_or_vacuum_s": 0.6,
                    "sound_role": "vacuum",
                    "materials": "Diamond caustics",
                },
            ],
        }
    }

    score = build_director_score(
        content,
        storyboard,
        creative_state=creative_state,
        music_arc=music_arc,
        affective_telemetry=aff_tel,
        chroma_profiles=chroma_profiles,
        words=[],
    )
    am = score["affective_model"]
    ms = am["measured_samples"]

    # 1) Vacuum arousal synced <= 0.12
    vac_sample = next(s for s in ms if s["t"] == 5.0)
    assert vac_sample["arousal"] <= 0.12
    assert vac_sample["story"] == 0.0

    # 2) motion_norm emitted on exact [0,1] arousal scale (0.30 * 2.5 = 0.75)
    s0 = ms[0]
    assert s0["motion"] == 0.3
    assert s0["motion_norm"] == 0.75

    # 3) Pure-visual story_drive exceeds old 0.55 cap at structural turn + valence jump (t=10.0)
    turn_sample = next(s for s in ms if s["t"] == 10.0)
    assert turn_sample["story"] > 0.65

    # 4) Clean-music 12-bin Chroma drives v_aud negatively in Act 1 and positively in Act 2
    assert ms[2]["valence_aud"] < -0.5
    assert ms[12]["valence_aud"] > 0.5

    # 5) causal_shift propagated onto planned_beats & beats
    assert am["planned_beats"][0]["causal_shift"] == "Pressure mounts -> structure yields"
    assert score["beats"][1]["causal_shift"] == "Tetrahedral lock -> diamond resists"

    # 6) sync_miss and breath_unfulfilled diagnostics fire cleanly
    diag_kinds = {d["kind"] for d in am["diagnostics"]}
    assert "sync_miss" in diag_kinds
    assert "breath_unfulfilled" in diag_kinds


def test_derive_default_music_acts_never_inserts_silent_vacuum():
    from app.tools.music.stems import derive_default_music_acts

    acts = derive_default_music_acts(
        [
            {"time_window": "0:00-0:08", "story_role": "hook", "emotion_energy": 4},
            {"time_window": "0:08-0:18", "story_role": "breath", "sound_role": "vacuum", "emotion_energy": 2},
            {"time_window": "0:18-0:30", "story_role": "climax", "emotion_energy": 9},
            {"time_window": "0:30-0:40", "story_role": "outro", "emotion_energy": 4},
        ],
        total_duration_s=40.0,
    )
    assert len(acts) == 4
    assert all(a.role != "silent" for a in acts)
    assert acts[1].drums == 0.0 and acts[1].melodic > 0.5
    assert acts[2].role == "climax" and acts[2].drums >= 1.0
    assert acts[3].role == "resolve" and acts[3].drums == 0.0


def test_reviewer_receives_affective_model_and_respects_steady_exemption(monkeypatch):
    import asyncio
    import json
    from app.models.schemas import MediaInput, MediaInputType
    from app.tools.video import review as review_mod

    captured: dict[str, str] = {}

    class _FakeReviewer:
        class _Client:
            provider = "fake"
            model = "fake-v"
            capabilities = type("Caps", (), {"understands_video_audio": False})()

        client = _Client()

        async def call(self, **kwargs):
            captured["deterministic_checks"] = kwargs["deterministic_checks"]
            return review_mod.ContentReviewAnswer(
                verdict="ready",
                summary="Looks calm and coherent.",
                findings=[],
            )

    monkeypatch.setattr("app.tools.video.agents.video_reviewer", _FakeReviewer())
    monkeypatch.setattr("app.agents.tool_progress.report_progress", lambda *_a, **_kw: asyncio.sleep(0))

    aff_model = {
        "arc_shape": {"id": "steady", "confidence": 0.9},
        "planned_beats": [{"number": 1, "story_role": "setup", "causal_shift": "Quiet observation", "arousal": 0.4}],
        "diagnostics": [],
        "ssm_summary": {"physical_turns_s": [], "stagnant_block_windows": [], "bookend_echo": False, "bookend_similarity": 0.5},
        "color_telemetry": None,
    }
    diagnostics = {
        "motion_telemetry": {
            "affective_structure": {
                "physical_turns_s": [],
                "stagnant_block_windows": [{"start_s": 2.0, "end_s": 14.0, "duration_s": 12.0, "mean_similarity": 0.96}],
                "bookend_echo": False,
                "bookend_similarity": 0.5,
            }
        },
        "affective_model": aff_model,
    }
    spec = {
        "width": 1920,
        "height": 1080,
        "fps": {"num": 30, "den": 1},
        "duration_frames": 600,
        "tracks": [],
        "transitions": [],
    }
    dummy_img = MediaInput(type=MediaInputType.IMAGE, mime="image/jpeg", data_url="data:image/jpeg;base64,/9j/")
    out = asyncio.run(
        review_mod.run_preview_director_review(
            requirements="Calm tea ceremony video",
            spec=spec,
            diagnostics=diagnostics,
            media=(dummy_img,),
            sample_seconds=[1.0],
        )
    )
    assert out is not None and out["verdict"] == "ready"
    det = json.loads(captured["deterministic_checks"])
    assert det["affective_model"]["arc_shape"]["id"] == "steady"
    assert det["affective_model"]["planned_beats"][0]["causal_shift"] == "Quiet observation"
    # Raw un-exempted stagnant_block_windows MUST be superseded by calm-exempted ssm_summary!
    assert det["affective_structure"]["stagnant_block_windows"] == []


def test_dark_studio_barcode_hex_surfaces_subject_color_while_solid_stays_exact():
    import numpy as np
    from app.editing.affective_analysis import analyze_rgb_frame_oklab

    # Pure solid black stays exact #000000
    solid_black = np.zeros((64, 96, 3), dtype=np.uint8)
    assert analyze_rgb_frame_oklab(solid_black)["barcode_hex"] == "#000000"

    # Pure solid color stays exact
    solid_cyan = np.full((64, 96, 3), [56, 189, 248], dtype=np.uint8)
    assert analyze_rgb_frame_oklab(solid_cyan)["barcode_hex"] == "#38bdf8"

    # Obsidian dark studio (75% #0A0C10 bg + 25% #38BDF8 glowing crystal subject) must NOT collapse to #000000/#0a0c10
    dark_studio = np.full((64, 96, 3), [10, 12, 16], dtype=np.uint8)
    dark_studio[16:48, 24:72] = [56, 189, 248]
    bar = analyze_rgb_frame_oklab(dark_studio)["barcode_hex"]
    r, g, b = int(bar[1:3], 16), int(bar[3:5], 16), int(bar[5:7], 16)
    assert b > r + 40 and b > 80, f"expected moody cyan-slate barcode, got {bar}"


def test_sub_sample_silent_section_injects_vacuum_midpoint_in_director_score():
    from app.editing.director_score import build_director_score

    box = LayoutBox(x=0, y=0, width=1920, height=1080)
    prog = ProgramObject(kind="program", object_id="p1", label="Film", source="export function render(ctx){}", sha256="c" * 64, layout=box)
    clip = Clip(clip_id="c1", range=TimeRange(start=0, end=45 * 600), object=prog)
    content = CompositionContent(
        settings=_base_settings(),
        timeline=Timeline(tracks=[Track(track_id="v1", kind="visual", role="main", order=0, clips=[clip])]),
    )
    storyboard = {
        "duration_seconds": 45.0,
        "scenes": [{"scene_id": "s1", "number": 1, "range_seconds": {"start": 0.0, "end": 45.0}, "label": "Full"}],
    }
    # Sparse timestamps that straddle a 0.50s silent section [36.95, 37.45] without landing inside it
    samples_t = [35.25, 36.033, 36.817, 37.600, 38.383]
    aff_tel = {
        "duration_s": 45.0,
        "samples_t": samples_t,
        "motion_series": [0.3, 0.35, 0.38, 0.4, 0.2],
        "luma_series": [0.2, 0.2, 0.2, 0.2, 0.2],
        "warmth_series": [0.0, 0.0, 0.0, 0.0, 0.0],
        "chroma_series": [0.05, 0.05, 0.05, 0.05, 0.05],
        "visual_valence_series": [0.1, 0.1, 0.1, 0.1, 0.1],
        "barcode_hexes": ["#112233"] * len(samples_t),
    }
    music_arc = {
        "sections": [
            {"start_s": 35.0, "end_s": 36.95, "role": "act_7", "drums": 0.72, "bass": 0.74, "melodic": 0.92, "stem_shift": "climax_full"},
            {"start_s": 36.95, "end_s": 37.45, "role": "silent", "drums": 0.0, "bass": 0.0, "melodic": 0.0, "stem_shift": "silence"},
            {"start_s": 37.45, "end_s": 45.0, "role": "act_9", "drums": 0.0, "bass": 0.0, "melodic": 0.46, "stem_shift": "vocal_pocket"},
        ],
    }
    score = build_director_score(content, storyboard, music_arc=music_arc, affective_telemetry=aff_tel)
    ms = score["affective_model"]["measured_samples"]
    vac_pts = [s for s in ms if s.get("in_vacuum")]
    assert len(vac_pts) == 1
    assert vac_pts[0]["t"] == 37.2
    assert vac_pts[0]["arousal"] <= 0.12
    assert vac_pts[0]["story"] == 0.0
    # Series remains strictly sorted by t
    assert [s["t"] for s in ms] == sorted(s["t"] for s in ms)


def test_dom_telemetry_catches_canvas_competing_with_narration_duplication_and_repeated_layout():
    from app.tools.video.preview import summarize_dom_telemetry
    from app.chat.style_frames import _detect_repeated_layout_template

    # Case 1: 27-word, 6-block slide WITH active subtitle + verbatim duplication -> flagged!
    rows = summarize_dom_telemetry([
        {
            "frame": 40,
            "seconds": 36.0,
            "canvas_word_count": 28,
            "canvas_text_block_count": 6,
            "canvas_text_area_ratio": 0.14,
            "canvas_text_x_center": 0.24,
            "has_subtitle_text": True,
            "subtitle_copy_duplication": "no weak seam to give",
            "foreground_coverage_ratio": 0.45,
        }
    ])
    assert len(rows) == 1
    assert rows[0]["warning"] == "canvas_text_overload"
    assert "canvas_competes_with_narration" in rows[0]["warnings"]
    assert "subtitle_copy_duplication" in rows[0]["warnings"]
    assert rows[0]["subtitle_copy_duplication"] == "no weak seam to give"

    # Case 2: Silent full-screen title card (8 words, 2 blocks, NO subtitle) -> 0 warnings!
    clean = summarize_dom_telemetry([
        {
            "frame": 50,
            "seconds": 39.0,
            "canvas_word_count": 8,
            "canvas_text_block_count": 2,
            "canvas_text_x_center": 0.50,
            "has_subtitle_text": False,
            "foreground_coverage_ratio": 0.35,
        }
    ])
    assert clean == []

    # Case 3: Repeated side-column layout across 4/6 style frames -> flagged; single frame -> None!
    batch_entries = [
        {"index": i, "telemetry": {"_layout_probe": {"blocks": 5, "x_center": 0.25}}}
        for i in range(4)
    ] + [
        {"index": 4, "telemetry": {"_layout_probe": {"blocks": 2, "x_center": 0.50}}},
        {"index": 5, "telemetry": {"_layout_probe": {"blocks": 2, "x_center": 0.50}}},
    ]
    batch_warn = _detect_repeated_layout_template(batch_entries)
    assert batch_warn is not None
    assert batch_warn["warning"] == "repeated_layout_template"
    assert batch_warn["side"] == "left"
    assert batch_warn["count"] == 4
    # Internal _layout_probe must be stripped from individual entries
    assert all("telemetry" not in e for e in batch_entries)
