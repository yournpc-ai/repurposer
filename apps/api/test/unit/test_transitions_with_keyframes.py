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
