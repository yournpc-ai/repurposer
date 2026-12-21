"""Wave 4A contract tests: conflict-free 3D Transform, corner_pin px/% ergonomics,
uniform 3D visual tools, alpha-aware contour glow, and camera focus_clip_id."""

from __future__ import annotations

from hashlib import sha256
from uuid import UUID, uuid4

import pytest
from pydantic import ValidationError

from app.chat.editor import (
    CameraShot,
    EditShapeArgs,
    EditTextArgs,
    InsertProgramArgs,
    InsertShapeArgs,
    InsertTextArgs,
    InsertVisualArgs,
    SetCameraArgs,
    UpdateVisualArgs,
    _stage_program,
    _stage_track_items,
)
from app.editing.advanced_ops import (
    build_camera_track,
    build_insert_visual_ops,
    build_update_visual_ops,
)
from app.editing.canvas import resolve_corner_pin
from app.editing.edits import apply_ops
from app.editing.schemas import (
    Animation,
    AudioObject,
    Clip,
    CompositionContent,
    Easing,
    Keyframe,
    LayoutBox,
    SourceBinding,
    Timeline,
    TimeRange,
    Track,
    Transform,
    VersionSettings,
    VisualFrame,
)
from app.editing.validators import ContentValidationError, validate_content
from app.editing.video_spec import compile_video_spec
from test.support.composition_fixtures import SNAPSHOT_FACTS, valid_content

COMP_ID = UUID("33333333-3333-3333-3333-333333333333")
VER_ID = UUID("44444444-4444-4444-4444-444444444444")
PIN_NORM = ((0.15, 0.10), (0.85, 0.15), (0.80, 0.88), (0.18, 0.82))


def _assert_pin_close(actual, expected):
    assert actual is not None and len(actual) == 4
    for a, b in zip(actual, expected, strict=True):
        assert a == pytest.approx(b)


def test_transform_rejects_corner_pin_with_euler_tilt():
    # Valid independently
    t_pin = Transform(corner_pin=PIN_NORM, scale=1.2, rotation=15.0, flip_x=True)
    assert t_pin.corner_pin == PIN_NORM
    t_euler = Transform(rotate_x=18.0, rotate_y=-12.0, perspective=900.0)
    assert t_euler.rotate_x == 18.0

    # Rejected together (both rotate_x and rotate_y)
    msg = "corner_pin defines an explicit 3D perspective quad"
    with pytest.raises(ValidationError, match=msg):
        Transform(corner_pin=PIN_NORM, rotate_x=10.0)
    with pytest.raises(ValidationError, match=msg):
        Transform(corner_pin=PIN_NORM, rotate_y=-5.0)


def test_validator_rejects_animated_corner_pin_with_euler_tilt():
    content = valid_content()
    bg_clip = content.timeline.tracks[0].clips[0]
    bg_clip.object.transform = Transform(rotate_x=15.0)
    bg_clip.animations.append(
        Animation(
            animation_id="anim_pin_conflict",
            target_object_id=bg_clip.object.object_id,
            property="transform.corner_tl",
            keyframes=[
                Keyframe(at=0, value=(0.1, 0.1), easing=Easing(kind="linear")),
                Keyframe(at=90000, value=(0.2, 0.2), easing=Easing(kind="linear")),
            ],
        )
    )
    with pytest.raises(
        ContentValidationError, match="corner_pin defines an explicit 3D perspective quad"
    ):
        validate_content(content, SNAPSHOT_FACTS)


def test_corner_pin_accepts_percent_px_and_normalized_floats():
    # Explicit percentages
    pct_pin = (("25%", "10%"), ("75%", "15%"), ("80%", "90%"), ("20%", "85%"))
    _assert_pin_close(
        resolve_corner_pin(pct_pin, 1920, 1080),
        ((0.25, 0.10), (0.75, 0.15), (0.80, 0.90), (0.20, 0.85)),
    )

    # Explicit canvas pixels
    px_pin = (("480px", "108px"), ("1440px", "162px"), ("1536px", "972px"), ("384px", "918px"))
    _assert_pin_close(
        resolve_corner_pin(px_pin, 1920, 1080),
        ((0.25, 0.10), (0.75, 0.15), (0.80, 0.90), (0.20, 0.85)),
    )

    # Mixed px + % + normalized floats
    mixed = (("320px", "25%"), (0.75, "108px"), ("80%", 0.9), (0.2, "85%"))
    _assert_pin_close(
        resolve_corner_pin(mixed, 1280, 720),
        ((0.25, 0.25), (0.75, 0.15), (0.80, 0.90), (0.20, 0.85)),
    )

    # Bare out-of-range pixel numbers are rejected cleanly (never silently guessed)
    with pytest.raises(ValueError, match="append 'px'"):
        resolve_corner_pin(((320, 108), (1440, 162), (1536, 972), (384, 918)), 1920, 1080)

    # Tool-boundary args accept strings & normalized floats
    ins_pct = InsertVisualArgs(
        source_id=uuid4(), start_seconds=0.0, end_seconds=2.0, corner_pin=pct_pin
    )
    assert ins_pct.corner_pin == pct_pin
    upd_px = UpdateVisualArgs(clip_id="clp_bg", corner_pin=px_pin)
    assert upd_px.corner_pin == px_pin

    # Tool-boundary rejects corner_pin + rotate_x/rotate_y
    with pytest.raises(ValidationError, match="corner_pin defines an explicit 3D perspective quad"):
        InsertVisualArgs(
            source_id=uuid4(),
            start_seconds=0.0,
            end_seconds=2.0,
            corner_pin=pct_pin,
            rotate_y=12.0,
        )


@pytest.mark.asyncio
async def test_insert_and_edit_shape_and_program_support_3d_transform(monkeypatch):
    async def fake_audit(item):
        return {"sha256": sha256(item.source.encode()).hexdigest()}

    monkeypatch.setattr("app.chat.editor.audited_program", fake_audit)

    # 1. insert_shape with rotate_x/rotate_y/perspective, then edit_shape switching to corner_pin
    content = await _stage_track_items(
        None,
        None,
        valid_content(),
        [
            InsertShapeArgs(
                geometry={"shape": "rect", "fill": "#FF6B2B"},
                layout={"x": 100, "y": 100, "width": 320, "height": 180},
                start_seconds=0.0,
                end_seconds=2.0,
                rotate_x=15.0,
                rotate_y=-10.0,
                perspective=900.0,
            ),
            InsertShapeArgs(
                geometry={"shape": "ellipse", "fill": "#38BDF8"},
                layout={"x": 200, "y": 120, "width": 200, "height": 200},
                start_seconds=0.0,
                end_seconds=2.0,
                corner_pin=(("10%", "10%"), ("40%", "15%"), ("38%", "50%"), ("12%", "48%")),
            ),
        ],
        uuid4(),
    )
    shapes = [c for t in content.timeline.tracks for c in t.clips if c.object.kind == "shape"]
    assert len(shapes) == 2
    rect_clip = next(c for c in shapes if c.object.shape == "rect")
    ellipse_clip = next(c for c in shapes if c.object.shape == "ellipse")
    assert rect_clip.object.transform.rotate_x == 15.0
    assert rect_clip.object.transform.rotate_y == -10.0
    assert rect_clip.object.transform.perspective == 900.0
    _assert_pin_close(
        ellipse_clip.object.transform.corner_pin,
        ((0.10, 0.10), (0.40, 0.15), (0.38, 0.50), (0.12, 0.48)),
    )

    # Edit shape: cannot add corner_pin while existing rotate_x/rotate_y are non-zero
    with pytest.raises(ValueError, match="corner_pin defines an explicit 3D perspective quad"):
        await _stage_track_items(
            None,
            None,
            content,
            [EditShapeArgs(clip_id=rect_clip.clip_id, corner_pin=PIN_NORM)],
            uuid4(),
        )
    # Zeroing tilts and setting corner_pin succeeds
    px_quad = (("192px", "108px"), ("960px", "162px"), ("900px", "756px"), ("240px", "702px"))
    content = await _stage_track_items(
        None,
        None,
        content,
        [
            EditShapeArgs(
                clip_id=rect_clip.clip_id,
                rotate_x=0.0,
                rotate_y=0.0,
                corner_pin=px_quad,
            )
        ],
        uuid4(),
    )
    rect_after = next(
        c for t in content.timeline.tracks for c in t.clips if c.clip_id == rect_clip.clip_id
    )
    _assert_pin_close(
        rect_after.object.transform.corner_pin,
        (
            (192 / 1920, 108 / 1080),
            (960 / 1920, 162 / 1080),
            (900 / 1920, 756 / 1080),
            (240 / 1920, 702 / 1080),
        ),
    )

    # Clear corner_pin via edit_shape and apply tilt
    content = await _stage_track_items(
        None,
        None,
        content,
        [
            EditShapeArgs(
                clip_id=rect_clip.clip_id,
                clear_corner_pin=True,
                rotate_y=22.0,
                perspective=800.0,
            )
        ],
        uuid4(),
    )
    rect_tilted = next(
        c for t in content.timeline.tracks for c in t.clips if c.clip_id == rect_clip.clip_id
    )
    assert rect_tilted.object.transform.corner_pin is None
    assert rect_tilted.object.transform.rotate_y == 22.0
    assert rect_tilted.object.transform.perspective == 800.0

    # 2. insert_program with rotate_x/rotate_y/perspective and update with corner_pin
    prog_args = InsertProgramArgs(
        kind="html",
        source="export function render(){}",
        start_seconds=0.0,
        end_seconds=2.0,
        layer="below_captions",
        layout={"x": 100, "y": 100, "width": 400, "height": 220},
        rotate_x=12.0,
        rotate_y=-8.0,
        perspective=1000.0,
    )
    receipt = await _stage_program(content, prog_args, uuid4(), replay=False)
    prog_clip = next(
        c for t in content.timeline.tracks for c in t.clips if c.clip_id == receipt["clip_id"]
    )
    assert prog_clip.object.transform.rotate_x == 12.0
    assert prog_clip.object.transform.rotate_y == -8.0
    assert prog_clip.object.transform.perspective == 1000.0

    # Update program in place switching to corner_pin
    prog_pin_args = InsertProgramArgs(
        clip_id=receipt["clip_id"],
        source="export function render(){}",
        rotate_x=0.0,
        rotate_y=0.0,
        corner_pin=(("20%", "20%"), ("80%", "25%"), ("75%", "80%"), ("25%", "75%")),
    )
    await _stage_program(content, prog_pin_args, uuid4(), replay=False)
    _assert_pin_close(
        prog_clip.object.transform.corner_pin,
        ((0.20, 0.20), (0.80, 0.25), (0.75, 0.80), (0.25, 0.75)),
    )
    validate_content(content, SNAPSHOT_FACTS)


@pytest.mark.asyncio
async def test_update_visual_works_on_text_shape_and_program_clips(monkeypatch):
    async def fake_audit(item):
        return {"sha256": sha256(item.source.encode()).hexdigest()}

    monkeypatch.setattr("app.chat.editor.audited_program", fake_audit)
    content = await _stage_track_items(
        None,
        None,
        valid_content(),
        [
            InsertShapeArgs(
                geometry={"shape": "rect", "fill": "#FFFFFF"},
                layout={"x": 100, "y": 100, "width": 200, "height": 120},
                start_seconds=0.0,
                end_seconds=2.0,
            ),
            InsertTextArgs(
                text="Tilted Title",
                box={"x": 200, "y": 200, "width": 500, "height": 120},
                start_seconds=0.0,
                end_seconds=2.0,
                corner_pin=(("10%", "20%"), ("60%", "18%"), ("58%", "40%"), ("12%", "42%")),
            ),
        ],
        uuid4(),
    )
    prog_info = await _stage_program(
        content,
        InsertProgramArgs(
            kind="svg",
            source='export function render(){return "<circle r=4/>"}',
            start_seconds=0.0,
            end_seconds=2.0,
            layer="below_captions",
            layout={"x": 400, "y": 200, "width": 300, "height": 200},
        ),
        uuid4(),
        replay=False,
    )
    clips = {c.clip_id: c for t in content.timeline.tracks for c in t.clips}
    shape_clip = next(c for c in clips.values() if c.object.kind == "shape")
    text_clip = next(
        c for c in clips.values() if c.object.kind == "text" and c.object.text == "Tilted Title"
    )
    prog_clip = clips[prog_info["clip_id"]]
    _assert_pin_close(
        text_clip.object.transform.corner_pin,
        ((0.10, 0.20), (0.60, 0.18), (0.58, 0.40), (0.12, 0.42)),
    )

    # Update shared visual fields across TextObject, ShapeObject, and ProgramObject
    prog_px_pin = (("480px", "216px"), ("1440px", "270px"), ("1400px", "810px"), ("500px", "756px"))
    updated = await _stage_track_items(
        None,
        None,
        content,
        [
            UpdateVisualArgs(
                clip_id=text_clip.clip_id,
                clear_corner_pin=True,
                rotate_x=14.0,
                rotate_y=-6.0,
                perspective=950.0,
                opacity=0.85,
                blend_mode="screen",
                parent_clip_id="clp_bg",
                velocity_blur=0.45,
            ),
            UpdateVisualArgs(
                clip_id=shape_clip.clip_id,
                x=40.0,
                y=-20.0,
                scale=1.3,
                rotation=12.0,
                flip_x=True,
                opacity=0.7,
                parent_clip_id="clp_bg",
                velocity_blur=0.35,
            ),
            UpdateVisualArgs(
                clip_id=prog_clip.clip_id,
                corner_pin=prog_px_pin,
                scale=1.1,
                opacity=0.9,
                parent_clip_id="clp_bg",
                velocity_blur=0.5,
            ),
        ],
        uuid4(),
    )
    uclips = {c.clip_id: c for t in updated.timeline.tracks for c in t.clips}
    assert uclips[text_clip.clip_id].object.transform.rotate_x == 14.0
    assert uclips[text_clip.clip_id].object.transform.corner_pin is None
    assert uclips[text_clip.clip_id].object.opacity == 0.85
    assert uclips[text_clip.clip_id].parent_clip_id == "clp_bg"
    assert uclips[text_clip.clip_id].velocity_blur == 0.45

    assert uclips[shape_clip.clip_id].object.transform.scale == 1.3
    assert uclips[shape_clip.clip_id].object.transform.flip_x is True
    assert uclips[shape_clip.clip_id].parent_clip_id == "clp_bg"

    _assert_pin_close(
        uclips[prog_clip.clip_id].object.transform.corner_pin,
        (
            (480 / 1920, 216 / 1080),
            (1440 / 1920, 270 / 1080),
            (1400 / 1920, 810 / 1080),
            (500 / 1920, 756 / 1080),
        ),
    )
    assert uclips[prog_clip.clip_id].object.transform.scale == 1.1
    assert uclips[prog_clip.clip_id].velocity_blur == 0.5
    validate_content(updated, SNAPSHOT_FACTS)

    # Media-only fields remain cleanly rejected on non-media clips
    bad_media_patches = (
        {"fit": "contain"},
        {"glow_color": "#FF6B2B", "glow_px": 18.0},
        {"corner_radius": 12.0},
    )
    for bad_kwargs in bad_media_patches:
        with pytest.raises(ValueError):
            build_update_visual_ops(updated, uclips[text_clip.clip_id], **bad_kwargs)

    # edit_text standalone 3D patch works too
    after_edit_text = await _stage_track_items(
        None,
        None,
        updated,
        [
            EditTextArgs(
                scope="clip",
                clip_id=text_clip.clip_id,
                rotate_x=0.0,
                rotate_y=0.0,
                corner_pin=PIN_NORM,
            )
        ],
        uuid4(),
    )
    et_clip = next(
        c
        for t in after_edit_text.timeline.tracks
        for c in t.clips
        if c.clip_id == text_clip.clip_id
    )
    assert et_clip.object.transform.corner_pin == PIN_NORM


def test_visual_frame_contour_glow_roundtrip_and_compile_video_spec():
    sid = uuid4()
    digest = "b" * 64
    content = CompositionContent(
        settings=VersionSettings(width=1920, height=1080),
        sources=[SourceBinding(snapshot_id=sid, snapshot_digest=digest)],
        timeline=Timeline(tracks=[]),
    )
    facts = {
        sid: {
            "kind": "image",
            "digest": digest,
            "storage_key": "cutout.png",
            "duration_ticks": None,
            "meta": {"width": 512, "height": 512},
        }
    }
    bound = {sid: digest}

    # 1. insert_visual constructs VisualFrame even when ONLY glow_color + glow_px are supplied
    ops, _ = build_insert_visual_ops(
        content,
        source_id=sid,
        source_kind="image",
        source_digest=digest,
        source_meta={"width": 512, "height": 512},
        source_duration_ticks=None,
        identity="glow1",
        start_seconds=0.0,
        end_seconds=2.0,
        glow_color="#FF6B2B",
        glow_px=18.0,
    )
    content = apply_ops(content, ops, bound)
    clip = content.timeline.tracks[0].clips[0]
    assert clip.object.frame == VisualFrame(glow_color="#FF6B2B", glow_px=18.0)

    # 2. update_visual preserves glow while adding shadow, and updates glow cleanly
    upd_ops, _ = build_update_visual_ops(content, clip, shadow="soft", glow_px=24.0)
    content = apply_ops(content, upd_ops, bound)
    clip = content.timeline.tracks[0].clips[0]
    assert clip.object.frame.glow_color == "#FF6B2B"
    assert clip.object.frame.glow_px == 24.0
    assert clip.object.frame.shadow == "soft"

    validate_content(content, facts)

    # 3. compile_video_spec forwards glow_color and glow_px into compiled VideoSpec
    spec = compile_video_spec(
        content,
        facts,
        composition_id=COMP_ID,
        version_id=VER_ID,
        content_digest="c" * 64,
    )
    compiled_frame = spec["tracks"][0]["clips"][0]["object"]["frame"]
    assert compiled_frame["glow_color"] == "#FF6B2B"
    assert compiled_frame["glow_px"] == 24.0
    assert compiled_frame["shadow"] == "soft"


def test_camera_focus_clip_id_computes_exact_pan_and_validates_errors():
    content = valid_content()
    # Target visual clip at box=(1200, 180, 400, 200) with static transform offset=(40, -20)
    # Canvas is 1920x1080 -> center = (1200 + 40 + 200, 180 - 20 + 100) = (1440, 260)
    # Normalized focus = (1440 / 1920, 260 / 1080) = (0.75, 260/1080)
    target_clip = Clip(
        clip_id="clp_focus_card",
        range=TimeRange(start=0, end=180000),
        scene_id=None,
        source=None,
        object={
            "kind": "shape",
            "object_id": "obj_focus_card",
            "shape": "rect",
            "fill": "#FF6B2B",
            "layout": LayoutBox(x=1200, y=180, width=400, height=200),
            "transform": Transform(x=40.0, y=-20.0),
        },
        animations=[],
    )
    content.timeline.tracks.append(
        Track(track_id="trk_focus", kind="visual", role="overlay", order=5, clips=[target_clip])
    )
    audio_clip = Clip(
        clip_id="clp_audio_only",
        range=TimeRange(start=0, end=180000),
        scene_id=None,
        source=None,
        object=AudioObject(kind="audio", object_id="obj_audio_only"),
        animations=[],
    )
    content.timeline.tracks.append(
        Track(track_id="trk_aud_test", kind="audio", role="effect", order=9, clips=[audio_clip])
    )

    cam_args = SetCameraArgs(
        shots=[CameraShot(at_seconds=1.0, zoom=1.8, focus_clip_id="clp_focus_card")]
    )
    camera = build_camera_track(content, [s.model_dump() for s in cam_args.shots])
    pan_anim = next(a for a in camera.animations if a.property == "camera.pan")
    assert len(pan_anim.keyframes) == 2
    assert pan_anim.keyframes[0].value == (0.0, 0.0)
    expected_cx = 1440.0 / 1920.0
    expected_cy = 260.0 / 1080.0
    max_pan_x = (1.8 - 1.0) * 1920.0 / 2.0
    max_pan_y = (1.8 - 1.0) * 1080.0 / 2.0
    expected_pan = (
        max(-max_pan_x, min(max_pan_x, (0.5 - expected_cx) * 1920.0 * 1.8)),
        max(-max_pan_y, min(max_pan_y, (0.5 - expected_cy) * 1080.0 * 1.8)),
    )
    assert pan_anim.keyframes[1].value == pytest.approx(expected_pan)

    # Edge-safe pan clamp: zoom=1.0 with off-center focus_xy must stay (0, 0) so no black bar appears.
    neutral_cam = build_camera_track(
        content,
        [
            {"at_seconds": 0.0, "zoom": 1.0, "focus_xy": (0.5, 0.45)},
            {"at_seconds": 1.0, "zoom": 1.06, "focus_xy": (0.5, 0.45)},
        ],
    )
    neutral_pan = next(a for a in neutral_cam.animations if a.property == "camera.pan")
    assert neutral_pan.keyframes[0].value == pytest.approx((0.0, 0.0))
    assert neutral_pan.keyframes[1].value == pytest.approx((0.0, 0.03 * 1080.0))

    # Reject unknown focus_clip_id
    with pytest.raises(ValueError, match="was not found"):
        build_camera_track(
            content, [{"at_seconds": 1.0, "zoom": 1.5, "focus_clip_id": "clp_missing"}]
        )

    # Reject audio focus_clip_id
    with pytest.raises(ValueError, match="audio clip"):
        build_camera_track(
            content, [{"at_seconds": 1.0, "zoom": 1.5, "focus_clip_id": "clp_audio_only"}]
        )

    # Reject both focus_clip_id and focus_xy (both at Pydantic Arg level and builder level)
    with pytest.raises(ValidationError, match="either focus_xy or focus_clip_id"):
        CameraShot(
            at_seconds=1.0, zoom=1.5, focus_xy=(0.5, 0.5), focus_clip_id="clp_focus_card"
        )
    with pytest.raises(ValueError, match="either focus_xy or focus_clip_id"):
        build_camera_track(
            content,
            [
                {
                    "at_seconds": 1.0,
                    "zoom": 1.5,
                    "focus_xy": (0.5, 0.5),
                    "focus_clip_id": "clp_focus_card",
                }
            ],
        )
