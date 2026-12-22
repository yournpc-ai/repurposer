"""Unified BS.1770-4 K-weighted loudness and short-transient acoustic measurement."""

from __future__ import annotations

import hashlib
import io
import math
from fractions import Fraction
from typing import Any

import av
import numpy as np
import structlog

logger = structlog.get_logger()

RATE = 48000
_FILTER_CHUNK_SAMPLES = RATE * 10  # bound per-push libavfilter frame memory
_FFT_DIRECT_LIMIT = 65536
_FFT_BLOCK_SIZE = 4096
_BRIGHT_CUTOFF_HZ = 3000.0


def _integrated_loudness(pcm: np.ndarray, layout: str) -> float | None:
    """BS.1770-4 K-weighting biquad filter at 48 kHz + absolute & relative gating."""
    total_samples = pcm.shape[1]
    graph = av.filter.Graph()
    time_base = Fraction(1, RATE)
    source = graph.add_abuffer(
        sample_rate=RATE, format="fltp", layout=layout, time_base=time_base
    )
    shelf = graph.add(
        "biquad",
        "b0=1.53512485958697:b1=-2.69169618940638:b2=1.19839281085285:a0=1:a1=-1.69065929318241:a2=.73248077421585",
    )
    highpass = graph.add(
        "biquad", "b0=1:b1=-2:b2=1:a0=1:a1=-1.99004745483398:a2=.99007225036621"
    )
    sink = graph.add("abuffersink")
    source.link_to(shelf)
    shelf.link_to(highpass)
    highpass.link_to(sink)
    graph.configure()

    filtered: list[np.ndarray] = []

    def _drain() -> None:
        while True:
            try:
                filtered.append(sink.pull().to_ndarray())
            except (av.error.BlockingIOError, av.error.EOFError):
                break

    for start in range(0, total_samples, _FILTER_CHUNK_SAMPLES):
        chunk = np.ascontiguousarray(pcm[:, start : start + _FILTER_CHUNK_SAMPLES])
        frame = av.AudioFrame.from_ndarray(chunk, format="fltp", layout=layout)
        frame.sample_rate = RATE
        frame.time_base = time_base
        frame.pts = start
        source.push(frame)
        _drain()
    source.push(None)
    _drain()

    if not filtered:
        return None
    channels = av.AudioLayout(layout).channels
    weights = {"LFE": 0.0, "LFE2": 0.0, "BL": 1.41, "BR": 1.41, "SL": 1.41, "SR": 1.41}
    channel_weights = np.array([weights.get(ch.name, 1.0) for ch in channels], dtype=np.float64)
    filtered_pcm = np.concatenate(filtered, axis=1)
    power = channel_weights @ np.square(filtered_pcm, dtype=np.float64)

    # A sub-400 ms effect occupies a single zero-padded loudness block.
    block = RATE * 4 // 10
    power = np.pad(power, (0, max(0, block - len(power))))
    sums = np.concatenate(([0.0], np.cumsum(power)))
    starts = np.arange(0, len(power) - block + 1, RATE // 10)
    energies = (sums[starts + block] - sums[starts]) / block
    gated = energies[energies > 10 ** ((-70 + 0.691) / 10)]
    if not len(gated):
        return None
    relative_threshold = gated.mean() / 10.0
    final = gated[gated >= relative_threshold]
    if not len(final):
        return None
    lufs = float(-0.691 + 10.0 * np.log10(final.mean()))
    if not math.isfinite(lufs):
        return None
    return round(lufs, 2)


def _bright_ratio(pcm: np.ndarray) -> float:
    """Share of signal energy at or above 3 kHz across all channels (0..1)."""
    n_samples = pcm.shape[1]
    if n_samples == 0:
        return 0.0

    def _rfft_power(arr: np.ndarray) -> np.ndarray:
        spec = np.fft.rfft(arr, axis=-1)
        pwr = (spec.real * spec.real + spec.imag * spec.imag).astype(np.float64, copy=False)
        if pwr.shape[-1] > 2:
            # Account for conjugate symmetry of real FFT bins (exact Parseval energy).
            pwr[..., 1:-1] *= 2.0
        return pwr

    if n_samples <= _FFT_DIRECT_LIMIT:
        spec_power = _rfft_power(pcm).sum(axis=0)
        freqs = np.fft.rfftfreq(n_samples, d=1.0 / RATE)
    else:
        n_blocks = (n_samples + _FFT_BLOCK_SIZE - 1) // _FFT_BLOCK_SIZE
        spec_power = np.zeros(_FFT_BLOCK_SIZE // 2 + 1, dtype=np.float64)
        for idx in range(n_blocks):
            start = idx * _FFT_BLOCK_SIZE
            chunk = pcm[:, start : start + _FFT_BLOCK_SIZE]
            if chunk.shape[1] < _FFT_BLOCK_SIZE:
                chunk = np.pad(chunk, ((0, 0), (0, _FFT_BLOCK_SIZE - chunk.shape[1])))
            spec_power += _rfft_power(chunk).sum(axis=0)
        freqs = np.fft.rfftfreq(_FFT_BLOCK_SIZE, d=1.0 / RATE)

    total = float(spec_power.sum())
    if not math.isfinite(total) or total <= 1e-18:
        return 0.0
    high = float(spec_power[freqs >= _BRIGHT_CUTOFF_HZ].sum())
    return round(max(0.0, min(1.0, high / total)), 4)


def measure_audio_acoustics(data: bytes) -> dict[str, Any]:
    """Decode audio bytes and measure BS.1770-4 loudness plus short-transient acoustics."""
    with av.open(io.BytesIO(data)) as container:
        if not container.streams.audio:
            raise ValueError("Recording has no audio stream")
        stream = container.streams.audio[0]
        source_layout = stream.codec_context.layout
        layout = {1: "mono", 2: "stereo"}.get(len(source_layout.channels), source_layout.name)
        resampler = av.AudioResampler(format="fltp", layout=layout, rate=RATE)
        chunks = [
            out.to_ndarray()
            for frame in container.decode(audio=0)
            for out in resampler.resample(frame)
        ]
        chunks.extend(out.to_ndarray() for out in resampler.resample(None))
    if not chunks:
        raise ValueError("Recording contains no decoded samples")
    pcm = np.concatenate(chunks, axis=1)
    if not np.isfinite(pcm).all():
        raise ValueError("Recording contains invalid PCM values")

    n_samples = pcm.shape[1]
    power = np.square(pcm, dtype=np.float64).sum(axis=0)
    window_10ms = min(n_samples, max(1, RATE // 100))
    cumulative = np.concatenate(([0.0], np.cumsum(power)))
    peak = int(np.argmax(cumulative[window_10ms:] - cumulative[:-window_10ms])) + window_10ms // 2

    # Max 35 ms sliding RMS energy in dBFS (per-channel normalized so stereo/mono match).
    ms_per_sample = power / pcm.shape[0]
    win_35ms = min(n_samples, max(1, round(RATE * 0.035)))
    cum_ms = np.concatenate(([0.0], np.cumsum(ms_per_sample)))
    max_rms_sq = float(((cum_ms[win_35ms:] - cum_ms[:-win_35ms]) / win_35ms).max())
    active_db_35ms = (
        round(10.0 * math.log10(max_rms_sq), 2)
        if math.isfinite(max_rms_sq) and max_rms_sq > 1e-12
        else None
    )

    # Time (ms) until 95% of cumulative energy is reached.
    total_energy = float(cumulative[-1])
    if total_energy <= 1e-12 or not math.isfinite(total_energy):
        tail_ms = 0.0
    else:
        idx_95 = int(np.searchsorted(cumulative[1:], 0.95 * total_energy, side="left"))
        tail_ms = round(min(n_samples, idx_95 + 1) * 1000.0 / RATE, 1)

    amplitude = np.abs(pcm).max(axis=0)
    max_abs = float(amplitude.max())
    peak_dbfs = round(20.0 * math.log10(max_abs), 2) if max_abs > 1e-10 else None

    waveform_peaks: list[float] = []
    for bar in range(32):
        start = bar * n_samples // 32
        end = max(start + 1, (bar + 1) * n_samples // 32)
        normalized = float(amplitude[start:end].max()) / max_abs if max_abs > 1e-6 else 0.0
        waveform_peaks.append(int(normalized * 1000 + 0.5) / 1000)

    return {
        "duration_ms": max(1, round(n_samples * 1000 / RATE)),
        "peak_offset_ms": round(peak * 1000 / RATE),
        "peak_dbfs": peak_dbfs,
        "lufs": _integrated_loudness(pcm, layout),
        "active_db_35ms": active_db_35ms,
        "tail_ms": tail_ms,
        "bright_ratio": _bright_ratio(pcm),
        "waveform_peaks": waveform_peaks,
        "content_sha256": hashlib.sha256(data).hexdigest(),
    }


def measure_integrated_lufs(data: bytes) -> float | None:
    """True BS.1770-4 K-weighted gated integrated loudness (LUFS), or None if silent/unreadable."""
    try:
        return measure_audio_acoustics(data)["lufs"]
    except Exception as exc:  # noqa: BLE001
        logger.warning("measure_integrated_lufs_failed", error=str(exc))
        return None


__all__ = ["RATE", "measure_audio_acoustics", "measure_integrated_lufs"]
