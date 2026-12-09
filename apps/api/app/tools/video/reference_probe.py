"""Read time-aligned visual, acoustic and word evidence from an immutable video."""

from __future__ import annotations

import asyncio
import hashlib
import io
import math
from collections import OrderedDict
from copy import deepcopy
from fractions import Fraction
from pathlib import Path
from typing import Any
from uuid import UUID

import av
import numpy as np
from av.stream import Disposition
from sqlalchemy.ext.asyncio import AsyncSession

from app.editing.source_selection import source_sentences
from app.editing.sources import snapshot_accessible_in_project
from app.models.schemas import canonical_json_hash
from app.models.tables import Project, SourceSnapshot
from app.providers import storage
from app.tools.music.beats import audio_profile_summary
from app.tools.video.contact_sheet import build_contact_sheets
from app.tools.video.review import ReviewFrame


def _sample_frames(container, video, targets):
    origin = (video.start_time or 0) * video.time_base
    frames = iter(())
    previous = None
    for target in targets:
        if previous is None or target - previous > 3:
            container.seek(int((target + origin) / video.time_base), stream=video, backward=True)
            frames = container.decode(video)
        # A VFR sample can already cover several requested times.
        if previous is not None and target <= previous:
            continue
        for frame in frames:
            if frame.pts is None:
                continue
            actual = frame.pts * frame.time_base - origin
            if actual >= target:
                previous = actual
                yield actual, frame
                break


def _pixels(frame):
    return (
        frame.reformat(width=64, height=36, format="rgb24", interpolation="AREA")
        .to_ndarray()
        .astype(np.int16)
    )


def _cut_detail_times(container, video, windows):
    """Find the strongest adjacent-frame change inside each selected sample gap."""
    origin = (video.start_time or 0) * video.time_base
    selected = set()
    for _, before, after in windows:
        container.seek(int((before + origin) / video.time_base), stream=video, backward=True)
        previous = None
        strongest = 0
        best_time = None
        for frame in container.decode(video):
            if frame.pts is None:
                continue
            time = frame.pts * frame.time_base - origin
            if time < before:
                continue
            if time > after:
                break
            pixels = _pixels(frame)
            if previous is not None:
                change = np.abs(pixels - previous).mean()
                if change > strongest:
                    strongest, best_time = change, time
            previous = pixels
        if best_time is not None:
            selected.add(best_time)
    return selected


def _jpeg(frame, sar, *, max_edge):
    display_width = max(1, round(frame.width * sar))
    scale = min(1, max_edge / max(display_width, frame.height))
    image = frame.reformat(
        width=max(1, round(display_width * scale)),
        height=max(1, round(frame.height * scale)),
        format="rgb24",
        interpolation="AREA",
    ).to_image()
    if frame.rotation:
        image = image.rotate(frame.rotation, expand=True)
    encoded = io.BytesIO()
    image.save(encoded, "JPEG", quality=88)
    return encoded.getvalue()


def _burst_windows(cuts: list[tuple[float, Fraction, Fraction]]) -> list[dict[str, Any]]:
    """Cluster abrupt visual changes occurring at high density (>=3 cuts within 1.2s)."""
    if len(cuts) < 3:
        return []
    ts = [float(after) for _, _, after in cuts]
    clusters: list[list[float]] = []
    cur = [ts[0]]
    for t in ts[1:]:
        if t - cur[-1] <= 0.45:
            cur.append(t)
        else:
            if len(cur) >= 3:
                clusters.append(cur)
            cur = [t]
    if len(cur) >= 3:
        clusters.append(cur)
    return [
        {
            "start_s": round(c[0], 3),
            "end_s": round(c[-1], 3),
            "cut_count": len(c),
            "cuts_per_sec": round(len(c) / max(0.1, c[-1] - c[0]), 2),
        }
        for c in clusters[:8]
    ]


def _visual_evidence(container, video, fps, start, end, *, sample_fps: float | None = None):
    window_dur = float(end - start)
    effective_fps = float(min(fps, sample_fps)) if sample_fps else float(min(fps, 15 if window_dur <= 4.0 else 12))
    count = min(512, max(1, math.ceil(window_dur * effective_fps)))
    span = max(0, end - start - 1 / fps)
    targets = (start + i * span / max(1, count - 1) for i in range(count))
    times, cuts = [], []
    previous = None
    for actual, frame in _sample_frames(container, video, targets):
        if actual >= end:
            break
        pixels = _pixels(frame)
        if previous is not None:
            difference = float(np.abs(pixels - previous).mean())
            if difference >= 34:
                cuts.append((difference, times[-1], actual))
        times.append(actual)
        previous = pixels
    if not times:
        raise ValueError("The requested window has no decodable timed frames.")

    # Cover the whole interval (denser when zooming into a short window), then add both sides of strongest visual changes.
    overview_n = 20 if (sample_fps is not None or window_dur <= 4.0) else 9
    overview = {
        times[i] for i in np.linspace(0, len(times) - 1, min(len(times), overview_n)).round().astype(int)
    }
    strongest = sorted(cuts, key=lambda cut: -cut[0])[:9]
    details = _cut_detail_times(container, video, strongest[:3])
    selected = sorted(
        overview | details | {t for _, before, after in strongest for t in (before, after)}
    )
    start_sec_int = int(math.floor(float(start)))
    end_sec_int = int(math.ceil(float(end)))
    per_second_cuts = [
        {"second": sec, "cuts": sum(1 for _, _, a in cuts if sec <= float(a) < sec + 1)}
        for sec in range(start_sec_int, max(start_sec_int + 1, end_sec_int))
        if sum(1 for _, _, a in cuts if sec <= float(a) < sec + 1) > 0
    ]
    frames = []
    cut_images = []
    cut_frames = []
    sar = video.sample_aspect_ratio or Fraction(1)
    for actual, frame in _sample_frames(container, video, selected):
        width, height = max(1, round(frame.width * sar)), frame.height
        if frame.rotation % 180:
            width, height = height, width
        seconds = round(float(actual), 6)
        jpeg = _jpeg(frame, sar, max_edge=768)
        frames.append(
            ReviewFrame(
                f"F{len(frames) + 1:02d}",
                round(actual * fps),
                seconds,
                None,
                jpeg,
                hashlib.sha256(jpeg).hexdigest(),
                None,
            )
        )
        if actual in details:
            detail = _jpeg(frame, sar, max_edge=1920)
            cut_frames.append({"seconds": seconds, "sha256": hashlib.sha256(detail).hexdigest()})
            cut_images.append((f"Candidate cut, sampled frame at {seconds}s", detail))
    if [f.time_seconds for f in frames] != [round(float(t), 6) for t in selected]:
        raise ValueError("Could not reopen the selected reference frames.")

    sheets = build_contact_sheets(frames, width=width, height=height)
    images = [(f"Chronological reference sheet {s.page_index}", s.jpeg) for s in sheets]
    aspect = Fraction(width, height)
    return {
        "width": width,
        "height": height,
        "aspect_ratio": f"{aspect.numerator}:{aspect.denominator}",
        "rhythm": {
            "samples": len(times),
            "max_sample_gap_seconds": round(
                float(max((b - a for a, b in zip(times, times[1:])), default=0)), 6
            ),
            "total_detected_cuts": len(cuts),
            "per_second_cuts": per_second_cuts,
            "burst_windows": _burst_windows(cuts),
            "estimated_cut_windows": [
                {"after_s": round(float(a), 6), "by_s": round(float(b), 6)} for _, a, b in cuts[:48]
            ],
            "method": "Changes between samples are candidate cut windows. Zoom into burst_windows with start_seconds/end_seconds/sample_fps to inspect 2-4 frame micro-cuts.",
        },
        "contact_sheets": [
            {
                "page": s.page_index,
                "sha256": hashlib.sha256(s.jpeg).hexdigest(),
                "frames": [
                    {"id": f.frame_id, "seconds": f.time_seconds}
                    for f in frames
                    if f.frame_id in s.frame_ids
                ],
            }
            for s in sheets
        ],
        "cut_frames": cut_frames,
    }, [*images, *cut_images]


def _inspect(
    path: Path,
    digest: str,
    meta: dict,
    duration_ticks: int | None,
    start_seconds: float = 0.0,
    end_seconds: float | None = None,
    sample_fps: float | None = None,
) -> tuple[dict[str, Any], list[tuple[str, bytes]]]:
    with path.open("rb") as source:
        if hashlib.file_digest(source, "sha256").hexdigest() != digest:
            raise ValueError("Reference video bytes do not match the frozen snapshot digest.")
        source.seek(0)
        with av.open(source, options={"protocol_whitelist": ""}) as container:
            video = next(
                (
                    s
                    for s in container.streams.video
                    if not s.disposition & Disposition.attached_pic
                ),
                None,
            )
            if video is None:
                raise ValueError("The reference has no video stream.")
            fps = video.average_rate or video.guessed_rate
            duration = (
                video.duration * video.time_base
                if video.duration is not None
                else Fraction(container.duration, av.time_base)
                if container.duration
                else None
            )
            if not fps or not duration or duration <= 0:
                raise ValueError("The reference has no measurable duration or frame rate.")
            start = Fraction(str(start_seconds))
            end = duration if end_seconds is None else Fraction(str(end_seconds))
            if not 0 <= start < end <= duration:
                raise ValueError(
                    f"Choose a nonempty window within the reference duration ({float(duration):.9f}s). "
                    "Omit end_seconds to inspect through the last frame."
                )
            visual, images = _visual_evidence(container, video, fps, start, end, sample_fps=sample_fps)
            audio_tracks = [
                {
                    "index": s.index,
                    "codec": s.codec_context.name,
                    "channels": s.channels,
                    "sample_rate_hz": s.rate,
                    "layout": s.layout.name if s.layout else None,
                    "duration_seconds": round(float(s.duration * s.time_base), 6)
                    if s.duration is not None
                    else None,
                }
                for s in container.streams.audio
            ]
            audio = None
            if audio_tracks:
                if "audio_profile" not in meta:
                    raise ValueError("The reference audio has no measured audio profile.")
                audio = {
                    "stream_index": audio_tracks[0]["index"],
                    **audio_profile_summary(
                        meta["audio_profile"], float(start), float(end), limit=128
                    ),
                }

            words = []
            if meta.get("words"):
                if not duration_ticks:
                    raise ValueError("Cannot verify ASR times without a frozen duration.")
                sentences = source_sentences(meta["words"], duration_ticks=duration_ticks)
                words = [
                    w
                    for sentence in sentences
                    for w in sentence.words
                    if w["start_s"] < end and w["end_s"] > start
                ]
            return {
                "duration_seconds": float(duration),
                "fps": float(fps),
                "video_codec": video.codec_context.name,
                "window_seconds": [float(start), float(end)],
                **visual,
                "audio_tracks": audio_tracks,
                "audio_profile": audio,
                "asr": {
                    "available": bool(meta.get("words")),
                    "clock": "source_seconds",
                    "language": meta.get("language"),
                    "word_count_in_window": len(words),
                    "words": words[:240],
                },
            }, images


# Per-process bounded cache. Snapshot IDs and titles vary by project, while
# edited ASR and audio measurements can differ even for identical video bytes.
_INSPECTIONS: OrderedDict[str, tuple[dict[str, Any], list[tuple[str, bytes]]]] = OrderedDict()


async def probe_reference_video(
    db: AsyncSession,
    *,
    project: Project,
    snapshot_id: UUID,
    start_seconds=0.0,
    end_seconds=None,
    sample_fps: float | None = None,
) -> tuple[dict[str, Any], list[tuple[str, bytes]]]:
    snap = await db.get(SourceSnapshot, snapshot_id)
    if not snapshot_accessible_in_project(
        snap, owner_id=project.user_id, project_id=project.id, kind="video"
    ):
        raise ValueError("Choose a reference video available in this project.")
    evidence = {k: snap.meta[k] for k in ("audio_profile", "words", "language") if k in snap.meta}
    key = canonical_json_hash({
        "digest": snap.digest, "duration_ticks": snap.duration_ticks, "evidence": evidence,
        "start": float(start_seconds), "end": None if end_seconds is None else float(end_seconds),
        "sample_fps": None if sample_fps is None else float(sample_fps),
    })
    cached = _INSPECTIONS.get(key)
    if cached is None:
        path = await storage.download_to_temp(snap.storage_key)
        if path is None:
            raise ValueError("The reference snapshot has no stored video.")
        try:
            cached = await asyncio.to_thread(
                _inspect, path, snap.digest, evidence, snap.duration_ticks, start_seconds, end_seconds, sample_fps
            )
        finally:
            path.unlink(missing_ok=True)
        _INSPECTIONS[key] = cached
        if len(_INSPECTIONS) > 16:
            _INSPECTIONS.popitem(last=False)
    _INSPECTIONS.move_to_end(key)
    report, images = cached
    return {"snapshot_id": str(snap.id), "snapshot_digest": snap.digest, **deepcopy(report)}, list(images)
