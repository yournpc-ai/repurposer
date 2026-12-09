import io
import json
import wave
from fractions import Fraction
from pathlib import Path

import av
import numpy as np
import pytest

from app.tools.music.beats import analyze_audio_profile, audio_profile_summary


def wav_bytes(pcm, rate):
    data = io.BytesIO()
    with wave.open(data, "wb") as out:
        out.setparams((pcm.shape[1], 2, rate, 0, "NONE", ""))
        out.writeframes((pcm * 28000).astype("<i2").tobytes())
    return data.getvalue()


@pytest.mark.parametrize("rate", [16000, 44100, 48000])
def test_drum_attacks_within_ten_ms_across_block_boundary(rate):
    times = [.013, .447, .998, 1.068, 1.777]
    pcm = np.zeros((rate * 2 + 1, 2))
    for i, t in enumerate(times):
        phase = np.arange(round(rate * .045)) / rate
        kick = np.sin(2 * np.pi * (200 - 12 * i) * phase) * np.exp(-phase * 55) * (.9 - .12 * i)
        at = round(rate * t)
        # Opposite stereo polarity must retain the actual drum transients.
        pcm[at:at + len(kick)] = np.column_stack((kick, -kick))
    result = analyze_audio_profile(wav_bytes(pcm, rate))
    assert [p["t"] for p in result["onsets"]] == pytest.approx(times, abs=.010)
    assert max(p["strength"] for p in result["onsets"]) == 1
    assert len(result["envelope"]["rms"]) == len(result["envelope"]["peak"]) == 51
    assert max(result["envelope"]["peak"]) == 1
    pause = next(p for p in result["silences"] if p["start"] < .7 < p["end"])
    assert [pause["start"], pause["end"]] == pytest.approx([.492, .998], abs=.006)
    assert result["valleys"] and result["sections"][0]["start"] == 0
    json.dumps(result, allow_nan=False)


@pytest.mark.parametrize(("name", "attack"), [("djembe_hit", .02125), ("mouse_down", .0324), ("surface_tap", .05773)])
def test_recorded_attacks(name, attack):
    # First 10%-of-peak amplitude crossings measured independently on the original 48 kHz PCM.
    recording = Path(__file__).resolve().parents[2] / "assets" / "sfx" / f"{name}.wav"
    points = analyze_audio_profile(recording.read_bytes())["onsets"]
    assert max(points, key=lambda p: p["strength"])["t"] == pytest.approx(attack, abs=.010)


def test_silence_and_partial_last_window():
    rate = 44100
    profile = analyze_audio_profile(wav_bytes(np.zeros((rate // 4, 1)), rate))
    assert profile["envelope"] == {"step_s": .04, "rms": [0] * 7, "peak": [0] * 7}
    assert profile["onsets"] == []
    assert profile["silences"] == profile["valleys"] == [{"start": 0, "end": .25}]
    assert profile["sections"] == [{"start": 0, "end": .25, "energy": "low"}]


def test_fully_decoded_source_window_excludes_outside_events_and_bounds_response():
    onsets = [{"t": i / 10, "strength": i / 100} for i in range(100)]
    profile = {"duration_s": 10, "onsets": onsets, "silences": [],
               "valleys": [{"start": 1.5, "end": 2.5}], "sections": [{"start": 0, "end": 10, "energy": "high"}]}
    summary = audio_profile_summary(profile, 2, 5, limit=3)
    assert summary["clock"] == "source_seconds"
    assert summary["onset_count"] == 30 and summary["onsets"] == [{**onsets[i], "idx": i} for i in (29, 39, 49)]
    assert summary["valleys"] == [{"start": 2, "end": 2.5}]
    assert summary["sections"] == [{"start": 2, "end": 5, "energy": "high", "onset_count": 30, "onsets_per_sec": 10.0}]
    assert summary["total_onset_count"] == 100
    assert summary["onsets_truncated"] is True
    assert "envelope" not in summary


def test_delayed_video_audio_preserves_source_clock():
    data = io.BytesIO()
    with av.open(data, mode="w", format="matroska") as out:
        video = out.add_stream("ffv1", rate=10)
        video.width = video.height = 16
        audio = out.add_stream("pcm_s16le", rate=16000)
        audio.layout = "mono"
        for i in range(10):
            v = av.VideoFrame.from_ndarray(np.zeros((16, 16, 3), np.uint8), format="rgb24")
            v.pts, v.time_base = i, Fraction(1, 10)
            out.mux(video.encode(v))
            if i in (3, 7):
                pcm = np.zeros((1, 1600), np.int16)
                pcm[0, 320] = 28000
                a = av.AudioFrame.from_ndarray(pcm, format="s16", layout="mono")
                a.sample_rate = 16000
                a.pts, a.time_base = i * 1600, Fraction(1, 16000)
                out.mux(audio.encode(a))
        out.mux(video.encode(None))
        out.mux(audio.encode(None))
    profile = analyze_audio_profile(data.getvalue())
    assert [p["t"] for p in profile["onsets"]] == pytest.approx([.32, .72], abs=.01)
    assert profile["silences"][0]["start"] == 0


def test_stationary_bass_has_no_repeating_attacks():
    rate = 48000
    tone = np.sin(2 * np.pi * 55 * np.arange(2 * rate) / rate)
    profile = analyze_audio_profile(wav_bytes(tone[:, None] * .4, rate))
    assert not [p for p in profile["onsets"] if .05 < p["t"] < 1.95]


async def test_video_without_audio_and_unreadable_media(tmp_path):
    from app.models.schemas import AssetType
    from app.models.tables import Asset
    from app.pipeline.asset_processing import ProcessResult, _audio_profile_processor

    path = tmp_path / "silent.mkv"
    with av.open(str(path), "w") as out:
        video = out.add_stream("ffv1", rate=10)
        video.width = video.height = 16
        out.mux(video.encode(av.VideoFrame(16, 16, "yuv420p")))
        out.mux(video.encode(None))
    result = await _audio_profile_processor(Asset(type=AssetType.VIDEO), ProcessResult(local_path=path))
    assert result.meta == {"has_audio": False}
    with pytest.raises(ValueError, match="no audio stream"):
        analyze_audio_profile(path.read_bytes())
    with pytest.raises(av.FFmpegError):
        analyze_audio_profile(b"broken recording")
