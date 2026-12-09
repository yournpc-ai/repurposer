"""Wave B contract tests: general object matting, 3D corner_pin, OpenCV track_motion, and independent stickers."""

from __future__ import annotations

from fractions import Fraction
from pathlib import Path
from uuid import uuid4

import av
import cv2
import numpy as np
import pytest
from PIL import Image

from app.chat.editor import (
    AnimateKeyframeArg,
    AnimateObjectArgs,
    EDITOR_TOOLS,
    ExtractSubjectArgs,
    InsertVisualArgs,
    SearchStickersArgs,
    TrackMotionArgs,
    UpdateVisualArgs,
)
from app.editing.advanced_ops import build_animate_object_ops, build_insert_visual_ops, build_update_visual_ops
from app.editing.edits import apply_ops
from app.editing.schemas import CompositionContent, SourceBinding, Timeline, VersionSettings
from app.editing.validators import validate_content
from app.pipeline.motion_tracking import track_planar_surface, track_point_motion
from app.pipeline.subject_matting import OBJECT_MODEL_SHA256, render_foreground
from app.tools.video.stickers import render_sticker_png, search_sticker_candidates


def _make_moving_card_mp4(path: Path, frames: int = 30, fps: int = 30, w: int = 320, h: int = 180) -> Path:
    """Create a deterministic MP4 with a textured checkerboard card translating +40px X, +20px Y."""
    with av.open(str(path), "w", format="mp4") as container:
        stream = container.add_stream("mpeg4", rate=fps)
        stream.width, stream.height = w, h
        stream.pix_fmt = "yuv420p"
        stream.time_base = Fraction(1, fps)
        for idx in range(frames):
            img = np.full((h, w, 3), 24, dtype=np.uint8)
            dx = int(round(40.0 * idx / max(1, frames - 1)))
            dy = int(round(20.0 * idx / max(1, frames - 1)))
            x0, y0 = 80 + dx, 40 + dy
            cw, ch = 100, 80
            # Draw high-contrast checkerboard card for exact optical-flow / homography lock
            for ry in range(0, ch, 10):
                for rx in range(0, cw, 10):
                    col = (240, 220, 80) if ((rx // 10 + ry // 10) % 2 == 0) else (35, 65, 195)
                    cv2.rectangle(img, (x0 + rx, y0 + ry), (x0 + rx + 9, y0 + ry + 9), col, -1)
            cv2.rectangle(img, (x0, y0), (x0 + cw, y0 + ch), (255, 255, 255), 2)
            vf = av.VideoFrame.from_ndarray(img, format="rgb24")
            vf.pts = idx
            vf.time_base = Fraction(1, fps)
            for pkt in stream.encode(vf):
                container.mux(pkt)
        for pkt in stream.encode():
            container.mux(pkt)
    return path


def test_wave_b_tools_registered_and_schemas_validate():
    names = {t.name for t in EDITOR_TOOLS}
    assert "track_motion" in names
    assert "search_stickers" in names
    assert "extract_subject" in names

    # ExtractSubjectArgs supports subject_mode='object'
    ext = ExtractSubjectArgs(source_id=uuid4(), subject_mode="object", tight_crop=True, outline_px=10)
    assert ext.subject_mode == "object"

    # InsertVisualArgs & UpdateVisualArgs support 3D corner_pin
    pin = ((0.2, 0.15), (0.8, 0.2), (0.76, 0.85), (0.18, 0.8))
    ins = InsertVisualArgs(source_id=uuid4(), start_seconds=0.0, end_seconds=2.0, corner_pin=pin)
    assert ins.corner_pin == pin
    upd = UpdateVisualArgs(clip_id="clp_1", corner_pin=pin)
    assert upd.corner_pin == pin
    clr = UpdateVisualArgs(clip_id="clp_1", clear_corner_pin=True)
    assert clr.clear_corner_pin is True

    # AnimateObjectArgs supports transform.corner_tl..bl
    anim = AnimateObjectArgs(
        clip_id="clp_1",
        property="transform.corner_tl",
        keyframes=[AnimateKeyframeArg(at_seconds=0.0, value=(0.2, 0.2)), AnimateKeyframeArg(at_seconds=1.0, value=(0.3, 0.25))],
    )
    assert anim.property == "transform.corner_tl"

    # TrackMotionArgs validation
    tm_pt = TrackMotionArgs(source_id=uuid4(), mode="point", anchor_xy=(0.4, 0.45), start_seconds=0.0, end_seconds=2.0)
    assert tm_pt.mode == "point"
    tm_pl = TrackMotionArgs(source_id=uuid4(), mode="planar", initial_corners=pin, start_seconds=0.0, end_seconds=2.0)
    assert tm_pl.mode == "planar"

    # SearchStickersArgs validation
    sb = SearchStickersArgs(query="sparkle crown", style="doodle")
    assert sb.style == "doodle"
    si = SearchStickersArgs(import_sticker_id="doodle:sparkle_burst", outline_px=8)
    assert si.outline_px == 8


def test_corner_pin_insert_update_animate_and_validate_composition():
    sid = uuid4()
    digest = "a" * 64
    content = CompositionContent(
        settings=VersionSettings(width=1920, height=1080),
        sources=[SourceBinding(snapshot_id=sid, snapshot_digest=digest)],
        timeline=Timeline(tracks=[]),
    )
    facts = {sid: {"kind": "image", "digest": digest, "duration_ticks": None, "meta": {"width": 1280, "height": 720}}}
    pin1 = ((0.18, 0.14), (0.82, 0.2), (0.78, 0.84), (0.22, 0.78))
    ops, _ = build_insert_visual_ops(
        content,
        source_id=sid,
        source_kind="image",
        source_digest=digest,
        source_meta={"width": 1280, "height": 720},
        source_duration_ticks=None,
        identity="pin1",
        start_seconds=0.0,
        end_seconds=3.0,
        corner_pin=pin1,
    )
    bound = {sid: digest}
    content = apply_ops(content, ops, bound)
    clip = content.timeline.tracks[0].clips[0]
    assert clip.object.transform.corner_pin == pin1
    validate_content(content, facts)

    # Animate transform.corner_tl and transform.corner_br
    anim_ops, info = build_animate_object_ops(
        content,
        clip,
        prop="transform.corner_tl",
        mode="replace",
        keyframes=[
            {"at_seconds": 0.0, "value": [0.18, 0.14], "easing": "linear"},
            {"at_seconds": 2.0, "value": [0.25, 0.18], "easing": "ease_out"},
        ],
    )
    content = apply_ops(content, anim_ops, bound)
    assert info["keyframe_count"] == 2
    validate_content(content, facts)

    # Clear corner_pin cleanly via update_visual
    clip = content.timeline.tracks[0].clips[0]
    upd_ops, _ = build_update_visual_ops(content, clip, clear_corner_pin=True)
    content = apply_ops(content, upd_ops, bound)
    assert content.timeline.tracks[0].clips[0].object.transform.corner_pin is None
    validate_content(content, facts)


def test_opencv_track_motion_point_and_planar_on_moving_video(tmp_path: Path):
    mp4 = _make_moving_card_mp4(tmp_path / "moving_card.mp4", frames=30, fps=30, w=320, h=180)
    # Initial card is at x=[80..180], y=[40..120], center=(130/320=0.406, 80/180=0.444)
    # Translates by (+40px, +20px) => (+40/320=+0.125, +20/180=+0.111) -> on 1920x1080 canvas: (+240px, +120px)
    pt_res = track_point_motion(
        mp4,
        anchor_xy=(130 / 320, 80 / 180),
        start_seconds=0.0,
        end_seconds=1.0,
        sample_fps=15.0,
        canvas_width=1920,
        canvas_height=1080,
    )
    assert pt_res["mode"] == "point"
    assert pt_res["tracking_quality"] in ("high", "medium")
    last_kf = pt_res["position_keyframes"][-1]["value"]
    assert 180.0 <= last_kf[0] <= 290.0
    assert 80.0 <= last_kf[1] <= 160.0

    # Planar 4-corner tracking
    init_quad = [
        (80 / 320, 40 / 180),
        (180 / 320, 40 / 180),
        (180 / 320, 120 / 180),
        (80 / 320, 120 / 180),
    ]
    pl_res = track_planar_surface(
        mp4,
        initial_corners=init_quad,
        start_seconds=0.0,
        end_seconds=1.0,
        sample_fps=15.0,
    )
    assert pl_res["mode"] == "planar"
    assert set(pl_res["corner_keyframes"].keys()) == {
        "transform.corner_tl",
        "transform.corner_tr",
        "transform.corner_br",
        "transform.corner_bl",
    }
    end_tl = pl_res["final_corners"][0]
    # Expected end TL around (120/320=0.375, 60/180=0.333)
    assert abs(end_tl[0] - 120 / 320) < 0.04
    assert abs(end_tl[1] - 60 / 180) < 0.04


@pytest.mark.asyncio
async def test_independent_sticker_search_contact_sheet_and_die_cut_import():
    items, sheet_jpeg = await search_sticker_candidates(query="sparkle lightning crown", style="doodle", limit=4)
    assert len(items) >= 3
    assert items[0]["sticker_id"].startswith("doodle:")
    assert sheet_jpeg is not None and len(sheet_jpeg) > 1000

    entry, png_bytes, w, h = await render_sticker_png("doodle:sparkle_burst", outline_px=8, outline_color="#FFFFFF")
    assert entry.sticker_id == "doodle:sparkle_burst"
    assert w > 512 and h > 512  # padded cleanly for die-cut outline
    assert png_bytes[:8] == b"\x89PNG\r\n\x1a\n"


def test_isnet_general_object_matting_if_provisioned(tmp_path: Path):
    model = Path.home() / ".cache/rookie/models/isnet-general-use.onnx"
    if not model.is_file():
        pytest.skip("isnet-general-use.onnx not provisioned on this host")
    # Create a clear non-human object (bright red mug on neutral gray background)
    src = tmp_path / "mug.png"
    img = np.full((360, 480, 3), 235, dtype=np.uint8)
    cv2.rectangle(img, (150, 90), (320, 290), (210, 35, 45), -1)
    cv2.ellipse(img, (325, 190), (45, 55), 0, -90, 90, (210, 35, 45), 18)
    Image.fromarray(img).save(src)

    out = tmp_path / "mug_cutout.png"
    meta: dict = {}
    w, h, ticks = render_foreground(
        src,
        out,
        model=None,
        object_model=model,
        subject_mode="object",
        stopped=lambda: False,
        tight_crop=True,
        outline_px=6,
        meta_out=meta,
    )
    assert ticks is None and w > 0 and h > 0
    assert meta["matting_model"] == "isnet-general"
    assert meta["model_sha256"] == OBJECT_MODEL_SHA256
    assert meta["tight_cropped"] is True
    assert "subject_bbox" in meta
