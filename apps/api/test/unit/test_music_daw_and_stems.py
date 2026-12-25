"""Unit tests for ACE-Step 1.5 music billing/picker, local->prod fallback, 0ms 4-stem sculpting, vacuum_windows, catalog contraction, and joint Trace debug hooks."""

from __future__ import annotations

import base64
import math
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import numpy as np
import pytest

from app.config import settings
from app.editing.schemas import AudioObject, AudioVacuumWindow
from app.editing.video_spec import _compile_audio_object
from app.pipeline.media_jobs import _resolve_music_backend
from app.pipeline.music import CURATED_MUSIC_CATALOG, RETIRED_CURATED_MOODS
from app.platform.billing import credits_for_usd
from app.providers import media_registry, music_gen
from app.tools.music.score import ArrangeMusicArgs, GenerateMusicArgs
from app.tools.music.stems import (
    SR,
    MusicActSpec,
    decode_audio_to_stereo_48k,
    encode_stereo_48k_wav,
    sculpt_stems_to_wav,
)


def _sine_wav(freq_hz: float, dur_s: float = 4.0, amp: float = 0.4) -> bytes:
    t = np.arange(int(SR * dur_s), dtype=np.float64) / SR
    sig = amp * np.sin(2.0 * math.pi * freq_hz * t)
    return encode_stereo_48k_wav(np.stack([sig, sig], axis=1), SR)


def test_ace_step_pricing_is_9_credits_and_registered_in_composer_picker(monkeypatch):
    assert media_registry.price_media_units({"ace_step_music_pieces": 1}) == pytest.approx(0.06)
    assert credits_for_usd(0.06, multiplier=1.5) == 9
    assert media_registry.price_media_units({"hdemucs_separations": 1}) == pytest.approx(0.0)

    monkeypatch.setattr(settings, "music_gen_local_url", "")
    monkeypatch.setattr(settings, "rookie_prod_music_url", "")
    monkeypatch.setattr(settings, "rookie_prod_api_key", "")
    monkeypatch.setattr(settings, "music_generation_provider", "auto")
    assert media_registry.default_media_models()["music"] == "minimal-underscore-v3"

    monkeypatch.setattr(settings, "music_gen_local_url", "http://music-gen:8001")
    assert media_registry.default_media_models()["music"] == "ace-step-1.5"
    music_opts = [o["id"] for o in media_registry.available_media_options()["music"]]
    assert music_opts[0] == "ace-step-1.5"
    assert "minimal-underscore-v3" in music_opts


def test_resolve_music_backend_respects_picker_mode_and_config(monkeypatch):
    monkeypatch.setattr(settings, "music_gen_local_url", "http://music-gen:8001")
    monkeypatch.setattr(settings, "music_generation_provider", "auto")

    assert _resolve_music_backend({"prompt": "editorial piano"}) == "ace_step"
    assert _resolve_music_backend({"prompt": "editorial piano", "mode": "minimal_bed"}) == "programmatic"
    assert _resolve_music_backend({"prompt": "editorial piano", "music_model": "minimal-underscore-v3"}) == "programmatic"
    assert _resolve_music_backend({"prompt": "editorial piano", "music_model": "ace-step-1.5"}) == "ace_step"

    monkeypatch.setattr(settings, "music_gen_local_url", "")
    monkeypatch.setattr(settings, "rookie_prod_music_url", "")
    monkeypatch.setattr(settings, "rookie_prod_api_key", "")
    assert _resolve_music_backend({"prompt": "editorial piano"}) == "programmatic"


@pytest.mark.asyncio
async def test_music_gen_checks_local_first_then_falls_back_to_prod(monkeypatch):
    music_gen.clear_health_cache()
    wav_b64 = base64.b64encode(_sine_wav(220.0, dur_s=1.0)).decode("ascii")
    fake_payload = {
        "model": "ace-step-1.5",
        "engine_variant": "ace-step-1.5-sft",
        "seed": 42,
        "bpm": 108,
        "keyscale": "D minor",
        "duration_seconds": 1.0,
        "sample_rate": 48000,
        "audio_format": "wav",
        "mime_type": "audio/wav",
        "audio_b64": wav_b64,
        "stems": {"drums": wav_b64, "bass": wav_b64, "other": wav_b64, "vocals": wav_b64},
        "stem_format": "wav",
        "stem_mime_type": "audio/wav",
        "stem_rms_db": {"drums": -18.0, "bass": -18.0, "other": -18.0, "vocals": -60.0},
        "charged_credits": 9,
    }

    # Case 1: Local GPU unavailable -> falls back to real prod API with rookie_ key.
    monkeypatch.setattr(settings, "music_gen_local_url", "")
    monkeypatch.setattr(settings, "rookie_prod_music_url", "https://rookie.neuronworks.co.uk")
    monkeypatch.setattr(settings, "rookie_prod_api_key", "rookie_test_secret_key")

    posted: list[tuple[str, dict]] = []

    class _FakeResp:
        status_code = 200
        text = "ok"

        def json(self):
            return fake_payload

    class _FakeClient:
        def __init__(self, *a, **kw):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def post(self, url, json=None, headers=None):
            posted.append((url, headers or {}))
            return _FakeResp()

    with patch("app.providers.music_gen.httpx.AsyncClient", _FakeClient):
        res = await music_gen.render_music(prompt="modern felt piano", bpm=108, duration_seconds=10.0)
    assert res.route == "prod_api"
    assert res.charged_credits_upstream == 9
    assert posted[0][0] == "https://rookie.neuronworks.co.uk/api/v1/music/render"
    assert posted[0][1]["Authorization"] == "Bearer rookie_test_secret_key"

    # Case 2: Local GPU healthy -> calls local directly, zero prod call.
    monkeypatch.setattr(settings, "music_gen_local_url", "http://music-gen:8001")
    with patch("app.providers.music_gen.is_local_music_gen_healthy", AsyncMock(return_value=True)), patch(
        "app.providers.music_gen.generate_music_local_only", AsyncMock(return_value=fake_payload)
    ) as local_mock:
        res_local = await music_gen.render_music(prompt="modern felt piano", bpm=108, duration_seconds=10.0)
    assert res_local.route == "local_gpu"
    assert local_mock.await_count == 1


def test_sculpt_stems_mutes_act1_drums_and_carves_vacuum_window():
    # Put a loud 100 Hz signal ONLY in drums, soft 440 Hz in other, silent bass/vocals.
    stems = {
        "drums": _sine_wav(100.0, dur_s=4.0, amp=0.6),
        "bass": _sine_wav(60.0, dur_s=4.0, amp=0.05),
        "other": _sine_wav(440.0, dur_s=4.0, amp=0.15),
        "vocals": _sine_wav(880.0, dur_s=4.0, amp=0.4),  # Should be muted when mute_vocals=True
    }
    acts = [
        MusicActSpec(start_s=0.0, end_s=1.5, role="sparse_intro"),  # drums=0
        MusicActSpec(start_s=1.5, end_s=3.0, role="groove"),        # drums=0.92
        MusicActSpec(start_s=3.0, end_s=4.0, role="resolve"),       # drums=0
    ]
    vacs = [AudioVacuumWindow(start_s=1.25, end_s=1.50, mode="full_vacuum")]
    wav_bytes, report = sculpt_stems_to_wav(stems, acts, vacuum_windows=vacs, mute_vocals=True, fade_out_seconds=0.3)

    pcm = decode_audio_to_stereo_48k(wav_bytes)
    assert pcm.shape == (int(SR * 4.0), 2)

    def rms_db(s0: float, s1: float) -> float:
        seg = pcm[int(s0 * SR) : int(s1 * SR)]
        return 20.0 * math.log10(float(np.sqrt(np.mean(seg**2) + 1e-12)))

    # Act 2 (with drums) must be dramatically louder than Act 1 (drumless) and vacuum must be near-silent.
    assert rms_db(1.6, 2.8) > rms_db(0.1, 1.1) + 6.0
    assert rms_db(1.28, 1.47) < -60.0
    assert rms_db(3.1, 3.6) < rms_db(1.6, 2.8) - 6.0
    assert report["vacuum_windows"][0]["drop_db"] < -35.0
    assert len(report["acts"]) == 3


def test_audio_object_and_tool_schemas_support_vacuum_windows_and_acts():
    plain = AudioObject(kind="audio", object_id="obj_1", gain_db=0.0)
    assert "vacuum_windows" not in plain.model_dump(mode="json")
    assert "vacuum_windows" not in _compile_audio_object(plain)

    with_vac = AudioObject(
        kind="audio",
        object_id="obj_2",
        gain_db=-2.0,
        vacuum_windows=[AudioVacuumWindow(start_s=8.25, end_s=8.50, mode="hard_stop_keep_tail", tail_ms=220)],
    )
    compiled = _compile_audio_object(with_vac)
    assert compiled["vacuum_windows"] == [
        {"start_s": 8.25, "end_s": 8.5, "mode": "hard_stop_keep_tail", "tail_ms": 220}
    ]

    gen_args = GenerateMusicArgs(
        prompt="Minimalist felt piano underscore",
        bpm=112,
        keyscale="D minor",
        duration_seconds=30.0,
        acts=[MusicActSpec(start_s=0.0, end_s=8.5, role="sparse_intro")],
        vacuum_windows=[AudioVacuumWindow(start_s=8.25, end_s=8.5, mode="full_vacuum")],
    )
    assert gen_args.mode == "studio_auto"
    assert gen_args.keyscale == "D minor"

    arr_args = ArrangeMusicArgs(
        clip_id="clp_music_1",
        acts=[MusicActSpec(start_s=0.0, end_s=10.0, drums=0.0, bass=0.2, melodic=0.8)],
    )
    assert arr_args.clip_id == "clp_music_1"


def test_curated_catalog_retired_holiday_tracks_and_trace_debug_hooks():
    from app.agents.tool_loop import _tool_span_debug

    from app.pipeline.music import build_music_sections

    moods = {entry["mood"] for entry in CURATED_MUSIC_CATALOG}
    assert moods.isdisjoint(RETIRED_CURATED_MOODS)
    assert len(CURATED_MUSIC_CATALOG) >= 20
    for entry in CURATED_MUSIC_CATALOG:
        secs = build_music_sections(entry, duration_seconds=entry["target_duration_seconds"])
        assert len(secs) >= 2, f"{entry['mood']} missing section metadata"

    gen_dbg = _tool_span_debug(
        "generate_music",
        GenerateMusicArgs(
            prompt="Warm felt piano",
            bpm=108,
            keyscale="G major",
            duration_seconds=30.0,
            acts=[MusicActSpec(start_s=0.0, end_s=8.0, role="sparse_intro")],
        ),
        {"duration_seconds": 30.0, "stems_available": True, "score": {"bpm": 108, "model": "ace-step-1.5", "lufs": -15.4}},
    )
    assert gen_dbg is not None
    assert gen_dbg["stems_available"] is True
    assert gen_dbg["acts_count"] == 1

    prev_dbg = _tool_span_debug(
        "preview",
        SimpleNamespace(inspect_seconds=None, ranges=None),
        {
            "visual_evidence_mode": "native_video_stream",
            "diagnostics": {
                "audio_health": {
                    "dialogue_count": 1,
                    "music_count": 1,
                    "sfx_count": 3,
                    "vacuum_windows_count": 1,
                    "warnings": [],
                }
            },
            "windows": [
                {
                    "audio": {
                        "buses": {"voice": {"integrated_lufs": -16.1}, "music": {"integrated_lufs": -31.2}},
                        "masking": [],
                        "health": {
                            "bus_snr": {"music": 15.1},
                            "midband_clash_lu": -14.2,
                            "vacuum_windows_measured": [{"start_s": 8.25, "end_s": 8.5, "mode": "full_vacuum", "drop_lu": -24.5}],
                        },
                    }
                }
            ],
        },
    )
    assert prev_dbg is not None
    assert prev_dbg["audio_diagnostics"]["bus_lufs"]["voice"] == -16.1
    assert prev_dbg["audio_diagnostics"]["midband_clash_lu"] == -14.2
    assert prev_dbg["audio_diagnostics"]["vacuum_windows_measured"][0]["drop_lu"] == -24.5
