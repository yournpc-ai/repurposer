"""Layer 0 contract tests for Phase B1 advanced editing primitives, zero legacy digest drift,
Top 10 color grades, editorial_grid_frame, and agentic rhythm."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path
from uuid import uuid4

import pytest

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
from app.editing.color_grades import COLOR_GRADE_CATALOG, COLOR_GRADE_PRESETS
from app.editing.edits import apply_ops
from app.editing.schemas import (
    Clip,
    ClipSource,
    CompositionContent,
    LayoutBox,
    ProgramObject,
    SourceBinding,
    TimeRange,
    Track,
    VersionSettings,
    VideoObject,
)
from app.editing.timing import SOURCE_TIMEBASE
from app.editing.validators import validate_content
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
        object=ProgramObject(
            kind="program",
            object_id="cap1_obj",
            source="export function render(ctx) { ctx.root.textContent = 'Hello world'; }",
            sha256="c" * 64,
            layout=LayoutBox(x=120, y=880, width=1680, height=120),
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


def test_all_color_grades_have_catalog_metadata():
    from app.editing.post_process import POST_PROCESS_CATALOG, POST_PROCESS_PRESETS

    assert len(COLOR_GRADE_PRESETS) == 10
    assert set(COLOR_GRADE_PRESETS) == set(COLOR_GRADE_CATALOG)
    assert len(POST_PROCESS_PRESETS) == 5
    assert set(POST_PROCESS_PRESETS) == set(POST_PROCESS_CATALOG)
    # Paper substrate presets must remain strictly zero-bloom & zero-streak
    for paper_preset in ("tactile_paper", "ink_rice_paper"):
        cfg = POST_PROCESS_PRESETS[paper_preset]
        assert cfg.get("bloom", 0.0) == 0.0
        assert cfg.get("anamorphic_streak", 0.0) == 0.0
        assert cfg.get("surface_texture") in ("warm_paper", "rice_paper")
        assert cfg.get("surface_opacity", 0.0) > 0.0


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


def test_post_processing_stack_digest_stability_and_zod_parity():
    from app.chat.editor import SetPostProcessArgs
    from app.editing.advanced_ops import build_set_post_process_ops
    from app.editing.color_grades import ColorGrade
    from app.editing.store import content_digest_of

    # 1. Default optical fields & absent post_process keep historical content_digest 100% unchanged
    base_content, snapshots, vid_sid, _ = _base_video_composition()
    digests = {k: v["digest"] for k, v in snapshots.items()}
    base_digest = content_digest_of(base_content)
    assert "post_process" not in base_content.model_dump(mode="json")["settings"]
    legacy_grade = ColorGrade(intensity=0.8, exposure=0.05)
    dumped_grade = legacy_grade.model_dump(mode="json")
    for omitted in (
        "bloom",
        "bloom_threshold",
        "anamorphic_streak",
        "anamorphic_tint",
        "surface_texture",
        "surface_opacity",
        "caption_scope",
    ):
        assert omitted not in dumped_grade
    assert "post_process_bypass" not in base_content.timeline.tracks[0].clips[0].object.model_dump(mode="json")
    assert content_digest_of(base_content) == base_digest

    # 2. SetColorGradeArgs LLM schema is pruned of optics (no split-brain) while still validating legacy skill calls
    grade_schema_props = SetColorGradeArgs.model_json_schema()["properties"]
    for optics_key in ("bloom", "anamorphic_streak", "halation", "grain", "vignette", "surface_texture"):
        assert optics_key not in grade_schema_props
    legacy_call = SetColorGradeArgs(halation=0.34, grain=0.06, vignette=0.18, s_curve=0.08)
    assert legacy_call.halation == pytest.approx(0.34)
    assert project_tool_detail("set_post_process", SetPostProcessArgs(preset_id="tactile_paper")) == {
        "kind": "post_process",
        "preset": "tactile_paper",
    }

    # 3. Setting surface_texture without explicit surface_opacity auto-defaults to 0.18; 'none' resets to 0.0
    ops, _ = build_set_post_process_ops(
        base_content,
        overrides={"surface_texture": "warm_paper"},
    )
    graded = apply_ops(base_content, ops, digests)
    assert graded.settings.post_process is not None
    assert graded.settings.post_process.surface_texture == "warm_paper"
    assert graded.settings.post_process.surface_opacity == pytest.approx(0.18)

    ops_clear_tex, _ = build_set_post_process_ops(
        graded,
        overrides={"surface_texture": "none"},
    )
    cleared_tex = apply_ops(graded, ops_clear_tex, digests)
    assert cleared_tex.settings.post_process is not None
    assert cleared_tex.settings.post_process.surface_texture == "none"
    assert cleared_tex.settings.post_process.surface_opacity == 0.0

    # 4. Orthogonal composition: switching set_color_grade NEVER clobbers set_post_process, and clearing post_process keeps color_grade
    ops_pp, _ = build_set_post_process_ops(
        base_content,
        preset_id="cinema_anamorphic",
        overrides={
            "bloom": 0.34,
            "bloom_threshold": 0.78,
            "anamorphic_streak": 0.32,
            "anamorphic_tint": "#FFE299",
            "surface_texture": "film_matte",
            "surface_opacity": 0.16,
            "caption_scope": "include_all",
        },
    )
    content = apply_ops(base_content, ops_pp, digests)
    ops_cg, _ = build_set_color_grade_ops(content, scope="composition", preset_id="kodak_warm", overrides={"intensity": 0.65})
    content = apply_ops(content, ops_cg, digests)
    assert content.settings.color_grade is not None and content.settings.color_grade.preset_id == "kodak_warm"
    assert content.settings.post_process is not None and content.settings.post_process.preset_id == "cinema_anamorphic"

    ops_clear_pp, _ = build_set_post_process_ops(content, clear=True)
    cleared_pp = apply_ops(content, ops_clear_pp, digests)
    assert cleared_pp.settings.post_process is None
    assert cleared_pp.settings.color_grade is not None and cleared_pp.settings.color_grade.preset_id == "kodak_warm"

    # 5. Full orthogonal color_grade + post_process + post_process_bypass + filter.anamorphic_streak pass TS Zod
    v1 = next(c for t in content.timeline.tracks for c in t.clips if c.clip_id == "v1")
    ops_bypass, _ = build_update_visual_ops(content, v1, post_process_bypass=True)
    content = apply_ops(content, ops_bypass, digests)
    v1 = next(c for t in content.timeline.tracks for c in t.clips if c.clip_id == "v1")
    ops_streak_anim, _ = build_animate_object_ops(
        content,
        v1,
        prop="filter.anamorphic_streak",
        mode="replace",
        keyframes=[{"at_seconds": 0.0, "value": 0.0}, {"at_seconds": 1.0, "value": 0.65}],
    )
    content = apply_ops(content, ops_streak_anim, digests)
    validate_content(content, snapshots)

    spec = compile_video_spec(
        content,
        snapshots,
        composition_id=uuid4(),
        version_id=uuid4(),
        content_digest=HEX_DIGEST,
    )
    assert spec["color_grade"]["preset_id"] == "kodak_warm"
    assert spec["post_process"]["preset_id"] == "cinema_anamorphic"
    assert spec["post_process"]["bloom"] == pytest.approx(0.34)
    assert spec["post_process"]["anamorphic_streak"] == pytest.approx(0.32)
    assert spec["post_process"]["anamorphic_tint"] == "#FFE299"
    assert spec["post_process"]["surface_texture"] == "film_matte"
    assert spec["post_process"]["caption_scope"] == "include_all"
    assert spec["tracks"][0]["clips"][0]["object"]["post_process_bypass"] is True

    node_script = (
        "import { videoSpecSchema } from './packages/video-spec/src/schema.ts';"
        "const parsed = videoSpecSchema.parse(JSON.parse(process.argv[1]));"
        "console.log(parsed.color_grade?.preset_id + ':' + parsed.post_process?.preset_id);"
    )
    proc = subprocess.run(
        ["npx", "tsx", "-e", node_script, json.dumps(spec)],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, f"TS Zod rejected decoupled post_process spec: {proc.stderr}"
    assert proc.stdout.strip() == "kodak_warm:cinema_anamorphic"
