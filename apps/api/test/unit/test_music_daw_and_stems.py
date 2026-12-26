"""Unit tests for ACE-Step 1.5 music billing/picker, local->prod fallback, 0ms 4-stem sculpting,
cross-tenant stem isolation, music_arc projection, CancelledError hold release, catalog contraction,
and joint Trace debug hooks.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import math
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import numpy as np
import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from app.config import settings
from app.editing.schemas import AudioObject, AudioVacuumWindow, Clip, ClipSource, CompositionContent, TimeRange, Timeline, Track, VersionSettings
from app.editing.service import _music_arc_projection
from app.editing.timing import SOURCE_TIMEBASE
from app.editing.video_spec import _compile_audio_object
from app.pipeline.media_jobs import _resolve_music_backend
from app.pipeline.music import CURATED_MUSIC_CATALOG, RETIRED_CURATED_MOODS
from app.pipeline.routes.music import MusicRenderRequest, MusicSeparateRequest, render_music_endpoint
from app.platform.billing import CreditsInsufficientError, credits_for_usd
from app.providers import media_registry, music_gen
from app.tools.music.score import ArrangeMusicArgs, GenerateMusicArgs
from app.tools.music.stems import (
    SR,
    MusicActSpec,
    decode_audio_to_stereo_48k,
    encode_stereo_48k_wav,
    sculpt_stems_to_mp3,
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

    monkeypatch.setattr(settings, "music_gen_local_url", "http://music-gen:8001")
    with patch("app.providers.music_gen.is_local_music_gen_healthy", AsyncMock(return_value=True)), patch(
        "app.providers.music_gen.generate_music_local_only", AsyncMock(return_value=fake_payload)
    ) as local_mock:
        res_local = await music_gen.render_music(prompt="modern felt piano", bpm=108, duration_seconds=10.0)
    assert res_local.route == "local_gpu"
    assert local_mock.await_count == 1


def test_sculpt_stems_mutes_act1_drums_smooths_gaps_and_encodes_compact_mp3():
    stems = {
        "drums": _sine_wav(100.0, dur_s=4.0, amp=0.6),
        "bass": _sine_wav(60.0, dur_s=4.0, amp=0.05),
        "other": _sine_wav(440.0, dur_s=4.0, amp=0.15),
        "vocals": _sine_wav(880.0, dur_s=4.0, amp=0.4),
    }
    # Deliberately include an uncovered gap (1.2..1.6) and trailing default tail (3.4..4.0)
    acts = [
        MusicActSpec(start_s=0.0, end_s=1.2, role="sparse_intro"),
        MusicActSpec(start_s=1.6, end_s=2.8, role="groove"),
        MusicActSpec(start_s=2.8, end_s=3.4, role="resolve"),
    ]
    wav_bytes, report = sculpt_stems_to_wav(stems, acts, mute_vocals=True, fade_out_seconds=0.3)
    pcm = decode_audio_to_stereo_48k(wav_bytes)
    assert pcm.shape == (int(SR * 4.0), 2)

    # Every edge transition must be smooth (no single-sample hard step jump > 0.08).
    max_step = float(np.max(np.abs(np.diff(pcm[:, 0]))))
    assert max_step < 0.08

    def rms_db(s0: float, s1: float) -> float:
        seg = pcm[int(s0 * SR) : int(s1 * SR)]
        return 20.0 * math.log10(float(np.sqrt(np.mean(seg**2) + 1e-12)))

    assert rms_db(1.7, 2.7) > rms_db(0.1, 1.1) + 6.0
    assert rms_db(2.9, 3.3) < rms_db(1.7, 2.7) - 6.0
    assert len(report["acts"]) == 3
    assert report["acts"][0]["role"] == "sparse_intro"
    assert report["acts"][0]["drums"] == 0.0

    mp3_bytes, mp3_report = sculpt_stems_to_mp3(stems, acts, mute_vocals=True, fade_out_seconds=0.3)
    assert len(mp3_bytes) < len(wav_bytes) * 0.35
    assert mp3_report["acts"][1]["role"] == "groove"


def test_converged_music_schemas_remove_harmony_cover_chords_and_baked_vacuums():
    plain = AudioObject(kind="audio", object_id="obj_1", gain_db=0.0)
    assert "vacuum_windows" not in plain.model_dump(mode="json")
    assert "vacuum_windows" not in _compile_audio_object(plain)

    # vacuum_windows stays first-class on timeline AudioObject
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

    # generate_music retains acts[] but rejects harmony_cover, vacuum_windows, and >90s
    gen_args = GenerateMusicArgs(
        prompt="Minimalist felt piano underscore",
        bpm=112,
        keyscale="D minor",
        duration_seconds=30.0,
        acts=[MusicActSpec(start_s=0.0, end_s=8.5, role="sparse_intro")],
    )
    assert gen_args.mode == "studio_auto"
    assert gen_args.keyscale == "D minor"
    assert len(gen_args.acts or []) == 1

    with pytest.raises(ValidationError):
        GenerateMusicArgs(prompt="piano", mode="harmony_cover")  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        GenerateMusicArgs(prompt="piano", duration_seconds=95.0)
    with pytest.raises(ValidationError):
        GenerateMusicArgs(prompt="piano", vacuum_windows=[])  # type: ignore[call-arg]
    with pytest.raises(ValidationError):
        MusicActSpec(start_s=0.0, end_s=5.0, chords=["Dm", "F"])  # type: ignore[call-arg]

    arr_args = ArrangeMusicArgs(
        clip_id="clp_music_1",
        acts=[MusicActSpec(start_s=0.0, end_s=10.0, drums=0.0, bass=0.2, melodic=0.8)],
    )
    assert arr_args.clip_id == "clp_music_1"
    with pytest.raises(ValidationError):
        ArrangeMusicArgs(clip_id="clp_music_1", acts=arr_args.acts, vacuum_windows=[])  # type: ignore[call-arg]

    # Render & separate route caps
    with pytest.raises(ValidationError):
        MusicRenderRequest(prompt="piano", duration_seconds=120.0)
    with pytest.raises(ValidationError):
        MusicSeparateRequest(audio_b64="A" * 22_000_000)


@pytest.mark.asyncio
async def test_render_music_route_releases_hold_on_cancelled_error_and_structured_402():
    user = SimpleNamespace(id=uuid4())
    req = MusicRenderRequest(prompt="Modern minimalist felt piano", duration_seconds=30.0)

    db = AsyncMock()
    # Case 1: 402 structured envelope
    with (
        patch("app.pipeline.routes.music.credits_for_cost", AsyncMock(return_value=9)),
        patch(
            "app.pipeline.routes.music.hold_media",
            AsyncMock(side_effect=CreditsInsufficientError(balance=3, required=9)),
        ),
    ):
        with pytest.raises(HTTPException) as exc_info:
            await render_music_endpoint(req, db, user)
        assert exc_info.value.status_code == 402
        assert exc_info.value.detail == {"code": "credits.insufficient", "balance": 3, "required": 9}

    # Case 2: CancelledError releases hold via shield
    release_mock = AsyncMock()
    with (
        patch("app.pipeline.routes.music.credits_for_cost", AsyncMock(return_value=9)),
        patch("app.pipeline.routes.music.hold_media", AsyncMock()),
        patch("app.pipeline.routes.music.generate_music_local_only", AsyncMock(side_effect=asyncio.CancelledError())),
        patch("app.pipeline.routes.music._release_music_hold", release_mock),
    ):
        with pytest.raises(asyncio.CancelledError):
            await render_music_endpoint(req, db, user)
    assert release_mock.await_count == 1
    assert release_mock.await_args.args[0] == user.id
    assert release_mock.await_args.args[2] == 9


@pytest.mark.asyncio
async def test_arrange_existing_music_stores_platform_stems_under_shared_music_prefix():
    from app.tools.video.music_preparation import arrange_existing_music

    music_id = uuid4()
    user_id = uuid4()
    project = SimpleNamespace(id=uuid4(), user_id=user_id)
    fake_music = SimpleNamespace(
        id=music_id,
        title="Precision Tech Pulse",
        ext="mp3",
        file_path=f"music/{music_id}.mp3",
        is_public=True,
        generated_by_user_id=None,
        meta={},
    )
    stem_wav = _sine_wav(220.0, dur_s=2.0)
    saved_keys: list[str] = []

    class _FakeDb:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def get(self, model, pk):
            return fake_music

        async def commit(self):
            return None

        async def refresh(self, obj):
            return None

    async def _fake_save(key, data, content_type=None):
        saved_keys.append(key)

    sep_res = music_gen.StemSeparationResult(
        stems={"drums": stem_wav, "bass": stem_wav, "other": stem_wav, "vocals": stem_wav},
        stem_format="mp3",
        stem_mime_type="audio/mpeg",
        stem_rms_db={"drums": -18.0, "bass": -20.0, "other": -16.0, "vocals": -60.0},
        sample_rate=44100,
        duration_seconds=2.0,
        route="local_gpu",
    )
    fake_snap = SimpleNamespace(id=uuid4(), digest="a" * 64)

    async def _fake_store(data, suffix, content_type, directory=""):
        return (f"{directory}/arranged{suffix}", hashlib.sha256(data).hexdigest())

    with (
        patch("app.tools.video.music_preparation.AsyncSessionLocal", lambda: _FakeDb()),
        patch("app.tools.video.music_preparation.storage.read", AsyncMock(return_value=stem_wav)),
        patch("app.tools.video.music_preparation.storage.save", AsyncMock(side_effect=_fake_save)),
        patch("app.tools.video.music_preparation.storage.exists", AsyncMock(return_value=False)),
        patch("app.tools.video.music_preparation.store_source_bytes", AsyncMock(side_effect=_fake_store)),
        patch("app.providers.music_gen.separate_music_stems", AsyncMock(return_value=sep_res)),
        patch("app.tools.video.media_analysis.store_media_analysis", AsyncMock(return_value={"key": "a.json"})),
        patch("app.editing.sources.register_snapshot", AsyncMock(return_value=fake_snap)),
    ):
        res = await arrange_existing_music(
            project=project,
            music_id=music_id,
            acts=[MusicActSpec(start_s=0.0, end_s=2.0, role="sparse_intro")],
        )

    assert res["separated_now"] is True
    stem_keys = [k for k in saved_keys if "/stems/" in k]
    assert len(stem_keys) == 4
    assert all(k.startswith(f"music/{music_id}/stems/") for k in stem_keys)
    assert all(str(user_id) not in k for k in stem_keys)


def test_music_arc_projection_supports_both_curated_seconds_and_nested_stems():
    owner_id = uuid4()
    snap_id = uuid4()
    timebase = 90000
    content = CompositionContent(
        settings=VersionSettings(width=1920, height=1080, fps={"num": 30, "den": 1}, timebase=timebase),
        sources=[],
        scenes=[],
        timeline=Timeline(
            tracks=[
                Track(
                    track_id="trk_music",
                    kind="audio",
                    role="music",
                    order=1,
                    clips=[
                        Clip(
                            clip_id="clp_bgm",
                            scene_id="sc_1",
                            range=TimeRange(start=0, end=30 * timebase),
                            source=ClipSource(
                                snapshot_id=snap_id,
                                snapshot_digest="b" * 64,
                                source_range=TimeRange(start=0, end=30 * SOURCE_TIMEBASE),
                            ),
                            object=AudioObject(kind="audio", object_id="obj_bgm", gain_db=0.0),
                        )
                    ],
                )
            ]
        ),
    )

    # Case 1: arranged stems format (label + nested stems)
    arc1 = _music_arc_projection(
        content,
        {
            snap_id: {
                "owner_id": owner_id,
                "meta": {
                    "music": {"title": "Arranged", "stems_available": True},
                    "sections": [
                        {"label": "sparse_intro", "start_s": 0.0, "end_s": 10.0, "stems": {"drums": 0.0, "bass": 0.18, "melodic": 0.8}},
                    ],
                },
            }
        },
        owner_id,
    )
    assert arc1 is not None and len(arc1["sections"]) == 1
    assert arc1["sections"][0]["role"] == "sparse_intro"
    assert arc1["sections"][0]["drums"] == 0.0
    assert arc1["sections"][0]["melodic"] == 0.8

    # Case 2: curated catalog format (start_seconds / end_seconds / name)
    arc2 = _music_arc_projection(
        content,
        {
            snap_id: {
                "owner_id": owner_id,
                "meta": {
                    "music": {"title": "Curated"},
                    "sections": [
                        {"name": "intro", "start_seconds": 0.0, "end_seconds": 8.0, "energy": "calm"},
                        {"name": "groove", "start_seconds": 8.0, "end_seconds": 25.0, "energy": "medium"},
                    ],
                },
            }
        },
        owner_id,
    )
    assert arc2 is not None and len(arc2["sections"]) == 2
    assert arc2["sections"][0]["role"] == "intro"
    assert arc2["sections"][1]["start_s"] == 8.0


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


def test_step1_regressions_tiled_stems_beat_grid_sections_vacuum_rebase_and_audio_pan():
    from app.agents.tool_loop import _tool_span_debug
    from app.chat.editor import _resolve_music_section_start
    from app.editing.advanced_ops import build_animate_object_ops
    from app.editing.revisions import music_clips_for_window
    from app.editing.temporal import apply_temporal_edit, slice_clip
    from app.editing.edits import EditTarget, TemporalEdit
    from app.models.schemas import VideoRangeScrubTarget
    from app.tools.video.preview import project_video_scrub

    # 1. Tiled 4-stem sculpting across duration longer than source track preserves per-act choreography
    stems = {
        "drums": _sine_wav(100.0, dur_s=2.0, amp=0.6),
        "bass": _sine_wav(60.0, dur_s=2.0, amp=0.05),
        "other": _sine_wav(440.0, dur_s=2.0, amp=0.15),
        "vocals": _sine_wav(880.0, dur_s=2.0, amp=0.0),
    }
    acts = [
        MusicActSpec(start_s=0.0, end_s=1.5, role="sparse_intro"),
        MusicActSpec(start_s=1.5, end_s=3.5, role="groove"),
        MusicActSpec(start_s=3.5, end_s=4.5, role="resolve"),
    ]
    wav_bytes, rep = sculpt_stems_to_wav(
        stems, acts, mute_vocals=True, fade_out_seconds=0.0, source_start_s=0.0, target_duration_s=4.5
    )
    pcm = decode_audio_to_stereo_48k(wav_bytes)
    assert abs(len(pcm) / SR - 4.5) < 0.01

    def rms_db(s0: float, s1: float) -> float:
        seg = pcm[int(s0 * SR) : int(s1 * SR)]
        return 20.0 * math.log10(float(np.sqrt(np.mean(seg**2) + 1e-12)))

    # Act 2 (groove across the 2.0s loop seam!) must stay loud, Act 3 (resolve) must drop cleanly.
    assert rms_db(2.2, 3.3) > rms_db(0.2, 1.2) + 6.0
    assert rms_db(3.7, 4.3) < rms_db(2.2, 3.3) - 6.0
    assert rep["duration_seconds"] == pytest.approx(4.5, abs=0.02)

    # 2. _resolve_music_section_start accepts ACE-Step / arranged start_s & role as well as start_seconds
    arranged_meta = {
        "sections": [
            {"label": "sparse_intro", "role": "sparse_intro", "start_s": 0.0, "end_s": 8.0},
            {"label": "climax", "role": "climax", "start_s": 16.0, "end_s": 28.0},
        ]
    }
    assert _resolve_music_section_start(
        arranged_meta, start_section="climax", align_section_at=None, clip_start_seconds=0.0, duration_seconds=30.0
    ) == pytest.approx(16.0)

    # 3. Decoupled fades on AudioObject + audio.pan animation via build_animate_object_ops
    tb = 90000
    snap_id = uuid4()
    clips = music_clips_for_window(
        settings=VersionSettings(width=1920, height=1080, fps={"num": 30, "den": 1}, timebase=tb),
        start=0,
        end=30 * tb,
        source_id=snap_id,
        digest="d" * 64,
        source_ticks=30 * SOURCE_TIMEBASE,
        id_stem="bgm1",
        gain_db=0.0,
        fade_in_seconds=0.8,
        fade_out_seconds=1.5,
        vacuum_windows=[
            AudioVacuumWindow(start_s=5.0, end_s=5.3, mode="full_vacuum"),
            AudioVacuumWindow(start_s=14.8, end_s=15.1, mode="hard_stop_keep_tail"),
        ],
    )
    clip = clips[0]
    assert clip.object.fade_in_seconds == 0.8
    assert clip.object.fade_out_seconds == 1.5
    assert clip.animations == []
    compiled_obj = _compile_audio_object(clip.object)
    assert compiled_obj["fade_in_seconds"] == 0.8
    assert compiled_obj["fade_out_seconds"] == 1.5

    content = CompositionContent(
        settings=VersionSettings(width=1920, height=1080, fps={"num": 30, "den": 1}, timebase=tb),
        sources=[],
        scenes=[],
        timeline=Timeline(tracks=[Track(track_id="trk_music", kind="audio", role="music", order=1, clips=[clip])]),
    )
    pan_ops, pan_info = build_animate_object_ops(
        content,
        clip,
        prop="audio.pan",
        mode="replace",
        keyframes=[{"at_seconds": 0.0, "value": -0.5}, {"at_seconds": 10.0, "value": 0.5}],
    )
    assert pan_info["property"] == "audio.pan"
    assert len(pan_ops) == 1

    # 4. project_video_scrub & temporal edits rebase vacuum_windows cleanly (no vanished or phantom windows)
    projected, _ = project_video_scrub(content, VideoRangeScrubTarget(start_seconds=10.0, end_seconds=20.0))
    proj_clip = projected.timeline.tracks[0].clips[0]
    assert len(proj_clip.object.vacuum_windows) == 1
    assert proj_clip.object.vacuum_windows[0].start_s == pytest.approx(4.8, abs=0.01)
    assert proj_clip.object.vacuum_windows[0].end_s == pytest.approx(5.1, abs=0.01)
    assert proj_clip.object.fade_in_seconds is None
    assert proj_clip.object.fade_out_seconds is None

    sliced = slice_clip(content, clip, TimeRange(start=10 * tb, end=20 * tb))
    assert len(sliced.object.vacuum_windows) == 1
    assert sliced.object.vacuum_windows[0].start_s == pytest.approx(14.8, abs=0.01)

    moved = apply_temporal_edit(
        content,
        TemporalEdit(op="temporal_edit", action="move", target=EditTarget(kind="clip", id=clip.clip_id), start=5 * tb),
    )
    moved_clip = moved.timeline.tracks[0].clips[0]
    assert [w.start_s for w in moved_clip.object.vacuum_windows] == [pytest.approx(10.0), pytest.approx(19.8)]

    # 5. Track A/B trace debug hooks surface abrupt_ending, loudness_dynamic_range_lu, and audio_critic_status
    rev_dbg = _tool_span_debug(
        "review_video",
        None,
        {
            "verdict": "ready",
            "evidence_scope": {
                "audio_available_to_model": False,
                "audio_critic_status": "ok",
                "audio_critic_ran": True,
                "audio_critic_findings_count": 0,
            },
        },
    )
    assert rev_dbg is not None
    assert rev_dbg["audio_critic_status"] == "ok"
    assert rev_dbg["audio_critic_ran"] is True
    assert rev_dbg["audio_critic_findings_count"] == 0

    prev_dbg2 = _tool_span_debug(
        "preview",
        SimpleNamespace(inspect_seconds=None, ranges=None),
        {
            "windows": [
                {
                    "audio": {
                        "health": {
                            "abrupt_ending": True,
                            "max_silence_gap_s": 0.4,
                            "loudness_arc_10": [-4.0, -1.0, 2.5, 0.0],
                        }
                    }
                }
            ]
        },
    )
    assert prev_dbg2 is not None
    assert prev_dbg2["audio_diagnostics"]["abrupt_ending"] is True
    assert prev_dbg2["audio_diagnostics"]["loudness_dynamic_range_lu"] == pytest.approx(6.5)


@pytest.mark.asyncio
async def test_seed_default_music_permanently_deletes_retired_holiday_tracks():
    from app.pipeline import music as music_mod

    retired_id = uuid4()
    retired_row = SimpleNamespace(
        id=retired_id,
        mood="holiday-jingle-joy",
        status="archived",
        is_public=False,
        file_path=f"music/{retired_id}.mp3",
        meta={"stems": {"drums": f"music/{retired_id}/stems/drums.mp3"}},
    )
    deleted_keys: list[str] = []
    deleted_rows: list[object] = []

    async def _fake_get_by_mood(_db, mood: str):
        return retired_row if mood == "holiday-jingle-joy" else None

    async def _fake_delete_storage(key: str):
        deleted_keys.append(key)

    class _FakeDb:
        async def delete(self, obj):
            deleted_rows.append(obj)

        async def commit(self):
            return None

    with (
        patch.object(music_mod, "get_music_by_mood", AsyncMock(side_effect=_fake_get_by_mood)),
        patch.object(music_mod, "delete", AsyncMock(side_effect=_fake_delete_storage)),
        patch.object(music_mod, "CURATED_MUSIC_CATALOG", []),
    ):
        await music_mod.seed_default_music(_FakeDb())

    assert deleted_rows == [retired_row]
    assert f"music/{retired_id}.mp3" in deleted_keys
    assert f"music/{retired_id}/stems/drums.mp3" in deleted_keys
