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
