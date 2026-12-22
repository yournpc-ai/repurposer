"""Unit tests for Wave 1 audio architecture overhaul: loudness, BeatGrid SSOT, indexing, ranking, and Foley sync."""

from __future__ import annotations

import hashlib
import io
import json
import math
import wave
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import numpy as np
import pytest
from sqlalchemy.dialects import postgresql

from app.catalog import audio_search
from app.catalog.sfx_ingest import (
    Recording,
    analyze_audio,
    foley_material,
    sync_curated_foley,
)
from app.models.tables import Music, SoundEffect, index_library_audio
from app.pipeline.music import (
    CURATED_MUSIC_CATALOG,
    CURRENT_MUSIC_ANALYSIS_VERSION,
    measure_audio_lufs,
)
from app.tools.music.beats import BEAT_GRID_ANALYZER_VERSION, analyze_beat_grid
from app.tools.music.loudness import measure_audio_acoustics, measure_integrated_lufs


def _wav_bytes(pcm: np.ndarray, rate: int = 48000) -> bytes:
    """Encode mono (N,) or stereo (2, N) float array in [-1, 1] as 16-bit PCM WAV."""
    if pcm.ndim == 1:
        interleaved = np.clip(pcm, -1.0, 1.0)
        channels = 1
    else:
        channels = pcm.shape[0]
        interleaved = np.clip(pcm.T.reshape(-1), -1.0, 1.0)
    int16 = (interleaved * 32767.0).astype("<i2")
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(channels)
        wf.setsampwidth(2)
        wf.setframerate(rate)
        wf.writeframes(int16.tobytes())
    return buf.getvalue()


def _pulse_train_wav(*, bpm: float, duration_s: float = 16.0, rate: int = 22050) -> bytes:
    n = int(rate * duration_s)
    pcm = np.zeros(n, dtype=np.float64)
    period = 60.0 / bpm
    t_hit = np.arange(int(rate * 0.06)) / rate
    # Crisp pitched click/kick transient so spectral flux spikes sharply on each beat.
    hit = 0.85 * np.exp(-t_hit * 45.0) * (
        np.sin(2.0 * math.pi * 120.0 * t_hit) + 0.5 * np.sin(2.0 * math.pi * 2400.0 * t_hit)
    )
    beat_idx = 0
    while True:
        pos = int(round((0.2 + beat_idx * period) * rate))
        if pos >= n:
            break
        end = min(n, pos + len(hit))
        pcm[pos:end] += hit[: end - pos]
        beat_idx += 1
    return _wav_bytes(pcm, rate=rate)


def test_loudness_metrics_k_weighting_active_db_tail_and_brightness():
    rate = 48000
    t = np.arange(rate, dtype=np.float64) / rate

    # Low vs high frequency sine at identical amplitude: BS.1770 K-weighting boosts >= ~1.5 kHz by ~+4 dB.
    low_200 = _wav_bytes(0.25 * np.sin(2.0 * math.pi * 200.0 * t), rate=rate)
    high_4k = _wav_bytes(0.25 * np.sin(2.0 * math.pi * 4000.0 * t), rate=rate)
    ac_low = measure_audio_acoustics(low_200)
    ac_high = measure_audio_acoustics(high_4k)

    expected_keys = {
        "duration_ms",
        "peak_offset_ms",
        "peak_dbfs",
        "lufs",
        "active_db_35ms",
        "tail_ms",
        "bright_ratio",
        "waveform_peaks",
        "content_sha256",
    }
    assert expected_keys.issubset(ac_low.keys())
    assert ac_low["duration_ms"] == 1000
    assert len(ac_low["waveform_peaks"]) == 32
    assert all(0.0 <= p <= 1.0 for p in ac_low["waveform_peaks"])
    assert ac_low["bright_ratio"] < 0.05
    assert ac_high["bright_ratio"] > 0.95
    assert ac_low["lufs"] is not None and ac_high["lufs"] is not None
    # K-weighting shelf boosts 4 kHz relative to 200 Hz by ~3.5-4.5 dB.
    assert ac_high["lufs"] - ac_low["lufs"] == pytest.approx(4.0, abs=0.9)
    assert ac_low["peak_dbfs"] == pytest.approx(20 * math.log10(0.25), abs=0.1)
    assert ac_low["active_db_35ms"] == pytest.approx(10 * math.log10(0.25**2 / 2), abs=0.15)
    assert ac_low["tail_ms"] == pytest.approx(950.0, abs=15.0)
    assert ac_low["content_sha256"] == hashlib.sha256(low_200).hexdigest()

    # Short click transient followed by silence has short tail_ms and measurable active_db_35ms.
    click = np.zeros(rate, dtype=np.float64)
    tc = np.arange(int(rate * 0.02)) / rate
    click[int(rate * 0.05) : int(rate * 0.05) + len(tc)] = 0.8 * np.exp(-tc * 200.0) * np.sin(
        2.0 * math.pi * 3500.0 * tc
    )
    ac_click = measure_audio_acoustics(_wav_bytes(click, rate=rate))
    assert ac_click["tail_ms"] < 100.0
    assert ac_click["bright_ratio"] > 0.7
    assert ac_click["active_db_35ms"] is not None and ac_click["active_db_35ms"] > -25.0

    # Opposite-polarity stereo must NOT cancel bright_ratio.
    mono_hi = 0.25 * np.sin(2.0 * math.pi * 5000.0 * t)
    anti_stereo = np.stack([mono_hi, -mono_hi], axis=0)
    ac_anti = measure_audio_acoustics(_wav_bytes(anti_stereo, rate=rate))
    assert ac_anti["bright_ratio"] > 0.95

    # Silence returns None LUFS / active_db_35ms / peak_dbfs and 0 tail/brightness.
    ac_silent = measure_audio_acoustics(_wav_bytes(np.zeros(rate, dtype=np.float64), rate=rate))
    assert ac_silent["lufs"] is None
    assert ac_silent["peak_dbfs"] is None
    assert ac_silent["active_db_35ms"] is None
    assert ac_silent["tail_ms"] == 0.0
    assert ac_silent["bright_ratio"] == 0.0

    # Wrapper & pipeline delegation match exactly.
    assert measure_integrated_lufs(low_200) == ac_low["lufs"]
    assert measure_audio_lufs(low_200) == ac_low["lufs"]
    assert analyze_audio(low_200) == ac_low


def test_beat_grid_synthetic_106_bpm_and_real_editorial_track():
    wav_106 = _pulse_train_wav(bpm=106.0, duration_s=18.0)
    guided = analyze_beat_grid(wav_106, reference_bpm=106)
    assert guided is not None
    assert guided["origin"] == "curated_guided"
    assert guided["analyzer_version"] == BEAT_GRID_ANALYZER_VERSION == 2
    assert guided["reference_bpm"] == 106
    assert abs(guided["bpm"] - 106.0) <= 1.0
    assert 0.5 <= guided["confidence"] <= 1.0
    assert len(guided["beats"]) >= 25

    free = analyze_beat_grid(wav_106)
    assert free is not None
    assert free["origin"] == "estimated"
    assert free["reference_bpm"] is None
    assert free["analyzer_version"] == 2
    assert abs(free["bpm"] - 106.0) <= 1.5

    # Invalid reference_bpm outside [40, 220] falls back to estimated.
    bad_ref = analyze_beat_grid(wav_106, reference_bpm=320)
    assert bad_ref is not None and bad_ref["origin"] == "estimated" and bad_ref["reference_bpm"] is None

    # Flat / too-short audio returns None.
    assert analyze_beat_grid(_wav_bytes(np.zeros(22050 * 10), rate=22050)) is None
    assert analyze_beat_grid(_wav_bytes(np.zeros(22050 * 3), rate=22050)) is None

    # Real curated track check (eliminates the old 135.7 BPM drift on promo-editorial-truth.mp3).
    mp3_path = Path(__file__).resolve().parents[2] / "assets/music/promo-editorial-truth.mp3"
    if mp3_path.is_file():
        real = analyze_beat_grid(mp3_path.read_bytes(), reference_bpm=106)
        assert real is not None
        assert real["origin"] == "curated_guided"
        assert real["analyzer_version"] == 2
        assert 97.0 <= real["bpm"] <= 115.0  # within ±8% of 106, never 135.7!
        assert real["confidence"] > 0.5
        assert len(real["beats"]) > 100


def test_index_library_audio_excludes_avoid_and_prompt_and_uses_beat_grid_ssot():
    row = Music(
        id=uuid4(),
        title="Signal & Evidence",
        mood="promo-editorial-truth",
        ext="mp3",
        file_path="music/test.mp3",
        size_bytes=1234,
        bpm=None,
        genre="minimal electro",
        energy="medium",
        summary="Swiss minimalist underscore",
        prompt="BOILERPLATE_PROMPT_UNIQUE_XYZ no vocals no humming no choirs",
        tags=["product-promo", "minimal-electro"],
        compatible_styles=["swiss_paper"],
        use_for=["editorial manifesto"],
        avoid=["FORBIDDEN_AVOID_TERM_999", "廉价欢快广告"],
        meta={
            "title_zh": "冷静瑞士极简电子律动",
            "category": "product_promo",
            "texture_family": "minimal_pulse",
            "style": "Minimal Electro",
            "bpm": 199,  # stale legacy copy MUST be ignored
            "beat_grid": {"bpm": 102.0, "beats": [0.5, 1.1], "analyzer_version": 2},
            "reference_bpm": 106,
        },
    )
    index_library_audio(None, None, row)
    assert row.bpm == 102
    assert "FORBIDDEN_AVOID_TERM_999" not in row.search_text
    assert "廉价欢快广告" not in row.search_text
    assert "BOILERPLATE_PROMPT_UNIQUE_XYZ" not in row.search_text
    assert "minimal_pulse" in row.search_text
    assert "冷静瑞士极简电子律动" in row.search_text
    assert "product_promo" in row.search_text
    assert "editorial manifesto" in row.search_text


@pytest.mark.asyncio
async def test_audio_search_sql_removes_use_count_boost_and_adds_diversity_and_penalties():
    captured_sql: list[str] = []
    captured_params: list[dict] = []

    class _FakeScalars:
        def __iter__(self):
            return iter([])

    class _FakeDB:
        async def scalars(self, stmt):
            compiled = stmt.compile(dialect=postgresql.dialect())
            captured_sql.append(str(compiled))
            captured_params.append(dict(compiled.params))
            return _FakeScalars()

    recent_id = uuid4()
    await audio_search.search_audio(
        _FakeDB(),
        Music,
        None,
        query="warm piano",
        style=None,
        limit=10,
        voice_friendly=True,
        texture_family="chamber_piano",
        exclude_recent_ids=[recent_id],
    )
    sql = captured_sql[0].lower()
    order_by = sql.split("order by", 1)[1]
    params = captured_params[0]
    param_vals = list(params.values())
    assert "use_count" not in order_by
    assert "ln(" not in order_by
    assert "voice_friendly" in param_vals
    assert "texture_family" in param_vals
    assert "chamber_piano" in param_vals
    assert "avoid" in order_by
    assert 2.5 in param_vals
    assert 5.0 in param_vals
    assert recent_id in [v for val in param_vals for v in (val if isinstance(val, (list, tuple)) else [val])]

    # Explicit ids bypass recency damping for those exact IDs.
    captured_sql.clear()
    captured_params.clear()
    await audio_search.search_audio(
        _FakeDB(),
        Music,
        None,
        query=None,
        style=None,
        limit=10,
        ids=[recent_id],
        exclude_recent_ids=[recent_id],
    )
    assert 2.5 not in captured_params[0].values()


def test_curated_music_catalog_metadata_contracts():
    assert CURRENT_MUSIC_ANALYSIS_VERSION == 2
    assert len(CURATED_MUSIC_CATALOG) >= 20
    for entry in CURATED_MUSIC_CATALOG:
        assert entry["texture_family"]
        assert isinstance(entry["voice_friendly"], bool)
    by_mood = {e["mood"]: e for e in CURATED_MUSIC_CATALOG}
    assert by_mood["promo-editorial-truth"]["texture_family"] == "minimal_pulse"
    assert by_mood["promo-editorial-truth"]["voice_friendly"] is True
    assert by_mood["explainer-vox-pluck"]["texture_family"] == "chamber_piano"
    assert by_mood["explainer-minimal-rhodes"]["texture_family"] == "warm_rhodes"
    assert by_mood["launch-band-drive"]["voice_friendly"] is False
    assert by_mood["hook-showreel-15s"]["voice_friendly"] is False


def test_all_36_curated_foley_manifest_entries_parse_and_analyze():
    sfx_dir = Path(__file__).resolve().parents[2] / "assets/sfx"
    manifest = json.loads((sfx_dir / "manifest.json").read_text(encoding="utf-8"))
    assert len(manifest) == 36
    valid_materials = {"paper_ink", "mechanical", "acoustic_object", "room_ambience"}
    seen_materials: set[str] = set()
    for raw in manifest:
        entry = Recording.model_validate(raw)
        mat = foley_material(entry)
        assert mat in valid_materials
        seen_materials.add(mat)
        wav_path = sfx_dir / entry.file
        assert wav_path.is_file(), f"Missing Foley WAV: {wav_path}"
        facts = analyze_audio(wav_path.read_bytes())
        assert facts["duration_ms"] > 0
        assert 0 <= facts["peak_offset_ms"] <= facts["duration_ms"]
        assert len(facts["waveform_peaks"]) == 32
        assert facts["active_db_35ms"] is not None
        assert facts["tail_ms"] > 0
        assert 0.0 <= facts["bright_ratio"] <= 1.0
    assert seen_materials == valid_materials


@pytest.mark.asyncio
async def test_sync_curated_foley_missing_manifest_and_fast_path(monkeypatch, tmp_path):
    class _FakeDB:
        def __init__(self, existing=None):
            self.existing = existing or {}
            self.flushed = 0

        async def scalar(self, stmt):
            # Look up by slug passed into where clause
            compiled = stmt.compile()
            slug = next(iter(compiled.params.values()), None)
            return self.existing.get(slug)

        async def flush(self):
            self.flushed += 1

    # Missing manifest gracefully returns 0.
    assert await sync_curated_foley(_FakeDB(), manifest_path=tmp_path / "nope.json") == 0

    # Matching sha256 + existing storage object skips ingest_recording.
    sfx_dir = Path(__file__).resolve().parents[2] / "assets/sfx"
    first_raw = json.loads((sfx_dir / "manifest.json").read_text(encoding="utf-8"))[0]
    wav_sha = hashlib.sha256((sfx_dir / first_raw["file"]).read_bytes()).hexdigest()
    mini_manifest = tmp_path / "manifest.json"
    mini_manifest.write_text(json.dumps([first_raw]), encoding="utf-8")
    (tmp_path / first_raw["file"]).write_bytes((sfx_dir / first_raw["file"]).read_bytes())

    existing_row = SoundEffect(
        slug=first_raw["slug"],
        engine_kind="sample",
        content_sha256=wav_sha,
        storage_key=f"sfx/{first_raw['slug']}.wav",
        duration_ms=385,
        peak_offset_ms=17,
        name=first_raw["name"],
        category=first_raw["category"],
        summary=first_raw["summary"],
        tags=list(first_raw["tags"]),
        moods=list(first_raw["moods"]),
        use_for=list(first_raw["use_for"]),
        avoid=list(first_raw["avoid"]),
        compatible_styles=list(first_raw["compatible_styles"]),
        energy=first_raw["energy"],
        sync_cue=first_raw["sync_cue"],
        mix_hint=first_raw["mix_hint"],
        license=first_raw["license"],
        source_provider=first_raw["source_provider"],
        source_url=first_raw["source_url"],
        attribution=first_raw["attribution"],
        name_zh=first_raw["name_zh"],
        domain=first_raw["domain"],
        subcategory=first_raw["subcategory"],
        search_text="",
    )

    from app.catalog import sfx_ingest
    from app.providers import storage

    ingest_spy = AsyncMock()
    monkeypatch.setattr(sfx_ingest, "ingest_recording", ingest_spy)
    monkeypatch.setattr(storage, "exists", AsyncMock(return_value=True))

    db = _FakeDB({first_raw["slug"]: existing_row})
    ingested = await sync_curated_foley(db, manifest_path=mini_manifest)
    assert ingested == 0
    ingest_spy.assert_not_awaited()
    assert "foley" in existing_row.tags
    assert "mechanical" in existing_row.tags
    assert "mechanical" in existing_row.search_text
    assert db.flushed == 1


@pytest.mark.asyncio
async def test_freeze_library_sfx_and_snapshot_music_track_propagate_acoustics(monkeypatch):
    from datetime import datetime, timezone

    from app.tools.video import library_sfx, preparation
    from app.providers import storage

    wav = _wav_bytes(0.3 * np.sin(2.0 * math.pi * 1000.0 * np.arange(4800) / 48000), rate=48000)
    digest = hashlib.sha256(wav).hexdigest()
    captured: dict = {}

    async def _fake_register(db, **kwargs):
        captured.update(kwargs)
        return SimpleNamespace(**kwargs)

    sfx_row = SimpleNamespace(
        id=uuid4(),
        slug="foley_test",
        storage_key="sfx/foley_test.wav",
        content_sha256=digest,
        duration_ms=100,
        peak_offset_ms=25,
        lufs=-14.2,
        sync_cue="energy_peak",
        energy="medium",
        created_at=datetime.now(timezone.utc),
    )

    class _FakeDB:
        async def scalar(self, _stmt):
            return sfx_row

    monkeypatch.setattr(storage, "read", AsyncMock(return_value=wav))
    monkeypatch.setattr(library_sfx, "register_snapshot", _fake_register)
    monkeypatch.setattr(library_sfx, "analyze_audio_profile", lambda _d: {"duration_s": 0.1, "onsets": []})

    await library_sfx.freeze_library_sfx(
        _FakeDB(), SimpleNamespace(id=uuid4(), user_id=uuid4()), "foley_test"
    )
    ac = captured["meta"]["acoustics"]
    assert ac["lufs"] == -14.2
    assert ac["peak_offset_ms"] == 25
    assert ac["duration_ms"] == 100
    assert ac["sync_cue"] == "energy_peak"
    assert ac["energy"] == "medium"
    assert ac["active_db_35ms"] is not None
    assert "peak_dbfs" in ac and "tail_ms" in ac and "bright_ratio" in ac

    # snapshot_music_track propagation
    captured.clear()
    mp3_path = Path(__file__).resolve().parents[2] / "assets/music/promo-editorial-truth.mp3"
    music_bytes = mp3_path.read_bytes()
    music_digest = hashlib.sha256(music_bytes).hexdigest()
    track = SimpleNamespace(
        id=uuid4(),
        title="Signal & Evidence",
        file_path="music/signal.mp3",
        lufs=-14.23,
        created_at=datetime.now(timezone.utc),
        meta={
            "content_sha256": music_digest,
            "beat_grid": {"bpm": 102.0, "beats": [0.5, 1.1], "origin": "curated_guided", "analyzer_version": 2},
            "sections": [{"name": "intro", "start_seconds": 0, "end_seconds": 9}],
            "texture_family": "minimal_pulse",
            "voice_friendly": True,
        },
    )
    monkeypatch.setattr(storage, "read", AsyncMock(return_value=music_bytes))
    monkeypatch.setattr(preparation, "store_source_bytes", AsyncMock(return_value=("src/signal.mp3", music_digest)))
    monkeypatch.setattr(preparation, "_source_audio_profile", AsyncMock(return_value={"duration_s": 107.5, "onsets": []}))
    monkeypatch.setattr(preparation, "register_snapshot", _fake_register)

    await preparation.snapshot_music_track(object(), track, owner_id=uuid4())
    snap_meta = captured["meta"]
    assert snap_meta["acoustics"] == {"lufs": -14.23}
    assert snap_meta["beat_grid"]["bpm"] == 102.0
    assert snap_meta["music"]["lufs"] == -14.23
    assert snap_meta["music"]["sections"] == track.meta["sections"]
    assert snap_meta["music"]["texture_family"] == "minimal_pulse"
    assert snap_meta["music"]["voice_friendly"] is True
