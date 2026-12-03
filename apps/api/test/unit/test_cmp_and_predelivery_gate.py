"""Compare actual output frames and gate first delivery on decoded MP4 evidence."""
from uuid import uuid4
import hashlib
import io

import numpy as np
import pytest
from PIL import Image

from app.config import settings
from app.pipeline.rendering import _probe_artifacts
from app.providers import storage
from app.tools.video.contact_sheet import build_comparison_sheet
from app.tools.video.review import _extract_frames
from test.support.media_helpers import encode_mp4


@pytest.mark.parametrize(("color", "moving", "audio", "requires_audio", "tone", "level", "issue"), [
    ((0, 0, 0), False, False, False, None, .25, "VIDEO_BLACK"),
    ((50, 60, 80), False, False, False, None, .25, "VIDEO_FROZEN"),
    ((50, 60, 80), True, False, True, None, .25, "AUDIO_MISSING"),
    ((50, 60, 80), True, True, True, None, .25, "AUDIO_SILENT"),
    ((50, 60, 80), True, True, True, 500, 2., "AUDIO_CLIPPED"),
    ((50, 60, 80), True, True, True, 14000, 2., "AUDIO_CLIPPED"),
    ((50, 60, 80), True, True, True, 500, .25, None),
    ((50, 60, 80), True, False, False, None, .25, None),
])
async def test_delivery_gate_on_real_mp4(tmp_path, monkeypatch, color, moving, audio, requires_audio,
                                         tone, level, issue):
    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}/storage")
    film = encode_mp4(tmp_path / "cut.mp4", width=96, height=64, frames=10, fps=10,
                      fill_rgb=color, motion_stripe=moving, audio=audio, audio_rate=48000, tone_hz=tone,
                      tone_amplitude=level).read_bytes()
    await storage.save("cut.mp4", film, content_type="video/mp4")
    spec = {"family": "video", "width": 96, "height": 64, "duration_frames": 10,
            "fps": {"num": 10, "den": 1},
            "tracks": [{"kind": "audio", "clips": [{}]}] if requires_audio else []}
    _, digest, gate = await _probe_artifacts(spec, "cut.mp4", owner_id=uuid4(), project_id=uuid4())
    assert digest == gate["video_sha256"] == hashlib.sha256(film).hexdigest()
    assert [item["code"] for item in gate["issues"]] == ([issue] if issue else [])
    if issue:
        assert gate["status"] == "blocked"
        page, = gate["contact_sheets"]
        sheet = await storage.read(page["storage_key"])
        assert hashlib.sha256(sheet).hexdigest() == page["digest"]
        assert page["frame_ids"] == ["F01", "F02", "F03"]
        with Image.open(io.BytesIO(sheet)) as image:
            assert image.format == "JPEG"
            image.verify()
    else:
        assert gate["status"] == "passed"
        assert gate["contact_sheets"] == []


@pytest.mark.parametrize("brief_motion", [False, True])
def test_delivery_distinguishes_codec_residue_from_a_small_action(tmp_path, brief_motion):
    import av

    from app.tools.video.output_checks import inspect_delivery_signals

    path = tmp_path / "detail.mp4"
    y, x = np.indices((180, 320))
    picture = np.stack((x % 220 + 15, y % 172 + 12, (x + y) % 205 + 20), axis=-1).astype(np.uint8)
    with av.open(str(path), "w") as mux:
        stream = mux.add_stream("libx264", rate=30)
        stream.width, stream.height = 320, 180
        stream.pix_fmt = "yuv420p"
        stream.options = {"crf": "22", "preset": "medium"}
        for index in range(90):
            pixels = picture.copy()
            # A brief local cursor movement between first/middle/last evidence frames.
            if brief_motion and 28 <= index < 31:
                pixels[52:58, 32:38] = 245
            mux.mux(stream.encode(av.VideoFrame.from_ndarray(pixels, format="rgb24")))
        mux.mux(stream.encode())
    spec = {"family": "video", "duration_frames": 90, "tracks": []}
    findings = inspect_delivery_signals(path, spec)
    assert [item["code"] for item in findings] == ([] if brief_motion else ["VIDEO_FROZEN"])


def test_uncropped_comparison_pages_from_two_mp4s(tmp_path):
    sizes = [(320, 160), (96, 160)]
    frames = []
    for name, size, color in zip(("before", "after"), sizes, ((220, 20, 10), (10, 170, 30)), strict=True):
        video = encode_mp4(tmp_path / f"{name}.mp4", width=size[0], height=size[1],
                           frames=8, fps=8, fill_rgb=color).read_bytes()
        spec = {"fps": {"num": 8, "den": 1}, "duration_frames": 8}
        frames.append(_extract_frames(video, spec, [0, .25, .5, .75]))
    pages = build_comparison_sheet(list(zip(*frames, strict=True)), width=320, height=160)
    assert [p.page_index for p in pages] == [1, 2]
    assert [len(p.frame_ids) for p in pages] == [6, 2]
    (tmp_path / "cmp.jpg").write_bytes(pages[0].jpeg)
    for page, rows in zip(pages, [3, 1], strict=True):
        with Image.open(io.BytesIO(page.jpeg)) as image:
            assert image.format == "JPEG" and image.size == (1536, rows * 432)
            for row in range(rows):
                for col, (width, height) in enumerate(sizes):
                    cell = np.asarray(image.crop((col*768, row*432, (col+1)*768, (row+1)*432)))
                    assert cell[:40].max() > 220  # Labels occupy a separate top band.
                    channel = cell[40:, :, col]
                    rows_seen, columns_seen = np.where((channel > 120) & (cell[40:, :, 2] < 90))
                    ratio = (np.ptp(columns_seen) + 1) / (np.ptp(rows_seen) + 1)
                    assert ratio == pytest.approx(width / height, abs=.025)
                    scale = min(768 / width, (432 - 40) / height)
                    left = (768 - width * scale) / 2
                    top = 40 + ((432 - 40) - height * scale) / 2
                    frame_number = (page.page_index - 1) * 6 + row * 2
                    stripe_x = (frame_number * 17) % (width - 20)
                    assert cell[int(top + 20*scale), int(left + (stripe_x + 10)*scale)].min() > 200
