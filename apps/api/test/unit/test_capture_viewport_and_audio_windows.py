from __future__ import annotations

from uuid import uuid4

from app.editing.schemas import (
    AudioObject,
    Clip,
    CompositionContent,
    Fps,
    TimeRange,
    Timeline,
    Track,
    VersionSettings,
)
from app.editing.storyboard import storyboard_payload
from app.models.schemas import PrepareVideoMaterialsArgs, WebCaptureViewport
from app.tools.research.capture import CaptureViewport, _choose_stops


def test_prepare_video_materials_accepts_arbitrary_viewport():
    for w, h in ((640, 1138), (1080, 1080), (1200, 900), (1440, 810), (390, 844)):
        args = PrepareVideoMaterialsArgs(
            material_urls=["https://example.com"],
            viewport=WebCaptureViewport(width=w, height=h),
        )
        assert args.viewport is not None
        assert (args.viewport.width, args.viewport.height) == (w, h)
        cap_vp = CaptureViewport(width=w, height=h)
        assert (cap_vp.width, cap_vp.height) == (w, h)


def test_choose_stops_scales_with_viewport_height():
    anchors = [
        {"y": 700, "text": "Hero"},
        {"y": 1400, "text": "Features"},
        {"y": 2800, "text": "Pricing"},
    ]
    portrait_stops = _choose_stops(anchors, page_height=4500, viewport_height=1138)
    assert portrait_stops[0] == (0, "(top)")
    assert any(y == 700 for y, _ in portrait_stops)
    assert any(y == 1400 for y, _ in portrait_stops)


def test_storyboard_payload_emits_exact_audio_windows():
    tb = 1000
    content = CompositionContent(
        settings=VersionSettings(
            width=1080,
            height=1920,
            fps=Fps(num=30, den=1),
            timebase=tb,
            background="#000000",
        ),
        timeline=Timeline(
            tracks=[
                Track(
                    track_id="trk_voice",
                    kind="audio",
                    order=0,
                    role="dialogue",
                    clips=[
                        Clip(
                            clip_id="clp_v1",
                            range=TimeRange(start=0, end=2800),
                            object=AudioObject(kind="audio", object_id="obj_v1"),
                        ),
                    ],
                ),
                Track(
                    track_id="trk_music",
                    kind="audio",
                    order=1,
                    role="music",
                    clips=[
                        Clip(
                            clip_id="clp_m1",
                            range=TimeRange(start=3000, end=23000),
                            object=AudioObject(kind="audio", object_id="obj_m1"),
                        ),
                    ],
                ),
                Track(
                    track_id="trk_sfx",
                    kind="audio",
                    order=2,
                    role="effect",
                    clips=[
                        Clip(
                            clip_id="clp_s1",
                            range=TimeRange(start=3500, end=3750),
                            object=AudioObject(kind="audio", object_id="obj_s1"),
                        ),
                        Clip(
                            clip_id="clp_s2",
                            range=TimeRange(start=5400, end=5650),
                            object=AudioObject(kind="audio", object_id="obj_s2"),
                        ),
                    ],
                ),
            ]
        ),
    )
    payload = storyboard_payload(
        content,
        composition_id=uuid4(),
        version_id=uuid4(),
        version=1,
        content_digest="abc",
    )
    windows = payload["audio_windows"]
    assert windows["voice"] == [[0.0, 2.8]]
    assert windows["music"] == [[3.0, 23.0]]
    assert windows["sfx"] == [[3.5, 3.75], [5.4, 5.65]]
