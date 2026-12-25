"""Unit tests for Qwen3-TTS 1.7B self-hosted voice synthesis, 2-credit billing, and cloning."""

from __future__ import annotations

import importlib.util
import io
import math
import struct
import wave
from pathlib import Path
from unittest.mock import patch

import pytest


def _make_tone_wav(duration_s: float = 4.0, sr: int = 24000, amp: float = 0.25) -> bytes:
    buf = io.BytesIO()
    n = int(duration_s * sr)
    samples = [
        int(max(-32767, min(32767, amp * 32767.0 * math.sin(2.0 * math.pi * 220.0 * i / sr))))
        for i in range(n)
    ]
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(struct.pack(f"<{n}h", *samples))
    return buf.getvalue()


def test_qwen_tts_pricing_is_exactly_2_credits_and_picker_registers_when_configured():
    from app.config import settings
    from app.platform.billing import credits_for_usd
    from app.providers import media_registry
    from app.providers.voice_gen import QWEN_TTS_MODEL_ID, QWEN_TTS_PRICE_USD

    assert credits_for_usd(QWEN_TTS_PRICE_USD, multiplier=1.5) == 2
    assert media_registry.price_media_units({"qwen_tts_pieces": 1.0}) == pytest.approx(QWEN_TTS_PRICE_USD)

    # Unconfigured: keeps speech-2.8-turbo default & MiniMax-only list
    with (
        patch.object(settings, "voice_gen_local_url", ""),
        patch.object(settings, "rookie_prod_api_key", ""),
    ):
        assert media_registry.default_media_models()["voice"] == "speech-2.8-turbo"
        ids = [opt["id"] for opt in media_registry.available_media_options()["voice"]]
        assert QWEN_TTS_MODEL_ID not in ids

    # Configured (via prod fallback key or local URL): exposes Qwen3-TTS 1.7B as default
    with (
        patch.object(settings, "voice_gen_local_url", ""),
        patch.object(settings, "rookie_prod_music_url", "https://rookie.neuronworks.co.uk"),
        patch.object(settings, "rookie_prod_api_key", "rookie_test_key"),
    ):
        assert media_registry.default_media_models()["voice"] == QWEN_TTS_MODEL_ID
        ids = [opt["id"] for opt in media_registry.available_media_options()["voice"]]
        assert ids[0] == QWEN_TTS_MODEL_ID
        assert "speech-2.8-turbo" in ids and "speech-2.8-hd" in ids


def test_inline_forced_aligner_cues_roundtrip():
    from app.providers.voice import fetch_subtitle_cues
    from app.providers.voice_gen import serialize_inline_cues

    cues = [
        {
            "text": "Welcome to Rookie.",
            "text_begin": 0,
            "text_end": 18,
            "time_begin": 0.0,
            "time_end": 1420.0,
            "words": [
                {"word": "Welcome", "time_begin": 0.0, "time_end": 480.0},
                {"word": "to", "time_begin": 480.0, "time_end": 680.0},
                {"word": "Rookie", "time_begin": 680.0, "time_end": 1350.0},
            ],
        }
    ]
    encoded = serialize_inline_cues(cues)
    assert encoded.startswith("inline_cues:")
    decoded = fetch_subtitle_cues(encoded, source_text="Welcome to Rookie.")
    assert decoded == cues


def test_preprocess_cloned_voice_sample_validates_duration_and_silence():
    from app.providers.voice_gen import preprocess_cloned_voice_sample

    good_wav = _make_tone_wav(duration_s=4.0, amp=0.25)
    clean_wav, preview, dur_s = preprocess_cloned_voice_sample(good_wav, "wav")
    assert len(clean_wav) > 1000
    assert len(preview) > 1000
    assert 3.5 <= dur_s <= 4.5

    short_wav = _make_tone_wav(duration_s=1.0, amp=0.25)
    with pytest.raises(ValueError, match="short"):
        preprocess_cloned_voice_sample(short_wav, "wav")

    silent_wav = _make_tone_wav(duration_s=4.0, amp=0.0001)
    with pytest.raises(ValueError, match="silent"):
        preprocess_cloned_voice_sample(silent_wav, "wav")


def test_qwen_clone_privacy_invariant():
    from app.pipeline.voices import _enforce_voice_privacy

    with pytest.raises(ValueError, match="scope='user'"):
        _enforce_voice_privacy(source_kind="qwen_clone", scope="platform", owner_id=None)


def test_voice_gen_chunking_and_punctuation_aware_gap_detection():
    repo_root = Path(__file__).resolve().parents[4]
    server_path = repo_root / "services" / "voice-gen" / "server.py"
    spec = importlib.util.spec_from_file_location("rookie_voice_gen_server", server_path)
    assert spec and spec.loader
    # Only test pure helpers without importing torch/gpu heavy runtime if absent;
    # fall back to AST check if torch isn't installed in local API venv.
    try:
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
    except ModuleNotFoundError:
        pytest.skip("torch not installed in local apps/api venv")
        return

    chunks = mod._split_script_chunks(
        "第一句测试很清晰。第二句也很流畅。" * 12,
        "Chinese",
    )
    assert len(chunks) >= 2
    assert all(len(seg) <= 145 for _, _, seg in chunks)

    # Intentional pause after period is discounted; mid-clause stumble is preserved.
    words = [
        {"word": "凌晨", "start_s": 0.0, "end_s": 0.5},
        {"word": "四点", "start_s": 0.5, "end_s": 1.0},
        {"word": "城市", "start_s": 2.0, "end_s": 2.5},
    ]
    assert mod._intra_clause_max_gap("凌晨四点。城市", words) == pytest.approx(0.65, abs=0.02)
    assert mod._intra_clause_max_gap("凌晨四点城市", words) == pytest.approx(1.0, abs=0.02)
