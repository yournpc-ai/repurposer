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
    assert (windows[0]["start_frame"], windows[0]["cut_frame"], windows[0]["end_frame"]) == (84, 90, 96)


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
        box={"x": 0.15, "y": 0.08, "width": 0.7, "height": 0.12},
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
        box={"x": 0.1, "y": 0.72, "width": 0.8, "height": 0.15},
        rotation=4.5,
    )
    for op in eops:
        apply_op_in_place(content, op, {})
    updated = content.timeline.tracks[0].clips[0]
    assert updated.object.layout.x == 108.0
    assert updated.object.layout.y == 1382.4
    assert updated.object.transform.rotation == 4.5
