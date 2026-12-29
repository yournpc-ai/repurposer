"""Measure waveform, spectral onsets, quiet intervals, energy sections and the music beat grid."""

from __future__ import annotations

import io
from typing import Any

import numpy as np
import structlog

logger = structlog.get_logger()

_RATE = 22050  # decode rate — plenty for beat work, 4x cheaper than 44.1k
_HOP = 512
_N_FFT = 1024
_BPM_RANGE = (60.0, 180.0)
_REF_BPM_BOUNDS = (40.0, 220.0)
_REF_TOLERANCE = 0.08  # search ±8% around reference_bpm
_MIN_TRACK_S = 8.0  # shorter than this, a grid is meaningless for film cuts
BEAT_GRID_ANALYZER_VERSION = 2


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


def _spectral_flux_envelope(pcm: np.ndarray) -> np.ndarray:
    """Positive half-wave rectified STFT magnitude diff (spectral flux)."""
    if len(pcm) < _N_FFT + _HOP:
        return np.zeros(0, dtype=np.float32)
    window = np.hanning(_N_FFT).astype(np.float32)
    frames = np.lib.stride_tricks.sliding_window_view(pcm, _N_FFT)[::_HOP]
    # Process in bounded chunks to keep peak FFT memory small on long tracks.
    chunk_size = 4096
    flux_parts: list[np.ndarray] = []
    prev_mag: np.ndarray | None = None
    for start in range(0, len(frames), chunk_size):
        mag = np.abs(np.fft.rfft(frames[start : start + chunk_size] * window, axis=1))
        if prev_mag is None:
            diff = np.diff(mag, axis=0)
        else:
            diff = np.diff(mag, axis=0, prepend=prev_mag)
        np.maximum(diff, 0.0, out=diff)
        flux_parts.append(diff.mean(axis=1))
        prev_mag = mag[-1:]
    return np.concatenate(flux_parts).astype(np.float64, copy=False)


def _parabolic_peak(corr: np.ndarray, lag: int) -> float:
    """Sub-frame peak lag via parabolic interpolation around integer ``lag``."""
    if lag <= 0 or lag + 1 >= len(corr):
        return float(lag)
    c = corr[lag]
    denom = corr[lag - 1] - 2.0 * c + corr[lag + 1]
    if abs(denom) <= 1e-12:
        return float(lag)
    frac = 0.5 * (corr[lag - 1] - corr[lag + 1]) / denom
    return lag + float(np.clip(frac, -0.5, 0.5))


def analyze_beat_grid(
    data: bytes,
    *,
    reference_bpm: float | None = None,
) -> dict[str, Any] | None:
    """Audio bytes → canonical beat grid or None.

    Uses positive half-wave rectified STFT spectral flux and unbiased FFT
    autocorrelation. When ``reference_bpm`` is provided in ``[40, 220]``,
    searches within ``±8%`` of ``reference_bpm`` (also considering ``0.5x`` and
    ``2x`` only inside ``[60, 180]`` with a strong prior favoring
    ``reference_bpm`` when its periodicity peak is clear).
    """
    pcm = _decode_mono_pcm(data)
    duration_s = len(pcm) / _RATE
    if duration_s < _MIN_TRACK_S:
        logger.info("beat_grid_skipped", reason="too_short", seconds=round(duration_s, 1))
        return None

    n_frames = len(pcm) // _HOP
    if n_frames < 32:
        return None
    flux = _spectral_flux_envelope(pcm)
    if len(flux) < 32 or float(flux.std()) < 1e-6:
        logger.info("beat_grid_skipped", reason="flat")
        return None
    onset = flux - flux.mean()

    # FFT autocorrelation normalized to zero-lag and unbiased for lag overlap.
    n = len(onset)
    fft_len = 1 << (2 * n - 1).bit_length()
    spec_o = np.fft.rfft(onset, n=fft_len)
    raw_corr = np.fft.irfft(spec_o * np.conj(spec_o), n=fft_len)[:n]
    zero_lag = float(raw_corr[0])
    if zero_lag <= 1e-12:
        logger.info("beat_grid_skipped", reason="no_periodicity")
        return None
    overlap = np.maximum(1.0, n - np.arange(n, dtype=np.float64))
    corr = (raw_corr / zero_lag) * (n / overlap)

    fps = _RATE / _HOP  # envelope frames per second
    valid_ref = (
        reference_bpm is not None
        and _REF_BPM_BOUNDS[0] <= float(reference_bpm) <= _REF_BPM_BOUNDS[1]
    )

    def _window_peak(target_lo_bpm: float, target_hi_bpm: float) -> tuple[int, float] | None:
        lo = max(2, int(np.ceil(fps * 60.0 / target_hi_bpm)))
        hi = min(len(corr) - 2, int(np.floor(fps * 60.0 / target_lo_bpm)))
        if hi < lo:
            mid = int(round(fps * 60.0 / (0.5 * (target_lo_bpm + target_hi_bpm))))
            if not (2 <= mid <= len(corr) - 2):
                return None
            return mid, float(corr[mid])
        seg = corr[lo : hi + 1]
        best_idx = int(np.argmax(seg))
        best_lag = lo + best_idx
        return best_lag, float(seg[best_idx])

    if valid_ref:
        ref_val = float(reference_bpm)
        primary = _window_peak(ref_val * (1.0 - _REF_TOLERANCE), ref_val * (1.0 + _REF_TOLERANCE))
        if primary is None:
            logger.info("beat_grid_skipped", reason="window_wider_than_track")
            return None
        lag, peak_norm = primary
        if peak_norm <= 0:
            # Fallback to checking full standard BPM window if reference lag is negative.
            full = _window_peak(_BPM_RANGE[0], _BPM_RANGE[1])
            if full is None or full[1] <= 0:
                logger.info("beat_grid_skipped", reason="no_periodicity")
                return None
            lag, peak_norm = full
        else:
            # Only consider 0.5x / 2x when within [60, 180] and decisively stronger
            # than the reference periodicity peak (strong prior favoring reference_bpm).
            ref_lag = fps * 60.0 / ref_val
            best_score = peak_norm
            best_lag = lag
            for mult in (0.5, 2.0):
                alt_bpm = ref_val * mult
                if not (_BPM_RANGE[0] <= alt_bpm <= _BPM_RANGE[1]):
                    continue
                alt = _window_peak(
                    max(_BPM_RANGE[0], alt_bpm * (1.0 - _REF_TOLERANCE)),
                    min(_BPM_RANGE[1], alt_bpm * (1.0 + _REF_TOLERANCE)),
                )
                if alt is None:
                    continue
                alt_lag, alt_peak = alt
                # Require alt harmonic to beat reference by a wide margin to prevent octave flips.
                if alt_peak > max(0.0, best_score) * 1.45 and alt_peak > 0.20:
                    # Extra guard when reference itself already has a clear peak.
                    if peak_norm < 0.25 or alt_peak > peak_norm * 1.6:
                        best_lag, best_score = alt_lag, alt_peak
            lag, peak_norm = best_lag, best_score
            # Gentle pull toward reference lag only if the chosen peak is flat/ambiguous.
            if peak_norm < 0.05 and 2 <= round(ref_lag) < len(corr) - 2:
                lag = round(ref_lag)
                peak_norm = float(corr[lag])
    else:
        full = _window_peak(_BPM_RANGE[0], _BPM_RANGE[1])
        if full is None or full[1] <= 0:
            logger.info("beat_grid_skipped", reason="no_periodicity")
            return None
        lag, peak_norm = full

    period = _parabolic_peak(corr, lag)  # envelope frames per beat (fractional)
    bpm = 60.0 * fps / period

    # Confidence: normalized periodicity strength combined with peak prominence
    # above the median autocorrelation inside [60, 180] BPM.
    lo_std = max(2, int(np.floor(fps * 60.0 / _BPM_RANGE[1])))
    hi_std = min(len(corr) - 2, int(np.ceil(fps * 60.0 / _BPM_RANGE[0])))
    baseline = float(np.median(corr[lo_std : hi_std + 1])) if hi_std > lo_std else 0.0
    prominence = max(0.0, peak_norm - baseline)
    confidence = float(np.clip(0.5 * peak_norm + 0.8 * prominence, 0.0, 1.0))

    # Phase: comb-filter the onset flux at half-frame offset resolution.
    best_offset, best_energy = 0.0, -np.inf
    for off in np.arange(0.0, period, 0.5):
        idx = np.round(off + np.arange(len(onset)) * period).astype(int)
        idx = idx[idx < len(onset)]
        e = float(onset[idx].sum())
        if e > best_energy:
            best_energy, best_offset = e, float(off)

    # Align beat frames back to the STFT frame center (~N_FFT/2 samples offset).
    frame_center_offset_s = (_N_FFT // 2) / _RATE
    beat_frames = best_offset + np.arange(len(flux)) * period
    beats = [
        round(float(f) * _HOP / _RATE + frame_center_offset_s, 3)
        for f in beat_frames
        if float(f) * _HOP / _RATE + frame_center_offset_s < duration_s
    ]
    grid: dict[str, Any] = {
        "bpm": round(bpm, 1),
        "reference_bpm": reference_bpm if valid_ref else None,
        "beats": beats,
        "confidence": round(confidence, 3),
        "origin": "curated_guided" if valid_ref else "estimated",
        "analyzer_version": BEAT_GRID_ANALYZER_VERSION,
    }
    logger.info(
        "beat_grid_analyzed",
        bpm=grid["bpm"],
        reference_bpm=grid["reference_bpm"],
        confidence=grid["confidence"],
        origin=grid["origin"],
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
    chroma_decim = max(1, int(round(rate / 11025.0)))
    chroma_sr = rate / float(chroma_decim)
    chroma_chunks: list[np.ndarray] = []
    chroma_max_samples = int(chroma_sr * 600)
    chroma_collected = 0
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
        if chroma_collected < chroma_max_samples and length > 0:
            mono_decim = block.mean(axis=0)[::chroma_decim].astype(np.float32, copy=False)
            if mono_decim.size:
                chroma_chunks.append(mono_decim)
                chroma_collected += mono_decim.size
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

    chroma_valence: dict[str, Any] | None = None
    if chroma_chunks:
        try:
            from app.editing.affective_analysis import analyze_pcm_chroma_valence

            mono_full = np.concatenate(chroma_chunks)
            chroma_res = analyze_pcm_chroma_valence(mono_full, int(round(chroma_sr)), step_s=1.0)
            if chroma_res.get("values"):
                chroma_valence = chroma_res
        except Exception:
            chroma_valence = None

    return {
        "duration_s": round(duration, 6),
        "envelope": {
            "step_s": .04,
            "rms": (rms / scale).astype(float).round(4).tolist(),
            "peak": (peak / scale).astype(float).round(4).tolist(),
        },
        **({"chroma_valence": chroma_valence} if chroma_valence else {}),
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
