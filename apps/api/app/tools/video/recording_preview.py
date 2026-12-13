"""Inspect the same inline MP4 that Composer publishes for a saved preview."""

import asyncio
import base64
import hashlib
import io
from fractions import Fraction

import av
import numpy as np

from app.editing.replace_source import video_candidates
from app.editing.service import video_version_read
from app.editing.store import EditingError, content_of
from app.models.schemas import VideoRangeScrubTarget
from app.providers.storage import get_project_output_dir
from app.tools.video.preview import (
    enrich_video_scrub,
    render_preview,
    save_playback,
    snap_preview_range_to_transitions,
)


async def recording_window(db, version, clip_id, requested, owner_id):
    content = content_of(version, project_scenes=True)
    clip = video_candidates(content).get(clip_id)
    if not clip:
        raise EditingError("No eligible recording at this version")
    rate = content.settings.timebase
    end = max(c.range.end for t in content.timeline.tracks for c in t.clips)
    window = VideoRangeScrubTarget(
        start_seconds=max(0, clip.range.start / rate - 2),
        end_seconds=min(end / rate, clip.range.end / rate + 2),
    )
    return await playback_window(db, version, window, requested, owner_id)


async def playback_window(db, version, window, requested, owner_id):
    content = content_of(version, project_scenes=True)
    if any(not window.start_seconds <= s < window.end_seconds for s in requested):
        raise EditingError("Sample times must be inside the playback window")
    target, snapped = snap_preview_range_to_transitions(content, window)
    base = await video_version_read(db, owner_id=owner_id, version_id=version.id)
    read = await enrich_video_scrub(db, base, owner_id=owner_id, target=target)
    preview = read["video_preview"]
    if preview["status"] != "ready":
        raise EditingError("Media is not ready. No preparation was started")
    if snapped:
        preview["scope"]["requested_range_seconds"] = window.model_dump(exclude={"kind"})
    return preview


def inspect_playback(video: bytes, window, requested, *, require_sound=False):
    """Resolve sample positions using actual preview PTS, including reduced preview fps."""
    start = Fraction(str(window["start"]))
    duration = Fraction(str(window["end"])) - start
    samples = {}
    count = 0
    with av.open(io.BytesIO(video)) as media:
        stream = media.streams.video[0]
        fps = stream.average_rate
        if not fps or fps <= 0:
            raise EditingError("Unknown preview clock")
        by_frame = {}
        for t in requested:
            index = int((Fraction(str(t)) - start) * fps)
            by_frame.setdefault(index, []).append(t)
        for i, frame in enumerate(media.decode(video=0)):
            if frame.pts is None or frame.pts * frame.time_base != i / fps:
                raise EditingError("Discontinuous video clock")
            count += 1
            for t in by_frame.get(i, ()):
                picture = frame.to_image()
                picture.thumbnail((960, 960))
                buf = io.BytesIO()
                picture.save(buf, format="JPEG", quality=92)
                raw = buf.getvalue()
                samples[t] = (
                    {
                        "requested_seconds": t,
                        "actual_seconds": float(start + i / fps),
                        "playback_frame": i,
                        "sha256": hashlib.sha256(raw).hexdigest(),
                    },
                    {
                        "type": "image",
                        "mimeType": "image/jpeg",
                        "data": base64.b64encode(raw).decode("ascii"),
                    },
                )
    if not count or abs(count / fps - duration) > 1 / fps or len(samples) != len(requested):
        raise EditingError("Incomplete preview or missing sample")
    with av.open(io.BytesIO(video)) as media:
        if len(media.streams.audio) > 1:
            raise EditingError("Expected a single mixed audio track")
        rate = None
        decoded = 0
        peak = 0.0
        if media.streams.audio:
            rate = media.streams.audio[0].rate
            for audio in media.decode(audio=0):
                if audio.pts is None or audio.pts * audio.time_base != Fraction(decoded, rate):
                    raise EditingError("Discontinuous audio clock")
                decoded += audio.samples
                peak = max(peak, float(np.abs(audio.to_ndarray()).max()))
            if abs(decoded - duration * rate) > 1024 + rate / fps:
                raise EditingError("Incomplete audio")
        if require_sound and not peak:
            raise EditingError("Silent or missing audio")
    return {
        "window": window,
        "playback_sha256": hashlib.sha256(video).hexdigest(),
        "decoded_video_frames": count,
        "playback_fps": float(fps),
        "audio": {
            "present": rate is not None,
            "sample_rate": rate,
            "decoded_samples": decoded,
            "non_silent": bool(peak),
        },
        "samples": [samples[t][0] for t in requested],
    }, [samples[t][1] for t in requested]


async def playback(preview, requested, owner_id, project_id, version_id):
    video = await render_preview(preview["video_spec"])
    window = preview["scope"]["source_range_seconds"]
    report, images = await asyncio.to_thread(
        inspect_playback, video, window, requested, require_sound=preview.get("require_sound", True)
    )
    report["project_fps"] = preview["video_spec"]["fps"]
    if "requested_range_seconds" in preview["scope"]:
        report["requested_range_seconds"] = preview["scope"]["requested_range_seconds"]
    prefix = f"{get_project_output_dir(project_id, owner_id)}/previews"
    report["playback_url"] = await save_playback(
        preview,
        version_id,
        prefix,
        video_bytes=video,
    )
    return report, images
