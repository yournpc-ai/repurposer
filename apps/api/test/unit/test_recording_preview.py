"""Decode the real media container. No provider, project or external renderer needed."""

import base64
import hashlib
import io
from fractions import Fraction

import av
import numpy as np
import pytest

from app.editing.store import EditingError
from app.tools.video.recording_preview import inspect_playback


def recording(*, silent=False, with_audio=True):
    file = io.BytesIO()
    with av.open(file, "w", format="mp4") as mux:
        video = mux.add_stream("mpeg4", rate=12)
        video.width = video.height = 32
        video.pix_fmt = "yuv420p"
        if with_audio:
            audio = mux.add_stream("aac", rate=48000)
            audio.layout = "mono"
        for i in range(12):
            pixels = np.full((32, 32, 3), 20 * i, dtype=np.uint8)
            frame = av.VideoFrame.from_ndarray(pixels, format="rgb24")
            frame.pts = i
            mux.mux(video.encode(frame))
        mux.mux(video.encode())
        if with_audio:
            pcm = np.sin(np.arange(48000) * (2 * np.pi * 440 / 48000)) * (0 if silent else 0.2)
            samples = av.AudioFrame.from_ndarray(
                pcm.astype(np.float32)[None, :], format="fltp", layout="mono"
            )
            samples.sample_rate = 48000
            samples.time_base = Fraction(1, 48000)
            samples.pts = 0
            mux.mux(audio.encode(samples))
            mux.mux(audio.encode())
    return file.getvalue()


def test_two_batches_keep_requested_order_and_actual_frame_times():
    video = recording()
    hashes = set()
    for times, expected in [([6.25, 6.0, 6.1], [3, 0, 1]), ([6.5, 6.75, 6.99], [6, 9, 11])]:
        info, images = inspect_playback(video, {"start": 6, "end": 7}, times)
        assert info["decoded_video_frames"] == 12
        assert info["audio"]["non_silent"]
        assert info["playback_sha256"] == hashlib.sha256(video).hexdigest()
        for t, n, sample, image in zip(times, expected, info["samples"], images, strict=True):
            assert sample["requested_seconds"] == t
            assert sample["playback_frame"] == n
            assert sample["actual_seconds"] == pytest.approx(6 + n / 12)
            assert image["type"] == "image" and image["mimeType"] == "image/jpeg"
            digest = hashlib.sha256(base64.b64decode(image["data"])).hexdigest()
            assert sample["sha256"] == digest
            hashes.add(digest)
    assert len(hashes) == 6


def test_report_silence_and_reject_incomplete_preview():
    info, _ = inspect_playback(recording(silent=True), {"start": 6, "end": 7}, [6])
    assert not info["audio"]["non_silent"]
    with pytest.raises(EditingError, match="Incomplete"):
        inspect_playback(recording(), {"start": 6, "end": 8}, [6])


def test_picture_only_playback():
    video = recording(with_audio=False)
    window = {"start": 0, "end": 1}
    info, images = inspect_playback(video, window, [i / 12 for i in range(12)])
    assert not info["audio"]["present"] and len(images) == 12
    with pytest.raises(EditingError, match="Silent"):
        inspect_playback(video, window, [0], require_sound=True)
