"""Bounded electronic ScoreSpec, deterministic NumPy PCM and authored beats."""

from __future__ import annotations

import io
import math
import wave
from fractions import Fraction
from typing import Any, Literal

import numpy as np
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.editing.schemas import AudioVacuumWindow
from app.editing.timing import SOURCE_TIMEBASE, quantize_ticks
from app.tools.music.stems import MusicActSpec
from app.models.schemas import canonical_json_hash

SCORE_SCHEMA_VERSION = 1
SYNTH_VERSION = "numpy-electronic-v1"
MAX_SCORE_SECONDS = 120
MAX_SCORE_EVENTS = 2048


class ScoreError(ValueError):
    pass


class Rational(BaseModel):
    model_config = ConfigDict(extra="forbid")

    num: int = Field(gt=0)
    den: int = Field(default=1, gt=0)

    def fraction(self) -> Fraction:
        return Fraction(self.num, self.den)


class Meter(BaseModel):
    model_config = ConfigDict(extra="forbid")

    beats: int = Field(default=4, ge=1, le=12)
    beat_unit: Literal[2, 4, 8, 16] = 4


class ScoreSectionDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")

    scene_id: str = Field(min_length=1, max_length=64)
    intent: str = Field(min_length=1, max_length=1000)


class ScoreSection(ScoreSectionDraft):
    section_id: str
    start_tick: int = Field(ge=0)
    end_tick: int = Field(gt=0)
    start_sample: int = Field(ge=0)
    end_sample: int = Field(gt=0)

    @model_validator(mode="after")
    def _positive_ranges(self) -> ScoreSection:
        if self.end_tick <= self.start_tick or self.end_sample <= self.start_sample:
            raise ValueError("score sections need positive source and sample ranges")
        return self


def _beat_string(value: Any) -> str:
    try:
        parsed = Fraction(str(value))
    except (ValueError, TypeError) as exc:
        raise ValueError("beat positions must be rational numbers") from exc
    if not math.isfinite(float(parsed)):
        raise ValueError("beat positions must be finite")
    return str(parsed)


class HarmonyEvent(BaseModel):
    model_config = ConfigDict(extra="forbid")

    scene_id: str = Field(min_length=1, max_length=64)
    start_beat: str
    duration_beats: str
    midi_notes: list[int] = Field(min_length=1, max_length=6)
    velocity: float = Field(default=0.5, gt=0, le=1, allow_inf_nan=False)

    _beats = field_validator("start_beat", "duration_beats", mode="before")(_beat_string)

    @field_validator("midi_notes")
    @classmethod
    def _midi_range(cls, value: list[int]) -> list[int]:
        if any(note < 0 or note > 127 for note in value):
            raise ValueError("MIDI notes must be in 0..127")
        return value


class Instrument(BaseModel):
    model_config = ConfigDict(extra="forbid")

    instrument_id: str = Field(min_length=1, max_length=64)
    kind: Literal["pad", "pluck", "bass", "kick", "hat"]
    wave: Literal["sine", "triangle", "saw", "square"] = "sine"
    gain_db: float = Field(default=-12, ge=-50, le=0, allow_inf_nan=False)
    pan: float = Field(default=0, ge=-1, le=1, allow_inf_nan=False)
    attack_seconds: float = Field(default=0.01, gt=0, le=1, allow_inf_nan=False)
    release_seconds: float = Field(default=0.1, gt=0, le=2, allow_inf_nan=False)


class ScoreEvent(BaseModel):
    model_config = ConfigDict(extra="forbid")

    scene_id: str = Field(min_length=1, max_length=64)
    instrument_id: str = Field(min_length=1, max_length=64)
    start_beat: str
    duration_beats: str
    midi: int | None = Field(default=None, ge=0, le=127)
    velocity: float = Field(default=0.7, gt=0, le=1, allow_inf_nan=False)

    _beats = field_validator("start_beat", "duration_beats", mode="before")(_beat_string)


class ScoreDynamics(BaseModel):
    model_config = ConfigDict(extra="forbid")

    scene_id: str = Field(min_length=1, max_length=64)
    gain_db: float = Field(ge=-36, le=6, allow_inf_nan=False)


class ScoreTransition(BaseModel):
    model_config = ConfigDict(extra="forbid")

    scene_id: str = Field(min_length=1, max_length=64)
    fade_in_beats: str = "0"
    fade_out_beats: str = "0"

    _beats = field_validator("fade_in_beats", "fade_out_beats", mode="before")(_beat_string)


class ScoreSpecDraft(BaseModel):
    """模型在限定范围内给出的配乐创意，不含可执行代码或媒体命令。"""

    model_config = ConfigDict(extra="forbid")

    schema_version: Literal[SCORE_SCHEMA_VERSION] = SCORE_SCHEMA_VERSION
    synth_version: Literal[SYNTH_VERSION] = SYNTH_VERSION
    bpm: Rational
    meter: Meter = Meter()
    sample_rate: Literal[32000, 44100, 48000] = 48000
    channels: Literal[1, 2] = 2
    sections: list[ScoreSectionDraft] = Field(min_length=1, max_length=64)
    harmony: list[HarmonyEvent] = Field(default_factory=list, max_length=512)
    instruments: list[Instrument] = Field(min_length=1, max_length=16)
    events: list[ScoreEvent] = Field(default_factory=list, max_length=MAX_SCORE_EVENTS)
    dynamics: list[ScoreDynamics] = Field(default_factory=list, max_length=64)
    transitions: list[ScoreTransition] = Field(default_factory=list, max_length=64)
    seed: int = Field(ge=0, le=2**32 - 1)

    @model_validator(mode="after")
    def _creative_bounds(self) -> ScoreSpecDraft:
        if self.bpm.fraction() <= 0 or self.bpm.fraction() > 300:
            raise ValueError("BPM must be in (0, 300]")
        ids = [instrument.instrument_id for instrument in self.instruments]
        if len(ids) != len(set(ids)):
            raise ValueError("instrument_id values must be unique")
        return self


class ScoreSpec(ScoreSpecDraft):
    sections: list[ScoreSection] = Field(min_length=1, max_length=64)
    source_timebase: int = SOURCE_TIMEBASE
    score_digest: str = Field(min_length=64, max_length=64)

    @property
    def sample_count(self) -> int:
        return self.sections[-1].end_sample

    @property
    def duration_ticks(self) -> int:
        return self.sections[-1].end_tick


def _fraction(value: str) -> Fraction:
    return Fraction(value)


class GenerateMusicArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    duration_seconds: float = Field(default=60.0, ge=0.25, le=MAX_SCORE_SECONDS, multiple_of=0.001)
    style: Literal["light_electronic", "ambient", "driving_electronic"] = "light_electronic"
    bpm: int = Field(default=100, ge=40, le=200)
    name: str = Field(default="Electronic instrumental", min_length=1, max_length=120)
    provider: Literal["auto", "ace_step", "minimax", "programmatic"] = Field(
        default="auto",
        description="Default 'auto' uses studio ACE-Step 1.5 (9 credits/track, auto 4-stem separation) when configured, or falls back to 0-credit local synthesis. Use 'programmatic' for 0-credit local minimal bed.",
    )
    mode: Literal["studio_auto", "harmony_cover", "minimal_bed"] = Field(
        default="studio_auto",
        description="'studio_auto' (default: clean studio AI generation + automatic 0.35s 4-stem separation), 'harmony_cover' (chord-guided cover + 4-stem), or 'minimal_bed' (0-credit local warm bed).",
    )
    prompt: str | None = Field(
        default=None,
        min_length=3,
        max_length=1200,
        description="Musical instrumentation, atmosphere, and mix direction (e.g. 'Modern restrained minimalist editorial film score, close-mic felt piano, warm analog bass, crisp dry rimshot, pure instrumental').",
    )
    keyscale: str | None = Field(
        default=None,
        max_length=32,
        description="Optional musical key & scale (e.g. 'D minor', 'G major', 'C minor') to lock harmony across score and tonal SFX.",
    )
    acts: list[MusicActSpec] | None = Field(
        default=None,
        max_length=16,
        description="Optional 0ms per-act stem fader choreography aligned to DirectorLedger time windows (e.g. drums=0.0 for voice-first opening, drums=0.95 at reveal drop, drums=0.0 at finale resolve).",
    )
    vacuum_windows: list[AudioVacuumWindow] | None = Field(
        default=None,
        max_length=16,
        description="Optional 0ms silence/breath pockets carved right before emotional turns ('hard_stop_keep_tail', 'full_vacuum', or 'lpf_dive').",
    )
    seed: int = Field(default=-1, ge=-1, le=2_000_000_000)
    mood: str | None = Field(
        default=None,
        max_length=50,
        description="Optional mood label stored on the permanent music library row (e.g. 'editorial-warm', 'tech-pulse').",
    )
    tags: list[str] = Field(
        default_factory=list,
        max_length=12,
        description="Optional reusable discovery tags for the permanent music library.",
    )
    compatible_styles: list[str] = Field(
        default_factory=list,
        max_length=8,
        description="Optional mood, tone and visual style keywords.",
    )


class ArrangeMusicArgs(BaseModel):
    """Deterministically re-arrange any generated or library track via 4-stem faders & 0ms vacuum windows."""

    model_config = ConfigDict(extra="forbid")

    music_id: str | None = Field(
        default=None,
        min_length=8,
        max_length=64,
        description="Library or generated music_id to arrange (runs 0.35s 4-stem separation on first use and caches stems permanently; 0 credits).",
    )
    clip_id: str | None = Field(
        default=None,
        min_length=1,
        max_length=64,
        description="Optional existing timeline music clip_id to arrange and atomically update in place.",
    )
    acts: list[MusicActSpec] = Field(
        min_length=1,
        max_length=16,
        description="Ordered 0ms per-act stem choreography (drums/bass/melodic gains in [0..1.5], or role shorthand: sparse_intro/groove/climax/resolve/silent).",
    )
    vacuum_windows: list[AudioVacuumWindow] | None = Field(
        default=None,
        max_length=16,
        description="Optional 0ms breath/silence pockets ('hard_stop_keep_tail', 'full_vacuum', 'lpf_dive').",
    )
    mute_vocals: bool = Field(
        default=True,
        description="Remove residual vocal stem on instrumental tracks (default true).",
    )
    fade_out_seconds: float = Field(default=1.6, ge=0.0, le=6.0, allow_inf_nan=False)
    title: str | None = Field(default=None, max_length=120)

    @model_validator(mode="after")
    def _require_target(self) -> "ArrangeMusicArgs":
        if not self.music_id and not self.clip_id:
            raise ValueError("Provide either music_id or clip_id to arrange.")
        return self


def instrumental_score(request: GenerateMusicArgs) -> ScoreSpec:
    """Arrange a bounded cue on its own sample grid, including a partial last beat."""
    seconds = Fraction(str(request.duration_seconds))
    beats = seconds * request.bpm / 60
    section = ScoreSectionDraft(scene_id="cue", intent=request.style)
    instruments = [Instrument(instrument_id="pad", kind="pad", gain_db=-16,
                              attack_seconds=0.08, release_seconds=0.24)]
    harmony, events = [], []
    driving = request.style == "driving_electronic"
    if request.style != "ambient":
        instruments.extend([Instrument(instrument_id="pulse", kind="pluck", wave="triangle"),
                            Instrument(instrument_id="kick", kind="kick", gain_db=-14)])
    for beat in range(math.ceil(beats)):
        root = (57, 53, 60, 55)[beat // 4 % 4]
        notes = [root, root + (3 if root == 57 else 4), root + 7]
        if beat % 4 == 0:
            harmony.append(HarmonyEvent(scene_id="cue", start_beat=str(beat),
                                        duration_beats=str(min(4, beats - beat)), midi_notes=notes))
        if request.style != "ambient":
            duration = str(min(Fraction(1, 2), beats - beat))
            events.append(ScoreEvent(scene_id="cue", instrument_id="pulse", start_beat=str(beat),
                                     duration_beats=duration, midi=notes[beat % 3] + 12))
            if driving or beat % 2 == 0:
                events.append(ScoreEvent(scene_id="cue", instrument_id="kick", start_beat=str(beat),
                                         duration_beats=duration))
    creative = ScoreSpecDraft(bpm=Rational(num=request.bpm), sections=[section], harmony=harmony,
                              instruments=instruments, events=events, seed=0,
                              transitions=[ScoreTransition(scene_id="cue", fade_out_beats="1/2")])
    resolved = ScoreSection(**section.model_dump(), section_id="cue", start_tick=0,
                            end_tick=quantize_ticks(seconds * SOURCE_TIMEBASE), start_sample=0,
                            end_sample=quantize_ticks(seconds * creative.sample_rate))
    return _resolve_sections(creative, [resolved])


def _resolve_sections(creative: ScoreSpecDraft, sections: list[ScoreSection]) -> ScoreSpec:
    if sections[-1].end_sample > MAX_SCORE_SECONDS * creative.sample_rate:
        raise ScoreError("the score exceeds the 120-second synthesis resource budget")
    section_ids = {section.scene_id for section in sections}
    for collection in (creative.harmony, creative.events, creative.dynamics, creative.transitions):
        if any(item.scene_id not in section_ids for item in collection):
            raise ScoreError("score events reference a Scene outside the current draft")
    instrument_ids = {instrument.instrument_id for instrument in creative.instruments}
    if any(event.instrument_id not in instrument_ids for event in creative.events):
        raise ScoreError("score events reference an unknown instrument")
    payload = {
        **creative.model_dump(mode="json"),
        "sections": [section.model_dump(mode="json") for section in sections],
        "source_timebase": SOURCE_TIMEBASE,
    }
    score = ScoreSpec(score_digest=canonical_json_hash(payload), **payload)
    resolved_sections = {section.scene_id: section for section in score.sections}
    resolved_instruments = {instrument.instrument_id: instrument for instrument in score.instruments}
    for harmony in score.harmony:
        _event_window(score, resolved_sections[harmony.scene_id], harmony.start_beat, harmony.duration_beats)
    for event in score.events:
        _event_window(score, resolved_sections[event.scene_id], event.start_beat, event.duration_beats)
        if resolved_instruments[event.instrument_id].kind not in {"kick", "hat"} and event.midi is None:
            raise ScoreError("tonal events need an explicit MIDI note")
    for transition in score.transitions:
        if _fraction(transition.fade_in_beats) < 0 or _fraction(transition.fade_out_beats) < 0:
            raise ScoreError("transition fades must be non-negative")
    return score


def authored_beat_grid(score: ScoreSpec) -> dict[str, Any]:
    """The composition's own source-time grid; no audio estimator is involved."""
    beat_samples = []
    beat_ticks = []
    period = Fraction(60 * score.sample_rate, 1) / score.bpm.fraction()
    index = 0
    while True:
        sample = quantize_ticks(index * period)
        if sample >= score.sample_count:
            break
        beat_samples.append(sample)
        beat_ticks.append(quantize_ticks(
            Fraction(sample, score.sample_rate) * score.source_timebase
        ))
        index += 1
    return {
        "origin": "authored",
        "bpm": score.bpm.model_dump(mode="json"),
        "meter": score.meter.model_dump(mode="json"),
        "sample_rate": score.sample_rate,
        "source_timebase": score.source_timebase,
        "beat_samples": beat_samples,
        "beats": beat_ticks,
    }


def _event_window(
    score: ScoreSpec,
    section: ScoreSection,
    start_beat: str,
    duration_beats: str,
) -> tuple[int, int]:
    start = _fraction(start_beat)
    duration = _fraction(duration_beats)
    if start < 0 or duration <= 0:
        raise ScoreError("event start must be non-negative and duration positive")
    seconds_per_beat = Fraction(60, 1) / score.bpm.fraction()
    first = section.start_sample + quantize_ticks(start * seconds_per_beat * score.sample_rate)
    end = section.start_sample + quantize_ticks((start + duration) * seconds_per_beat * score.sample_rate)
    if first < section.start_sample or end > section.end_sample or end <= first:
        raise ScoreError(f"an event escapes Scene {section.scene_id}; no sample truncation is allowed")
    return first, end


def _waveform(instrument: Instrument, phase: np.ndarray) -> np.ndarray:
    sine = np.sin(phase)
    if instrument.wave == "sine":
        return sine
    if instrument.wave == "triangle":
        return 2 / np.pi * np.arcsin(sine)
    if instrument.wave == "saw":
        cycles = phase / (2 * np.pi)
        return 2 * (cycles - np.floor(cycles + 0.5))
    return np.sign(sine)


def _envelope(length: int, attack: float, release: float, sample_rate: int) -> np.ndarray:
    result = np.ones(length, dtype=np.float64)
    attack_samples = min(length, max(1, round(attack * sample_rate)))
    release_samples = min(length, max(1, round(release * sample_rate)))
    result[:attack_samples] *= np.linspace(0, 1, attack_samples, endpoint=True)
    result[-release_samples:] *= np.linspace(1, 0, release_samples, endpoint=True)
    return result


def _add_signal(
    mix: np.ndarray,
    signal: np.ndarray,
    *,
    start: int,
    instrument: Instrument,
    velocity: float,
    channels: int,
) -> None:
    signal = signal * (10 ** (instrument.gain_db / 20)) * velocity
    if channels == 1:
        mix[start:start + len(signal), 0] += signal
        return
    left = math.sqrt((1 - instrument.pan) / 2)
    right = math.sqrt((1 + instrument.pan) / 2)
    mix[start:start + len(signal), 0] += signal * left
    mix[start:start + len(signal), 1] += signal * right


def _tone(
    score: ScoreSpec,
    instrument: Instrument,
    midi: int,
    length: int,
) -> np.ndarray:
    time = np.arange(length, dtype=np.float64) / score.sample_rate
    frequency = 440 * 2 ** ((midi - 69) / 12)
    signal = _waveform(instrument, 2 * np.pi * frequency * time)
    return signal * _envelope(
        length, instrument.attack_seconds, instrument.release_seconds, score.sample_rate
    )


def _percussion(
    score: ScoreSpec,
    instrument: Instrument,
    length: int,
    seed: int,
) -> np.ndarray:
    time = np.arange(length, dtype=np.float64) / score.sample_rate
    if instrument.kind == "kick":
        phase = 2 * np.pi * (44 * time + 58 * (1 - np.exp(-time * 32)) / 32)
        signal = np.sin(phase) * np.exp(-time * 9)
    else:
        rng = np.random.default_rng([score.seed, seed])
        noise = rng.standard_normal(length)
        signal = np.concatenate((np.zeros(1), np.diff(noise))) * np.exp(-time * 36)
    return signal * _envelope(length, 0.001, instrument.release_seconds, score.sample_rate)


def synthesize_score(score: ScoreSpec) -> bytes:
    """Render only declared electronic oscillators/noise; no samples or voices."""
    mix = np.zeros((score.sample_count, score.channels), dtype=np.float64)
    sections = {section.scene_id: section for section in score.sections}
    instruments = {instrument.instrument_id: instrument for instrument in score.instruments}
    percussion_index = 0
    for harmony in score.harmony:
        section = sections[harmony.scene_id]
        start, end = _event_window(score, section, harmony.start_beat, harmony.duration_beats)
        for instrument in instruments.values():
            if instrument.kind != "pad":
                continue
            for note in harmony.midi_notes:
                signal = _tone(score, instrument, note, end - start)
                signal /= math.sqrt(len(harmony.midi_notes))
                _add_signal(
                    mix, signal, start=start, instrument=instrument,
                    velocity=harmony.velocity, channels=score.channels,
                )
    for event in score.events:
        instrument = instruments[event.instrument_id]
        section = sections[event.scene_id]
        start, end = _event_window(score, section, event.start_beat, event.duration_beats)
        length = end - start
        if instrument.kind in {"kick", "hat"}:
            signal = _percussion(score, instrument, length, percussion_index)
            percussion_index += 1
        else:
            if event.midi is None:
                raise ScoreError("tonal events need an explicit MIDI note")
            signal = _tone(score, instrument, event.midi, length)
        _add_signal(
            mix, signal, start=start, instrument=instrument,
            velocity=event.velocity, channels=score.channels,
        )
    for section in score.sections:
        gain = np.ones(section.end_sample - section.start_sample, dtype=np.float64)
        for dynamic in score.dynamics:
            if dynamic.scene_id == section.scene_id:
                gain *= 10 ** (dynamic.gain_db / 20)
        for transition in score.transitions:
            if transition.scene_id != section.scene_id:
                continue
            seconds_per_beat = 60 / float(score.bpm.fraction())
            for beats, ascending in (
                (_fraction(transition.fade_in_beats), True),
                (_fraction(transition.fade_out_beats), False),
            ):
                length = min(len(gain), quantize_ticks(beats * seconds_per_beat * score.sample_rate))
                if length <= 0:
                    continue
                ramp = np.linspace(0, 1, length) if ascending else np.linspace(1, 0, length)
                if ascending:
                    gain[:length] *= ramp
                else:
                    gain[-length:] *= ramp
        mix[section.start_sample:section.end_sample] *= gain[:, None]
    peak = float(np.max(np.abs(mix))) if mix.size else 0
    if peak <= 1e-8:
        raise ScoreError("the score produced an empty or silent signal")
    if peak > 0.95:
        mix *= 0.95 / peak
    pcm = np.rint(np.clip(mix, -1, 1) * 32767).astype("<i2", copy=False)
    output = io.BytesIO()
    with wave.open(output, "wb") as wav:
        wav.setnchannels(score.channels)
        wav.setsampwidth(2)
        wav.setframerate(score.sample_rate)
        wav.writeframes(np.ascontiguousarray(pcm).tobytes())
    return output.getvalue()


def _midi_hz(midi: int) -> float:
    return 440.0 * (2.0 ** ((midi - 69) / 12.0))


def _rhodes_voice(freq: float, length: int, sr: int) -> np.ndarray:
    """Warm Rhodes-like electric piano tone with gentle tine attack and soft harmonics."""
    t = np.arange(length, dtype=np.float64) / sr
    env = np.minimum(1.0, t / 0.015) * np.exp(-t * 1.15)
    tine_env = np.exp(-t * 18.0)
    sig = (
        0.65 * np.sin(2.0 * np.pi * freq * t)
        + 0.22 * np.sin(2.0 * np.pi * (2.0 * freq) * t) * np.exp(-t * 2.4)
        + 0.09 * np.sin(2.0 * np.pi * (3.0 * freq) * t) * np.exp(-t * 4.5)
        + 0.14 * np.sin(2.0 * np.pi * (4.0 * freq) * t) * tine_env
    )
    fade_out = min(length, int(sr * 0.06))
    if fade_out > 0:
        env[-fade_out:] *= np.linspace(1.0, 0.0, fade_out)
    return sig * env


def _marimba_pluck(freq: float, length: int, sr: int, *, woody: bool = True) -> np.ndarray:
    """Crisp marimba or plucked string harmonic tone."""
    t = np.arange(length, dtype=np.float64) / sr
    env = np.minimum(1.0, t / 0.005) * np.exp(-t * (5.2 if woody else 3.6))
    if woody:
        sig = (
            0.78 * np.sin(2.0 * np.pi * freq * t)
            + 0.18 * np.sin(2.0 * np.pi * (3.98 * freq) * t) * np.exp(-t * 24.0)
            + 0.06 * np.sin(2.0 * np.pi * (2.0 * freq) * t) * np.exp(-t * 12.0)
        )
    else:
        sig = (
            0.60 * np.sin(2.0 * np.pi * freq * t)
            + 0.26 * np.sin(2.0 * np.pi * (2.0 * freq) * t) * np.exp(-t * 6.0)
            + 0.12 * np.sin(2.0 * np.pi * (3.0 * freq) * t) * np.exp(-t * 10.0)
            + 0.05 * np.sin(2.0 * np.pi * (4.0 * freq) * t) * np.exp(-t * 14.0)
        )
    fade_out = min(length, int(sr * 0.02))
    if fade_out > 0:
        env[-fade_out:] *= np.linspace(1.0, 0.0, fade_out)
    return sig * env


def _smooth_lowpass(sig: np.ndarray, sr: int, cutoff_hz: float, *, order: int = 4) -> np.ndarray:
    """Zero-phase Butterworth low-pass filter using rFFT for clean, ringing-free warmth."""
    if sig.shape[0] < 8:
        return sig
    freqs = np.fft.rfftfreq(sig.shape[0], d=1.0 / sr)
    ratio = freqs / max(cutoff_hz, 1.0)
    response = 1.0 / np.sqrt(1.0 + np.power(ratio, 2 * order))
    if sig.ndim == 2:
        response = response[:, None]
    spectrum = np.fft.rfft(sig, axis=0)
    return np.fft.irfft(spectrum * response, n=sig.shape[0], axis=0)


def _smooth_bandpass(
    sig: np.ndarray, sr: int, low_hz: float, high_hz: float, *, order: int = 2
) -> np.ndarray:
    """Zero-phase smooth band-pass filter via cascaded Butterworth HP + LP."""
    if sig.shape[0] < 8:
        return sig
    freqs = np.fft.rfftfreq(sig.shape[0], d=1.0 / sr)
    hp = np.where(freqs > 0.0, 1.0 / np.sqrt(1.0 + np.power(max(low_hz, 1.0) / np.maximum(freqs, 1e-6), 2 * order)), 0.0)
    lp = 1.0 / np.sqrt(1.0 + np.power(freqs / max(high_hz, low_hz + 1.0), 2 * order))
    response = hp * lp
    if sig.ndim == 2:
        response = response[:, None]
    spectrum = np.fft.rfft(sig, axis=0)
    return np.fft.irfft(spectrum * response, n=sig.shape[0], axis=0)


def _felt_pad_chord(
    midis: list[int], length: int, sr: int, *, warmth_hz: float = 780.0
) -> tuple[np.ndarray, np.ndarray]:
    """Warm, gently detuned felt pad chord with slow breathing swell and uncluttered midrange."""
    t = np.arange(length, dtype=np.float64) / sr
    left = np.zeros(length, dtype=np.float64)
    right = np.zeros(length, dtype=np.float64)
    att = min(length, max(1, int(sr * 0.55)))
    rel = min(length, max(1, int(sr * 0.65)))
    env = np.ones(length, dtype=np.float64)
    env[:att] = 0.5 - 0.5 * np.cos(np.linspace(0.0, np.pi, att))
    env[-rel:] *= 0.5 + 0.5 * np.cos(np.linspace(0.0, np.pi, rel))
    scale = 1.0 / math.sqrt(max(1, len(midis)))
    for idx, m in enumerate(midis):
        f = _midi_hz(m)
        det = 1.0 + (0.0014 if idx % 2 == 0 else -0.0014)
        lfo = 1.0 + 0.06 * np.sin(2.0 * np.pi * (0.16 + 0.04 * idx) * t)
        # Pure sine fundamental + whisper of warm second harmonic (triangle character, zero buzz).
        l_sig = (0.86 * np.sin(2.0 * np.pi * f * t) + 0.14 * np.sin(2.0 * np.pi * (2.0 * f) * t)) * lfo
        r_sig = (0.86 * np.sin(2.0 * np.pi * (f * det) * t) + 0.14 * np.sin(2.0 * np.pi * (2.0 * f * det) * t)) * lfo
        left += l_sig * scale
        right += r_sig * scale
    stereo = np.stack((left * env, right * env), axis=1)
    filtered = _smooth_lowpass(stereo, sr, warmth_hz, order=4)
    return filtered[:, 0], filtered[:, 1]


def _encode_stereo_mp3(mix: np.ndarray, sample_rate: int = 48000) -> bytes:
    """Encode float64 stereo array [-1, 1] into 48 kHz stereo MP3 bytes via PyAV."""
    import av

    pcm = np.rint(np.clip(mix, -1.0, 1.0) * 32767.0).astype(np.int16, copy=False)
    buf = io.BytesIO()
    with av.open(buf, mode="w", format="mp3") as container:
        stream = container.add_stream("mp3", rate=sample_rate, layout="stereo")
        stream.bit_rate = 192000
        chunk_size = 1152 * 16
        total = pcm.shape[0]
        for start in range(0, total, chunk_size):
            block = np.ascontiguousarray(pcm[start : start + chunk_size].T)
            frame = av.AudioFrame.from_ndarray(block, format="s16p", layout="stereo")
            frame.sample_rate = sample_rate
            for pkt in stream.encode(frame):
                container.mux(pkt)
        for pkt in stream.encode(None):
            container.mux(pkt)
    return buf.getvalue()


def _minimal_sections_for_duration(dur_s: int) -> list[dict[str, Any]]:
    """Build smooth 4-part structural energy metadata matching the synthesized contour."""
    specs = (
        ("intro", "Warm Intro", "铺垫起势", 0.0, 0.18, "calm", True, False),
        ("groove", "Sub Pulse Groove", "极简主律动", 0.18, 0.56, "medium", True, True),
        ("lift", "Harmonic Lift", "细腻推进", 0.56, 0.84, "medium", True, False),
        ("outro", "Resolved Fade", "克制收尾", 0.84, 1.0, "calm", True, False),
    )
    sections: list[dict[str, Any]] = []
    for name, label, label_zh, r0, r1, energy, voice_friendly, recommended in specs:
        s0 = round(dur_s * r0, 1)
        s1 = round(dur_s * r1, 1)
        if s1 > s0:
            sections.append(
                {
                    "name": name,
                    "label": label,
                    "label_zh": label_zh,
                    "start_seconds": s0,
                    "end_seconds": s1,
                    "energy": energy,
                    "voice_friendly": voice_friendly,
                    "recommended": recommended,
                }
            )
    return sections


def synthesize_commercial_underscore_mp3(
    prompt: str,
    *,
    compatible_styles: list[str] | None = None,
    duration_seconds: int = 64,
) -> tuple[bytes, int, dict[str, Any]]:
    """Synthesize a tasteful, minimalist, open-midrange stereo 48 kHz MP3 underscore.

    Local fallback when no paid AI Music API key is active (or account gated).
    Intentionally avoids cheesy melodic synth leads or bright arpeggios, rendering:
      1. Deep warm sine/triangle sub-bass pulse (55-110 Hz) with gentle breathing.
      2. Soft low-pass filtered felt-pad chords (< 900 Hz) leaving 350 Hz-3.2 kHz open.
      3. Gentle dry muted rim-tick and low-level bandpass shaker air texture.
      4. Smooth 4-bar / 8-bar structural contour + soft limiting.
    """
    sr = 48000
    styles_l = [str(s).strip().lower() for s in (compatible_styles or [])]
    text = f"{prompt} {' '.join(styles_l)}".lower()

    if "swiss_paper" in styles_l or any(
        k in text for k in ("marimba", "science", "documentary", "swiss", "curious", "uplifting", "strings")
    ):
        profile = "minimal_doc_pulse"
        texture_family = "curious_pluck"
        bpm = 108
        pad_cutoff_hz = 800.0
        # Warm low-mid voicings (Fmaj9 -> Dm11 -> Bbmaj9 -> C6sus4), kept below vocal presence band.
        chords = [
            [41, 48, 52, 55, 57],
            [38, 45, 48, 52, 55],
            [46, 50, 53, 57, 60],
            [48, 53, 55, 57, 60],
        ]
        # Sub-bass roots strictly in 55-110 Hz range (A1=55 Hz .. A2=110 Hz).
        bass_roots_hz = [87.31, 73.42, 58.27, 65.41]  # F2, D2, Bb1, C2
        pulse_pattern = [(0.0, 1.9, 0.36), (2.0, 1.5, 0.28)]
        rim_steps = (2, 6)
    elif "vox_editorial" in styles_l or any(
        k in text for k in ("vox", "upbeat", "groove", "tech_launch", "kinetic", "punchy")
    ):
        profile = "editorial_sub_groove"
        texture_family = "minimal_pulse"
        bpm = 114
        pad_cutoff_hz = 820.0
        # Am9 -> Fmaj9 -> Cmaj9 -> G6sus4
        chords = [
            [45, 52, 55, 59],
            [41, 48, 52, 55],
            [48, 52, 55, 59],
            [43, 48, 50, 55],
        ]
        bass_roots_hz = [55.00, 87.31, 65.41, 98.00]  # A1, F2, C2, G2
        pulse_pattern = [(0.0, 1.2, 0.38), (1.5, 0.9, 0.24), (2.0, 1.2, 0.34), (3.0, 0.9, 0.26)]
        rim_steps = (2, 6, 7)
    else:
        profile = "minimal_institutional_bed"
        texture_family = "minimal_pulse"
        bpm = 108
        pad_cutoff_hz = 720.0
        # Dm9 -> Bbmaj9 -> Gm11 -> A7sus4
        chords = [
            [38, 45, 48, 52, 53],
            [46, 50, 53, 57],
            [43, 46, 50, 53, 55],
            [45, 50, 52, 55],
        ]
        bass_roots_hz = [73.42, 58.27, 98.00, 55.00]  # D2, Bb1, G2, A1
        pulse_pattern = [(0.0, 2.2, 0.40), (2.0, 1.7, 0.30)]
        rim_steps = (4,)

    dur_s = max(16, min(int(duration_seconds), 90))
    total_samples = dur_s * sr
    pad_bus = np.zeros((total_samples, 2), dtype=np.float64)
    sub_bus = np.zeros((total_samples, 2), dtype=np.float64)
    perc_bus = np.zeros((total_samples, 2), dtype=np.float64)

    sec_per_beat = 60.0 / bpm
    bar_samples = int(round(4.0 * sec_per_beat * sr))
    step_samples = int(round(0.5 * sec_per_beat * sr))
    rng = np.random.default_rng(abs(hash((profile, prompt[:64]))) % (2**31))

    n_bars = max(1, int(math.ceil(total_samples / bar_samples)))
    for bar in range(n_bars):
        bar_start = bar * bar_samples
        if bar_start >= total_samples:
            break
        bar_len = min(bar_samples, total_samples - bar_start)
        progress = bar / max(1, n_bars - 1) if n_bars > 1 else 0.5
        # Structural energy contour: calm intro -> steady groove -> subtle lift -> clean resolve.
        if progress < 0.18:
            energy = 0.55 + 0.45 * (progress / 0.18)
            in_groove = False
        elif progress < 0.56:
            energy = 0.92 + 0.08 * math.sin(math.pi * (progress - 0.18) / 0.38)
            in_groove = True
        elif progress < 0.84:
            energy = 1.00 + 0.12 * math.sin(math.pi * (progress - 0.56) / 0.28)
            in_groove = True
        else:
            energy = max(0.35, 1.00 - 0.65 * ((progress - 0.84) / 0.16))
            in_groove = False

        chord = chords[bar % len(chords)]
        bass_hz = bass_roots_hz[bar % len(bass_roots_hz)]

        # 1. Warm filtered felt-pad bed (< 900 Hz, gentle 4-bar harmonic breathing).
        pl, pr = _felt_pad_chord(chord, bar_len, sr, warmth_hz=pad_cutoff_hz)
        phrase_swell = 0.88 + 0.12 * math.sin(2.0 * np.pi * (bar % 4) / 4.0)
        pad_gain = 0.30 * energy * phrase_swell
        pad_bus[bar_start : bar_start + bar_len, 0] += pl * pad_gain
        pad_bus[bar_start : bar_start + bar_len, 1] += pr * pad_gain

        # 2. Deep warm sine/triangle sub-bass pulse (55-110 Hz) with subtle breathing.
        for beat_off, beat_dur, gain in pulse_pattern:
            s0 = bar_start + int(round(beat_off * sec_per_beat * sr))
            if s0 >= total_samples:
                continue
            blen = min(int(round(beat_dur * sec_per_beat * sr)), total_samples - s0)
            t = np.arange(blen, dtype=np.float64) / sr
            att = np.minimum(1.0, t / 0.045)
            decay = np.exp(-t * 1.45)
            rel = min(blen, int(sr * 0.08))
            env = att * decay
            if rel > 0:
                env[-rel:] *= np.linspace(1.0, 0.0, rel)
            phase = 2.0 * np.pi * bass_hz * t
            tri = (2.0 / np.pi) * np.arcsin(np.sin(phase))
            sub = (0.78 * np.sin(phase) + 0.22 * tri) * env * gain * energy
            sub_bus[s0 : s0 + blen, 0] += sub
            sub_bus[s0 : s0 + blen, 1] += sub

        # 3. Gentle, dry muted felt heartbeat pulse on downbeat (no booming EDM kick).
        if in_groove or bar % 2 == 0:
            klen = min(int(sr * 0.19), total_samples - bar_start)
            t = np.arange(klen, dtype=np.float64) / sr
            k_phase = 2.0 * np.pi * (48.0 * t + 32.0 * (1.0 - np.exp(-t * 28.0)) / 28.0)
            k_env = np.minimum(1.0, t / 0.008) * np.exp(-t * 14.0)
            heartbeat = np.sin(k_phase) * k_env * (0.20 if in_groove else 0.11) * energy
            sub_bus[bar_start : bar_start + klen, 0] += heartbeat
            sub_bus[bar_start : bar_start + klen, 1] += heartbeat

        # 4. Dry muted wooden rim-tick & soft bandpass shaker air texture (active in groove/lift).
        if in_groove:
            for step in rim_steps:
                s0 = bar_start + step * step_samples
                if s0 >= total_samples:
                    continue
                rlen = min(int(sr * 0.032), total_samples - s0)
                t = np.arange(rlen, dtype=np.float64) / sr
                rim_noise = rng.standard_normal(rlen) * np.exp(-t * 95.0)
                rim_body = np.sin(2.0 * np.pi * 410.0 * t) * np.exp(-t * 72.0)
                rim = (0.55 * rim_body + 0.45 * rim_noise) * (0.048 if step in (2, 6) else 0.028) * energy
                pan = -0.18 if step % 4 == 0 else 0.18
                perc_bus[s0 : s0 + rlen, 0] += rim * math.sqrt((1.0 - pan) * 0.5)
                perc_bus[s0 : s0 + rlen, 1] += rim * math.sqrt((1.0 + pan) * 0.5)

            for step in range(8):
                if step % 2 == 0 and profile == "minimal_institutional_bed":
                    continue
                s0 = bar_start + step * step_samples
                if s0 >= total_samples:
                    continue
                slen = min(int(sr * 0.055), total_samples - s0)
                t = np.arange(slen, dtype=np.float64) / sr
                s_env = np.minimum(1.0, t / 0.009) * np.exp(-t * 42.0)
                shaker = rng.standard_normal(slen) * s_env * (0.020 if step % 2 == 1 else 0.011) * energy
                pan = 0.24 if (step % 2 == 1) else -0.24
                perc_bus[s0 : s0 + slen, 0] += shaker * math.sqrt((1.0 - pan) * 0.5)
                perc_bus[s0 : s0 + slen, 1] += shaker * math.sqrt((1.0 + pan) * 0.5)

    # Master bus filtering: keep pad < 900 Hz, sub < 180 Hz, perc strictly gentle bandpass (550-2400 Hz).
    pad_bus = _smooth_lowpass(pad_bus, sr, pad_cutoff_hz, order=4)
    sub_bus = _smooth_lowpass(sub_bus, sr, 180.0, order=3)
    perc_bus = _smooth_bandpass(perc_bus, sr, 550.0, 2400.0, order=2)

    mix = pad_bus + sub_bus + perc_bus

    # Subtle warm stereo air reflection (short gentle tap, zero metallic combiness).
    delay_l = int(round(0.375 * sec_per_beat * sr))
    delay_r = int(round(0.500 * sec_per_beat * sr))
    wet = np.zeros_like(mix)
    if delay_l < total_samples:
        wet[delay_l:, 0] = pad_bus[:-delay_l, 1] * 0.14
    if delay_r < total_samples:
        wet[delay_r:, 1] = pad_bus[:-delay_r, 0] * 0.12
    mix = mix + wet

    # Smooth cosine intro/outro fades so loops & edits never click.
    fi = min(total_samples, int(sr * 1.1))
    fo = min(total_samples, int(sr * 2.8))
    if fi > 0:
        mix[:fi] *= (0.5 - 0.5 * np.cos(np.linspace(0.0, np.pi, fi)))[:, None]
    if fo > 0:
        mix[-fo:] *= (0.5 + 0.5 * np.cos(np.linspace(0.0, np.pi, fo)))[:, None]

    # Gentle soft-saturation limiting + true-peak safe normalization (~ -15.5 LUFS, peak <= -2 dBFS).
    rms = float(np.sqrt(np.mean(mix**2))) if mix.size else 1e-6
    target_rms = 10 ** (-15.5 / 20.0)
    if rms > 1e-8:
        mix *= target_rms / rms
    mix = np.tanh(mix * 1.12) / 1.12
    peak = float(np.max(np.abs(mix))) if mix.size else 0.0
    max_peak = 10 ** (-2.0 / 20.0)
    if peak > max_peak:
        mix *= max_peak / peak

    mp3_bytes = _encode_stereo_mp3(mix, sample_rate=sr)
    beats_sec = [round(i * sec_per_beat, 4) for i in range(int(dur_s / sec_per_beat))]
    sections = _minimal_sections_for_duration(dur_s)
    meta = {
        "profile": profile,
        "bpm": bpm,
        "texture_family": texture_family,
        "voice_friendly": True,
        "sections": sections,
        "beats": beats_sec,
        "beat_grid": {
            "origin": "authored",
            "bpm": {"num": bpm, "den": 1},
            "sample_rate": sr,
            "beats_seconds": beats_sec,
        },
    }
    return mp3_bytes, dur_s, meta


__all__ = [
    "MAX_SCORE_EVENTS",
    "SCORE_SCHEMA_VERSION",
    "SYNTH_VERSION",
    "HarmonyEvent",
    "Instrument",
    "Meter",
    "Rational",
    "ScoreDynamics",
    "ScoreError",
    "ScoreEvent",
    "ScoreSection",
    "ScoreSectionDraft",
    "ScoreSpec",
    "ScoreSpecDraft",
    "ScoreTransition",
    "authored_beat_grid",
    "synthesize_commercial_underscore_mp3",
    "synthesize_score",
]
