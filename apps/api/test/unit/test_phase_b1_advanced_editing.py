"""Layer 0 contract tests for Phase B1 advanced editing primitives, zero legacy digest drift,
Top 10 color grades, editorial_grid_frame, and agentic rhythm."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path
from uuid import uuid4

import pytest

from app.catalog.sync import builtin_rows
from app.chat.activity import project_tool_detail
from app.chat.editor import (
    AnimateObjectArgs,
    SetClipSpeedArgs,
    SetColorGradeArgs,
    SetLayerOrderArgs,
    SetMaskArgs,
    UpdateVisualArgs,
)
from app.chat.prompts import assemble_video_round
from app.editing.advanced_ops import (
    build_animate_object_ops,
    build_insert_visual_ops,
    build_set_clip_speed_ops,
    build_set_color_grade_ops,
    build_set_layer_order_ops,
    build_set_mask_ops,
    build_update_visual_ops,
)
from app.editing.color_grades import COLOR_GRADE_CATALOG, COLOR_GRADE_PRESETS, ColorGrade, color_grade_from_preset
from app.editing.edits import apply_ops
from app.editing.schemas import (
    Animation,
    Clip,
    ClipSource,
    CompositionContent,
    CropBox,
    Easing,
    ImageObject,
    Keyframe,
    LayoutBox,
    MotionBlockObject,
    RemotionResource,
    SourceBinding,
    TextObject,
    TextStyle,
    TimeRange,
    Track,
    Transform,
    VersionSettings,
    VideoObject,
    VisualFrame,
    VisualMask,
)
from app.editing.timing import SOURCE_TIMEBASE
from app.editing.validators import ContentValidationError, validate_content
from app.editing.video_spec import compile_video_spec

REPO_ROOT = Path(__file__).resolve().parents[4]
HEX_DIGEST = "a" * 64
HEX_DIGEST_B = "b" * 64


def _base_video_composition():
    sid = uuid4()
    img_sid = uuid4()
    tb = 60000
    settings = VersionSettings(width=1920, height=1080, timebase=tb)
    video_clip = Clip(
        clip_id="v1",
        range=TimeRange(start=0, end=4 * tb),
        source=ClipSource(
            snapshot_id=sid,
            snapshot_digest=HEX_DIGEST,
            source_range=TimeRange(start=0, end=4 * SOURCE_TIMEBASE),
        ),
        object=VideoObject(
            kind="video",
            object_id="v1_obj",
            layout=LayoutBox(x=0, y=0, width=1920, height=1080),
            fit="cover",
        ),
    )
    caption_clip = Clip(
        clip_id="cap1",
        range=TimeRange(start=0, end=2 * tb),
        object=TextObject(
            kind="text",
            object_id="cap1_obj",
            text="Hello world",
            layout=LayoutBox(x=120, y=880, width=1680, height=120),
            style=TextStyle(font_size=48, color="#FFFFFF"),
        ),
    )
    content = CompositionContent(
        settings=settings,
        sources=[
            SourceBinding(snapshot_id=sid, snapshot_digest=HEX_DIGEST),
            SourceBinding(snapshot_id=img_sid, snapshot_digest=HEX_DIGEST_B),
        ],
        timeline={
            "tracks": [
                Track(track_id="main", kind="visual", role="main", order=0, clips=[video_clip]),
                Track(track_id="captions", kind="visual", role="caption", order=1, clips=[caption_clip]),
            ],
            "transitions": [],
        },
    )
    snapshots = {
        sid: {"kind": "video", "digest": HEX_DIGEST, "storage_key": "uploads/v1.mp4", "duration_ticks": 10 * SOURCE_TIMEBASE},
        img_sid: {"kind": "image", "digest": HEX_DIGEST_B, "storage_key": "uploads/i1.png", "meta": {"width": 1600, "height": 900}},
    }
    return content, snapshots, sid, img_sid


def test_legacy_content_serialization_omits_default_phase_b1_fields():
    content, snapshots, _, _ = _base_video_composition()
    dumped = content.model_dump(mode="json")
    assert "color_grade" not in dumped["settings"]
    clip_json = dumped["timeline"]["tracks"][0]["clips"][0]
    assert "playback_rate" not in clip_json
    assert "preserve_pitch" not in clip_json
    obj_json = clip_json["object"]
    for absent_key in ("crop", "frame", "color_grade", "mask", "blend_mode"):
        assert absent_key not in obj_json
    assert "flip_x" not in obj_json["transform"]
    assert "flip_y" not in obj_json["transform"]

    spec = compile_video_spec(
        content,
        snapshots,
        composition_id=uuid4(),
        version_id=uuid4(),
        content_digest=HEX_DIGEST,
    )
    assert "color_grade" not in spec
    compiled_clip = spec["tracks"][0]["clips"][0]
    assert "playback_rate" not in compiled_clip
    assert "preserve_pitch" not in compiled_clip
    assert "mask" not in compiled_clip["object"]
    assert "blend_mode" not in compiled_clip["object"]


def test_all_top_10_color_grades_and_editorial_grid_in_builtin_catalog():
    assert len(COLOR_GRADE_PRESETS) == 10
    assert set(COLOR_GRADE_PRESETS) == set(COLOR_GRADE_CATALOG)
    visuals, _ = builtin_rows()
    grade_rows = [row for row in visuals if row["asset_kind"] == "color_grade"]
    assert len(grade_rows) == 10
    for row in grade_rows:
        spec = row["preview_spec"]
        assert spec["family"] == "video"
        assert len(spec["tracks"]) == 2
        assert spec["tracks"][1]["clips"][0]["object"]["color_grade"]["preset_id"] == row["preset_id"]
        assert spec["tracks"][1]["clips"][0]["object"]["mask"]["shape"] == "linear_wipe"
    grid_row = next(row for row in visuals if row["asset_kind"] == "block" and row["preset_id"] == "editorial_grid_frame")
    assert grid_row["preview_spec"]["tracks"][0]["clips"][0]["object"]["block_id"] == "editorial_grid_frame"


def test_advanced_editing_ops_validate_compile_and_pass_ts_zod():
    content, snapshots, vid_sid, img_sid = _base_video_composition()
    digests = {k: v["digest"] for k, v in snapshots.items()}

    # 1. Insert video PiP with rounded corners, shadow, crop, blend_mode, flip_x
    ops, ins_extra = build_insert_visual_ops(
        content,
        source_id=vid_sid,
        source_kind="video",
        source_digest=HEX_DIGEST,
        source_meta={"width": 1920, "height": 1080},
        source_duration_ticks=10 * SOURCE_TIMEBASE,
        identity="pip111111111111",
        start_seconds=0.5,
        end_seconds=2.5,
        layout_preset="pip_top_right",
        crop={"x": 0.1, "y": 0.0, "width": 0.8, "height": 1.0},
        corner_radius=24.0,
        border_color="#FFFFFF",
        border_width=2.0,
        shadow="elevated",
        blend_mode="screen",
        flip_x=True,
        layer="below_captions",
        source_start_seconds=1.0,
        source_end_seconds=3.0,
        muted=True,
        playback_rate=2.0,
    )
    content = apply_ops(content, ops, digests)
    validate_content(content, snapshots)
    pip_id = ins_extra["clip_id"]
    pip_clip = next(c for t in content.timeline.tracks for c in t.clips if c.clip_id == pip_id)
    assert pip_clip.playback_rate == 2.0
    assert pip_clip.object.frame.corner_radius == 24.0
    assert pip_clip.object.transform.flip_x is True
    assert pip_clip.object.blend_mode == "screen"
    # Caption track must remain above the newly inserted overlay track.
    orders = {t.role: t.order for t in content.timeline.tracks}
    assert orders["caption"] > orders["overlay"]

    # 2. Update visual appearance in-place (enlarge corner_radius, keep border & shadow)
    ops, _ = build_update_visual_ops(content, pip_clip, corner_radius=40.0, blend_mode="normal")
    content = apply_ops(content, ops, digests)
    validate_content(content, snapshots)
    pip_clip = next(c for t in content.timeline.tracks for c in t.clips if c.clip_id == pip_id)
    assert pip_clip.object.frame.corner_radius == 40.0
    assert pip_clip.object.frame.shadow == "elevated"
    assert pip_clip.object.blend_mode == "normal"

    # 3. Set mask with wipe_in_seconds + animate_object on filter.blur, filter.motion_blur, filter.bloom, mask.size
    ops, mask_extra = build_set_mask_ops(
        content,
        pip_clip,
        shape="circle",
        center=(0.5, 0.5),
        size=(0.8, 0.8),
        feather_px=8.0,
        wipe_in_seconds=0.4,
    )
    assert mask_extra["compiled_wipe_keyframes"] is True
    content = apply_ops(content, ops, digests)
    validate_content(content, snapshots)

    v1 = next(c for t in content.timeline.tracks for c in t.clips if c.clip_id == "v1")
    for prop, kfs in (
        ("filter.blur", [{"at_seconds": 0.0, "value": 8.0, "easing": "ease_out"}, {"at_seconds": 1.0, "value": 0.0}]),
        ("filter.motion_blur", [{"at_seconds": 0.0, "value": 12.0}, {"at_seconds": 0.5, "value": 0.0}]),
        ("filter.bloom", [{"at_seconds": 0.0, "value": 0.8}, {"at_seconds": 1.0, "value": 0.0}]),
        ("color_grade.intensity", [{"at_seconds": 0.0, "value": 0.2}, {"at_seconds": 1.0, "value": 0.9}]),
    ):
        v1 = next(c for t in content.timeline.tracks for c in t.clips if c.clip_id == "v1")
        ops, _ = build_animate_object_ops(content, v1, prop=prop, mode="replace", keyframes=kfs)
        content = apply_ops(content, ops, digests)
    validate_content(content, snapshots)

    # 4. Set clip speed (0.5x slow-mo) + preserve_pitch=False on v1
    v1 = next(c for t in content.timeline.tracks for c in t.clips if c.clip_id == "v1")
    ops, speed_extra = build_set_clip_speed_ops(content, v1, playback_rate=0.5, preserve_pitch=False)
    content = apply_ops(content, ops, digests)
    validate_content(content, snapshots)
    assert speed_extra["new_duration_seconds"] == pytest.approx(8.0, abs=0.05)

    # 5. Set composition color grade + clip color grade override
    ops, _ = build_set_color_grade_ops(content, scope="composition", preset_id="fuji_classic", overrides={"intensity": 0.7})
    content = apply_ops(content, ops, digests)
    v1 = next(c for t in content.timeline.tracks for c in t.clips if c.clip_id == "v1")
    ops, _ = build_set_color_grade_ops(content, scope="clip", clip=v1, preset_id="kodak_warm", overrides={"grain": 0.1})
    content = apply_ops(content, ops, digests)
    validate_content(content, snapshots)

    # 6. Set layer order (to_back / below_captions)
    ops, _ = build_set_layer_order_ops(content, clip_id=pip_id, position="below_captions", reference_clip_id=None, identity="ord111111")
    content = apply_ops(content, ops, digests)
    validate_content(content, snapshots)

    # 7. Compile to video-spec and verify TypeScript Zod schema accepts the exact compiled JSON!
    spec = compile_video_spec(
        content,
        snapshots,
        composition_id=uuid4(),
        version_id=uuid4(),
        content_digest=HEX_DIGEST,
    )
    assert spec["color_grade"]["preset_id"] == "fuji_classic"
    assert spec["color_grade"]["intensity"] == 0.7
    node_script = (
        "import { videoSpecSchema } from './packages/video-spec/src/schema.ts';"
        "const raw = JSON.parse(process.argv[1]);"
        "const parsed = videoSpecSchema.parse(raw);"
        "console.log(parsed.tracks.length);"
    )
    proc = subprocess.run(
        ["npx", "tsx", "-e", node_script, json.dumps(spec)],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, f"TS Zod rejected compiled spec: {proc.stderr}"


def test_editorial_grid_frame_accepts_video_resource():
    vid_sid = uuid4()
    tb = 60000
    grid_clip = Clip(
        clip_id="grid1",
        range=TimeRange(start=0, end=4 * tb),
        object=MotionBlockObject(
            kind="motion_block",
            object_id="grid1_obj",
            block_id="editorial_grid_frame",
            props={
                "headline": "HORIZON",
                "subline": "Swiss dynamic grid",
                "grid_beats_s": [0.8, 1.6, 2.4],
                "mode": "swiss_grid",
            },
            resources=[
                RemotionResource(
                    path="media/broll.mp4",
                    snapshot_id=vid_sid,
                    snapshot_digest=HEX_DIGEST,
                    content_type="video/mp4",
                    source_start_frame=15,
                    source_end_frame=135,
                    muted=True,
                    playback_rate=1.0,
                )
            ],
            layout=LayoutBox(x=0, y=0, width=1920, height=1080),
        ),
    )
    content = CompositionContent(
        settings=VersionSettings(width=1920, height=1080, timebase=tb),
        sources=[SourceBinding(snapshot_id=vid_sid, snapshot_digest=HEX_DIGEST)],
        timeline={"tracks": [Track(track_id="main", kind="visual", role="main", order=0, clips=[grid_clip])]},
    )
    snapshots = {
        vid_sid: {"kind": "video", "digest": HEX_DIGEST, "storage_key": "uploads/broll.mp4", "duration_ticks": 10 * SOURCE_TIMEBASE}
    }
    validate_content(content, snapshots)
    spec = compile_video_spec(
        content, snapshots, composition_id=uuid4(), version_id=uuid4(), content_digest=HEX_DIGEST
    )
    res = spec["tracks"][0]["clips"][0]["object"]["resources"][0]
    assert res["content_type"] == "video/mp4"
    assert res["source_start_frame"] == 15
    assert res["source_end_frame"] == 135


def test_agentic_turn_rhythm_fires_without_brand_profile():
    assembly = assemble_video_round({
        "tools": [],
        "user_text": "用我上传的旅拍视频和照片剪一支电影感 Vlog",
        "snapshot": None,
        "creative_state": None,
    })
    ctx = json.loads(assembly.context)
    assert "turn_rhythm" in ctx
    assert "ask_user" in ctx["turn_rhythm"]


def test_project_tool_detail_for_phase_b1_tools():
    assert project_tool_detail("set_color_grade", SetColorGradeArgs(scope="composition", preset_id="fuji_classic")) == {
        "kind": "color_grade",
        "scope": "composition",
        "preset": "fuji_classic",
    }
    assert project_tool_detail("set_mask", SetMaskArgs(clip_id="c1", shape="circle")) == {
        "kind": "mask",
        "shape": "circle",
    }
    assert project_tool_detail("set_clip_speed", SetClipSpeedArgs(clip_id="c1", playback_rate=0.5)) == {
        "kind": "speed",
        "rate": "0.5x",
    }
    assert project_tool_detail("set_layer_order", SetLayerOrderArgs(clip_id="c1", position="below_captions")) == {
        "kind": "layer_order",
        "position": "below_captions",
    }
    assert project_tool_detail("update_visual", UpdateVisualArgs(clip_id="c1", corner_radius=24.0)) == {
        "kind": "visual_update",
    }
    assert project_tool_detail(
        "animate_object",
        AnimateObjectArgs(clip_id="c1", property="transform.scale", mode="replace", keyframes=[]),
    ) == {"kind": "animate", "property": "transform.scale", "mode": "replace"}
