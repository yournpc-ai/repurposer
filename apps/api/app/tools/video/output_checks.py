"""Deterministic signal checks for one exact Output's decoded media.

Delivered reviews report advisory samples. First delivery confirms full-film signal
defects against the executed specification before the export can settle.
"""
from __future__ import annotations

import io
import math
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

import av
import numpy as np
from PIL import Image, ImageStat
from pydantic import BaseModel, ConfigDict

from app.pipeline.render_probe import probe_expectation_for

OUTPUT_CHECKER_VERSION = "output-checks-v1"
_AUDIO_RATE = 22050
_FLAT_STDDEV = 1.0
_SILENT_PEAK = 1e-5
_QUIET_RMS_DBFS = -45.0
_CLIPPED_THRESHOLD = 0.999
_CLIPPED_RATIO = 0.001


@dataclass(frozen=True)
class FrameSample:
    """One actual decoded Output frame, already JPEG-encoded by the reviewer."""

    frame: int
    time_seconds: float
    jpeg: bytes


class OutputCheckIssue(BaseModel):
    model_config = ConfigDict(extra="forbid")

    code: Literal[
        "AUDIO_MISSING",
        "AUDIO_DECODE_FAILED",
        "AUDIO_SILENT",
        "AUDIO_QUIET",
        "AUDIO_CLIPPED",
    ]
    observed: str


class FlatFrameCandidate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    frame: int
    time_seconds: float
    mean_luma: float
    luma_stddev: float


class RepeatedFrameGroup(BaseModel):
    model_config = ConfigDict(extra="forbid")

    frames: list[int]
    times_seconds: list[float]


class VisualInspection(BaseModel):
    model_config = ConfigDict(extra="forbid")

    sampled_frames: int
    flat_frame_candidates: list[FlatFrameCandidate]
    repeated_frame_groups: list[RepeatedFrameGroup]


class AudioInspection(BaseModel):
    model_config = ConfigDict(extra="forbid")

    expected: bool
    present: bool | None
    decode_ok: bool
    scope: Literal["full_stream", "unavailable"]
    sample_rate: int | None = None
    samples: int = 0
    duration_seconds: float | None = None
    rms_dbfs: float | None = None
    peak_dbfs: float | None = None
    clipped_sample_ratio: float | None = None
    integrated_lufs: None = None


class OutputInspection(BaseModel):
    model_config = ConfigDict(extra="forbid")

    checker_version: str = OUTPUT_CHECKER_VERSION
    visual: VisualInspection
    audio: AudioInspection
    issues: list[OutputCheckIssue]


def _dbfs(level: float) -> float:
    return 20.0 * math.log10(max(level, 1e-12))


def inspect_frame_samples(samples: list[FrameSample]) -> VisualInspection:
    """Report candidates only: a static scene or solid MG field can be intentional."""
    flat: list[FlatFrameCandidate] = []
    repeated: dict[bytes, list[FrameSample]] = {}
    for sample in samples:
        with Image.open(io.BytesIO(sample.jpeg)) as image:
            stat = ImageStat.Stat(image.convert("L").resize((160, 90)))
        mean = float(stat.mean[0])
        stddev = float(stat.stddev[0])
        if stddev <= _FLAT_STDDEV:
            flat.append(FlatFrameCandidate(
                frame=sample.frame,
                time_seconds=sample.time_seconds,
                mean_luma=round(mean, 3),
                luma_stddev=round(stddev, 3),
            ))
        repeated.setdefault(sample.jpeg, []).append(sample)
    groups = [
        RepeatedFrameGroup(
            frames=[item.frame for item in rows],
            times_seconds=[item.time_seconds for item in rows],
        )
        for rows in repeated.values()
        if len(rows) > 1
    ]
    return VisualInspection(
        sampled_frames=len(samples),
        flat_frame_candidates=flat,
        repeated_frame_groups=groups,
    )


def _unavailable_audio(*, expected: bool, present: bool | None) -> AudioInspection:
    return AudioInspection(
        expected=expected,
        present=present,
        decode_ok=False,
        scope="unavailable",
    )


def inspect_output_audio(
    video: bytes | Path, spec: dict[str, Any], *, sample_rate: int | None = _AUDIO_RATE,
) -> tuple[AudioInspection, list[OutputCheckIssue]]:
    """Measure full-stream PCM without retaining the whole soundtrack in memory."""
    expected = probe_expectation_for(spec).audio is True
    issues: list[OutputCheckIssue] = []
    try:
        container = av.open(str(video) if isinstance(video, Path) else io.BytesIO(video), mode="r")
    except Exception as exc:  # noqa: BLE001 — decoder diagnostics stay bounded
        issues.append(OutputCheckIssue(
            code="AUDIO_DECODE_FAILED",
            observed=(
                "The media container could not be opened for audio inspection: "
                f"{type(exc).__name__}"
            ),
        ))
        return _unavailable_audio(expected=expected, present=None), issues
    with container:
        stream = next((item for item in container.streams if item.type == "audio"), None)
        if stream is None:
            audio = _unavailable_audio(expected=expected, present=False)
            if expected:
                issues.append(OutputCheckIssue(
                    code="AUDIO_MISSING",
                    observed="The executed spec expects sound, but the Output has no audio stream.",
                ))
            return audio, issues
        # Measure the delivered channels directly. A stereo→mono resample uses
        # FFmpeg's 1/sqrt(2) per-channel matrix, which adds up to +3 dB for
        # correlated channels and can invent clipping that the Output lacks.
        rate = sample_rate if sample_rate is not None else stream.codec_context.sample_rate
        if not rate:
            issues.append(OutputCheckIssue(code="AUDIO_DECODE_FAILED", observed="The audio sample rate is unknown."))
            return _unavailable_audio(expected=expected, present=True), issues
        resampler = av.AudioResampler(format="fltp", layout=stream.codec_context.layout, rate=rate)
        sample_count = 0
        value_count = 0
        square_sum = 0.0
        peak = 0.0
        clipped = 0
        try:
            def consume(frame: av.AudioFrame) -> None:
                nonlocal sample_count, value_count, square_sum, peak, clipped
                values = frame.to_ndarray()
                if values.size == 0:
                    return
                sample_count += int(values.shape[-1])
                value_count += int(values.size)
                square_sum += float(np.sum(values.astype(np.float64) ** 2))
                peak = max(peak, float(np.max(np.abs(values))))
                clipped += int(np.count_nonzero(np.abs(values) >= _CLIPPED_THRESHOLD))

            for decoded in container.decode(stream):
                for frame in resampler.resample(decoded):
                    consume(frame)
            for frame in resampler.resample(None):
                consume(frame)
        except Exception as exc:  # noqa: BLE001 — partial audio is not a pass
            issues.append(OutputCheckIssue(
                code="AUDIO_DECODE_FAILED",
                observed=f"The audio stream could not be fully decoded: {type(exc).__name__}",
            ))
            return _unavailable_audio(expected=expected, present=True), issues
    if sample_count == 0:
        issues.append(OutputCheckIssue(
            code="AUDIO_DECODE_FAILED",
            observed="The audio stream decoded to zero samples.",
        ))
        return _unavailable_audio(expected=expected, present=True), issues
    if not math.isfinite(square_sum) or not math.isfinite(peak):
        issues.append(OutputCheckIssue(
            code="AUDIO_DECODE_FAILED",
            observed="The audio stream produced non-finite signal measurements.",
        ))
        return _unavailable_audio(expected=expected, present=True), issues

    rms = math.sqrt(square_sum / value_count)
    rms_dbfs = _dbfs(rms)
    peak_dbfs = _dbfs(peak)
    clipped_ratio = clipped / value_count
    audio = AudioInspection(
        expected=expected,
        present=True,
        decode_ok=True,
        scope="full_stream",
        sample_rate=rate,
        samples=sample_count,
        duration_seconds=round(sample_count / rate, 6),
        rms_dbfs=round(rms_dbfs, 3),
        peak_dbfs=round(peak_dbfs, 3),
        clipped_sample_ratio=round(clipped_ratio, 8),
    )
    if peak <= _SILENT_PEAK:
        if expected:
            issues.append(OutputCheckIssue(
                code="AUDIO_SILENT",
                observed=(
                    "The executed spec expects sound, but the full decoded "
                    "audio stream is silent."
                ),
            ))
    elif expected and rms_dbfs < _QUIET_RMS_DBFS:
        issues.append(OutputCheckIssue(
            code="AUDIO_QUIET",
            observed=f"The full-stream RMS level is very low ({rms_dbfs:.1f} dBFS).",
        ))
    if clipped_ratio > _CLIPPED_RATIO:
        issues.append(OutputCheckIssue(
            code="AUDIO_CLIPPED",
            observed=(
                f"{clipped_ratio:.2%} of decoded samples are at or above "
                "the clipping threshold."
            ),
        ))
    return audio, issues


def inspect_output_media(
    video: bytes,
    spec: dict[str, Any],
    frames: list[FrameSample],
) -> OutputInspection:
    audio, issues = inspect_output_audio(video, spec)
    return OutputInspection(
        visual=inspect_frame_samples(frames),
        audio=audio,
        issues=issues,
    )

def inspect_delivery_signals(path: Path, spec: dict[str, Any]) -> list[dict[str, str]]:
    """Check the complete soundtrack and prove a visual failure over the whole film."""
    # Measure delivered PCM at its native rate. Downsampling can discard clipped high frequencies.
    audio, observations = inspect_output_audio(path, spec, sample_rate=None)
    # Short transients near full scale are worth reporting in review. A hard gate
    # requires substantial clipping across the decoded soundtrack.
    issues = [issue.model_dump() for issue in observations
              if issue.code != "AUDIO_QUIET" and
              (issue.code != "AUDIO_CLIPPED" or audio.clipped_sample_ratio >= 0.01)]
    with av.open(str(path)) as container:
        stream = container.streams.video[0]
        raw_fps = spec.get("fps")
        fps_spec = (
            float(raw_fps["num"]) / max(1.0, float(raw_fps["den"]))
            if isinstance(raw_fps, dict) and raw_fps.get("num")
            else float(stream.average_rate or 30.0)
        )
        expected_frames = int(spec["duration_frames"])
        # Sample every ~0.5s across the ENTIRE film (instead of stopping at frame 2) so mid-film
        # black gaps or truncated tails cannot slip past the delivery sanity check.
        check_stride = max(1, int(round(fps_spec * 0.5)))
        first = None
        all_black = True
        identical = True
        count = 0
        black_run_start: int | None = None
        longest_black_run_frames = 0
        longest_black_window: tuple[float, float] | None = None
        for frame in container.decode(stream):
            idx = count
            count += 1
            # Inspect every frame until both whole-film defects are disproved, then inspect every stride frame.
            if not all_black and not identical and (idx % check_stride != 0) and idx < expected_frames - 1:
                continue
            scale = min(1.0, 640 / max(frame.width, frame.height))
            rgb = frame.reformat(width=max(1, round(frame.width * scale)),
                                 height=max(1, round(frame.height * scale)), format="rgb24",
                                 interpolation="AREA").to_ndarray()
            is_black = int(np.max(rgb)) <= 8
            if all_black:
                all_black = is_black
            if first is None:
                first = rgb.astype(np.int16)
            elif identical:
                delta = np.abs(first - rgb)
                identical = (delta.max() < 24 and np.count_nonzero(delta > 10) < 12
                             and delta.mean() < 0.7)
            if is_black:
                if black_run_start is None:
                    black_run_start = idx
                span = idx - black_run_start + 1
                if span > longest_black_run_frames:
                    longest_black_run_frames = span
                    longest_black_window = (round(black_run_start / fps_spec, 2), round((idx + 1) / fps_spec, 2))
            else:
                black_run_start = None
        if not count or count + 1 < expected_frames:
            issues.append({"code": "VIDEO_DECODE_FAILED", "observed": f"Only {count} frames decoded (expected {expected_frames})."})
        elif all_black:
            issues.append({"code": "VIDEO_BLACK", "observed": f"All {count} decoded frames are black."})
        elif identical and count > 1:
            issues.append({"code": "VIDEO_FROZEN", "observed": f"No visible picture change in {count} decoded frames."})
        elif (
            expected_frames >= int(round(fps_spec * 4.0))
            and longest_black_run_frames >= int(round(fps_spec * 2.0))
            and longest_black_window is not None
        ):
            issues.append({
                "code": "VIDEO_BLACK_GAP",
                "observed": (
                    f"Sustained black picture gap detected between {longest_black_window[0]}s and "
                    f"{longest_black_window[1]}s ({longest_black_run_frames} frames)."
                ),
            })
    return issues
