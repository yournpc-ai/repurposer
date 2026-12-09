"""Measure waveform, spectral onsets, quiet intervals, energy sections and the music beat grid."""

from __future__ import annotations

import io
from typing import Any

import numpy as np
import structlog

logger = structlog.get_logger()

_RATE = 22050  # decode rate — plenty for beat work, 4x cheaper than 44.1k
_HOP = 512
_BPM_RANGE = (60.0, 180.0)
_MIN_TRACK_S = 8.0  # shorter than this, a grid is meaningless for film cuts


def _decode_mono_pcm(data: bytes) -> np.ndarray:
    """Audio bytes → mono float32 PCM at _RATE (the narration module's
    decode idiom — s16 counts would quantize the flux math, so float)."""
    import av

    chunks: list[np.ndarray] = []
    with av.open(io.BytesIO(data)) as inp:
        resampler = av.AudioResampler(format="flt", layout="mono", rate=_RATE)
        for frame in inp.decode(audio=0):
            for r in resampler.resample(frame):
                chunks.append(r.to_ndarray().reshape(-1))
        for r in resampler.resample(None):
            chunks.append(r.to_ndarray().reshape(-1))
    if not chunks:
        raise ValueError("music decoded to zero samples")
    return np.concatenate(chunks)


def analyze_beat_grid(data: bytes) -> dict[str, Any] | None:
    """Audio bytes → estimated {"bpm", "beats": [seconds…], "origin"} or None.

    Only programmatic ScoreSpec grids are authored; this analyzer never supplies
    that provenance. Too-short or non-periodic audio honestly has no grid.
    """
    pcm = _decode_mono_pcm(data)
    duration_s = len(pcm) / _RATE
    if duration_s < _MIN_TRACK_S:
        logger.info("beat_grid_skipped", reason="too_short", seconds=round(duration_s, 1))
        return None

    # Onset envelope: per-frame RMS energy, positive first difference.
    n_frames = len(pcm) // _HOP
    if n_frames < 32:
        return None
    framed = pcm[: n_frames * _HOP].reshape(n_frames, _HOP)
    energy = np.sqrt(np.mean(framed**2, axis=1))
    onset = np.maximum(0.0, np.diff(energy))
    if float(onset.std()) < 1e-6:
        logger.info("beat_grid_skipped", reason="flat")
        return None
    onset = onset - onset.mean()

    # Tempo: autocorrelation peak in the BPM window.
    fps = _RATE / _HOP  # envelope frames per second
    lo = int(fps * 60.0 / _BPM_RANGE[1])  # lag of the fastest tempo
    hi = int(fps * 60.0 / _BPM_RANGE[0])  # lag of the slowest
    corr = np.correlate(onset, onset, mode="full")[len(onset) - 1 :]
    if hi >= len(corr):
        logger.info("beat_grid_skipped", reason="window_wider_than_track")
        return None
    window = corr[lo:hi]
    if float(window.max()) <= 0:
        logger.info("beat_grid_skipped", reason="no_periodicity")
        return None
    lag = lo + int(np.argmax(window))
    # Sub-frame tempo: parabolic interpolation around the autocorrelation
    # peak — integer envelope-frame lags quantize the period (43 fps → 22
    # frames ≈ 117.5 BPM for a true 120), and the quantization DRIFTS the
    # grid off the audible beats over a minute-long bed.
    c = corr[lag]
    denom = corr[lag - 1] - 2 * c + corr[lag + 1]
    frac = 0.5 * (corr[lag - 1] - corr[lag + 1]) / denom if abs(denom) > 1e-12 else 0.0
    period = lag + float(frac)  # envelope frames per beat (fractional)
    bpm = 60.0 * fps / period

    # Phase: comb-filter the onsets at half-frame offset resolution, keeping
    # the offset whose grid carries the most onset energy.
    best_offset, best_energy = 0.0, -np.inf
    for off in np.arange(0.0, period, 0.5):
        idx = np.round(off + np.arange(len(onset)) * period).astype(int)
        idx = idx[idx < len(onset)]
        e = float(onset[idx].sum())
        if e > best_energy:
            best_energy, best_offset = e, float(off)

    beat_frames = best_offset + np.arange(n_frames) * period
    beat_frames = beat_frames[beat_frames < n_frames]
    beats = [round(float(f) * _HOP / _RATE, 3) for f in beat_frames]
    grid = {"bpm": round(bpm, 1), "beats": beats, "origin": "estimated"}
    logger.info(
        "beat_grid_analyzed",
        bpm=grid["bpm"],
        beats=len(beats),
        seconds=round(duration_s, 1),
    )
    return grid


def analyze_audio_profile(audio_bytes: bytes) -> dict[str, Any]:
    """Measure the first audio stream in seconds on the source clock."""
    import av

    with av.open(io.BytesIO(audio_bytes), options={"protocol_whitelist": ""}) as container:
        return audio_stream_profile(container)


def _pcm_blocks(container, stream, rate, block_size):
    """Yield full-band planar float blocks on the media clock, including PTS gaps."""
    import av

    clock = container.streams.video[0] if container.streams.video else stream
    origin = round((clock.start_time or 0) * clock.time_base * rate)
    video_end = None
    if container.streams.video:
        if clock.duration is not None:
            video_end = round(clock.duration * clock.time_base * rate)
        elif container.duration is not None:
            video_end = round(container.duration * rate / av.time_base)

    # Align decoded samples to their packet timestamps before batching. A plain
    # fixed-size resampler FIFO would concatenate disjoint packets across a pause.
    graph = av.filter.Graph()
    graph.threads = 1
    graph.link_nodes(
        graph.add_abuffer(sample_rate=stream.rate, format=stream.format.name,
                          layout=stream.layout.name, time_base=stream.time_base),
        graph.add("aresample", f"{rate}:osf=fltp:async=1:min_hard_comp=0.001:first_pts={origin}"),
        graph.add("asetnsamples", f"n={block_size}:p=0"),
        graph.add("abuffersink"),
    )
    graph.configure()

    def drain():
        while True:
            try:
                frame = graph.pull()
            except (av.error.BlockingIOError, av.error.EOFError):
                return
            yield frame.to_ndarray()

    def blocks():
        buffered = 0
        for frame in container.decode(stream):
            if frame.is_corrupt:
                raise ValueError("audio stream contains a corrupt frame")
            graph.push(frame)
            buffered += frame.samples
            if buffered >= stream.rate:
                yield from drain()
                buffered = 0
        graph.push(None)
        yield from drain()

    cursor = 0
    for block in blocks():
        if video_end is not None:
            block = block[:, :max(0, video_end - cursor)]
        if block.shape[1]:
            cursor += block.shape[1]
            # Only the last decoded block can be partial. Fill an early audio
            # ending up to the video boundary on the same 40 ms envelope grid.
            if block.shape[1] < block_size and video_end is not None:
                extra = min(video_end - cursor, block_size - block.shape[1])
                block = np.pad(block, ((0, 0), (0, extra)))
                cursor += extra
            yield block
        if cursor == video_end:
            break
    if not cursor:
        raise ValueError("audio stream decoded to zero samples")
    while video_end is not None and cursor < video_end:
        count = min(block_size, video_end - cursor)
        yield np.zeros((stream.channels, count), np.float32)
        cursor += count


def audio_stream_profile(container) -> dict[str, Any]:
    """Decode only audio packets. Working PCM and FFT memory is bounded by the block size."""
    if not container.streams.audio:
        raise ValueError("source has no audio stream")
    stream = container.streams.audio[0]
    stream.codec_context.options = {**stream.codec_context.options, "err_detect": "explode"}
    # Both common sample-rate families have exact 40 ms windows. Keep native bandwidth
    # and use a 5 or 5.7 ms spectral hop that divides each window exactly.
    rate = stream.rate
    if rate % 200 and rate % 175:
        rate = max(200, round(rate / 200) * 200)
    hop = rate // (200 if rate % 200 == 0 else 175)
    envelope_hop = rate // 25
    width = 1 << (hop - 1).bit_length()
    window = np.hamming(width).astype(np.float32)
    history = np.zeros((stream.channels, width - hop), np.float32)
    previous = np.zeros((stream.channels, 1, width // 2 + 1), np.float32)
    power_blocks, peak_blocks, flux_blocks = [], [], []
    samples = 0

    def measure_flux(block):
        nonlocal history, previous
        joined = np.concatenate((history, block), axis=1)
        frames = np.lib.stride_tricks.sliding_window_view(joined, width, axis=1)[:, ::hop]
        spectrum = np.abs(np.fft.rfft(frames * window))
        delta = np.diff(spectrum, axis=1, prepend=previous)
        np.maximum(delta, 0, out=delta)
        flux_blocks.append(delta.mean(axis=(0, 2)))
        previous = spectrum[:, -1:].copy()
        history = joined[:, joined.shape[1] - (width - hop):].copy()

    for block in _pcm_blocks(container, stream, rate, 25 * envelope_hop):
        length = block.shape[1]
        samples += length
        if length % envelope_hop:
            block = np.pad(block, ((0, 0), (0, -length % envelope_hop)))
        frames = block.reshape(stream.channels, -1, hop)
        peak_blocks.append(np.abs(frames).max(axis=(0, 2)))
        power_blocks.append(np.mean(frames ** 2, axis=(0, 2)))
        measure_flux(block)
    measure_flux(np.zeros((stream.channels, width), np.float32))
    power, hop_peaks = np.concatenate(power_blocks), np.concatenate(peak_blocks)
    hops_per_window = envelope_hop // hop
    rms = np.sqrt(power.reshape(-1, hops_per_window).mean(axis=1))
    peak = hop_peaks.reshape(-1, hops_per_window).max(axis=1)
    if samples % envelope_hop:
        rms[-1] *= np.sqrt(envelope_hop / (samples % envelope_hop))
    valid_hops = (samples + hop - 1) // hop
    hop_rms = np.sqrt(power[:valid_hops])
    if samples % hop:
        hop_rms[-1] *= np.sqrt(hop / (samples % hop))
    if not np.all(np.isfinite(rms)):
        raise ValueError("audio contains non-finite samples")
    duration = samples / rate
    scale = max(float(peak.max()), 1e-8)

    def intervals(quiet):
        edges = np.flatnonzero(np.diff(quiet, prepend=False, append=False))
        return [
            {"start": round(int(start) * hop / rate, 3), "end": round(min(int(end) * hop / rate, duration), 6)}
            for start, end in edges.reshape(-1, 2) if (end - start) * hop >= .08 * rate
        ]

    return {
        "duration_s": round(duration, 6),
        "envelope": {
            "step_s": .04,
            "rms": (rms / scale).astype(float).round(4).tolist(),
            "peak": (peak / scale).astype(float).round(4).tolist(),
        },
        "onsets": _spectral_onsets(np.concatenate(flux_blocks), rate, hop, width, samples),
        "valleys": intervals(hop_rms <= max(.001, float(np.percentile(rms, 90)) * .12)),
        "silences": intervals(hop_peaks[:valid_hops] <= .001),
        "sections": _energy_sections(rms, duration),
    }


def _spectral_onsets(flux, rate, hop, width, samples):
    # Local 200 ms noise floor and non-maximum suppression over adjacent attacks.
    radius = round(.1 * rate / hop)
    local = np.lib.stride_tricks.sliding_window_view(np.pad(flux, radius, mode="reflect"), 2 * radius + 1)
    floor = local.mean(axis=1) + 2.5 * local.std(axis=1)
    peaks = np.lib.stride_tricks.sliding_window_view(np.pad(flux, 3), 7).max(axis=1)
    highest = float(flux.max())
    candidates = np.flatnonzero((flux == peaks) & (flux > floor) & (flux > max(1e-5, highest * .015)))
    onsets = []
    for i in candidates:
        center = max(0, (int(i) + 1) * hop - width // 2)
        if center < samples:
            onsets.append({"t": round(center / rate, 3), "strength": round(float(flux[i]) / highest, 4)})
    return onsets


def _energy_sections(rms: np.ndarray, duration: float) -> list[dict]:
    # Average one-second blocks, then merge adjacent blocks of similar energy.
    starts = np.arange(0, len(rms), 25)
    levels = np.add.reduceat(rms, starts) / np.minimum(25, len(rms) - starts)
    reference = max(.001, float(np.percentile(levels, 90)))
    bands = np.digitize(levels / reference, [.25, .75])
    boundaries = [0, *(np.flatnonzero(np.diff(bands)) + 1), len(bands)]
    return [
        {"start": float(start), "end": min(float(end), round(duration, 6)),
         "energy": ("low", "medium", "high")[bands[start]]}
        for start, end in zip(boundaries, boundaries[1:])
    ]


def audio_profile_summary(
    profile: dict,
    start: float = 0,
    end: float | None = None,
    *,
    limit: int = 8,
    min_strength: float = 0.0,
) -> dict:
    """Bound agent evidence to the half-open source window while honestly reporting full density."""
    if end is None:
        end = profile["duration_s"]
    all_onsets = profile.get("onsets") or []
    onsets = [
        {**point, "idx": idx}
        for idx, point in enumerate(all_onsets)
        if start <= point["t"] < end and point["strength"] >= min_strength
    ]
    selected = onsets
    if len(onsets) > limit:
        # Each detector event is already a local flux maximum. Give every
        # occupied time window its strongest event before taking runners-up.
        windows = [[] for _ in range(limit)]
        span = max(1e-6, end - start)
        for point in onsets:
            bucket = min(limit - 1, int((point["t"] - start) * limit / span))
            windows[bucket].append(point)
        ranked = [sorted(window, key=lambda p: (-p["strength"], p["idx"])) for window in windows]
        candidates = sorted((rank, -point["strength"], point["idx"], point)
                            for window in ranked for rank, point in enumerate(window))
        selected = sorted((entry[-1] for entry in candidates[:limit]), key=lambda p: p["idx"])
    result = {
        "clock": "source_seconds",
        "total_onset_count": len(all_onsets),
        "onset_count": len(onsets),
        "onsets_truncated": len(onsets) > len(selected),
        "onsets": selected,
    }
    for key in ("valleys", "silences", "sections"):
        intervals = []
        for p in profile.get(key) or []:
            if p["start"] < end and p["end"] > start:
                s0, s1 = max(start, p["start"]), min(end, p["end"])
                item = {**p, "start": s0, "end": s1}
                if key == "sections":
                    sec_count = sum(1 for o in all_onsets if s0 <= o["t"] < s1)
                    item["onset_count"] = sec_count
                    item["onsets_per_sec"] = round(sec_count / max(1e-3, s1 - s0), 2)
                intervals.append(item)
        result[key] = intervals[:limit]
        result[key + "_count"] = len(intervals)
    return result


def working_audio_profile_summary(
    profile: dict,
    *,
    window_seconds: float = 45.0,
    limit: int = 24,
) -> dict:
    """Return macro structure with honest onset density so the model knows when to zoom via inspect_clip."""
    duration_s = float(profile.get("duration_s") or 0.0)
    window_end = min(duration_s, window_seconds) if duration_s > window_seconds else None
    summary = audio_profile_summary(profile, 0.0, window_end, limit=limit)
    if window_end is not None:
        all_onsets = profile.get("onsets") or []
        sections = []
        for p in (profile.get("sections") or [])[:limit]:
            s0, s1 = p["start"], p["end"]
            sec_count = sum(1 for o in all_onsets if s0 <= o["t"] < s1)
            sections.append({**p, "onset_count": sec_count, "onsets_per_sec": round(sec_count / max(1e-3, s1 - s0), 2)})
        summary["sections"] = sections
        summary["sections_count"] = len(profile.get("sections") or [])
        summary["onset_window_seconds"] = [0.0, round(window_end, 3)]
    return summary
