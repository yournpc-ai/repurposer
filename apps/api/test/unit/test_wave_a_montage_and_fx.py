"""Unit tests for Wave A high-density montage, visual FX, mask primitives, reverse speed, silhouette matting, and lossless perception."""

from __future__ import annotations

from uuid import uuid4

import numpy as np
import pytest

from app.chat.editor import (
    EDITOR_NAMES,
    MAX_TRACK_EDIT_ITEMS,
    WRITE_TOOLS,
    ExtractFrameArgs,
    ExtractSubjectArgs,
    InsertBurstMontageArgs,
    SetClipSpeedArgs,
    SetMaskArgs,
    SetVisualFxArgs,
)
from app.editing.advanced_ops import build_set_mask_ops, build_set_visual_fx_ops
from app.editing.edits import apply_ops
from app.editing.motion_presets import compile_custom_speed_curve_ops, compile_reverse_clip_ops
from app.editing.schemas import (
    Animation,
    Clip,
    ClipSource,
    CompositionContent,
    Easing,
    Keyframe,
    LayoutBox,
    Scene,
    SourceBinding,
    TimeRange,
    Timeline,
    Track,
    VersionSettings,
    VideoObject,
)
from app.editing.timing import SOURCE_TIMEBASE
from app.editing.validators import validate_content
from app.editing.video_spec import compile_video_spec
from app.pipeline.subject_matting import _style_foreground
from app.skills.resolution import SKILL_REGISTRY
from app.tools.music.beats import audio_profile_summary


def _sample_video_composition() -> tuple[CompositionContent, dict]:
    snap_id = uuid4()
    digest = "a" * 64
    settings = VersionSettings(width=1920, height=1080)
    clip = Clip(
        clip_id="clp_v1",
        range=TimeRange(start=0, end=3 * SOURCE_TIMEBASE),  # 3.0s at default timebase=90000
        scene_id="scn_1",
        source=ClipSource(
            snapshot_id=snap_id,
            snapshot_digest=digest,
            source_range=TimeRange(start=0, end=3 * SOURCE_TIMEBASE),
        ),
        object=VideoObject(
            kind="video",
            object_id="obj_v1",
            layout=LayoutBox(x=0, y=0, width=1920, height=1080),
            fit="cover",
        ),
    )
    content = CompositionContent(
        settings=settings,
        sources=[SourceBinding(snapshot_id=snap_id, snapshot_digest=digest)],
        scenes=[Scene(scene_id="scn_1", range=TimeRange(start=0, end=3 * SOURCE_TIMEBASE), intent="main")],
        timeline=Timeline(tracks=[Track(track_id="trk_main", kind="visual", role="main", order=0, clips=[clip])]),
    )
    snapshots = {
        snap_id: {
            "id": snap_id,
            "kind": "video",
            "digest": digest,
            "storage_key": "test/video.mp4",
            "duration_ticks": 5 * SOURCE_TIMEBASE,
            "meta": {"width": 1920, "height": 1080},
        }
    }
    return content, snapshots


def test_wave_a_tools_registered_and_batch_limit_raised():
    assert MAX_TRACK_EDIT_ITEMS == 128
    for tool_name in ("set_visual_fx", "insert_burst_montage", "extract_frame", "extract_subject", "set_mask", "set_clip_speed"):
        assert tool_name in EDITOR_NAMES
    assert "set_visual_fx" in WRITE_TOOLS
    assert "insert_burst_montage" in WRITE_TOOLS


def test_set_visual_fx_and_fx_pulse_animation_compile_cleanly():
    content, snapshots = _sample_video_composition()
    clip = content.timeline.tracks[0].clips[0]
    ops, summary = build_set_visual_fx_ops(
        content,
        clip,
        invert=1.0,
        thermal=0.5,
        posterize=4,
        hue_rotate=90.0,
        fisheye=0.65,
        chroma_key={"color": "#00FF00", "similarity": 0.35, "smoothness": 0.1, "spill": 0.4},
        mirror_tile={"translation_px": (10.0, 0.0), "rotation_deg": 15.0, "scale": (1.0, 1.0), "expansion": 2.0},
        motion_blur={"kind": "radial", "samples": 9, "center": (0.5, 0.5), "strength": 0.3},
    )
    updated = apply_ops(content, ops, {})
    # Add 2-frame hold pulse on fx.invert
    updated.timeline.tracks[0].clips[0].animations.append(
        Animation(
            animation_id="anim_fx_pulse",
            target_object_id="obj_v1",
            property="fx.invert",
            keyframes=[
                Keyframe(at=0, value=0.0, easing=Easing(kind="hold")),
                Keyframe(at=3000, value=1.0, easing=Easing(kind="hold")),
                Keyframe(at=9000, value=0.0, easing=Easing(kind="hold")),
            ],
        )
    )
    validate_content(updated, snapshots)
    spec = compile_video_spec(
        updated, snapshots, composition_id=uuid4(), version_id=uuid4(), content_digest="b" * 64
    )
    compiled_clip = spec["tracks"][0]["clips"][0]
    assert compiled_clip["object"]["visual_fx"]["invert"] == 1.0
    assert compiled_clip["object"]["visual_fx"]["fisheye"] == 0.65
    assert compiled_clip["object"]["visual_fx"]["chroma_key"]["color"] == "#00FF00"
    assert compiled_clip["primitives"]["mirror_tile"]["expansion"] == 2.0
    assert compiled_clip["primitives"]["motion_blur"]["kind"] == "radial"
    assert summary["visual_fx"]["posterize"] == 4

    # Clear all FX cleanly
    clear_ops, clear_summary = build_set_visual_fx_ops(updated, updated.timeline.tracks[0].clips[0], clear=True)
    cleared = apply_ops(updated, clear_ops, {})
    assert cleared.timeline.tracks[0].clips[0].object.visual_fx is None
    assert cleared.timeline.tracks[0].clips[0].primitives is None
    assert cleared.timeline.tracks[0].clips[0].animations == []
    assert clear_summary["visual_fx"] is None


def test_set_mask_exposes_blinds_and_polygon_vertex_morph():
    content, snapshots = _sample_video_composition()
    clip = content.timeline.tracks[0].clips[0]

    # 1. Stepped blinds with auto wipe-in keyframes
    ops_blinds, extra_blinds = build_set_mask_ops(
        content, clip, shape="stepped_blinds", bands=10, stagger=0.4, wipe_in_seconds=0.5
    )
    blinds_content = apply_ops(content, ops_blinds, {})
    validate_content(blinds_content, snapshots)
    assert blinds_content.timeline.tracks[0].clips[0].primitives["mask"] == {
        "kind": "stepped_blinds", "bands": 10, "stagger": 0.4
    }
    assert extra_blinds["compiled_wipe_keyframes"] is True

    # 2. Polygon vertex-to-vertex morph (compiles to svg_path_mask)
    ops_morph, _ = build_set_mask_ops(
        content,
        clip,
        shape="polygon",
        points=[(0.0, 0.0), (0.5, 0.0), (0.3, 1.0), (0.0, 1.0)],
        to_points=[(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)],
        wipe_in_seconds=0.6,
    )
    morph_content = apply_ops(content, ops_morph, {})
    validate_content(morph_content, snapshots)
    prim_mask = morph_content.timeline.tracks[0].clips[0].primitives["mask"]
    assert prim_mask["kind"] == "svg_path_mask"
    assert prim_mask["from_path"].startswith("M ")
    assert prim_mask["to_path"].startswith("M ")


def test_reverse_and_boomerang_speed_curves_validate_and_compile():
    content, snapshots = _sample_video_composition()
    clip = content.timeline.tracks[0].clips[0]

    rev_ops, rev_extra = compile_reverse_clip_ops(content, clip)
    rev_content = apply_ops(content, rev_ops, {})
    validate_content(rev_content, snapshots)
    assert rev_extra["reversed"] is True
    curve = rev_content.timeline.tracks[0].clips[0].source_time_curve
    assert curve is not None
    assert curve[0]["source_ticks"] > curve[-1]["source_ticks"]

    boom_ops, _ = compile_custom_speed_curve_ops(
        content,
        clip,
        curve_points=[
            {"output_progress": 0.0, "source_progress": 0.0, "easing": "ease_in_out"},
            {"output_progress": 0.5, "source_progress": 1.0, "easing": "ease_in_out"},
            {"output_progress": 1.0, "source_progress": 0.0, "easing": "linear"},
        ],
    )
    boom_content = apply_ops(content, boom_ops, {})
    validate_content(boom_content, snapshots)
    spec = compile_video_spec(
        boom_content, snapshots, composition_id=uuid4(), version_id=uuid4(), content_digest="c" * 64
    )
    assert len(spec["tracks"][0]["clips"][0]["source_time_curve"]) == 3


def test_silhouette_and_outline_foreground_styling():
    rgba = np.zeros((32, 32, 4), dtype=np.uint8)
    rgba[10:22, 10:22, :3] = [40, 120, 200]
    rgba[10:22, 10:22, 3] = 255

    sil = _style_foreground(rgba, output_style="silhouette", silhouette_color="#FFFFFF", outline_px=2)
    assert tuple(sil[15, 15]) == (255, 255, 255, 255)
    # Outline dilates alpha outward into the 2px ring
    assert sil[8, 15, 3] == 255
    assert sil[0, 0, 3] == 0

    outlined = _style_foreground(rgba, output_style="alpha", silhouette_color="#FF0000", outline_px=2)
    # Interior retains original subject color; outline ring is red
    assert tuple(outlined[15, 15]) == (40, 120, 200, 255)
    assert tuple(outlined[9, 15]) == (255, 0, 0, 255)


def test_audio_profile_summary_reports_honest_density_and_min_strength():
    profile = {
        "duration_s": 10.0,
        "onsets": [{"t": round(i * 0.1, 3), "strength": 0.9 if i % 5 == 0 else 0.2} for i in range(100)],
        "valleys": [],
        "silences": [],
        "sections": [{"start": 0.0, "end": 5.0, "energy": "high"}, {"start": 5.0, "end": 10.0, "energy": "low"}],
    }
    macro = audio_profile_summary(profile, 0.0, 10.0, limit=16)
    assert macro["total_onset_count"] == 100
    assert macro["onsets_truncated"] is True
    assert macro["sections"][0]["onset_count"] == 50
    assert macro["sections"][0]["onsets_per_sec"] == 10.0

    lossless = audio_profile_summary(profile, 1.0, 3.0, limit=256, min_strength=0.5)
    assert lossless["onsets_truncated"] is False
    assert all(p["strength"] >= 0.5 for p in lossless["onsets"])


def test_tool_arg_validators_and_skills_loaded():
    assert SetVisualFxArgs(clip_id="c1", invert=1.0, fisheye=0.5).fisheye == 0.5
    assert SetMaskArgs(clip_id="c1", shape="stepped_blinds", bands=8, stagger=0.4).bands == 8
    assert SetClipSpeedArgs(clip_id="c1", reverse=True).reverse is True
    assert ExtractFrameArgs(source_id=uuid4(), at_seconds=1.5).at_seconds == 1.5
    assert ExtractSubjectArgs(source_id=uuid4(), at_seconds=2.5, output_style="silhouette").output_style == "silhouette"
    with pytest.raises(ValueError):
        ExtractSubjectArgs(source_id=uuid4(), at_seconds=1.0, start_seconds=0.0, end_seconds=2.0)
    burst = InsertBurstMontageArgs(
        start_seconds=1.0,
        end_seconds=2.0,
        pacing_mode="frames",
        step_frames=3,
        sources=[{"source_id": str(uuid4())}],
        strobe_every=3,
        strobe_fx="invert",
    )
    assert burst.step_frames == 3
    assert burst.sources[0].source_start_seconds is None
    assert ExtractSubjectArgs(source_id=uuid4(), tight_crop=True).tight_crop is True


def test_insert_visual_accepts_dict_origin_from_extract_subject():
    from app.editing.advanced_ops import build_insert_visual_ops

    content, _ = _sample_video_composition()
    ops, _ = build_insert_visual_ops(
        content,
        source_id=uuid4(),
        source_digest="d" * 64,
        source_kind="image",
        source_meta={"origin": {"kind": "extract_subject"}, "width": 220, "height": 848, "has_alpha": True},
        source_duration_ticks=None,
        start_seconds=0.5,
        end_seconds=1.5,
        layout_preset="custom",
        box={"x": "40%", "y": 0, "width": "20%", "height": "100%"},
        fit="contain",
        identity="dict-origin-test",
    )
    assert ops


def test_edit_text_drops_stale_spans_and_diagnostics_expose_macro_craft():
    from app.editing.revisions import edit_text_ops
    from app.editing.schemas import TextObject, TextSpan, TextStyle, Track
    from app.tools.video.preview import composition_diagnostics

    content, snapshots = _sample_video_composition()
    txt_clip = Clip(
        clip_id="t_title",
        range=TimeRange(start=0, end=1500),
        object=TextObject(
            kind="text",
            object_id="obj_t_title",
            text="THE UNITED\\nKINGDOM",
            spans=[TextSpan(text="THE UNITED\\nKINGDOM")],
            layout=LayoutBox(x=80, y=800, width=1000, height=180),
            style=TextStyle(font_size=120, color="#FFFFFF", background="#E8122A"),
        ),
    )
    content.timeline.tracks.append(Track(track_id="trk_title", kind="visual", role="title", order=1, clips=[txt_clip]))
    # Updating text without spans must drop stale spans cleanly instead of failing TextObject validation
    ops, _ = edit_text_ops(content, scope="clip", clip_id="t_title", text="THE UNITED\nKINGDOM")
    updated = apply_ops(content, ops, {})
    new_obj = next(c.object for t in updated.timeline.tracks for c in t.clips if c.clip_id == "t_title")
    assert new_obj.text == "THE UNITED\nKINGDOM"
    assert new_obj.spans is None

    # Macro diagnostics expose pacing_by_window & fx_visibility
    spec = compile_video_spec(updated, snapshots, composition_id=uuid4(), version_id=uuid4(), content_digest="e" * 64)
    diag = composition_diagnostics(updated, spec)
    assert diag["pacing_by_window"]
    assert diag["max_repeated_text_template_run"] >= 1



def test_alpha_bbox_and_tight_crop_and_hud_stage_note():
    from app.editing.advanced_ops import build_set_layer_order_ops
    from app.pipeline.subject_matting import _alpha_bbox_norm, _tight_crop_rgba

    rgba = np.zeros((100, 200, 4), dtype=np.uint8)
    rgba[20:60, 140:180, :3] = 255
    rgba[20:60, 140:180, 3] = 255
    assert _alpha_bbox_norm(rgba) == (0.7, 0.2, 0.2, 0.4)
    cropped = _tight_crop_rgba(rgba, margin_px=10)
    assert cropped.shape == (60, 60, 4)

    content, _ = _sample_video_composition()
    # Add a second track with post_process_bypass=True and move the first clip above it
    from app.editing.schemas import ProgramObject, Track
    hud_src = 'export function render(){return "<div style=\\"width:100%;height:100%;border:8px solid #FF0000\\"></div>"}'
    bypass_clip = Clip(
        clip_id="hud_border",
        range=TimeRange(start=0, end=3000),
        object=ProgramObject(
            kind="program",
            object_id="obj_hud",
            source=hud_src,
            sha256="a" * 64,
            layout=LayoutBox(x=0, y=0, width=1920, height=1080),
            post_process_bypass=True,
        ),
    )
    content.timeline.tracks.append(Track(track_id="hud_t", kind="visual", role="overlay", order=1, clips=[bypass_clip]))
    first_clip_id = content.timeline.tracks[0].clips[0].clip_id
    _, receipt = build_set_layer_order_ops(
        content, clip_id=first_clip_id, position="above", reference_clip_id="hud_border", identity="hud-test"
    )
    assert "hud_stage_note" in receipt


    assert "montage-and-compositing-craft" in SKILL_REGISTRY
    assert SKILL_REGISTRY["montage-and-compositing-craft"].metadata.get("visibility") == "internal"
    assert "beat-vlog" in SKILL_REGISTRY
    assert "insert_burst_montage" in SKILL_REGISTRY["beat-vlog"].body
