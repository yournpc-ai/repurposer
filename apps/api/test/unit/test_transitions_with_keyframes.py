"""Unit tests confirming transitions compose cleanly with clip transform keyframes."""

from app.editing.schemas import (
    Animation,
    Clip,
    CompositionContent,
    Easing,
    Fps,
    ImageObject,
    Keyframe,
    LayoutBox,
    Timeline,
    TimeRange,
    Track,
    Transform,
    Transition,
    VersionSettings,
)
from app.editing.transitions import transition_windows


def _still_clip(clip_id: str, start: int, end: int, *, animated: bool = False) -> Clip:
    obj = ImageObject(
        kind="image",
        object_id=f"obj_{clip_id}",
        layout=LayoutBox(x=0, y=0, width=1920, height=1080),
        fit="cover",
        transform=Transform(scale=1.02 if animated else 1.0),
    )
    animations = (
        [
            Animation(
                animation_id=f"anim_{clip_id}",
                target_object_id=obj.object_id,
                property="transform.scale",
                keyframes=[
                    Keyframe(at=0, value=1.0, easing=Easing(kind="linear")),
                    Keyframe(at=end - start, value=1.08, easing=Easing(kind="linear")),
                ],
            )
        ]
        if animated
        else []
    )
    return Clip(
        clip_id=clip_id,
        range=TimeRange(start=start, end=end),
        object=obj,
        animations=animations,
    )


def test_transition_allows_ken_burns_scale_keyframes_and_transforms():
    settings = VersionSettings(width=1920, height=1080, fps=Fps(num=30, den=1), timebase=30)
    content = CompositionContent(
        settings=settings,
        timeline=Timeline(
            tracks=[
                Track(
                    track_id="main",
                    kind="visual",
                    role="main",
                    order=1,
                    clips=[
                        _still_clip("clip_a", 0, 90, animated=True),
                        _still_clip("clip_b", 90, 180, animated=True),
                    ],
                )
            ],
            transitions=[
                Transition(
                    transition_id="t1",
                    kind="iris_focus",
                    from_clip_id="clip_a",
                    to_clip_id="clip_b",
                    duration=12,
                )
            ],
        ),
    )
    windows = transition_windows(content, {})
    assert len(windows) == 1
    assert windows[0]["kind"] == "iris_focus"
    w0 = windows[0]
    assert (w0["start_frame"], w0["cut_frame"], w0["end_frame"]) == (84, 90, 96)


def test_insert_and_edit_text_support_custom_box_and_rotation():
    from app.editing.edits import apply_op_in_place
    from app.editing.revisions import edit_text_ops, insert_text_ops

    settings = VersionSettings(width=1080, height=1920, fps=Fps(num=30, den=1), timebase=30)
    content = CompositionContent(settings=settings, timeline=Timeline(tracks=[]))
    ops, _ = insert_text_ops(
        content,
        text="用美剧的方式打开我的一日vlog",
        start=0,
        end=90,
        clip_id="clp_txt_1",
        object_id="obj_txt_1",
        box=LayoutBox(x=162, y=153.6, width=756, height=230.4),
        rotation=-6.0,
    )
    for op in ops:
        apply_op_in_place(content, op, {})
    clip = content.timeline.tracks[0].clips[0]
    assert clip.object.layout.x == 162.0
    assert clip.object.layout.y == 153.6
    assert clip.object.transform.rotation == -6.0

    eops, _ = edit_text_ops(
        content,
        scope="clip",
        clip_id="clp_txt_1",
        box=LayoutBox(x=108, y=1382.4, width=864, height=288),
        rotation=4.5,
    )
    for op in eops:
        apply_op_in_place(content, op, {})
    updated = content.timeline.tracks[0].clips[0]
    assert updated.object.layout.x == 108.0
    assert updated.object.layout.y == 1382.4
    assert updated.object.transform.rotation == 4.5


def test_cross_track_visual_transition_validates_and_compiles():
    import hashlib
    from uuid import uuid4

    from app.editing.schemas import ProgramObject, ShapeObject
    from app.editing.validators import validate_content
    from app.editing.video_spec import compile_video_spec

    settings = VersionSettings(width=1920, height=1080, fps=Fps(num=30, den=1), timebase=30)
    src = "export function render(ctx){ ctx.root.innerHTML = '<div>act2</div>'; }"
    content = CompositionContent(
        settings=settings,
        timeline=Timeline(
            tracks=[
                Track(
                    track_id="trk_main",
                    kind="visual",
                    role="main",
                    order=0,
                    clips=[
                        Clip(
                            clip_id="clp_act1",
                            range=TimeRange(start=0, end=90),
                            object=ShapeObject(
                                kind="shape",
                                object_id="obj_act1",
                                shape="rect",
                                fill="#111111",
                                layout=LayoutBox(x=0, y=0, width=1920, height=1080),
                            ),
                        )
                    ],
                ),
                Track(
                    track_id="trk_overlay",
                    kind="visual",
                    role="overlay",
                    order=1,
                    clips=[
                        Clip(
                            clip_id="clp_act2",
                            range=TimeRange(start=90, end=180),
                            object=ProgramObject(
                                kind="program",
                                object_id="obj_act2",
                                program_kind="html",
                                source=src,
                                sha256=hashlib.sha256(src.encode()).hexdigest(),
                                layout=LayoutBox(x=0, y=0, width=1920, height=1080),
                            ),
                        )
                    ],
                ),
            ],
            transitions=[
                Transition(
                    transition_id="trn_cross_track",
                    from_clip_id="clp_act1",
                    to_clip_id="clp_act2",
                    kind="luma_fade",
                    duration=12,
                )
            ],
        ),
    )
    validate_content(content, {})
    windows = transition_windows(content, {})
    assert len(windows) == 1
    w0 = windows[0]
    assert (w0["start_frame"], w0["cut_frame"], w0["end_frame"]) == (84, 90, 96)

    spec = compile_video_spec(
        content,
        snapshots={},
        composition_id=uuid4(),
        version_id=uuid4(),
        content_digest="a" * 64,
    )
    assert len(spec["transitions"]) == 1
    assert spec["transitions"][0]["kind"] == "luma_fade"
    by_id = {c["clip_id"]: c for t in spec["tracks"] for c in t["clips"]}
    assert by_id["clp_act1"]["end_frame"] == 96
    assert by_id["clp_act2"]["start_frame"] == 84
