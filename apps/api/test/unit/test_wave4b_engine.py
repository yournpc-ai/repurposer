"""Wave 4B-1 Engine tests: ProgramObject.video_slots & preview() deterministic visual readchecks."""

from __future__ import annotations

import base64
import io
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from PIL import Image, ImageDraw
from pydantic import ValidationError

from app.editing.schemas import (
    Clip,
    LayoutBox,
    ProgramObject,
    ProgramVideoSlot,
    SourceBinding,
    TimeRange,
    Track,
)
from app.editing.timing import SOURCE_TIMEBASE
from app.editing.validators import ContentValidationError, validate_content
from app.editing.video_spec import CompileError, compile_video_spec
from app.tools.video import preview
from app.tools.video.preview import (
    _layout_checks,
    composition_diagnostics,
    pixel_readchecks,
)
from app.tools.video.programs import ProgramArgs, ProgramVideoSlotArg
from test.support.composition_fixtures import (
    FOUR_S_TICKS,
    IMG_SNAPSHOT,
    SNAPSHOT_FACTS,
    valid_content,
)

COMP_ID = UUID("33333333-3333-3333-3333-333333333333")
VER_ID = UUID("44444444-4444-4444-4444-444444444444")
VID_SNAPSHOT_A = UUID("55555555-5555-5555-5555-555555555555")
VID_DIGEST_A = "d" * 64
VID_SNAPSHOT_B = UUID("66666666-6666-6666-6666-666666666666")
VID_DIGEST_B = "e" * 64
PROG_SHA = "1" * 64


def _snapshots_with_videos() -> dict[UUID, dict]:
    return {
        **SNAPSHOT_FACTS,
        VID_SNAPSHOT_A: {
            "digest": VID_DIGEST_A,
            "kind": "video",
            "duration_ticks": FOUR_S_TICKS,
            "owner_id": uuid4(),
            "storage_key": "snapshots/screen_a.mp4",
        },
        VID_SNAPSHOT_B: {
            "digest": VID_DIGEST_B,
            "kind": "video",
            "duration_ticks": FOUR_S_TICKS,
            "owner_id": uuid4(),
            "storage_key": "snapshots/screen_b.mp4",
        },
    }


def _program_clip(video_slots: list[ProgramVideoSlot]) -> Clip:
    return Clip(
        clip_id="clp_prog",
        range=TimeRange(start=0, end=2 * SOURCE_TIMEBASE),
        scene_id="scn_open",
        source=None,
        object=ProgramObject(
            kind="program",
            object_id="obj_prog",
            program_kind="html",
            source=(
                'export function render() { return "<div data-video-slot=\\"screen\\"></div>"; }'
            ),
            sha256=PROG_SHA,
            video_slots=video_slots,
            layout=LayoutBox(x=0, y=0, width=1920, height=1080),
        ),
        animations=[],
    )


def _png_bytes(img: Image.Image) -> bytes:
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _solid_image(color: tuple[int, int, int], size: tuple[int, int] = (64, 36)) -> Image.Image:
    return Image.new("RGB", size, color)


def _textured_image(offset: int = 0, size: tuple[int, int] = (64, 36)) -> Image.Image:
    img = Image.new("RGB", size, (12, 16, 24))
    draw = ImageDraw.Draw(img)
    draw.rectangle([4 + offset, 4, 28 + offset, 30], fill=(240, 80, 40))
    draw.ellipse([32, 6, 58, 32], fill=(40, 210, 255))
    return img


# ---------------------------------------------------------------------------
# Part A: ProgramObject.video_slots schema, validation & compilation
# ---------------------------------------------------------------------------


def test_program_video_slot_schema_validates_bounds_and_name():
    slot = ProgramVideoSlot(name="screen_1", source_id=VID_SNAPSHOT_A)
    assert slot.start_seconds == 0.0
    assert slot.end_seconds is None
    assert slot.playback_rate == 1.0
    assert slot.loop is False

    # Invalid names
    for bad_name in ("", "bad name", "slot.1", "a" * 33):
        with pytest.raises(ValidationError):
            ProgramVideoSlot(name=bad_name, source_id=VID_SNAPSHOT_A)

    # Invalid bounds: end_seconds <= start_seconds
    with pytest.raises(ValidationError, match="end_seconds"):
        ProgramVideoSlot(
            name="screen", source_id=VID_SNAPSHOT_A, start_seconds=2.0, end_seconds=2.0
        )
    with pytest.raises(ValidationError, match="end_seconds"):
        ProgramVideoSlot(
            name="screen", source_id=VID_SNAPSHOT_A, start_seconds=3.0, end_seconds=1.5
        )

    # Invalid playback_rate
    with pytest.raises(ValidationError):
        ProgramVideoSlot(name="screen", source_id=VID_SNAPSHOT_A, playback_rate=0.0)
    with pytest.raises(ValidationError):
        ProgramVideoSlot(name="screen", source_id=VID_SNAPSHOT_A, playback_rate=9.0)

    # Empty video_slots omitted on dump
    prog_empty = ProgramObject(
        kind="program",
        object_id="obj_empty",
        program_kind="html",
        source="export function render() {}",
        sha256=PROG_SHA,
        layout=LayoutBox(x=0, y=0, width=100, height=100),
    )
    assert "video_slots" not in prog_empty.model_dump(mode="json")

    # Max length 6 enforced
    with pytest.raises(ValidationError):
        ProgramObject(
            kind="program",
            object_id="obj_too_many",
            program_kind="html",
            source="export function render() {}",
            sha256=PROG_SHA,
            video_slots=[
                ProgramVideoSlot(name=f"s{i}", source_id=VID_SNAPSHOT_A) for i in range(7)
            ],
            layout=LayoutBox(x=0, y=0, width=100, height=100),
        )

    # ProgramArgs mirrors ProgramVideoSlotArg
    args = ProgramArgs(
        start_seconds=0.0,
        end_seconds=2.0,
        kind="html",
        video_slots=[
            ProgramVideoSlotArg(
                name="demo",
                source_id=VID_SNAPSHOT_A,
                start_seconds=0.5,
                end_seconds=2.5,
                playback_rate=1.5,
                loop=True,
            )
        ],
        source="export function render() {}",
    )
    assert len(args.video_slots or []) == 1
    assert args.video_slots[0].name == "demo"
    with pytest.raises(ValidationError, match="end_seconds"):
        ProgramVideoSlotArg(
            name="bad", source_id=VID_SNAPSHOT_A, start_seconds=2.0, end_seconds=1.0
        )


def test_validate_content_checks_program_video_slots_uniqueness_and_kind():
    snaps = _snapshots_with_videos()
    content = valid_content()
    content.sources.append(SourceBinding(snapshot_id=VID_SNAPSHOT_A, snapshot_digest=VID_DIGEST_A))
    content.sources.append(SourceBinding(snapshot_id=VID_SNAPSHOT_B, snapshot_digest=VID_DIGEST_B))
    content.timeline.tracks.append(
        Track(
            track_id="trk_prog",
            kind="visual",
            role="overlay",
            order=2,
            clips=[
                _program_clip([
                    ProgramVideoSlot(
                        name="primary",
                        source_id=VID_SNAPSHOT_A,
                        start_seconds=0.25,
                        end_seconds=2.0,
                    ),
                    ProgramVideoSlot(name="pip", source_id=VID_SNAPSHOT_B, loop=True),
                ])
            ],
        )
    )
    validate_content(content, snaps)

    # Duplicate slot names fail
    dup_content = content.model_copy(deep=True)
    dup_content.timeline.tracks[-1].clips[0].object.video_slots[1].name = "primary"
    with pytest.raises(ContentValidationError, match="duplicate program video_slot name"):
        validate_content(dup_content, snaps)

    # Missing snapshot fails
    missing_content = content.model_copy(deep=True)
    missing_content.timeline.tracks[-1].clips[0].object.video_slots[0].source_id = uuid4()
    with pytest.raises(ContentValidationError, match="does not exist"):
        validate_content(missing_content, snaps)

    # Non-video snapshot (image) fails
    wrong_kind_content = content.model_copy(deep=True)
    wrong_kind_content.timeline.tracks[-1].clips[0].object.video_slots[0].source_id = IMG_SNAPSHOT
    with pytest.raises(ContentValidationError, match="requires a video snapshot"):
        validate_content(wrong_kind_content, snaps)


def test_compile_video_spec_compiles_program_video_slots():
    snaps = _snapshots_with_videos()
    content = valid_content()
    content.sources.append(SourceBinding(snapshot_id=VID_SNAPSHOT_A, snapshot_digest=VID_DIGEST_A))
    content.sources.append(SourceBinding(snapshot_id=VID_SNAPSHOT_B, snapshot_digest=VID_DIGEST_B))
    content.timeline.tracks.append(
        Track(
            track_id="trk_prog",
            kind="visual",
            role="overlay",
            order=2,
            clips=[
                _program_clip([
                    ProgramVideoSlot(
                        name="screen",
                        source_id=VID_SNAPSHOT_A,
                        start_seconds=0.5,
                        end_seconds=2.5,
                        playback_rate=2.0,
                        loop=True,
                    ),
                    ProgramVideoSlot(
                        name="ambient",
                        source_id=VID_SNAPSHOT_B,
                        start_seconds=1.0,
                    ),
                ])
            ],
        )
    )

    spec = compile_video_spec(
        content,
        snaps,
        composition_id=COMP_ID,
        version_id=VER_ID,
        content_digest="c" * 64,
    )
    prog_clip = next(
        clip
        for track in spec["tracks"]
        for clip in track["clips"]
        if clip["clip_id"] == "clp_prog"
    )
    slots = prog_clip["object"]["video_slots"]
    assert slots == [
        {
            "name": "screen",
            "url": "snapshots/screen_a.mp4",
            "digest": VID_DIGEST_A,
            "start_frame": 30,
            "end_frame": 150,
            "playback_rate": 2.0,
            "loop": True,
        },
        {
            "name": "ambient",
            "url": "snapshots/screen_b.mp4",
            "digest": VID_DIGEST_B,
            "start_frame": 60,
            "playback_rate": 1.0,
            "loop": False,
        },
    ]

    # Non-video snapshot raises CompileError
    bad_content = content.model_copy(deep=True)
    bad_content.timeline.tracks[-1].clips[0].object.video_slots[0].source_id = IMG_SNAPSHOT
    with pytest.raises(CompileError, match="unresolved video snapshot"):
        compile_video_spec(
            bad_content,
            snaps,
            composition_id=COMP_ID,
            version_id=VER_ID,
            content_digest="c" * 64,
        )


# ---------------------------------------------------------------------------
# Part B: preview() Deterministic Visual Readcheck
# ---------------------------------------------------------------------------


def test_layout_checks_flags_text_box_overflow_for_cjk_latin_newlines_and_padding():
    def _text_spec(
        text: str,
        *,
        box_w: float,
        box_h: float,
        font_size: int = 48,
        style_extra: dict | None = None,
    ):
        style = {"font_size": font_size, "line_height": 1.2, **(style_extra or {})}
        return {
            "width": 1920,
            "height": 1080,
            "tracks": [
                {
                    "kind": "visual",
                    "role": "title",
                    "clips": [
                        {
                            "clip_id": "t1",
                            "start_frame": 0,
                            "end_frame": 60,
                            "object": {
                                "kind": "text",
                                "text": text,
                                "layout": {"x": 100, "y": 100, "width": box_w, "height": box_h},
                                "style": style,
                            },
                        }
                    ],
                }
            ],
        }

    # Fits cleanly -> no text_box_overflow
    ok_checks = _layout_checks(_text_spec("Short title", box_w=800, box_h=90, font_size=48))
    assert not [c for c in ok_checks if c["kind"] == "text_box_overflow"]

    # Wrapped Latin paragraph overflows short box
    latin_overflow = [
        c
        for c in _layout_checks(
            _text_spec(
                "This is a long editorial headline that wraps across multiple lines inside "
                "a compact box.",
                box_w=420,
                box_h=100,
                font_size=48,
            )
        )
        if c["kind"] == "text_box_overflow"
    ]
    assert len(latin_overflow) == 1
    assert latin_overflow[0]["clip_id"] == "t1"
    assert latin_overflow[0]["frames"] == [0, 60]
    assert latin_overflow[0]["estimated_height_px"] > latin_overflow[0]["box_height_px"]
    assert "hint" in latin_overflow[0]

    # CJK characters (~1.0 * font_size) overflow narrow box even with modest char count
    cjk_overflow = [
        c
        for c in _layout_checks(
            _text_spec(
                "人工智能正在重塑视频剪辑与视觉设计工作流效率",
                box_w=300,
                box_h=120,
                font_size=48,
            )
        )
        if c["kind"] == "text_box_overflow"
    ]
    assert len(cjk_overflow) == 1
    assert cjk_overflow[0]["estimated_height_px"] > 120 * 1.15

    # Explicit newline breaks overflow single-line height
    newline_overflow = [
        c
        for c in _layout_checks(
            _text_spec("Line 1\nLine 2\nLine 3", box_w=900, box_h=90, font_size=48)
        )
        if c["kind"] == "text_box_overflow"
    ]
    assert len(newline_overflow) == 1

    # Pill background padding shrinks usable width & adds vertical padding
    padded_overflow = [
        c
        for c in _layout_checks(
            _text_spec(
                "Breaking update today",
                box_w=420,
                box_h=72,
                font_size=40,
                style_extra={
                    "background": "#111111",
                    "background_mode": "pill",
                    "background_padding": [80, 24],
                },
            )
        )
        if c["kind"] == "text_box_overflow"
    ]
    assert len(padded_overflow) == 1


def test_pixel_readchecks_blank_frame_detection():
    spec = {
        "width": 1920,
        "height": 1080,
        "fps": {"num": 30, "den": 1},
        "duration_frames": 90,
        "tracks": [
            {
                "kind": "visual",
                "role": "main",
                "clips": [
                    {
                        "clip_id": "bg_backdrop",
                        "start_frame": 0,
                        "end_frame": 90,
                        "object": {
                            "kind": "shape",
                            "shape": "rect",
                            "stroke_width": 0,
                            "layout": {"x": 0, "y": 0, "width": 1920, "height": 1080},
                            "opacity": 1.0,
                        },
                    },
                    {
                        "clip_id": "hero_title",
                        "start_frame": 30,
                        "end_frame": 60,
                        "object": {
                            "kind": "text",
                            "text": "Launch",
                            "layout": {"x": 200, "y": 400, "width": 800, "height": 120},
                            "opacity": 1.0,
                        },
                    },
                ],
            }
        ],
    }

    frames = [
        (_solid_image((10, 10, 12)), 0.0, 0),  # Only solid backdrop active -> NOT flagged
        (_solid_image((10, 10, 12)), 1.5, 45),  # hero_title active, uniform frame -> FLAGGED
        (_textured_image(0), 1.8, 54),  # hero_title active, real visual content -> NOT flagged
    ]
    checks = pixel_readchecks(frames, spec)
    blank = [c for c in checks if c["kind"] == "blank_frame"]
    assert len(blank) == 1
    assert blank[0]["frame"] == 45
    assert blank[0]["seconds"] == 1.5
    assert blank[0]["std_dev"] < 1.5
    assert blank[0]["active_clip_ids"] == ["hero_title"]


def test_pixel_readchecks_frozen_span_detection():
    spec_video = {
        "width": 1920,
        "height": 1080,
        "fps": {"num": 30, "den": 1},
        "duration_frames": 120,
        "tracks": [
            {
                "kind": "visual",
                "role": "main",
                "clips": [
                    {
                        "clip_id": "vid_main",
                        "start_frame": 0,
                        "end_frame": 120,
                        "object": {
                            "kind": "video",
                            "layout": {"x": 0, "y": 0, "width": 1920, "height": 1080},
                            "opacity": 1.0,
                        },
                        "animations": [],
                    }
                ],
            }
        ],
    }

    # 3 consecutive identical frames over active video clip -> frozen_span
    same_frame = _png_bytes(_textured_image(0))
    frozen_checks = pixel_readchecks(
        [(same_frame, 0.0, 0), (same_frame, 1.0, 30), (same_frame, 2.0, 60)],
        spec_video,
    )
    spans = [c for c in frozen_checks if c["kind"] == "frozen_span"]
    assert len(spans) == 1
    assert spans[0] == {
        "kind": "frozen_span",
        "start_seconds": 0.0,
        "end_seconds": 2.0,
        "frame_count": 3,
        "clip_ids": ["vid_main"],
    }

    # Changing frames over active video clip -> NO frozen_span
    moving_checks = pixel_readchecks(
        [
            (_textured_image(0), 0.0, 0),
            (_textured_image(8), 1.0, 30),
            (_textured_image(16), 2.0, 60),
        ],
        spec_video,
    )
    assert not [c for c in moving_checks if c["kind"] == "frozen_span"]

    # Static image clip with no changing animations -> NO frozen_span
    spec_static = {
        **spec_video,
        "tracks": [
            {
                "kind": "visual",
                "role": "main",
                "clips": [
                    {
                        "clip_id": "still_photo",
                        "start_frame": 0,
                        "end_frame": 120,
                        "object": {
                            "kind": "image",
                            "layout": {"x": 0, "y": 0, "width": 1920, "height": 1080},
                            "opacity": 1.0,
                        },
                        "animations": [],
                    }
                ],
            }
        ],
    }
    assert not [
        c
        for c in pixel_readchecks(
            [(same_frame, 0.0, 0), (same_frame, 1.0, 30), (same_frame, 2.0, 60)],
            spec_static,
        )
        if c["kind"] == "frozen_span"
    ]

    # Animated clip whose keyframes change during the span -> FLAGGED as frozen_span
    spec_animated = {
        **spec_video,
        "tracks": [
            {
                "kind": "visual",
                "role": "title",
                "clips": [
                    {
                        "clip_id": "anim_title",
                        "start_frame": 0,
                        "end_frame": 120,
                        "object": {
                            "kind": "text",
                            "text": "Slide",
                            "layout": {"x": 100, "y": 100, "width": 400, "height": 80},
                            "opacity": 1.0,
                        },
                        "animations": [
                            {
                                "animation_id": "a1",
                                "target_object_id": "o1",
                                "property": "transform.position",
                                "keyframes": [
                                    {"at": 0, "value": [0, 0], "easing": {"kind": "linear"}},
                                    {"at": 90, "value": [200, 0], "easing": {"kind": "linear"}},
                                ],
                            }
                        ],
                    }
                ],
            }
        ],
    }
    anim_spans = [
        c
        for c in pixel_readchecks(
            [(same_frame, 0.0, 0), (same_frame, 1.0, 30), (same_frame, 2.0, 60)],
            spec_animated,
        )
        if c["kind"] == "frozen_span"
    ]
    assert len(anim_spans) == 1
    assert anim_spans[0]["clip_ids"] == ["anim_title"]


@pytest.mark.asyncio
async def test_saved_preview_media_wires_pixel_checks_with_zero_extra_renders(monkeypatch):
    solid_png = _png_bytes(_solid_image((0, 0, 0)))
    encoded = base64.b64encode(solid_png).decode("ascii")
    calls = 0

    async def fake_preview_request(route, spec, **fields):
        nonlocal calls
        calls += 1
        assert route == "preview-frames"
        return SimpleNamespace(
            json=lambda: {
                "frames": [{"frame": f, "png": encoded} for f in fields["frames"]],
                "audio": {},
            }
        )

    caps = SimpleNamespace(supports_tool_result_images=True, supports_video_input=False)
    monkeypatch.setattr(
        "app.providers.llm.get_llm_client", lambda: SimpleNamespace(capabilities=caps)
    )
    monkeypatch.setattr(preview, "_preview_request", fake_preview_request)

    spec = {
        "width": 1920,
        "height": 1080,
        "duration_frames": 90,
        "fps": {"num": 30, "den": 1},
        "background": "#000000",
        "tracks": [
            {
                "kind": "visual",
                "role": "main",
                "clips": [
                    {
                        "clip_id": "vid_1",
                        "start_frame": 0,
                        "end_frame": 90,
                        "object": {
                            "kind": "video",
                            "layout": {"x": 0, "y": 0, "width": 1920, "height": 1080},
                            "opacity": 1.0,
                        },
                        "animations": [],
                    }
                ],
            }
        ],
    }
    item = {"video_spec": spec, "scope": {"source_range_seconds": {"start": 0.0, "end": 3.0}}}
    _, evidence = await preview.saved_preview_media([item], VER_ID)
    assert calls == 1
    kinds = {c["kind"] for c in evidence["pixel_checks"]}
    assert "blank_frame" in kinds
    assert "frozen_span" in kinds

    diag = composition_diagnostics(valid_content(), spec, pixel_checks=evidence["pixel_checks"])
    assert diag["pixel_checks"] == evidence["pixel_checks"]
