"""Targeted unit tests for Worker G final audio polish."""

from __future__ import annotations

import io
from unittest.mock import patch

import av
import numpy as np
import pytest
from pydantic import ValidationError

from app.chat.editor import GenerateSfxArgs
from app.pipeline.music import CURATED_MUSIC_CATALOG, measure_audio_lufs
from app.providers.llm import get_audio_review_client
from app.providers.llm.base import LLMError
from app.providers.llm.gemini import GeminiClient, _iter_sse_json, gemini_client
from app.tools.music.score import synthesize_commercial_underscore_mp3


def test_generate_sfx_args_rejects_legacy_anchors_and_accepts_unified_contract():
    fields = set(GenerateSfxArgs.model_fields)
    assert "at_seconds" in fields
    assert "anchor" in fields
    assert "place_at_seconds" not in fields
    assert "align_peak_at_seconds" not in fields

    for anchor in ("auto", "onset", "peak", "end"):
        args = GenerateSfxArgs(sfx_id="dsp_select_tick", at_seconds=1.25, anchor=anchor)
        assert args.at_seconds == 1.25
        assert args.anchor == anchor

    with pytest.raises(ValidationError):
        GenerateSfxArgs(sfx_id="dsp_select_tick", place_at_seconds=1.0)
    with pytest.raises(ValidationError):
        GenerateSfxArgs(sfx_id="dsp_select_tick", align_peak_at_seconds=1.0)


@pytest.mark.asyncio
async def test_gemini_client_imports_cleanly_and_iter_sse_json_parses_stream():
    assert isinstance(gemini_client, GeminiClient)

    class _FakeResponse:
        def __init__(self, lines: list[str]) -> None:
            self._lines = lines

        async def aiter_lines(self):
            for line in self._lines:
                yield line

    fake = _FakeResponse(
        [
            "",
            ": keep-alive",
            'data: {"choices": [{"delta": {"content": "hel"}}]}',
            "event: message",
            'data:{"choices": [{"delta": {"content": "lo"}}]}',
            "data: [DONE]",
            'data: {"choices": [{"delta": {"content": "ignored"}}]}',
        ]
    )
    events = [ev async for ev in _iter_sse_json(fake)]  # type: ignore[arg-type]
    assert len(events) == 2
    assert events[0]["choices"][0]["delta"]["content"] == "hel"
    assert events[1]["choices"][0]["delta"]["content"] == "lo"

    bad = _FakeResponse(["data: {not-json"])
    with pytest.raises(LLMError, match="Malformed Gemini SSE JSON"):
        _ = [ev async for ev in _iter_sse_json(bad)]  # type: ignore[arg-type]


def test_get_audio_review_client_returns_real_gemini_client():
    import app.providers.llm as llm_providers

    with patch.object(llm_providers, "settings") as mock_settings:
        mock_settings.review_audio_provider = "gemini"
        mock_settings.review_audio_model = "gemini-2.5-flash"
        mock_settings.gemini_api_key = "test-key"
        mock_settings.gemini_model = "gemini-2.5-pro"

        client = get_audio_review_client()
        assert isinstance(client, GeminiClient)
        assert client.provider == "gemini"
        assert client.model == "gemini-2.5-flash"


@pytest.mark.parametrize(
    ("prompt", "styles", "expected_bpm"),
    [
        ("Minimal institutional electronic ambient pulse", ["institutional_dark"], 108),
        ("Curious science documentary pulse", ["swiss_paper"], 108),
        ("Editorial minimalist groove", ["vox_editorial"], 114),
    ],
)
def test_synthesize_commercial_underscore_open_midrange_and_metadata(prompt, styles, expected_bpm):
    mp3_bytes, dur_s, meta = synthesize_commercial_underscore_mp3(
        prompt, compatible_styles=styles, duration_seconds=16
    )
    assert dur_s == 16
    assert len(mp3_bytes) > 50_000
    assert meta["bpm"] == expected_bpm
    assert meta["voice_friendly"] is True
    assert meta["texture_family"]
    assert isinstance(meta["sections"], list) and len(meta["sections"]) >= 3

    lufs = measure_audio_lufs(mp3_bytes)
    assert lufs is not None and -20.0 <= lufs <= -11.0

    # Decode to verify 48 kHz stereo and open-midrange / low brightness (< 0.20 above 2 kHz).
    with av.open(io.BytesIO(mp3_bytes), mode="r") as container:
        stream = container.streams.audio[0]
        assert stream.codec_context.sample_rate == 48000
        assert stream.codec_context.channels == 2
        chunks = [f.to_ndarray() for f in container.decode(audio=0)]
    arr = np.concatenate(chunks, axis=1)
    mono = arr.mean(axis=0).astype(np.float64)
    freqs = np.fft.rfftfreq(mono.size, d=1.0 / 48000.0)
    power = np.abs(np.fft.rfft(mono)) ** 2
    total_energy = float(np.sum(power)) + 1e-12
    bright_ratio = float(np.sum(power[freqs >= 2000.0])) / total_energy
    assert bright_ratio < 0.20


def test_curated_music_catalog_includes_new_explainer_slots():
    by_mood = {entry["mood"]: entry for entry in CURATED_MUSIC_CATALOG}

    curiosity = by_mood["explainer-science-curiosity"]
    assert curiosity["category"] == "explainer"
    assert curiosity["reference_bpm"] == 108
    assert curiosity["texture_family"] == "curious_pluck"
    assert curiosity["voice_friendly"] is True
    assert curiosity.get("section_specs")

    tension = by_mood["explainer-doc-tension"]
    assert tension["category"] == "explainer"
    assert tension["reference_bpm"] == 92
    assert tension["texture_family"] == "doc_tension"
    assert tension["voice_friendly"] is True
    assert tension.get("section_specs")
