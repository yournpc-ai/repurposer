"""Deterministic 0ms 4-stem arrangement engine & vacuum-window audio sculptor.

Operates on real studio stems (drums, bass, other, vocals) separated by GPU HDemucs
(~0.35s on RTX 4090) so the AI Director gets:
  - 100% studio-grade recording timbre (zero uncanny valley from diffusion)
  - 0ms exact per-act drum mute/entry, bass groove, climax lift, and solo resolve
  - 0ms exact vacuum_windows (hard_stop_keep_tail / full_vacuum / lpf_dive)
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

from app.editing.schemas import AudioVacuumWindow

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
    chords: list[str] | None = Field(default=None, max_length=16)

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


def add_warm_room_reverb(pcm: np.ndarray, sr: int = SR, *, wet_gain: float = 0.22) -> np.ndarray:
    """Add gentle low-passed studio room ambience to dry synthesized beds."""
    if len(pcm) == 0:
        return pcm
    ir_len = int(sr * 0.9)
    rng = np.random.default_rng(777)
    t = np.arange(ir_len, dtype=np.float64) / sr
    decay = np.exp(-t * 5.2)
    ir_l = rng.standard_normal(ir_len) * decay
    ir_r = rng.standard_normal(ir_len) * decay
    alpha = (1.0 / sr) / (1.0 / (2.0 * math.pi * 2200.0) + 1.0 / sr)
    for arr in (ir_l, ir_r):
        y = 0.0
        for i in range(ir_len):
            y += alpha * (arr[i] - y)
            arr[i] = y
    ir_l /= math.sqrt(float(np.sum(ir_l**2)) + 1e-12)
    ir_r /= math.sqrt(float(np.sum(ir_r**2)) + 1e-12)
    nfft = 1 << (len(pcm) + ir_len - 1).bit_length()
    wl = np.fft.irfft(np.fft.rfft(pcm[:, 0], nfft) * np.fft.rfft(ir_l, nfft), nfft)[: len(pcm)]
    wr = np.fft.irfft(np.fft.rfft(pcm[:, 1], nfft) * np.fft.rfft(ir_r, nfft), nfft)[: len(pcm)]
    wet = np.stack([wl, wr], axis=1)
    mix = (1.0 - wet_gain * 0.5) * pcm + wet_gain * wet
    peak = float(np.max(np.abs(mix)))
    if peak > 0.90:
        mix *= 0.90 / peak
    return mix


def _piecewise_gain(
    n_samples: int,
    sr: int,
    segments: list[tuple[float, float, float]],
    *,
    default_gain: float = 1.0,
    xfade_ms: float = 45.0,
) -> np.ndarray:
    env = np.full(n_samples, default_gain, dtype=np.float64)
    xf = max(1, int(round(sr * xfade_ms / 1000.0)))
    ordered = sorted(segments, key=lambda s: s[0])
    for idx, (s0, s1, g) in enumerate(ordered):
        i0 = max(0, min(n_samples, int(round(s0 * sr))))
        i1 = max(0, min(n_samples, int(round(s1 * sr))))
        if i1 <= i0:
            continue
        prev_g = ordered[idx - 1][2] if idx > 0 else default_gain
        env[i0:i1] = g
        if i0 > 0:
            half = min(xf // 2, i0, i1 - i0)
            if half > 1:
                ramp = 0.5 * (1.0 - np.cos(np.linspace(0.0, math.pi, 2 * half)))
                env[i0 - half : i0 + half] = prev_g + (g - prev_g) * ramp
    return env


def _one_pole_lp_stereo(x: np.ndarray, sr: int, cutoff_hz: float) -> np.ndarray:
    alpha = (1.0 / sr) / (1.0 / (2.0 * math.pi * cutoff_hz) + 1.0 / sr)
    out = np.empty_like(x)
    y0, y1 = 0.0, 0.0
    for i in range(len(x)):
        y0 += alpha * (x[i, 0] - y0)
        y1 += alpha * (x[i, 1] - y1)
        out[i, 0] = y0
        out[i, 1] = y1
    return out


def _apply_vacuum_window_pcm(
    mix: np.ndarray,
    sr: int,
    window: AudioVacuumWindow,
) -> np.ndarray:
    out = mix.copy()
    n = len(out)
    i0 = max(0, min(n, int(round(window.start_s * sr))))
    i1 = max(i0, min(n, int(round(window.end_s * sr))))
    if i1 <= i0:
        return out

    if window.mode == "lpf_dive":
        xf = max(1, int(round(sr * 0.020)))
        a0 = max(0, i0 - xf)
        b1 = min(n, i1 + xf)
        seg = out[a0:b1]
        lp = _one_pole_lp_stereo(seg, sr, 240.0) * 0.708  # -3 dB underwater duck
        mask = np.zeros(len(seg), dtype=np.float64)
        rel_i0 = i0 - a0
        rel_i1 = i1 - a0
        if rel_i0 > 0:
            mask[:rel_i0] = 0.5 * (1.0 - np.cos(np.linspace(0.0, math.pi, rel_i0)))
        mask[rel_i0:rel_i1] = 1.0
        if len(seg) > rel_i1:
            mask[rel_i1:] = 0.5 * (1.0 + np.cos(np.linspace(0.0, math.pi, len(seg) - rel_i1)))
        out[a0:b1] = seg * (1.0 - mask[:, None]) + lp * mask[:, None]
        return out

    cut_fade = max(1, int(round(sr * 0.012)))
    up_fade = max(1, int(round(sr * 0.008)))

    tail_buf: np.ndarray | None = None
    if window.mode == "hard_stop_keep_tail":
        pre_len = int(round(sr * 0.090))
        pre_seg = out[max(0, i0 - pre_len) : i0].copy()
        if len(pre_seg) > 16:
            tail_ms = float(window.tail_ms)
            t_len = int(round(sr * max(tail_ms, 80.0) / 1000.0))
            rng = np.random.default_rng(4090)
            t = np.arange(t_len, dtype=np.float64) / sr
            decay = np.exp(-t / (tail_ms / 1000.0 * 0.35))
            ir_l = rng.standard_normal(t_len) * decay
            ir_r = rng.standard_normal(t_len) * decay
            a = (1.0 / sr) / (1.0 / (2.0 * math.pi * 1650.0) + 1.0 / sr)
            for arr in (ir_l, ir_r):
                yy = 0.0
                for k in range(len(arr)):
                    yy += a * (arr[k] - yy)
                    arr[k] = yy
            ir_l /= math.sqrt(float(np.sum(ir_l**2)) + 1e-12)
            ir_r /= math.sqrt(float(np.sum(ir_r**2)) + 1e-12)
            nfft = 1 << (len(pre_seg) + t_len - 1).bit_length()
            wl = np.fft.irfft(np.fft.rfft(pre_seg[:, 0], nfft) * np.fft.rfft(ir_l, nfft), nfft)
            wr = np.fft.irfft(np.fft.rfft(pre_seg[:, 1], nfft) * np.fft.rfft(ir_r, nfft), nfft)
            tail_buf = np.stack([wl, wr], axis=1)[len(pre_seg) : len(pre_seg) + t_len] * 0.55

    win_gain = np.ones(n, dtype=np.float64)
    d0 = max(0, i0 - cut_fade)
    if i0 > d0:
        win_gain[d0:i0] = 0.5 * (1.0 + np.cos(np.linspace(0.0, math.pi, i0 - d0)))
    win_gain[i0:i1] = 0.0
    u1 = min(n, i1 + up_fade)
    if u1 > i1:
        win_gain[i1:u1] = 0.5 * (1.0 - np.cos(np.linspace(0.0, math.pi, u1 - i1)))

    out *= win_gain[:, None]
    if tail_buf is not None:
        end_t = min(i1, i0 + len(tail_buf))
        seg_t = tail_buf[: end_t - i0].copy()
        ft = min(len(seg_t), int(round(sr * 0.020)))
        if ft > 1:
            seg_t[-ft:] *= np.linspace(1.0, 0.0, ft)[:, None]
        out[i0:end_t] += seg_t
    return out


def sculpt_stems_to_wav(
    stems_bytes: dict[str, bytes],
    acts: list[MusicActSpec],
    *,
    vacuum_windows: list[AudioVacuumWindow] | None = None,
    mute_vocals: bool = True,
    fade_out_seconds: float = 1.6,
) -> tuple[bytes, dict[str, Any]]:
    """Deterministically re-arrange 4 separated stems according to per-act gains and vacuum windows."""
    decoded = {name: decode_audio_to_stereo_48k(raw) for name, raw in stems_bytes.items() if raw}
    if not decoded:
        raise ValueError("No non-empty audio stems available for arrangement.")
    n = min(len(arr) for arr in decoded.values())
    if n <= 0:
        raise ValueError("Decoded audio stems are empty.")
    drums = decoded.get("drums", np.zeros((n, 2), dtype=np.float64))[:n]
    bass = decoded.get("bass", np.zeros((n, 2), dtype=np.float64))[:n]
    other = decoded.get("other", np.zeros((n, 2), dtype=np.float64))[:n]
    vocals = decoded.get("vocals", np.zeros((n, 2), dtype=np.float64))[:n]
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

    vacuum_report: list[dict[str, Any]] = []
    for w in sorted(vacuum_windows or (), key=lambda item: item.start_s):
        mix = _apply_vacuum_window_pcm(mix, SR, w)
        i0 = max(0, min(n, int(round(w.start_s * SR))))
        i1 = max(i0 + 1, min(n, int(round(w.end_s * SR))))
        pre0 = max(0, i0 - SR)
        pre_rms = float(np.sqrt(np.mean(mix[pre0:i0] ** 2) + 1e-12)) if i0 > pre0 else 1e-6
        in_rms = float(np.sqrt(np.mean(mix[i0:i1] ** 2) + 1e-12))
        vacuum_report.append(
            {
                "start_s": round(w.start_s, 3),
                "end_s": round(w.end_s, 3),
                "mode": w.mode,
                "drop_db": round(20.0 * math.log10(max(in_rms, 1e-6) / max(pre_rms, 1e-6)), 1),
            }
        )

    peak = float(np.max(np.abs(mix)))
    if peak > 0.89:
        mix = mix * (0.89 / peak)

    act_sections: list[dict[str, Any]] = []
    for idx, act in enumerate(sorted(acts, key=lambda a: a.start_s)):
        a0 = max(0, min(n, int(round(act.start_s * SR))))
        a1 = max(a0 + 1, min(n, int(round(act.end_s * SR))))
        rms_db = round(20.0 * math.log10(float(np.sqrt(np.mean(mix[a0:a1] ** 2) + 1e-12))), 1)
        dg, bg, mg = act.resolved_gains()
        act_sections.append(
            {
                "label": act.role or f"act_{idx + 1}",
                "start_s": round(act.start_s, 3),
                "end_s": round(min(act.end_s, n / SR), 3),
                "rms_db": rms_db,
                "stems": {"drums": round(dg, 2), "bass": round(bg, 2), "melodic": round(mg, 2)},
            }
        )

    wav_bytes = encode_stereo_48k_wav(mix, SR)
    return wav_bytes, {
        "duration_seconds": round(n / SR, 3),
        "acts": act_sections,
        **({"vacuum_windows": vacuum_report} if vacuum_report else {}),
        "mute_vocals": mute_vocals,
    }
