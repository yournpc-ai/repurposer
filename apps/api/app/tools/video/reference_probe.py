"""Measure rhythm, visual composition and audio streams of a frozen project video."""

from __future__ import annotations

import asyncio
import hashlib
import io
import math
from collections import Counter
from fractions import Fraction
from pathlib import Path
from statistics import median
from typing import Any
from uuid import UUID

import av
import numpy as np
from av.stream import Disposition
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.tables import Asset, Project, SourceSnapshot
from app.providers import storage
from app.tools.video.contact_sheet import build_contact_sheets, sheet_sample
from app.tools.video.review import ReviewFrame


def _sample_frames(container, stream, targets, fps):
    # Nearby samples share one forward decode. Sparse samples seek to a keyframe.
    origin = (stream.start_time or 0) * stream.time_base
    frames = iter(())
    previous_target = None
    for target in targets:
        if previous_target is None or target - previous_target > 3:
            container.seek(int((target + origin) / stream.time_base), stream=stream, backward=True)
            frames = container.decode(stream)
        for frame in frames:
            if frame.pts is None:
                continue
            actual = frame.pts * frame.time_base - origin
            if actual + Fraction(1, 2) / fps >= target:
                yield frame, float(actual)
                break
        previous_target = target


def _visual_estimate(picture: np.ndarray, motion: float | None) -> str:
    # This is an appearance estimate. A photograph of a screen and a rendered
    # screen can share every one of these signals; keep ambiguous samples.
    bins = picture // 32
    palette = np.bincount(
        (bins[:, :, 0] * 64 + bins[:, :, 1] * 8 + bins[:, :, 2]).ravel(), minlength=512
    )
    dominant = palette.max() / palette.sum()
    gradients = np.abs(np.diff(picture, axis=1)).mean(axis=2)
    if dominant > 0.97:
        return "unknown"
    if dominant > 0.38 and (gradients < 3).mean() > 0.66:
        return "motion_graphics_2d" if motion is not None and motion > 1.2 else "graphic_text"
    if (gradients > 12).mean() > 0.24 and dominant < 0.32:
        return "live_action"
    if (gradients < 3).mean() < 0.58 and (gradients > 20).mean() < 0.12:
        return "render_like_3d"
    return "unknown"


def _inspect(path: Path, digest: str) -> tuple[dict[str, Any], bytes]:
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
            audio_tracks = [
                {
                    "index": s.index,
                    "codec": s.codec_context.name,
                    "channels": s.channels,
                    "sample_rate_hz": s.rate,
                    "layout": s.layout.name if s.layout else None,
                    "duration_seconds": round(float(s.duration * s.time_base), 3)
                    if s.duration is not None
                    else None,
                }
                for s in container.streams.audio
            ]
            # <= 4 samples/s, <= 64 samples over the full timeline, one 3×3 sheet.
            count = min(64, max(1, math.ceil(duration * min(fps, 4))))
            end = max(0, duration - 1 / fps)
            targets = [i * end / max(1, count - 1) for i in range(count)]
            sheet_indices = set(np.linspace(0, count - 1, min(count, 9)).round().astype(int))
            sheet_frames: list[ReviewFrame] = []
            times: list[float] = []
            cuts = []
            mix: Counter[str] = Counter()
            previous = None
            for index, (frame, actual) in enumerate(_sample_frames(container, video, targets, fps)):
                # Honor rotation and non-square pixels in the canvas and the sheet.
                rotation = frame.rotation % 360
                sar = video.sample_aspect_ratio or Fraction(1)
                width, height = max(1, round(frame.width * sar)), frame.height
                if rotation in {90, 270}:
                    width, height = height, width
                pixels = (
                    frame.reformat(width=64, height=36, format="rgb24", interpolation="AREA")
                    .to_ndarray()
                    .astype(np.int32)
                )
                difference = None if previous is None else float(np.abs(pixels - previous).mean())
                if difference is not None and difference >= 34:
                    cuts.append({"after_s": times[-1], "by_s": round(actual, 3)})
                    difference = None
                mix[_visual_estimate(pixels, difference)] += 1
                times.append(round(actual, 3))
                previous = pixels
                if index in sheet_indices:
                    image = sheet_sample(frame).to_image()
                    if sar != 1:
                        # Fit within the sampled canvas even for unusual sample aspect ratios.
                        if sar > 1:
                            image = image.resize((image.width, max(1, round(image.height / sar))))
                        else:
                            image = image.resize((max(1, round(image.width * sar)), image.height))
                    if rotation:
                        image = image.rotate(rotation, expand=True)
                    data = io.BytesIO()
                    image.save(data, "JPEG", quality=85)
                    jpeg = data.getvalue()
                    sheet_frames.append(
                        ReviewFrame(
                            f"F{len(sheet_frames) + 1:02d}",
                            round(actual * fps),
                            times[-1],
                            None,
                            jpeg,
                            hashlib.sha256(jpeg).hexdigest(),
                            None,
                        )
                    )
            if not times:
                raise ValueError("The reference has no decodable timed frames.")
    jpeg = build_contact_sheets(sheet_frames, width=width, height=height)[0].jpeg
    boundaries = [0.0, *((cut["after_s"] + cut["by_s"]) / 2 for cut in cuts), float(duration)]
    lengths = [b - a for a, b in zip(boundaries, boundaries[1:])]
    aspect = Fraction(width, height)
    classes = ("live_action", "motion_graphics_2d", "render_like_3d", "graphic_text", "unknown")
    native = ["Canvas, approximate cut rhythm and timing."]
    needs = []
    if mix["graphic_text"] or mix["motion_graphics_2d"]:
        native.append(
            "Typography, graphic layers and 2D movement can be rebuilt from the sampled layout."
        )
        needs.append(
            "Exact typography and artwork require brand fonts, source text and graphics."
        )
    if mix["render_like_3d"]:
        native.append(
            "Simple procedural geometry and camera moves can approximate the sampled look."
        )
    if mix["live_action"] or mix["render_like_3d"] or mix["unknown"]:
        needs.append(
            "Exact people, places, products or geometry need supplied or licensed source assets."
        )
    if audio_tracks:
        needs.append(
            "Exact isolated speech, music and effects need original stems or cleared substitutes."
        )
    return {
        "duration_seconds": round(float(duration), 3),
        "width": width,
        "height": height,
        "aspect_ratio": f"{aspect.numerator}:{aspect.denominator}",
        "fps": round(float(fps), 4),
        "rhythm": {
            "samples": len(times),
            "sample_span_seconds": [times[0], times[-1]],
            "max_sample_gap_seconds": round(
                max((b - a for a, b in zip(times, times[1:])), default=0), 3
            ),
            "estimated_cut_windows": cuts,
            "estimated_shot_seconds": {
                "min": round(min(lengths), 3),
                "median": round(median(lengths), 3),
                "max": round(max(lengths), 3),
            },
            "method": "Sampled RGB changes can miss fast cuts or count flashes.",
        },
        "visual_mix": {
            "sample_shares": {key: round(mix[key] / len(times), 3) for key in classes},
            "confidence": "low",
            "method": (
                "Estimated from palette, edges and motion. Verify on the sheet. "
                "Rendered and photographic images may look alike."
            ),
        },
        "audio_tracks": audio_tracks,
        "reproduction": {"native_or_procedural": native, "needs_material": needs},
        "contact_sheet": {
            "sha256": hashlib.sha256(jpeg).hexdigest(),
            "frames": [{"id": f.frame_id, "seconds": f.time_seconds} for f in sheet_frames],
        },
    }, jpeg


async def probe_reference_video(
    db: AsyncSession,
    *,
    project: Project,
    snapshot_id: UUID,
) -> tuple[dict[str, Any], bytes]:
    legacy_assets = select(Asset.id).where(
        Asset.project_id == project.id, Asset.user_id == project.user_id
    )
    snap = await db.scalar(
        select(SourceSnapshot).where(
            SourceSnapshot.id == snapshot_id,
            SourceSnapshot.owner_id == project.user_id,
            SourceSnapshot.kind == "video",
            (SourceSnapshot.origin_project_id == project.id)
            | (
                SourceSnapshot.origin_project_id.is_(None)
                & SourceSnapshot.asset_id.in_(legacy_assets)
            ),
        )
    )
    if snap is None:
        raise ValueError("Choose a frozen reference video from this project.")
    path = await storage.download_to_temp(snap.storage_key)
    if path is None:
        raise ValueError("The reference snapshot has no stored video.")
    try:
        report, sheet = await asyncio.to_thread(_inspect, path, snap.digest)
    finally:
        path.unlink(missing_ok=True)
    return {"snapshot_id": str(snap.id), "snapshot_digest": snap.digest, **report}, sheet
