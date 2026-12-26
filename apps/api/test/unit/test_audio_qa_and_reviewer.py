"""Unit tests for Wave 3 audio catalog parity, Track A audio health QA, and Track B audio reviewer wiring."""

from __future__ import annotations

import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest

from app.editing.catalog import (
    SoundTuneArgs,
    normalize_custom_sound_graph,
    normalize_sound_tune,
)
from app.editing.schemas import (
    AudioObject,
    Clip,
    ClipSource,
    CompositionContent,
    Fps,
    ImageObject,
    LayoutBox,
    TimeRange,
    Timeline,
    Track,
    VersionSettings,
)
from app.models.schemas import MediaInput, MediaInputType
from app.providers import llm as llm_providers
from app.tools.video.preview import (
    _audio_health_diagnostics,
    _av_sync_deltas,
    composition_diagnostics,
)
from app.tools.video.review import (
    AudioCriticAnswer,
    AudioCriticFinding,
    ContentReviewAnswer,
    run_audio_critic,
    run_preview_director_review,
)

_DUMMY_DIGEST = "0" * 64


def _tr(start_s: float, dur_s: float) -> TimeRange:
    start = round(start_s * 90000)
    end = start + max(1, round(dur_s * 90000))
    return TimeRange(start=start, end=end)


def _make_audio_clip(
    clip_id: str,
    start_s: float,
    dur_s: float,
    snapshot_id: str | None = None,
) -> Clip:
    sid = snapshot_id or str(uuid4())
    return Clip(
        clip_id=clip_id,
        range=_tr(start_s, dur_s),
        source=ClipSource(
            snapshot_id=sid,
            snapshot_digest=_DUMMY_DIGEST,
            source_range=_tr(0.0, dur_s),
        ),
        object=AudioObject(kind="audio", object_id=f"obj_{clip_id}", gain_db=0.0),
    )


def _make_image_clip(clip_id: str, start_s: float, dur_s: float) -> Clip:
    return Clip(
        clip_id=clip_id,
        range=_tr(start_s, dur_s),
        source=ClipSource(
            snapshot_id=str(uuid4()),
            snapshot_digest=_DUMMY_DIGEST,
        ),
        object=ImageObject(
            kind="image",
            object_id=f"obj_{clip_id}",
            layout=LayoutBox(x=0, y=0, width=1920, height=1080),
        ),
    )


# --- Task 1: SoundTuneArgs & 60s / loopable SoundGraph parity ---


def test_sound_tune_args_accepts_peak_ratio():
    tune = SoundTuneArgs(peak_ratio=0.3)
    assert tune.peak_ratio == pytest.approx(0.3)
    normalized = normalize_sound_tune({"peak_ratio": 0.3})
    assert normalized["peak_ratio"] == pytest.approx(0.3)


def test_normalize_custom_sound_graph_supports_60s_and_loopable():
    raw = {
        "durationMs": 60000,
        "loopable": True,
        "tailFadeMs": 5000,
        "layers": [
            {
                "kind": "modal",
                "freqStart": 220,
                "ratios": [1, 2.0],
                "decaysMs": [60000, 12000],
                "gain": 0.5,
                "envelope": {
                    "attackMs": 30000,
                    "riseMs": 15000,
                    "holdMs": 60000,
                    "decayMs": 60000,
                    "releaseMs": 30000,
                },
            }
        ],
    }
    graph = normalize_custom_sound_graph(raw)
    assert graph["durationMs"] == 60000
    assert graph["loopable"] is True
    assert graph["tailFadeMs"] == 5000
    assert graph["layers"][0]["decaysMs"] == [60000, 12000]


def test_normalize_custom_sound_graph_rejects_non_bool_loopable():
    raw = {
        "durationMs": 1000,
        "loopable": "yes",
        "layers": [
            {
                "kind": "oscillator",
                "waveform": "sine",
                "freqStart": 440,
                "gain": 0.5,
                "envelope": {"attackMs": 10, "decayMs": 200},
            }
        ],
    }
    with pytest.raises(ValueError, match="loopable"):
        normalize_custom_sound_graph(raw)


# --- Task 2: Track A peak-corrected _av_sync_deltas & _audio_health_diagnostics ---


def test_av_sync_deltas_uses_peak_offset_ms():
    spec = {
        "fps": {"num": 60, "den": 1},
        "duration_frames": 600,
        "tracks": [
            {
                "kind": "visual",
                "role": "main",
                "clips": [
                    {"clip_id": "v1", "start_frame": 0, "end_frame": 180},
                    {"clip_id": "v2", "start_frame": 180, "end_frame": 600},  # cut at 3.0s
                ],
            },
            {
                "kind": "audio",
                "role": "effect",
                "clips": [
                    {
                        "clip_id": "riser1",
                        "start_frame": 120,  # starts at 2.0s
                        "end_frame": 192,
                        "source": {"acoustics": {"peak_offset_ms": 1000}},  # peak at 3.0s
                    }
                ],
            },
        ],
    }
    deltas = _av_sync_deltas(spec)
    assert len(deltas) == 1
    assert deltas[0]["cut_seconds"] == pytest.approx(3.0)
    assert deltas[0]["nearest_sfx_seconds"] == pytest.approx(3.0)
    assert deltas[0]["sfx_delta_ms"] == 0


def test_audio_health_detects_oversaturation_high_freq_synthetic_and_misaligned():
    fps = 30
    dur_s = 50.0
    sid_ui = str(uuid4())
    sid_riser = str(uuid4())
    sid_voice = str(uuid4())
    sid_music = str(uuid4())

    # 42 synthetic SFX across 50s -> sfx_per_10s = 8.4 (> 2.5), all synthetic (>= 8, foley=0),
    # mostly bright UI pops, and riser starting at cut 10.0s with 800ms peak offset.
    sfx_clips = []
    spec_sfx_clips = []
    for i in range(41):
        t = 0.5 + i * 1.15
        c = _make_audio_clip(f"sfx_{i}", t, 0.25, snapshot_id=sid_ui)
        sfx_clips.append(c)
        spec_sfx_clips.append({
            "clip_id": c.clip_id,
            "start_frame": round(t * fps),
            "end_frame": round((t + 0.25) * fps),
            "source": {"snapshot_id": sid_ui, "acoustics": {"peak_offset_ms": 10}},
            "object": {"kind": "audio"},
        })
    riser = _make_audio_clip("riser_bad", 10.0, 1.0, snapshot_id=sid_riser)
    sfx_clips.append(riser)
    spec_sfx_clips.append({
        "clip_id": "riser_bad",
        "start_frame": 300,
        "end_frame": 330,
        "source": {"snapshot_id": sid_riser, "acoustics": {"peak_offset_ms": 800}},
        "object": {"kind": "audio"},
    })

    content = CompositionContent(
        settings=VersionSettings(width=1920, height=1080, fps=Fps(num=fps, den=1)),
        timeline=Timeline(
            tracks=[
                Track(track_id="t_v", kind="visual", role="main", order=0, clips=[
                    _make_image_clip("v1", 0.0, 10.0),
                    _make_image_clip("v2", 10.0, 40.0),
                ]),
                Track(track_id="t_d", kind="audio", role="dialogue", order=1, clips=[
                    _make_audio_clip("d1", 0.0, 45.0, snapshot_id=sid_voice),
                ]),
                Track(track_id="t_m", kind="audio", role="music", order=2, clips=[
                    _make_audio_clip("m1", 0.0, 50.0, snapshot_id=sid_music),
                ]),
                Track(track_id="t_sfx", kind="audio", role="effect", order=3, clips=sfx_clips),
            ]
        ),
    )
    spec = {
        "width": 1920,
        "height": 1080,
        "fps": {"num": fps, "den": 1},
        "duration_frames": int(dur_s * fps),
        "tracks": [
            {"kind": "visual", "role": "main", "clips": [
                {"clip_id": "v1", "start_frame": 0, "end_frame": 300, "object": {"kind": "image", "layout": {"x": 0, "y": 0, "width": 1920, "height": 1080}}},
                {"clip_id": "v2", "start_frame": 300, "end_frame": 1500, "object": {"kind": "image", "layout": {"x": 0, "y": 0, "width": 1920, "height": 1080}}},
            ]},
            {"kind": "audio", "role": "effect", "clips": spec_sfx_clips},
        ],
    }
    source_metas = {
        sid_ui: {
            "origin": {"kind": "sound_recipe", "recipe_id": "ui_pop", "category": "pop"},
            "acoustics": {"peak_offset_ms": 10, "bright_ratio": 0.62, "sync_cue": "onset"},
        },
        sid_riser: {
            "origin": {"kind": "sound_recipe", "recipe_id": "cinematic_riser", "category": "riser"},
            "acoustics": {"peak_offset_ms": 800, "bright_ratio": 0.25, "sync_cue": "end_peak"},
        },
    }

    diag = composition_diagnostics(content, spec, source_metas=source_metas)
    health = diag["audio_health"]
    assert health["dialogue_count"] == 1
    assert health["music_count"] == 1
    assert health["sfx_count"] == 42
    assert health["foley_count"] == 0
    assert health["sfx_per_10s"] == pytest.approx(8.4)
    assert health["sfx_oversaturated"] is True
    assert health["high_freq_ui_overload"] is True
    assert health["all_synthetic_palette"] is True
    assert len(health["sfx_peak_misaligned"]) == 1
    assert health["sfx_peak_misaligned"][0]["clip_id"] == "riser_bad"
    assert health["sfx_peak_misaligned"][0]["peak_after_cut_ms"] == pytest.approx(800.0)
    assert {
        "sfx_oversaturated",
        "high_freq_ui_overload",
        "all_synthetic_palette",
        "sfx_peak_misaligned",
    }.issubset(set(health["warnings"]))


def test_audio_health_cluster_collisions_skip_typing():
    fps = 30
    sid_type = str(uuid4())
    sid_hit = str(uuid4())
    content = CompositionContent(
        settings=VersionSettings(width=1920, height=1080, fps=Fps(num=fps, den=1)),
        timeline=Timeline(
            tracks=[
                Track(track_id="t_sfx", kind="audio", role="effect", order=0, clips=[
                    _make_audio_clip("k1", 1.0, 0.1, snapshot_id=sid_type),
                    _make_audio_clip("k2", 1.1, 0.1, snapshot_id=sid_type),
                    _make_audio_clip("h1", 3.0, 0.3, snapshot_id=sid_hit),
                    _make_audio_clip("h2", 3.15, 0.3, snapshot_id=sid_hit),
                ]),
            ]
        ),
    )
    spec = {
        "fps": {"num": fps, "den": 1},
        "duration_frames": 300,
        "tracks": [],
    }
    source_metas = {
        sid_type: {"origin": {"kind": "library_sfx", "slug": "foley_typing_key"}, "acoustics": {"peak_offset_ms": 0}},
        sid_hit: {"origin": {"kind": "library_sfx", "slug": "foley_wood_hit"}, "acoustics": {"peak_offset_ms": 0}},
    }
    health = _audio_health_diagnostics(content, spec, source_metas)
    assert health["foley_count"] == 4
    assert health["sfx_count"] == 0
    assert health["sfx_cluster_collisions"] == 1
    assert "sfx_cluster_collisions" in health["warnings"]


# --- Task 3: Track B provider routing, audio_available_to_model, and audio_health forwarding ---


def test_review_provider_routing_and_audio_client():
    import sys

    class _FakeGeminiClient:
        provider = "gemini"

        def __init__(self, model: str | None = None):
            self.model = model or "gemini-2.5-pro"
            self.capabilities = SimpleNamespace(understands_video_audio=True)

    fake_gemini_mod = SimpleNamespace(GeminiClient=_FakeGeminiClient)
    with (
        patch.dict(sys.modules, {"app.providers.llm.gemini": fake_gemini_mod}),
        patch.object(llm_providers, "settings") as mock_settings,
    ):
        mock_settings.review_video_provider = "gemini"
        mock_settings.review_video_model = "MiniMax-M4"
        mock_settings.gemini_api_key = "test-key"
        mock_settings.gemini_model = "gemini-2.5-pro"
        mock_settings.review_audio_provider = "gemini"
        mock_settings.review_audio_model = "gemini-2.5-flash"

        vclient = llm_providers.get_video_review_client()
        aclient = llm_providers.get_audio_review_client()
        assert vclient.provider == "gemini"
        assert vclient.model == "gemini-2.5-pro"
        assert vclient.capabilities.understands_video_audio is True
        assert aclient is not None
        assert aclient.provider == "gemini"
        assert aclient.model == "gemini-2.5-flash"

    with patch.object(llm_providers, "settings") as mock_settings:
        mock_settings.review_audio_provider = ""
        mock_settings.gemini_api_key = ""
        assert llm_providers.get_audio_review_client() is None


@pytest.mark.asyncio
async def test_run_audio_critic_merges_and_fails_gracefully():
    fake_client = SimpleNamespace(
        generate=AsyncMock(
            return_value=AudioCriticAnswer(
                findings=[
                    AudioCriticFinding(
                        kind="aesthetic_suggestion",
                        category="upgrade",
                        observed="Bright UI pops repeat over narration.",
                        suggestion="Replace pops with softer foley clicks.",
                        recheck_seconds=(4.0, 9.0),
                    )
                ]
            )
        )
    )
    with patch("app.providers.llm.get_audio_review_client", return_value=fake_client):
        findings = await run_audio_critic(b"m4a-bytes", {"sfx_oversaturated": True}, "Keep voice clear")
    assert len(findings) == 1
    assert findings[0]["channel"] == "audio"
    assert findings[0]["frame_id"] == "VIDEO"
    assert findings[0]["category"] == "upgrade"

    broken_client = SimpleNamespace(generate=AsyncMock(side_effect=RuntimeError("provider down")))
    with patch("app.providers.llm.get_audio_review_client", return_value=broken_client):
        assert await run_audio_critic(b"m4a-bytes", {}, "req") == []


@pytest.mark.asyncio
async def test_run_preview_director_review_forwards_audio_health_and_capability():
    captured_kwargs: dict = {}

    async def _fake_call(**kwargs):
        captured_kwargs.update(kwargs)
        return ContentReviewAnswer(verdict="ready", summary="Looks clean.", findings=[])

    fake_reviewer = SimpleNamespace(
        client=SimpleNamespace(
            provider="bai",
            model="gemini-4-neon",
            capabilities=SimpleNamespace(understands_video_audio=True),
        ),
        call=_fake_call,
    )
    spec = {"fps": {"num": 30, "den": 1}, "duration_frames": 300, "width": 1920, "height": 1080, "tracks": []}
    diagnostics = {"audio_health": {"sfx_oversaturated": True, "warnings": ["sfx_oversaturated"]}}
    media = (MediaInput(type=MediaInputType.VIDEO, mime="video/mp4", data_url="data:video/mp4;base64,AAAA"),)

    with patch("app.tools.video.agents.video_reviewer", fake_reviewer):
        report = await run_preview_director_review(
            requirements="Make a crisp product demo.",
            spec=spec,
            diagnostics=diagnostics,
            media=media,
            evidence={"video_has_audio_stream": True, "windows": []},
            visual_evidence_mode="native_video_stream",
        )
    assert report is not None
    assert report["evidence_scope"]["audio_available_to_model"] is True
    assert report["evidence_scope"]["reviewer_provider"] == "bai"
    assert report["evidence_scope"]["reviewer_model"] == "gemini-4-neon"
    from app.agents.tool_loop import _tool_span_debug

    span_dbg = _tool_span_debug("review_video", None, report)
    assert span_dbg is not None
    assert span_dbg["reviewer_provider"] == "bai"
    assert span_dbg["reviewer_model"] == "gemini-4-neon"
    det = json.loads(captured_kwargs["deterministic_checks"])
    assert det["audio_health"]["sfx_oversaturated"] is True
    assert "sfx_oversaturated" in det["audio_health"]["warnings"]
