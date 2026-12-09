"""Verify subject_reference and aspect_ratio plumbing in MiniMax image generation."""

from __future__ import annotations

import base64
import hashlib
import io
from uuid import uuid4

import pytest
from PIL import Image

from app.config import settings
from app.providers import storage
from app.tools.video import generated_images
from app.tools.video.visual_assets import MiniMaxImageSource


def _png_bytes(color: str = "#aa2233", size: tuple[int, int] = (64, 64)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", size, color).save(buf, format="PNG")
    return buf.getvalue()


@pytest.mark.asyncio
async def test_ensure_generated_image_passes_subject_reference_and_ratio(monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}")
    monkeypatch.setattr(settings, "s3_public_url", "http://media.test")

    ref_bytes = _png_bytes("#334455", (80, 100))
    ref_digest = hashlib.sha256(ref_bytes).hexdigest()
    ref_key = "uploads/selfie.png"
    await storage.save(ref_key, ref_bytes, content_type="image/png")

    out_bytes = _png_bytes("#ddaa44", (90, 160))
    captured: dict = {}

    async def fake_generate_image(
        *,
        prompt: str,
        aspect_ratio: str = "1:1",
        response_format: str = "base64",
        subject_reference_image: str | None = None,
    ):
        captured.update(
            prompt=prompt,
            aspect_ratio=aspect_ratio,
            response_format=response_format,
            subject_reference_image=subject_reference_image,
        )
        return [base64.b64encode(out_bytes).decode("ascii")]

    async def noop_usage(_usage):
        return None

    monkeypatch.setattr(generated_images.minimax_client, "generate_image", fake_generate_image)
    monkeypatch.setattr(generated_images, "record_media_usage", noop_usage)

    scope = (uuid4(), uuid4())
    manifest = await generated_images.ensure_generated_image(
        "Cinematic 35mm Santa portrait by a warm fireplace",
        execution_id="exec-1",
        scope=scope,
        aspect_ratio="9:16",
        subject_reference_key=ref_key,
        subject_reference_digest=ref_digest,
    )

    assert captured["aspect_ratio"] == "9:16"
    assert captured["subject_reference_image"].startswith("data:image/png;base64,")
    assert manifest["request"]["aspect_ratio"] == "9:16"
    assert manifest["request"]["subject_reference_digest"] == ref_digest
    assert manifest["media"]["width"] == 90
    assert manifest["media"]["height"] == 160

    # Cached lookup with identical ratio + reference digest hits the fixed manifest
    reused = await generated_images.find_fixed_generated_image(
        "Cinematic 35mm Santa portrait by a warm fireplace",
        scope=scope,
        aspect_ratio="9:16",
        subject_reference_digest=ref_digest,
    )
    assert reused is not None
    assert reused["request_digest"] == manifest["request_digest"]

    # Default MiniMaxImageSource omits aspect_ratio/subject_reference for backwards compatibility
    default_source = MiniMaxImageSource(prompt="Snowy cabin").model_dump(mode="json")
    assert "aspect_ratio" not in default_source
    assert "subject_reference_key" not in default_source


def test_minimax_image_output_constraints_match_requested_aspect_ratio():
    from app.tools.video.visual_assets import (
        SceneAssetSpec,
        VisualAssetError,
        VisualOutputConstraints,
        _validated_spec,
        output_constraints_for_ratio,
    )

    for ratio, expected in (("16:9", (1920, 1080)), ("9:16", (1080, 1920)), ("1:1", (1080, 1080)), ("3:4", (1080, 1440)), ("4:3", (1440, 1080))):
        out = output_constraints_for_ratio(ratio)
        assert (out.width, out.height) == expected
        spec = SceneAssetSpec(
            scene_id="editor_image",
            intent="portrait",
            source=MiniMaxImageSource(prompt="portrait", aspect_ratio=ratio),
            output=out,
        )
        assert _validated_spec(spec).output == out

    bad = SceneAssetSpec(
        scene_id="editor_image",
        intent="portrait",
        source=MiniMaxImageSource(prompt="portrait", aspect_ratio="9:16"),
        output=VisualOutputConstraints(width=1920, height=1080),
    )
    with pytest.raises(VisualAssetError, match="9:16"):
        _validated_spec(bad)
