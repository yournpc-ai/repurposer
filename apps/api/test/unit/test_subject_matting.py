"""Local worker model integrity and foreground media clock contracts."""

import hashlib
from fractions import Fraction

import av
import numpy as np
import pytest
from PIL import Image

from app.pipeline import subject_matting as matting


def test_unverified_model_is_rejected_before_inference(tmp_path):
    path = tmp_path / "model.onnx"
    source, output = tmp_path / "portrait.png", tmp_path / "foreground.png"
    with pytest.raises(ValueError, match="unavailable"):
        matting.render_foreground(source, output, path, lambda: False)
    path.write_bytes(b"unverified weights")
    with pytest.raises(ValueError, match="integrity"):
        matting.render_foreground(source, output, path, lambda: False)
    assert not output.exists()


def test_foreground_keeps_vfr_clock_and_rebuilds_identical_bytes(tmp_path, monkeypatch):
    model = tmp_path / "model.onnx"
    model.write_bytes(b"test matte")
    monkeypatch.setattr(matting, "MODEL_SHA256", hashlib.sha256(model.read_bytes()).hexdigest())

    class RedChannel:
        def run(self, outputs, inputs):
            return [(inputs["input"][:, :1] + 1) / 2]

    monkeypatch.setattr(matting.ort, "InferenceSession", lambda *args, **kwargs: RedChannel())
    rgb = np.zeros((32, 48, 3), dtype=np.uint8)
    rgb[:, 16:32, 0] = 128
    rgb[:, 32:, 0] = 255
    source = tmp_path / "source.mkv"
    with av.open(str(source), "w") as container:
        video = container.add_stream("ffv1", rate=25)
        video.width, video.height = 48, 32
        video.pix_fmt = "bgr0"
        video.codec_context.time_base = Fraction(1, 1000)
        for pts in [0, 40, 160, 320]:
            frame = av.VideoFrame.from_ndarray(rgb, format="rgb24")
            frame.time_base, frame.pts = Fraction(1, 1000), pts
            container.mux(video.encode(frame))
        container.mux(video.encode())

    outputs = [tmp_path / "first.webm", tmp_path / "retry.webm"]
    for output in outputs:
        assert matting.render_foreground(source, output, model, lambda: False) == (48, 32, 32_400)
        with av.open(str(output)) as container:
            video = container.streams.video[0]
            assert not container.streams.audio and video.metadata["alpha_mode"] == "1"
            assert [f.pts * f.time_base for f in container.decode(video)] == [
                Fraction(ms, 1000) for ms in [0, 40, 160, 320]
            ]
    assert outputs[0].read_bytes() == outputs[1].read_bytes()

    empty = tmp_path / "empty.png"
    Image.new("RGB", (48, 32), "black").save(empty)
    with pytest.raises(ValueError, match="No clear subject was detected"):
        matting.render_foreground(empty, tmp_path / "foreground.png", model, lambda: False)
