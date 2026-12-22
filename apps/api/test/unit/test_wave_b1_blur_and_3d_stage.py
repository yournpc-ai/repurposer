"""Wave B1 (Part 1): universal blur_px + true 3D cinema stage (transform.z, camera.z, pan_px)."""

from __future__ import annotations

from uuid import UUID, uuid4

import pytest
from pydantic import ValidationError

from app.chat.editor import (
    CameraShot,
    EditTextArgs,
    InsertProgramArgs,
    InsertTextArgs,
    InsertVisualArgs,
    UpdateVisualArgs,
)
from app.editing.advanced_ops import (
    build_camera_track,
    build_insert_visual_ops,
    build_update_visual_ops,
)
from app.editing.edits import apply_op_in_place
from app.editing.revisions import edit_text_ops, insert_text_ops
from app.editing.schemas import (
    Animation,
    Clip,
    CompositionContent,
    Easing,
    Fps,
    ImageObject,
    Keyframe,
    LayoutBox,
    ProgramObject,
    TextObject,
    TextStyle,
    TimeRange,
    Track,
    Transform,
    VersionSettings,
    VideoObject,
)
from app.editing.timing import DEFAULT_TIMEBASE, seconds_to_ticks
from app.editing.validators import ContentValidationError, validate_content
from app.editing.video_spec import compile_video_spec


def _base_content(width: int = 1920, height: int = 1080) -> CompositionContent:
    return CompositionContent(
        settings=VersionSettings(
            width=width,
            height=height,
            fps=Fps(num=30, den=1),
            timebase=DEFAULT_TIMEBASE,
            background="#000000",
        )
    )


def _image_snapshot() -> tuple[UUID, dict]:
    sid = uuid4()
    digest = "a" * 64
    return sid, {
        "kind": "image",
        "digest": digest,
        "storage_key": "img/test.png",
        "meta": {"width": 1280, "height": 720},
        "duration_ticks": None,
    }


def test_universal_blur_px_schemas_and_compiler() -> None:
    content = _base_content()
    sid, snap = _image_snapshot()
    ops, _ = build_insert_visual_ops(
        content,
        source_id=sid,
        source_kind="image",
        source_digest=snap["digest"],
        source_meta=snap["meta"],
        source_duration_ticks=None,
        identity="blur_img_0001",
        start_seconds=0.0,
        end_seconds=2.0,
        blur_px=12.5,
        z=-350.0,
    )
    for op in ops:
        apply_op_in_place(content, op, {sid: snap["digest"]})

    # Text with blur_px and z
    t_ops, _ = insert_text_ops(
        content,
        text="Depth title",
        start=0,
        end=seconds_to_ticks(2.0, DEFAULT_TIMEBASE),
        clip_id="txt_blur",
        object_id="obj_txt_blur",
        blur_px=6.0,
        z=180.0,
    )
    for op in t_ops:
        apply_op_in_place(content, op, {})

    # Program with blur_px and z
    prog_clip = Clip(
        clip_id="prog_blur",
        range=TimeRange(start=0, end=seconds_to_ticks(2.0, DEFAULT_TIMEBASE)),
        object=ProgramObject(
            kind="program",
            object_id="obj_prog_blur",
            source="export function render(){return ''}",
            sha256="b" * 64,
            layout=LayoutBox(x=0, y=0, width=400, height=300),
            transform=Transform(z=220.0),
            blur_px=8.0,
        ),
        animations=[
            Animation(
                animation_id="anim_blur",
                target_object_id="obj_prog_blur",
                property="filter.blur",
                keyframes=[
                    Keyframe(at=0, value=0.0, easing=Easing(kind="linear")),
                    Keyframe(at=seconds_to_ticks(1.0, DEFAULT_TIMEBASE), value=18.0, easing=Easing(kind="linear")),
                ],
            ),
            Animation(
                animation_id="anim_tz",
                target_object_id="obj_prog_blur",
                property="transform.z",
                keyframes=[
                    Keyframe(at=0, value=-400.0, easing=Easing(kind="linear")),
                    Keyframe(at=seconds_to_ticks(1.0, DEFAULT_TIMEBASE), value=250.0, easing=Easing(kind="linear")),
                ],
            ),
        ],
    )
    content.timeline.tracks.append(
        Track(track_id="trk_prog", kind="visual", role="overlay", order=2, clips=[prog_clip])
    )

    validate_content(content, {sid: snap})
    spec = compile_video_spec(
        content,
        {sid: snap},
        composition_id=uuid4(),
        version_id=uuid4(),
        content_digest="c" * 64,
    )
    compiled_objs = {
        c["object"]["object_id"]: c["object"]
        for t in spec["tracks"]
        for c in t["clips"]
    }
    img_obj = compiled_objs["obj_blur_img_000"]
    assert img_obj["blur_px"] == 12.5
    assert img_obj["transform"]["z"] == -350.0

    txt_obj = compiled_objs["obj_txt_blur"]
    assert txt_obj["blur_px"] == 6.0
    assert txt_obj["transform"]["z"] == 180.0

    prog_obj = compiled_objs["obj_prog_blur"]
    assert prog_obj["blur_px"] == 8.0
    assert prog_obj["transform"]["z"] == 220.0

    # VideoObject accepts blur_px and rejects out-of-range values
    vid = VideoObject(
        kind="video",
        object_id="vid_1",
        layout=LayoutBox(x=0, y=0, width=100, height=100),
        blur_px=15.0,
    )
    assert vid.blur_px == 15.0
    with pytest.raises(ValidationError):
        ImageObject(
            kind="image",
            object_id="bad_blur",
            layout=LayoutBox(x=0, y=0, width=100, height=100),
            blur_px=65.0,
        )
    with pytest.raises(ValidationError):
        Transform(z=12000.0)


def test_update_visual_and_edit_text_patch_and_clear_blur_and_z() -> None:
    content = _base_content()
    sid, snap = _image_snapshot()
    ops, _ = build_insert_visual_ops(
        content,
        source_id=sid,
        source_kind="image",
        source_digest=snap["digest"],
        source_meta=snap["meta"],
        source_duration_ticks=None,
        identity="upd_img_0001",
        start_seconds=0.0,
        end_seconds=2.0,
    )
    for op in ops:
        apply_op_in_place(content, op, {sid: snap["digest"]})
    clip = content.timeline.tracks[0].clips[0]

    u_ops, u_meta = build_update_visual_ops(content, clip, blur_px=9.0, z=-250.0)
    assert "blur_px" in u_meta["updated_fields"]
    assert "transform" in u_meta["updated_fields"]
    for op in u_ops:
        apply_op_in_place(content, op, {})
    updated = content.timeline.tracks[0].clips[0]
    assert updated.object.blur_px == 9.0
    assert updated.object.transform.z == -250.0

    # blur_px=0 clears blur_px back to None
    clear_ops, _ = build_update_visual_ops(content, updated, blur_px=0.0, z=0.0)
    for op in clear_ops:
        apply_op_in_place(content, op, {})
    cleared = content.timeline.tracks[0].clips[0]
    assert cleared.object.blur_px is None
    assert cleared.object.transform.z == 0.0

    # Text blur_px patch + clear
    t_ops, _ = insert_text_ops(
        content,
        text="Hello",
        start=0,
        end=seconds_to_ticks(1.0, DEFAULT_TIMEBASE),
        clip_id="txt_u",
        object_id="obj_txt_u",
    )
    for op in t_ops:
        apply_op_in_place(content, op, {})
    e_ops, _ = edit_text_ops(content, scope="clip", clip_id="txt_u", blur_px=4.5)
    for op in e_ops:
        apply_op_in_place(content, op, {})
    txt = next(c for t in content.timeline.tracks for c in t.clips if c.clip_id == "txt_u")
    assert txt.object.blur_px == 4.5
    e_clear, _ = edit_text_ops(content, scope="clip", clip_id="txt_u", blur_px=0.0)
    for op in e_clear:
        apply_op_in_place(content, op, {})
    txt2 = next(c for t in content.timeline.tracks for c in t.clips if c.clip_id == "txt_u")
    assert txt2.object.blur_px is None


def test_camera_flat_2d_clamps_pan_while_3d_stage_allows_camera_z_and_unclamped_pan() -> None:
    # 1) Flat 2D composition: zoom=1.0 clamps focus_xy != 0.5 to (0, 0) and omits camera.z
    flat = _base_content(1000, 500)
    flat_cam = build_camera_track(
        flat,
        [{"at_seconds": 0.0, "zoom": 1.0, "focus_xy": (0.9, 0.1)}],
    )
    flat_props = {a.property for a in flat_cam.animations}
    assert "camera.z" not in flat_props
    pan_anim = next(a for a in flat_cam.animations if a.property == "camera.pan")
    assert pan_anim.keyframes[0].value == (0.0, 0.0)

    # 2) 3D camera dolly with z != 0 and unclamped focus_xy / pan_px
    cam_3d = build_camera_track(
        flat,
        [
            {"at_seconds": 0.0, "z": 0.0, "pan_px": (0.0, 0.0)},
            {"at_seconds": 1.5, "z": 400.0, "pan_px": (620.0, -240.0)},
            {"at_seconds": 3.0, "z": -150.0, "focus_xy": (0.9, 0.1), "zoom": 1.0},
        ],
    )
    props_3d = {a.property for a in cam_3d.animations}
    assert "camera.z" in props_3d
    z_anim = next(a for a in cam_3d.animations if a.property == "camera.z")
    assert [k.value for k in z_anim.keyframes] == [0.0, 400.0, -150.0]
    pan_3d = next(a for a in cam_3d.animations if a.property == "camera.pan")
    assert pan_3d.keyframes[1].value == (620.0, -240.0)
    assert pan_3d.keyframes[2].value == pytest.approx((-400.0, 200.0))

    # 3) Clip with transform.z != 0 unlocks unclamped focus_xy even when shot omits z
    depth_content = _base_content(1000, 500)
    depth_content.timeline.tracks.append(
        Track(
            track_id="trk_d",
            kind="visual",
            role="title",
            order=0,
            clips=[
                Clip(
                    clip_id="t_far",
                    range=TimeRange(start=0, end=seconds_to_ticks(2.0, DEFAULT_TIMEBASE)),
                    object=TextObject(
                        kind="text",
                        object_id="obj_far",
                        text="Far",
                        layout=LayoutBox(x=0, y=0, width=200, height=100),
                        style=TextStyle(font_size=40, color="#FFFFFF"),
                        transform=Transform(z=-500.0),
                    ),
                )
            ],
        )
    )
    unlocked_cam = build_camera_track(
        depth_content,
        [{"at_seconds": 0.0, "zoom": 1.0, "focus_xy": (0.8, 0.5)}],
    )
    pan_unlocked = next(a for a in unlocked_cam.animations if a.property == "camera.pan")
    assert pan_unlocked.keyframes[0].value == pytest.approx((-300.0, 0.0))


def test_editor_arg_models_expose_blur_px_z_and_pan_px() -> None:
    ins = InsertVisualArgs(
        source_id=uuid4(),
        start_seconds=0,
        end_seconds=2,
        blur_px=10.0,
        z=-400.0,
    )
    assert ins.blur_px == 10.0 and ins.z == -400.0
    upd = UpdateVisualArgs(clip_id="c1", blur_px=5.0, z=120.0)
    assert upd.blur_px == 5.0 and upd.z == 120.0
    prog = InsertProgramArgs(source="export function render(){return ''}", blur_px=4.0, z=80.0)
    assert prog.blur_px == 4.0 and prog.z == 80.0
    txt = InsertTextArgs(text="Hi", start_seconds=0, end_seconds=1, blur_px=3.0, z=-100.0)
    assert txt.blur_px == 3.0 and txt.z == -100.0
    etxt = EditTextArgs(scope="clip", clip_id="c1", blur_px=2.0, z=50.0)
    assert etxt.blur_px == 2.0 and etxt.z == 50.0

    # CameraShot accepts z & pan_px and rejects conflicting focus fields
    shot = CameraShot(at_seconds=1.0, z=300.0, pan_px=(200.0, -50.0))
    assert shot.z == 300.0 and shot.pan_px == (200.0, -50.0)
    with pytest.raises(ValidationError):
        CameraShot(at_seconds=1.0, pan_px=(100.0, 0.0), focus_xy=(0.5, 0.5))
    with pytest.raises(ValidationError):
        CameraShot(at_seconds=1.0, pan_px=(100.0, 0.0), focus_clip_id="c1")


def test_transform_z_out_of_range_rejected_by_validator() -> None:
    content = _base_content()
    clip = Clip(
        clip_id="c_bad_z",
        range=TimeRange(start=0, end=seconds_to_ticks(2.0, DEFAULT_TIMEBASE)),
        object=TextObject(
            kind="text",
            object_id="obj_bad_z",
            text="Bad Z",
            layout=LayoutBox(x=0, y=0, width=200, height=100),
            style=TextStyle(font_size=40, color="#FFFFFF"),
        ),
        animations=[
            Animation(
                animation_id="anim_bad_z",
                target_object_id="obj_bad_z",
                property="transform.z",
                keyframes=[Keyframe(at=0, value=15000.0, easing=Easing(kind="linear"))],
            )
        ],
    )
    content.timeline.tracks.append(
        Track(track_id="trk_bad", kind="visual", role="title", order=0, clips=[clip])
    )
    with pytest.raises(ContentValidationError, match="transform.z"):
        validate_content(content, {})
