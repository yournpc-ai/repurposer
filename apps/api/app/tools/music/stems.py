"""Deterministic 0ms 4-stem arrangement engine.

Operates on real studio stems (drums, bass, other, vocals) separated by GPU HDemucs
(~0.35s on RTX 4090) so the AI Director gets:
  - 100% studio-grade recording timbre (zero uncanny valley from diffusion)
  - 0ms exact per-act drum mute/entry, bass groove, climax lift, and solo resolve
Timeline silence/breath pockets (`vacuum_windows`) live non-destructively on
`AudioObject` and are rendered by the four-bus engine.
Pure Python + numpy + PyAV (zero GPU required; runs in ~0.2s on CPU).
"""

from __future__ import annotations

import io
import math
import wave
from typing import Any, Literal

import av
import numpy as np
from pydantic import BaseModel, ConfigDict, Field, model_validator

SR = 48000

_ROLE_DEFAULTS: dict[str, tuple[float, float, float]] = {
    "sparse_intro": (0.0, 0.18, 0.80),
    "groove": (0.92, 0.95, 0.92),
    "climax": (1.06, 1.06, 1.06),
    "resolve": (0.0, 0.12, 0.78),
    "silent": (0.0, 0.0, 0.0),
}


class MusicActSpec(BaseModel):
    """One timeline act of deterministic 0ms stem fader choreography."""

    model_config = ConfigDict(extra="forbid")

    start_s: float = Field(ge=0.0, allow_inf_nan=False)
    end_s: float = Field(gt=0.0, allow_inf_nan=False)
    role: Literal["sparse_intro", "groove", "climax", "resolve", "silent"] | None = Field(
        default=None,
        description="Optional preset stem balance shorthand ('sparse_intro' mutes drums; 'groove' full rhythm; 'climax' energy lift; 'resolve' mutes drums/bass for solo fade; 'silent' full silence).",
    )
    drums: float | None = Field(default=None, ge=0.0, le=1.5, allow_inf_nan=False)
    bass: float | None = Field(default=None, ge=0.0, le=1.5, allow_inf_nan=False)
    melodic: float | None = Field(default=None, ge=0.0, le=1.5, allow_inf_nan=False)

    @model_validator(mode="after")
    def _valid_act(self) -> "MusicActSpec":
        if self.end_s <= self.start_s:
            raise ValueError("MusicActSpec end_s must exceed start_s.")
        return self

    def resolved_gains(self) -> tuple[float, float, float]:
        d0, b0, m0 = _ROLE_DEFAULTS.get(self.role or "", (1.0, 1.0, 1.0))
        return (
            d0 if self.drums is None else float(self.drums),
            b0 if self.bass is None else float(self.bass),
            m0 if self.melodic is None else float(self.melodic),
        )


def decode_audio_to_stereo_48k(raw_bytes: bytes) -> np.ndarray:
    """Decode any audio container (mp3/wav/flac/m4a) into stereo float64 PCM (T, 2) at 48 kHz."""
    chunks: list[np.ndarray] = []
    with av.open(io.BytesIO(raw_bytes)) as container:
        resampler = av.AudioResampler(format="fltp", layout="stereo", rate=SR)
        for frame in container.decode(audio=0):
            for out in resampler.resample(frame):
                chunks.append(out.to_ndarray())
        for out in resampler.resample(None):
            chunks.append(out.to_ndarray())
    if not chunks:
        return np.zeros((0, 2), dtype=np.float64)
    arr = np.concatenate(chunks, axis=1)  # (2, T)
    return arr.T.astype(np.float64)


def encode_stereo_48k_wav(pcm: np.ndarray, sr: int = SR) -> bytes:
    """Encode stereo float PCM (T, 2) to 16-bit 48 kHz stereo WAV bytes."""
    clipped = np.clip(pcm, -0.99, 0.99)
    pcm16 = (clipped * 32767.0).astype(np.int16)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(pcm16.tobytes())
    return buf.getvalue()


def encode_stereo_48k_mp3(pcm: np.ndarray, sr: int = SR, *, bitrate: int = 256000) -> bytes:
    """Encode stereo float PCM (T, 2) to 48 kHz stereo 256 kbps MP3 via PyAV."""
    clipped = np.clip(pcm, -0.99, 0.99)
    pcm16 = np.rint(clipped * 32767.0).astype(np.int16, copy=False)
    buf = io.BytesIO()
    with av.open(buf, mode="w", format="mp3") as container:
        stream = container.add_stream("mp3", rate=sr, layout="stereo")
        stream.bit_rate = bitrate
        chunk_size = 1152 * 16
        total = pcm16.shape[0]
        for start in range(0, total, chunk_size):
            block = np.ascontiguousarray(pcm16[start : start + chunk_size].T)
            frame = av.AudioFrame.from_ndarray(block, format="s16p", layout="stereo")
            frame.sample_rate = sr
            for pkt in stream.encode(frame):
                container.mux(pkt)
        for pkt in stream.encode(None):
            container.mux(pkt)
    return buf.getvalue()


def _piecewise_gain(
    n_samples: int,
    sr: int,
    segments: list[tuple[float, float, float]],
    *,
    default_gain: float = 1.0,
    xfade_ms: float = 45.0,
) -> np.ndarray:
    """Build click-free piecewise stem gain envelope with raised-cosine smoothing on every edge."""
    target = np.full(n_samples, default_gain, dtype=np.float64)
    ordered = sorted(segments, key=lambda s: s[0])
    for s0, s1, g in ordered:
        i0 = max(0, min(n_samples, int(round(s0 * sr))))
        i1 = max(0, min(n_samples, int(round(s1 * sr))))
        if i1 > i0:
            target[i0:i1] = g

    if n_samples < 4:
        return target

    # Locate every step transition (including act starts, act ends into gaps, and trailing defaults).
    diff_idx = np.flatnonzero(np.abs(np.diff(target)) > 1e-6) + 1
    if diff_idx.size == 0:
        return target

    env = target.copy()
    max_half = max(1, int(round(sr * xfade_ms / 2000.0)))
    for pos_i, edge in enumerate(diff_idx):
        prev_edge = int(diff_idx[pos_i - 1]) if pos_i > 0 else 0
        next_edge = int(diff_idx[pos_i + 1]) if pos_i + 1 < len(diff_idx) else n_samples
        left_room = (edge - prev_edge) // 2 if pos_i > 0 else edge
        right_room = (next_edge - edge) // 2 if pos_i + 1 < len(diff_idx) else (n_samples - edge)
        half = min(max_half, left_room, right_room)
        if half <= 1:
            continue
        g_left = float(target[edge - 1])
        g_right = float(target[edge])
        ramp = 0.5 * (1.0 - np.cos(np.linspace(0.0, math.pi, 2 * half)))
        env[edge - half : edge + half] = g_left + (g_right - g_left) * ramp
    return env


def _slice_or_tile_stem(
    arr: np.ndarray,
    sr: int,
    *,
    source_start_s: float = 0.0,
    target_duration_s: float | None = None,
) -> np.ndarray:
    """Slice a stem at source_start_s and seamlessly tile with 150ms crossfade if target_duration_s exceeds length."""
    if len(arr) == 0:
        return arr
    start_idx = max(0, min(len(arr) - 1, int(round(max(0.0, source_start_s) * sr))))
    seg = arr[start_idx:]
    if target_duration_s is None or target_duration_s <= 0.0:
        return seg
    target_n = max(1, int(round(target_duration_s * sr)))
    if len(seg) >= target_n:
        return seg[:target_n]
    # Seamless zero-head-shift tiling: play [0..xf] intact at sample 0, crossfade [end-xf..end] with [0..xf].
    xf = min(int(round(0.15 * sr)), len(seg) // 4)
    if xf < 32 or len(seg) <= 2 * xf:
        reps = (target_n + len(seg) - 1) // len(seg)
        return np.tile(seg, (reps, 1))[:target_n]
    out = np.zeros((target_n, seg.shape[1]), dtype=np.float64)
    first_n = min(len(seg), target_n)
    out[:first_n] = seg[:first_n]
    fade_out = 0.5 * (1.0 + np.cos(np.linspace(0.0, math.pi, xf)))[:, None]
    fade_in = 1.0 - fade_out
    stride = len(seg) - xf
    cursor = stride
    while cursor < target_n:
        seam_end = min(cursor + xf, target_n)
        seam_len = seam_end - cursor
        out[cursor:seam_end] = out[cursor:seam_end] * fade_out[:seam_len] + seg[:seam_len] * fade_in[:seam_len]
        body_start = cursor + xf
        if body_start >= target_n:
            break
        body_len = min(len(seg) - xf, target_n - body_start)
        out[body_start : body_start + body_len] = seg[xf : xf + body_len]
        cursor += stride
    return out


def _sculpt_stems_pcm(
    stems_bytes: dict[str, bytes],
    acts: list[MusicActSpec],
    *,
    mute_vocals: bool = True,
    fade_out_seconds: float = 1.6,
    source_start_s: float = 0.0,
    target_duration_s: float | None = None,
) -> tuple[np.ndarray, dict[str, Any]]:
    decoded = {name: decode_audio_to_stereo_48k(raw) for name, raw in stems_bytes.items() if raw}
    if not decoded:
        raise ValueError("No non-empty audio stems available for arrangement.")
    raw_n = min(len(arr) for arr in decoded.values())
    if raw_n <= 0:
        raise ValueError("Decoded audio stems are empty.")

    def _prep(name: str) -> np.ndarray:
        base = decoded.get(name, np.zeros((raw_n, 2), dtype=np.float64))[:raw_n]
        return _slice_or_tile_stem(
            base,
            SR,
            source_start_s=source_start_s,
            target_duration_s=target_duration_s,
        )

    drums = _prep("drums")
    bass = _prep("bass")
    other = _prep("other")
    vocals = _prep("vocals")
    n = min(len(drums), len(bass), len(other), len(vocals))
    if n <= 0:
        raise ValueError("Sliced audio stems are empty.")
    drums, bass, other, vocals = drums[:n], bass[:n], other[:n], vocals[:n]
    melodic = other if mute_vocals else (other + 0.65 * vocals)

    drum_segs: list[tuple[float, float, float]] = []
    bass_segs: list[tuple[float, float, float]] = []
    mel_segs: list[tuple[float, float, float]] = []
    for act in sorted(acts, key=lambda a: a.start_s):
        dg, bg, mg = act.resolved_gains()
        drum_segs.append((act.start_s, act.end_s, dg))
        bass_segs.append((act.start_s, act.end_s, bg))
        mel_segs.append((act.start_s, act.end_s, mg))

    g_drums = _piecewise_gain(n, SR, drum_segs, xfade_ms=40.0)
    g_bass = _piecewise_gain(n, SR, bass_segs, xfade_ms=55.0)
    g_melodic = _piecewise_gain(n, SR, mel_segs, xfade_ms=60.0)

    mix = drums * g_drums[:, None] + bass * g_bass[:, None] + melodic * g_melodic[:, None]

    if fade_out_seconds > 0.0:
        fade_len = min(n, int(round(SR * fade_out_seconds)))
        if fade_len > 1:
            curve = (0.5 * (1.0 + np.cos(np.linspace(0.0, math.pi, fade_len)))) ** 1.3
            mix[-fade_len:] *= curve[:, None]

    peak = float(np.max(np.abs(mix)))
    if peak > 0.89:
        mix = mix * (0.89 / peak)

    act_sections: list[dict[str, Any]] = []
    for idx, act in enumerate(sorted(acts, key=lambda a: a.start_s)):
        a0 = max(0, min(n, int(round(act.start_s * SR))))
        a1 = max(a0 + 1, min(n, int(round(act.end_s * SR))))
        rms_db = round(20.0 * math.log10(float(np.sqrt(np.mean(mix[a0:a1] ** 2) + 1e-12))), 1)
        dg, bg, mg = act.resolved_gains()
        label = act.role or f"act_{idx + 1}"
        act_sections.append(
            {
                "label": label,
                "role": act.role,
                "start_s": round(act.start_s, 3),
                "end_s": round(min(act.end_s, n / SR), 3),
                "rms_db": rms_db,
                "drums": round(dg, 2),
                "bass": round(bg, 2),
                "melodic": round(mg, 2),
                "stems": {"drums": round(dg, 2), "bass": round(bg, 2), "melodic": round(mg, 2)},
            }
        )

    return mix, {
        "duration_seconds": round(n / SR, 3),
        "acts": act_sections,
        "mute_vocals": mute_vocals,
    }


def sculpt_stems_to_wav(
    stems_bytes: dict[str, bytes],
    acts: list[MusicActSpec],
    *,
    mute_vocals: bool = True,
    fade_out_seconds: float = 1.6,
    source_start_s: float = 0.0,
    target_duration_s: float | None = None,
) -> tuple[bytes, dict[str, Any]]:
    """Deterministically re-arrange 4 separated stems into stereo 48 kHz PCM16 WAV bytes."""
    mix, report = _sculpt_stems_pcm(
        stems_bytes,
        acts,
        mute_vocals=mute_vocals,
        fade_out_seconds=fade_out_seconds,
        source_start_s=source_start_s,
        target_duration_s=target_duration_s,
    )
    return encode_stereo_48k_wav(mix, SR), report


def sculpt_stems_to_mp3(
    stems_bytes: dict[str, bytes],
    acts: list[MusicActSpec],
    *,
    mute_vocals: bool = True,
    fade_out_seconds: float = 1.6,
    bitrate: int = 256000,
    source_start_s: float = 0.0,
    target_duration_s: float | None = None,
) -> tuple[bytes, dict[str, Any]]:
    """Deterministically re-arrange 4 separated stems into compact 256 kbps 48 kHz stereo MP3 bytes."""
    mix, report = _sculpt_stems_pcm(
        stems_bytes,
        acts,
        mute_vocals=mute_vocals,
        fade_out_seconds=fade_out_seconds,
        source_start_s=source_start_s,
        target_duration_s=target_duration_s,
    )
    return encode_stereo_48k_mp3(mix, SR, bitrate=bitrate), report
