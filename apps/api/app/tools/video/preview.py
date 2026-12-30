"""Read-only, bounded CompositionVersion Scrub previews.

The browser and the editor receive an explicit time window or one isolated
object. Compilation resolves fixed sources and native timeline content.
"""
from __future__ import annotations

import asyncio
import base64
import hashlib
import io
import json
import logging
import math
from copy import deepcopy
from fractions import Fraction
from typing import Any
from uuid import UUID

import av
import httpx
from sqlalchemy.ext.asyncio import AsyncSession

from app.editing.schemas import (
    AdjustmentObject,
    AudioObject,
    Clip,
    CompositionContent,
    SpeechObject,
    SubtitleCue,
    SubtitleTrack,
    SubtitleWord,
    TimeRange,
    Timeline,
    Track,
)
from app.editing.store import content_of, get_video_version, snapshot_facts
from app.editing.temporal import slice_clip, ticks_to_frames, transform_vacuum_windows
from app.editing.video_spec import CompileError, compile_video_spec
from app.models.schemas import (
    MediaInput,
    MediaInputType,
    VideoObjectScrubTarget,
    VideoScrubTarget,
    VideoRangeScrubTarget,
    VideoSegmentScrubTarget,
)


class ScrubTargetError(ValueError):
    """A model/client target that is not a bounded part of this version."""


def snap_preview_range_to_transitions(
    content: CompositionContent,
    target: VideoRangeScrubTarget,
) -> tuple[VideoRangeScrubTarget, bool]:
    """Include any centered transitions intersected by the requested window."""
    owners = [(track, clip) for track in content.timeline.tracks for clip in track.clips]
    if not owners or not content.timeline.transitions:
        return target, False
    rate = content.settings.timebase
    timeline_end = max((c.range.end for _, c in owners), default=0)
    start = round(target.start_seconds * rate)
    end = round(target.end_seconds * rate)
    if start < 0 or end > timeline_end or end <= start:
        return target, False

    by_id = {clip.clip_id: clip for _, clip in owners}
    frame_ticks = (rate * content.settings.fps.den + content.settings.fps.num - 1) // content.settings.fps.num
    original = start, end
    while True:
        previous = start, end
        for transition in content.timeline.transitions:
            cut = by_id[transition.from_clip_id].range.end
            first = cut - transition.duration // 2
            last = first + transition.duration
            if start < last and first < end:
                start = min(start, max(0, first - frame_ticks))
                end = max(end, min(timeline_end, last + frame_ticks))
        if previous == (start, end):
            break
    if original == (start, end):
        return target, False
    return (
        VideoRangeScrubTarget(
            start_seconds=start / rate,
            end_seconds=end / rate,
        ),
        True,
    )


def project_video_scrub(
    content: CompositionContent,
    target: VideoScrubTarget | VideoRangeScrubTarget,
    *,
    allow_outside_target: bool = False,
    allow_complete: bool = False,
) -> tuple[CompositionContent, dict[str, Any]]:
    """Project a saved content value into a normalized local preview timeline.

    ``slice_clip`` owns source windows and frame-accurate animation sampling;
    this function only chooses the bounded target and rebases output time to 0.
    The saved CompositionContent is never mutated.
    """
    owners = [
        (track, clip)
        for track in content.timeline.tracks
        for clip in track.clips
    ]
    isolated = isinstance(target, VideoObjectScrubTarget)
    if isinstance(target, VideoObjectScrubTarget):
        matches = [(track, clip) for track, clip in owners if clip.object.object_id == target.object_id]
        if len(matches) != 1:
            raise ScrubTargetError("the scrub object_id must name exactly one Object in this version")
        clip = matches[0][1]
        window = deepcopy(clip.range)
        selected = {clip.clip_id}
    elif isinstance(target, (VideoSegmentScrubTarget, VideoRangeScrubTarget)):
        if isinstance(target, VideoRangeScrubTarget):
            bounds = TimeRange(start=0, end=max((c.range.end for _, c in owners), default=0))
        elif target.scene_id is not None:
            scene = next((row for row in content.scenes if row.scene_id == target.scene_id), None)
            if scene is None:
                raise ScrubTargetError("the scrub scene_id does not exist in this version")
            bounds = scene.range
        else:
            clip = next((row for _, row in owners if row.clip_id == target.clip_id), None)
            if clip is None:
                raise ScrubTargetError("the scrub clip_id does not exist in this version")
            bounds = clip.range
        timebase = content.settings.timebase
        window = TimeRange(
            start=round(target.start_seconds * timebase),
            end=round(target.end_seconds * timebase),
        )
        if not allow_outside_target and (window.start < bounds.start or window.end > bounds.end):
            if isinstance(target, VideoRangeScrubTarget):
                raise ScrubTargetError(f"Preview must stay within composition seconds 0–{bounds.end / timebase:g}.")
            raise ScrubTargetError("the scrub window must stay inside its named Scene or Clip")
        timeline_start = min((clip.range.start for _, clip in owners), default=0)
        timeline_end = max((clip.range.end for _, clip in owners), default=0)
        if not (allow_complete or isinstance(target, VideoRangeScrubTarget)) and window.start <= timeline_start and window.end >= timeline_end:
            raise ScrubTargetError("a pre-production Scrub cannot contain the complete video")
        selected = {
            clip.clip_id
            for _, clip in owners
            if clip.range.start < window.end and window.start < clip.range.end
        }
    else:
        raise ScrubTargetError("unknown Scrub target")
    if not selected and not isinstance(target, VideoRangeScrubTarget):
        raise ScrubTargetError("the scrub window contains no clips")

    tracks = []
    settings = content.settings
    frame_clock = (settings.timebase, settings.fps.num, settings.fps.den)
    for track in content.timeline.tracks:
        if selected and not any(clip.clip_id in selected for clip in track.clips):
            continue
        clips = []
        for clip in track.clips:
            if clip.clip_id not in selected:
                continue
            kept = TimeRange(
                start=max(window.start, clip.range.start),
                end=min(window.end, clip.range.end),
            )
            local = TimeRange(start=kept.start - window.start, end=kept.end - window.start)
            if isinstance(target, VideoRangeScrubTarget):
                # Slicing uses the composition clock, rendering uses the rebased clock.
                # A fractional-frame window edge can collapse only on the latter.
                local_frames = ticks_to_frames(local.end, *frame_clock) - ticks_to_frames(local.start, *frame_clock)
                source_frames = ticks_to_frames(kept.end, *frame_clock) - ticks_to_frames(kept.start, *frame_clock)
                if local_frames == 0 or source_frames == 0:
                    continue
            try:
                projected = deepcopy(clip) if kept == clip.range else slice_clip(content, clip, kept)
            except ValueError as exc:
                raise ScrubTargetError(
                    f"clip {clip.clip_id} cannot be cut at this window; choose its complete Clip or isolated Object"
                ) from exc
            projected.range = local
            if isinstance(projected.object, AudioObject) and projected.object.vacuum_windows:
                rate = float(settings.timebase)
                projected.object = projected.object.model_copy(
                    update={
                        "vacuum_windows": transform_vacuum_windows(
                            projected.object.vacuum_windows,
                            shift_s=-window.start / rate,
                            min_s=local.start / rate,
                            max_s=local.end / rate,
                        )
                    }
                )
            clips.append(projected)
        tracks.append(track.model_copy(update={"clips": clips}, deep=True))
    selected = {clip.clip_id for track in tracks for clip in track.clips}

    transitions = []
    if not isolated:
        by_id = {clip.clip_id: clip for _, clip in owners}
        for transition in content.timeline.transitions:
            cut = by_id[transition.from_clip_id].range.end
            before, after = transition.duration // 2, transition.duration - transition.duration // 2
            if window.start <= cut - before and cut + after <= window.end:
                if {transition.from_clip_id, transition.to_clip_id} <= selected:
                    transitions.append(deepcopy(transition))
            elif isinstance(target, VideoRangeScrubTarget) and window.start < cut + after and window.end > cut - before:
                rate = content.settings.timebase
                raise ScrubTargetError(
                    f"Include the complete transition at {(cut - before) / rate:g}–{(cut + after) / rate:g} seconds "
                    f"(or end at ≤ {(cut - before) / rate:g}s / start at ≥ {(cut + after) / rate:g}s)."
                )

    scenes = []
    for scene in content.scenes:
        start, end = max(window.start, scene.range.start), min(window.end, scene.range.end)
        if start >= end or ticks_to_frames(start - window.start, *frame_clock) >= ticks_to_frames(end - window.start, *frame_clock):
            continue
        scenes.append(scene.model_copy(update={
            "range": TimeRange(start=start - window.start, end=end - window.start),
            "speech_clip_ids": [clip_id for clip_id in scene.speech_clip_ids if clip_id in selected],
        }, deep=True))
    # A bounded or isolated scrub can exclude a visible layer's parent. Keep its
    # coordinate system and clock without including its pixels, media or sound.
    originals = {clip.clip_id: clip for _, clip in owners}
    required = [c.parent_clip_id for t in tracks for c in t.clips if c.parent_clip_id]
    included = set(selected)
    order = max((t.order for t in tracks if t.kind == "visual"), default=-1)
    while required:
        parent_id = required.pop()
        if parent_id in included:
            continue
        parent = originals[parent_id]
        obj = parent.object
        curves = []
        for anim in parent.animations:
            if anim.text_part is None and anim.property.startswith("transform."):
                curve = deepcopy(anim)
                curve.sample_offset = (anim.sample_offset or 0) + window.start - parent.range.start
                curves.append(curve)
        anchor = Clip(
            clip_id=parent_id, parent_clip_id=parent.parent_clip_id, range=TimeRange(start=0, end=window.duration),
            object=AdjustmentObject(kind="adjustment", object_id=obj.object_id, layout=obj.layout,
                                    transform=obj.transform, opacity=0),
            animations=curves,
        )
        order += 1
        tracks.append(Track(track_id=f"anchor_{order}", kind="visual", role="overlay", order=order, clips=[anchor]))
        included.add(parent_id)
        if parent.parent_clip_id:
            required.append(parent.parent_clip_id)

    projected_subtitles: SubtitleTrack | None = None
    if not isolated and content.timeline.subtitles is not None:
        rate = content.settings.timebase
        win_start_s = window.start / rate
        win_end_s = window.end / rate
        win_dur_s = max(0.0, win_end_s - win_start_s)
        projected_cues: list[SubtitleCue] = []
        for cue in content.timeline.subtitles.cues:
            if cue.end_s <= win_start_s or cue.start_s >= win_end_s:
                continue
            cs = round(max(0.0, cue.start_s - win_start_s), 4)
            ce = round(min(win_dur_s, cue.end_s - win_start_s), 4)
            if ce <= cs:
                continue
            p_words: list[SubtitleWord] | None = None
            if cue.words:
                kept_words = []
                for w in cue.words:
                    ws = round(max(cs, w.start_s - win_start_s), 4)
                    we = round(min(ce, w.end_s - win_start_s), 4)
                    if we > ws:
                        kept_words.append(SubtitleWord(text=w.text, start_s=ws, end_s=we))
                p_words = kept_words or None
            projected_cues.append(
                SubtitleCue(
                    cue_id=cue.cue_id,
                    start_s=cs,
                    end_s=ce,
                    text=cue.text,
                    words=p_words,
                )
            )
        projected_subtitles = content.timeline.subtitles.model_copy(
            update={"cues": projected_cues}, deep=True
        )

    projected = content.model_copy(update={
        "scenes": scenes,
        "timeline": Timeline(tracks=tracks, transitions=transitions, subtitles=projected_subtitles),
    }, deep=True)
    if projected.camera and window.start:
        for anim in projected.camera.animations:
            anim.sample_offset = (anim.sample_offset or 0) + window.start
    facts = {
        "target": target.model_dump(mode="json"),
        "source_range_seconds": {
            "start": window.start / content.settings.timebase,
            "end": window.end / content.settings.timebase,
        },
        "isolated_object": isolated,
        "clip_ids": sorted(selected),
    }
    return projected, facts


def compile_video_scrub(
    content: CompositionContent,
    snapshots: dict[UUID, dict[str, Any]],
    *,
    composition_id: UUID,
    version_id: UUID,
    content_digest: str,
    target: VideoScrubTarget | VideoRangeScrubTarget,
    allow_outside_target: bool = False,
    allow_complete: bool = False,
) -> dict[str, Any]:
    """Build one scoped preview DTO without performing media production."""
    projected, scope = project_video_scrub(
        content, target,
        allow_outside_target=allow_outside_target,
        allow_complete=allow_complete,
    )
    clips = [clip for track in projected.timeline.tracks for clip in track.clips]
    pending: list[dict[str, str]] = []
    for clip in clips:
        obj = clip.object
        if isinstance(obj, SpeechObject) and obj.alignment is None:
            pending.append({"clip_id": clip.clip_id, "object_id": obj.object_id, "kind": "speech"})
    if pending:
        return {"status": "pending_media", "pending": pending, "scope": scope}

    try:
        spec = compile_video_spec(
            projected,
            snapshots,
            composition_id=composition_id,
            version_id=version_id,
            content_digest=content_digest,
            playback_ticks=(
                round(target.end_seconds * content.settings.timebase)
                - round(target.start_seconds * content.settings.timebase)
                if isinstance(target, VideoRangeScrubTarget) else None
            ),
        )
    except (CompileError, ValueError):
        return {"status": "unavailable", "reason": "preview_compile_failed", "scope": scope}
    # A partial seek must not restart a drawing or compress the entire animation into the selection.
    # For a full-composition review (offset == 0 and full duration), omit the no-op scrub dict so
    # review_video and export_video produce byte-identical VideoSpecs and share 100% of scene-cache & artifacts.
    originals = {c.clip_id: c for t in content.timeline.tracks for c in t.clips}
    settings = content.settings
    clock = (settings.timebase, settings.fps.num, settings.fps.den)
    offset = ticks_to_frames(round(scope["source_range_seconds"]["start"] * settings.timebase), *clock)
    full_duration = ticks_to_frames(max(c.range.end for c in originals.values()), *clock) if originals else 0
    is_partial = offset > 0 or int(spec.get("duration_frames") or 0) != full_duration
    if is_partial:
        for track in spec["tracks"]:
            for clip in track["clips"]:
                if clip["object"]["kind"] == "program":
                    window = originals[clip["clip_id"]].range
                    clip["object"]["scrub"] = {
                        "offset": offset, "start": ticks_to_frames(window.start, *clock),
                        "end": ticks_to_frames(window.end, *clock),
                        "duration": full_duration,
                    }
    return {"status": "ready", "video_spec": spec, "scope": scope}


def revision_scrub_affected(read: dict[str, Any], target: VideoScrubTarget) -> bool:
    """A revision may preview only a target touched by its server-computed delta."""
    storyboard = read.get("storyboard") or {}
    scenes = storyboard.get("scenes") or []
    unassigned = storyboard.get("unassigned_clips") or []
    clips = [clip for scene in scenes for clip in scene.get("clips") or []] + unassigned
    changes = read.get("change_set") or {}
    clip_changes = changes.get("clips") or {}
    affected = {
        str(item.get("clip_id"))
        for group in ("added", "updated")
        for item in clip_changes.get(group) or []
    }
    if changes.get("camera"):
        affected.update(c["clip_id"] for c in clips if c.get("object_kind") not in {"audio", "speech"})
    scene_changes = changes.get("scenes") or {}
    affected_scenes = set(scene_changes.get("added") or []) | {
        str(item.get("scene_id")) for item in scene_changes.get("moved") or []
    }
    for scene in scenes:
        if scene.get("scene_id") in affected_scenes:
            affected.update(str(clip.get("clip_id")) for clip in scene.get("clips") or [])
    transition_changes = changes.get("transitions") or {}
    for group in ("before", "after"):
        for transition in transition_changes.get(group) or []:
            affected.update(str(transition.get(key)) for key in ("from_clip_id", "to_clip_id"))

    if isinstance(target, VideoObjectScrubTarget):
        scope = {str(clip.get("clip_id")) for clip in clips if clip.get("object_id") == target.object_id}
    elif target.clip_id is not None:
        scope = {target.clip_id}
    else:
        scope = {
            str(clip.get("clip_id"))
            for scene in scenes if scene.get("scene_id") == target.scene_id
            for clip in scene.get("clips") or []
        }
    # A changed ancestor can move a target without modifying its own clip data.
    parents = {c["clip_id"]: c["parent_clip_id"] for c in clips if c.get("parent_clip_id")}
    pending = list(scope)
    while pending:
        parent = parents.get(pending.pop())
        if parent and parent not in scope:
            scope.add(parent)
            pending.append(parent)
    return bool(scope & affected)


async def enrich_video_scrub(
    db: AsyncSession,
    read: dict[str, Any],
    *,
    owner_id: UUID,
    target: VideoScrubTarget | VideoRangeScrubTarget,
) -> dict[str, Any]:
    """Attach a scoped preview to an already owner-scoped exact-version read."""
    from app.pipeline.rendering import absolutize_video

    composition, version = await get_video_version(
        db, owner_id=owner_id, version_id=UUID(read["composition_version_id"])
    )
    content = content_of(version, project_scenes=True)
    facts = await snapshot_facts(db, {binding.snapshot_id for binding in content.sources})
    if any(fact["owner_id"] != owner_id for fact in facts.values()):
        raise ScrubTargetError("Unavailable media")
    preview = compile_video_scrub(
        content,
        facts,
        composition_id=composition.id,
        version_id=version.id,
        content_digest=version.content_digest,
        target=target,
    )
    if preview["status"] == "ready":
        preview["video_spec"] = absolutize_video(preview["video_spec"])
    return {**read, "scrub": target.model_dump(mode="json"), "video_preview": preview}


async def _preview_request(route: str, spec: dict, **fields) -> httpx.Response:
    from app.config import settings

    if spec.get("fonts"):
        from app.tools.video.preparation import ensure_font_resources
        await ensure_font_resources({font["digest"] for font in spec["fonts"]})
    endpoint = settings.render_url.removesuffix("/render") + "/" + route
    # Full MP4 renders share apps/render's scene cache with export_video and can legitimately
    # run for hours on 60fps WebGPU path-traced / 3D films; frame probes get 10m headroom.
    render_request_timeout = (
        float(settings.render_timeout_seconds)
        if route == "render-mp4"
        else min(600.0, float(settings.render_timeout_seconds))
    )
    last_exc: httpx.HTTPError | None = None
    from app.observability import trace_headers

    for attempt in range(2):
        try:
            async with httpx.AsyncClient(timeout=render_request_timeout, trust_env=False) as client:
                response = await client.post(endpoint, json={"spec": spec, **fields}, headers=trace_headers())
                response.raise_for_status()
                return response
        except httpx.HTTPStatusError as exc:
            detail = ""
            try:
                body = exc.response.json()
                if isinstance(body, dict) and body.get("error"):
                    detail = str(body["error"]).strip()[:600]
            except Exception:
                pass
            if not detail:
                detail = (exc.response.text or "").strip()[:600]
            raise ScrubTargetError(
                f"Preview renderer request failed (HTTP {exc.response.status_code}: {detail})."
                if detail else f"Preview renderer request failed (HTTP {exc.response.status_code})."
            ) from exc
        except httpx.HTTPError as exc:
            last_exc = exc
            if attempt == 0 and not isinstance(exc, httpx.ReadTimeout):
                await asyncio.sleep(1.0)
                continue
            raise ScrubTargetError(f"Render service request failed ({type(exc).__name__}).") from exc
    raise ScrubTargetError(f"Render service request failed ({type(last_exc).__name__}).")


async def render_preview(spec: dict) -> bytes:
    return (await _preview_request("render-mp4", spec)).content


def source_geometry(content, clip, source_width, source_height):
    obj = clip.object
    if obj.fit != "contain" or obj.transform.rotation or clip.animations:
        return {}
    box, tr = obj.layout, obj.transform
    ratio = min(box.width / source_width, box.height / source_height)
    ox, oy = (box.width / 2, box.height / 2) if tr.origin == "center" else (0, 0)
    x = box.x + tr.x + ox + ((box.width - source_width * ratio) / 2 - ox) * tr.scale
    y = box.y + tr.y + oy + ((box.height - source_height * ratio) / 2 - oy) * tr.scale
    right = x + source_width * ratio * tr.scale
    bottom = y + source_height * ratio * tr.scale
    canvas_width, canvas_height = content.settings.width, content.settings.height
    clipped = {
        "left": round(max(0.0, -x), 2),
        "top": round(max(0.0, -y), 2),
        "right": round(max(0.0, right - canvas_width), 2),
        "bottom": round(max(0.0, bottom - canvas_height), 2),
    }
    borders = {
        "left": round(max(0.0, x), 2),
        "top": round(max(0.0, y), 2),
        "right": round(max(0.0, canvas_width - right), 2),
        "bottom": round(max(0.0, canvas_height - bottom), 2),
    }
    return {
        "source_bounds_canvas_px": [round(v, 2) for v in (x, y, right, bottom)],
        "source_visible_bounds_canvas_px": [
            round(max(0.0, x), 2), round(max(0.0, y), 2),
            round(min(float(canvas_width), right), 2), round(min(float(canvas_height), bottom), 2),
        ],
        "source_clipped_px": clipped,
        "canvas_borders_px": borders,
        "canvas_px": [canvas_width, canvas_height],
        "whole_source_inside_canvas": not any(clipped.values()),
    }


def face_geometry(bbox, score, geometry):
    source_width, source_height = geometry["source_pixels"]
    canvas_width, canvas_height = geometry["canvas_px"]
    left, top, right, bottom = geometry["source_bounds_canvas_px"]
    sx, sy = (right - left) / source_width, (bottom - top) / source_height
    x, y, width, height = bbox

    def project(box):
        px, py, pw, ph = box
        return [round(left + px * sx, 2), round(top + py * sy, 2),
                round(left + (px + pw) * sx, 2), round(top + (py + ph) * sy, 2)]

    def clipped(box):
        px, py, pw, ph = box
        x0, y0 = left + px * sx, top + py * sy
        x1, y1 = left + (px + pw) * sx, top + (py + ph) * sy
        return {
            "left": round(max(0.0, -x0), 2), "top": round(max(0.0, -y0), 2),
            "right": round(max(0.0, x1 - canvas_width), 2),
            "bottom": round(max(0.0, y1 - canvas_height), 2),
        }

    expanded = (
        max(0.0, x - width / 2), max(0.0, y - height / 2),
        min(float(source_width), x + width * 1.5) - max(0.0, x - width / 2),
        min(float(source_height), y + height * 1.5) - max(0.0, y - height / 2),
    )
    return {
        "source_bbox_px": [round(value, 2) for value in bbox],
        "canvas_bbox_px": project(bbox),
        "canvas_clipped_px": clipped(bbox),
        "face_fully_visible": not any(clipped(bbox).values()),
        "expanded_face_source_bbox_px": [round(value, 2) for value in expanded],
        "expanded_face_canvas_bbox_px": project(expanded),
        "expanded_face_canvas_clipped_px": clipped(expanded),
        "expanded_face_fully_visible": not any(clipped(expanded).values()),
        "confidence": round(score, 4),
    }


async def source_framing(db, owner_id, content, covered, sample_seconds):
    """Compare a single static video layout with its fixed, uncropped source."""
    import asyncio
    from app.editing.timing import SOURCE_TIMEBASE
    from app.models.tables import SourceSnapshot
    from app.providers import storage
    from app.tools.video.review import ReviewError, _decode_frame, _jpeg
    from botocore.exceptions import BotoCoreError, ClientError

    visible = [clip for track in content.timeline.tracks if track.kind == "visual"
               for clip in track.clips if clip.clip_id in covered]
    if not visible or any(clip.object.kind != "video" or not clip.source or not clip.source.source_range
                          for clip in visible):
        return None, None
    source_refs = {(clip.source.snapshot_id, clip.source.snapshot_digest) for clip in visible}
    if len(source_refs) != 1:
        return None, None
    clip = visible[0]
    obj = clip.object
    snapshot = await db.get(SourceSnapshot, clip.source.snapshot_id)
    if not snapshot or snapshot.owner_id != owner_id or snapshot.digest != clip.source.snapshot_digest:
        return None, None
    multiple = len(visible) > 1
    if not multiple:
        offset = Fraction(str(sample_seconds)) - Fraction(clip.range.start, content.settings.timebase)
        if not 0 <= offset < Fraction(clip.range.end - clip.range.start, content.settings.timebase):
            return None, None
        target = Fraction(clip.source.source_range.start, SOURCE_TIMEBASE) + offset
    try:
        length = await storage.size(snapshot.storage_key)
        if not length or length > 32 * 1024 * 1024:
            return None, None
        data = await storage.read(snapshot.storage_key)
        if hashlib.sha256(data).hexdigest() != snapshot.digest:
            return {"available": False, "reason": "Source digest mismatch."}, None
        with av.open(io.BytesIO(data)) as container:
            source_audio_present = bool(container.streams.audio)
            if not multiple:
                stream = container.streams.video[0]
                frame, actual = _decode_frame(container, stream, target, Fraction(stream.average_rate or 30))
                jpeg = _jpeg(frame)
                width, height = frame.width, frame.height
                square_upright = not frame.rotation and (stream.sample_aspect_ratio or 1) == 1
    except (OSError, IndexError, ReviewError, BotoCoreError, ClientError, av.FFmpegError):
        return {"available": False, "reason": "Could not decode fixed source reference."}, None

    source_audio = {"stream_present": source_audio_present}
    if source_audio_present:
        from app.tools.video.media_analysis import MediaAnalysisError, analyze_audio_bytes

        try:
            measured = await asyncio.to_thread(
                analyze_audio_bytes, data, snapshot_id=str(snapshot.id), source_digest=snapshot.digest,
                requested_probes=["decode", "pcm_stats"],
            )
            source_audio.update(
                fully_decoded=measured.media_facts["decode"]["fully_decoded"],
                is_silent=measured.media_facts["pcm_stats"]["is_silent"],
            )
        except MediaAnalysisError:
            source_audio["fully_decoded"] = False
    if multiple:
        return {"snapshot_id": str(snapshot.id), "source_audio": source_audio}, None
    facts = {"snapshot_id": str(snapshot.id), "source_seconds": float(actual),
             "source_pixels": [width, height], "fit": obj.fit, "transform": obj.transform.model_dump(),
             "source_audio": source_audio}
    if square_upright:
        geometry = {**source_geometry(content, clip, width, height), "source_pixels": [width, height]}
        facts.update(geometry)
        if geometry:
            from app.providers.vision import detect_faces

            scale = min(1.0, 640 / max(width, height))
            try:
                faces = await asyncio.to_thread(
                    detect_faces, frame.to_ndarray(format="bgr24"),
                    (max(32, int(width * scale)), max(32, int(height * scale))),
                )
                facts["face_evidence"] = {
                    "status": "detected" if faces else "no_face_detected",
                    "source_seconds": float(actual),
                    "faces": [face_geometry(face.bbox, face.score, geometry) for face in faces],
                    "scope": "YuNet face boxes only; expanded boxes are context, not proof of complete hair, shoulders or natural framing.",
                }
            except Exception as exc:
                import structlog

                structlog.get_logger().warning("preview_face_detection_unavailable", error_type=type(exc).__name__)
                facts["face_evidence"] = {"status": "unavailable", "reason": type(exc).__name__}
    return facts, MediaInput(type=MediaInputType.IMAGE, mime="image/jpeg",
                             caption=f"Uncropped SOURCE at {float(actual):g}s, before fit or transform. Compare with the rendered composition.",
                             data_url="data:image/jpeg;base64," + base64.b64encode(jpeg).decode("ascii"))


def preview_sample_frames(intervals):
    if len(intervals) <= 2:
        return sorted({index for start, end in intervals
                       for index in (start, (start + end - 1) // 2, end - 1)})
    # Include the window boundaries even when there are many cuts.
    middle = intervals if len(intervals) <= 4 else intervals[1:-1]
    if len(middle) > 4:
        middle = [middle[round(i * (len(middle) - 1) / 3)] for i in range(4)]
    samples = {intervals[0][0], intervals[-1][1] - 1}
    samples.update((start + end - 1) // 2 for start, end in middle)
    return sorted(samples)


def summarize_dom_telemetry(entries: list[dict[str, Any]] | None) -> list[dict[str, Any]]:
    """Keep only compact, non-empty read-only DOM geometry findings for diagnostics."""
    if not entries:
        return []
    compact: list[dict[str, Any]] = []
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        tiny = entry.get("tiny_text_nodes") or []
        clipped = entry.get("clipped_text_nodes") or []
        overlaps = entry.get("text_overlap_pairs") or []
        bottom_zone = entry.get("bottom_zone_text_nodes") or []
        sub_canvas_clash = entry.get("subtitle_canvas_clash")
        cov = entry.get("foreground_coverage_ratio")
        low_cov = isinstance(cov, (int, float)) and not isinstance(cov, bool) and cov < 0.02
        word_count = entry.get("canvas_word_count")
        text_area = entry.get("canvas_text_area_ratio")
        block_count = entry.get("canvas_text_block_count")
        x_center = entry.get("canvas_text_x_center")
        has_sub_text = bool(entry.get("has_subtitle_text"))
        sub_dup = entry.get("subtitle_copy_duplication")
        wc = int(word_count) if isinstance(word_count, (int, float)) and not isinstance(word_count, bool) else 0
        bc = int(block_count) if isinstance(block_count, (int, float)) and not isinstance(block_count, bool) else 0
        text_overload = wc > 36 or (wc > 22 and bc >= 5)
        competes_with_narration = has_sub_text and wc > 16 and bc >= 4
        has_dup = isinstance(sub_dup, str) and bool(sub_dup.strip())
        if not (
            tiny
            or clipped
            or overlaps
            or bottom_zone
            or sub_canvas_clash
            or low_cov
            or text_overload
            or competes_with_narration
            or has_dup
        ):
            continue
        row: dict[str, Any] = {}
        if entry.get("frame") is not None:
            row["frame"] = entry["frame"]
        if entry.get("seconds") is not None:
            row["seconds"] = entry["seconds"]
        if tiny:
            row["tiny_text_nodes"] = tiny[:6]
        if clipped:
            row["clipped_text_nodes"] = clipped[:6]
        if overlaps:
            row["text_overlap_pairs"] = overlaps[:6]
        if bottom_zone:
            row["bottom_zone_text_nodes"] = bottom_zone[:6]
        if isinstance(sub_canvas_clash, dict):
            row["subtitle_canvas_clash"] = sub_canvas_clash
        if low_cov:
            row["foreground_coverage_ratio"] = round(float(cov), 4)
        warnings: list[str] = []
        if text_overload or competes_with_narration:
            row["canvas_word_count"] = wc
            if bc > 0:
                row["canvas_text_block_count"] = bc
            if isinstance(text_area, (int, float)) and not isinstance(text_area, bool):
                row["canvas_text_area_ratio"] = round(float(text_area), 4)
            if isinstance(x_center, (int, float)) and not isinstance(x_center, bool):
                row["canvas_text_x_center"] = round(float(x_center), 3)
        if text_overload:
            warnings.append("canvas_text_overload")
        if competes_with_narration:
            warnings.append("canvas_competes_with_narration")
        if has_dup:
            row["subtitle_copy_duplication"] = str(sub_dup).strip()[:80]
            warnings.append("subtitle_copy_duplication")
        if warnings:
            row["warning"] = warnings[0]
            if len(warnings) > 1:
                row["warnings"] = warnings
        compact.append(row)
    return compact[:8]


def motion_energy_telemetry(video_bytes: bytes, spec: dict[str, Any]) -> dict[str, Any]:
    """Fast pure-Python PyAV motion/energy diagnostic sensor (~30ms on preview MP4s).

    Read-only cues: never blocks edits or exports.
    """
    import statistics

    import numpy as np
    from PIL import Image

    from app.editing.affective_analysis import (
        analyze_media_chroma_valence,
        analyze_rgb_frame_oklab,
        compute_ssm_structure,
        compute_visual_valence_series,
        summarize_color_telemetry,
    )

    if not video_bytes:
        return {}
    fps_spec = spec.get("fps") or {}
    fps_num = int(fps_spec.get("num") or 30)
    fps_den = int(fps_spec.get("den") or 1)
    fps = fps_num / max(1, fps_den)
    spec_duration = float(spec.get("duration_frames") or 0) / max(1e-6, fps)

    samples: list[tuple[float, Any]] = []
    stds: list[float] = []
    frame_stats: list[dict[str, Any]] = []
    total_duration = spec_duration
    try:
        with av.open(io.BytesIO(video_bytes)) as container:
            if not container.streams.video:
                return {}
            stream = container.streams.video[0]
            if stream.duration and stream.time_base:
                container_dur = float(stream.duration * stream.time_base)
                if container_dur > 0:
                    total_duration = container_dur if total_duration <= 0 else max(total_duration, container_dur)
            elif container.duration:
                container_dur = float(container.duration) / av.time_base
                if container_dur > 0:
                    total_duration = container_dur if total_duration <= 0 else max(total_duration, container_dur)
            if total_duration <= 0:
                total_duration = 10.0

            # ~1-2fps, capped at 60 samples (slightly denser on short clips so flash cuts < 0.35s register).
            max_samples = 60
            step = max(0.2, total_duration / max(1, max_samples - 1)) if total_duration <= 15.0 else max(0.5, total_duration / max(1, max_samples - 1))
            if total_duration / step > max_samples - 1:
                step = total_duration / max(1, max_samples - 1)

            stream_fps = float(stream.average_rate or fps or 30.0)
            next_t = 0.0
            for idx, frame in enumerate(container.decode(stream)):
                t = float(frame.time) if frame.time is not None else (idx / max(1e-6, stream_fps))
                if samples and t + 1e-4 < next_t:
                    continue
                img = frame.to_image().convert("RGB")
                w, h = img.size
                long_edge = max(w, h)
                if long_edge > 192:
                    scale = 192.0 / long_edge
                    img = img.resize((max(2, round(w * scale)), max(2, round(h * scale))), Image.Resampling.BILINEAR)
                arr = np.asarray(img, dtype=np.uint8)
                samples.append((t, arr))
                # Max per-channel std-dev catches solid frames and faint dot grids on flat backgrounds.
                max_ch_std = float(np.max(np.std(arr.astype(np.float32), axis=(0, 1))))
                stds.append(max_ch_std)
                frame_stats.append(analyze_rgb_frame_oklab(arr))
                next_t = t + step
                if len(samples) >= max_samples:
                    break
            if samples and samples[-1][0] > total_duration:
                total_duration = samples[-1][0]
    except (av.FFmpegError, OSError, ValueError):
        return {}

    if not samples:
        return {}

    near_blank_timestamps: list[float] = [
        round(t, 3) for (t, _), s in zip(samples, stds) if s < 4.0
    ]

    body_end = max(0.0, total_duration - 1.5)
    body_ratios: list[float] = []
    core_ratios: list[float] = []
    pair_motions: list[float] = []
    high_change_ts: list[float] = []
    static_hold_windows: list[dict[str, float]] = []
    static_start: float | None = None
    last_static_end: float | None = None

    def _flush_static() -> None:
        nonlocal static_start, last_static_end
        if static_start is not None and last_static_end is not None:
            dur = last_static_end - static_start
            if dur >= 3.5:
                static_hold_windows.append({
                    "start_seconds": round(static_start, 3),
                    "end_seconds": round(last_static_end, 3),
                    "duration_seconds": round(dur, 3),
                })
        static_start = None
        last_static_end = None

    for (t_prev, prev), (t_curr, curr) in zip(samples, samples[1:]):
        if prev.shape != curr.shape:
            pair_motions.append(0.0)
            continue
        diff = np.max(np.abs(curr.astype(np.int16) - prev.astype(np.int16)), axis=2)
        changed = float(np.mean(diff > 16))
        pair_motions.append(changed)
        h, w = diff.shape
        y0, y1 = h // 4, max(h // 4 + 1, h - h // 4)
        x0, x1 = w // 4, max(w // 4 + 1, w - w // 4)
        core_changed = float(np.mean(diff[y0:y1, x0:x1] > 16))
        if t_curr <= body_end + 1e-3:
            body_ratios.append(changed)
            core_ratios.append(core_changed)
        if changed >= 0.35:
            high_change_ts.append(t_curr)
        # Track contiguous static spans inside the body (excluding final 1.5s outro hold).
        span_end = min(t_curr, body_end)
        if t_prev < body_end and changed < 0.015:
            if static_start is None:
                static_start = t_prev
            last_static_end = max(static_start, span_end)
        else:
            _flush_static()
    _flush_static()

    flash_cuts: list[float] = []
    for prev_t, curr_t in zip(high_change_ts, high_change_ts[1:]):
        if (curr_t - prev_t) < 0.35:
            flash_cuts.append(round(curr_t, 3))

    samples_t = [round(t, 3) for t, _ in samples]
    motion_series = (
        [round(pair_motions[0], 4), *[round(m, 4) for m in pair_motions]]
        if pair_motions
        else [0.0 for _ in samples]
    )
    luma_series = [round(float(s["luma"]), 4) for s in frame_stats]
    warmth_series = [round(float(s["warmth"]), 4) for s in frame_stats]
    chroma_series = [round(float(s["chroma"]), 4) for s in frame_stats]
    barcode_hexes = [str(s["barcode_hex"]) for s in frame_stats]
    color_telemetry = summarize_color_telemetry(frame_stats)
    visual_valence_series = compute_visual_valence_series(frame_stats)

    # Build 24 physical feature vectors [arousal_proxy, (v_vis+1)/2, cog_proxy, motion] for SSM.
    # Guardrail: arousal_proxy NEVER uses pixel chroma.
    visual_cuts_s: list[float] = []
    visual_spans: list[tuple[float, float]] = []
    audio_spans: list[tuple[float, float, str]] = []
    for track in spec.get("tracks") or []:
        tkind = track.get("kind")
        trole = str(track.get("role") or "")
        for clip in track.get("clips") or []:
            sf = int(clip.get("start_frame") or 0)
            ef = int(clip.get("end_frame") or sf)
            c0 = sf / max(1e-6, fps)
            c1 = ef / max(1e-6, fps)
            if tkind == "visual":
                if sf > 0:
                    visual_cuts_s.append(c0)
                visual_spans.append((c0, c1))
            elif tkind == "audio":
                audio_spans.append((c0, c1, trole))
    rhythm = spec.get("rhythm") or {}
    speech_words_s: list[float] = [
        float(w.get("start_s", w.get("start", 0.0)))
        for w in (rhythm.get("speech_words") or [])
        if isinstance(w, dict) and isinstance(w.get("start_s", w.get("start")), (int, float))
    ]
    sub_cues = ((spec.get("subtitles") or {}).get("cues") or []) if isinstance(spec.get("subtitles"), dict) else []

    raw_vectors: list[list[float]] = []
    for i, t in enumerate(samples_t):
        m_raw = motion_series[i] if i < len(motion_series) else 0.0
        m_norm = min(1.0, m_raw * 2.5)
        v_vis = visual_valence_series[i] if i < len(visual_valence_series) else 0.0
        cuts_near = sum(1 for ct in visual_cuts_s if abs(ct - t) <= 1.5)
        cut_proxy = min(1.0, cuts_near / 2.5)
        has_music = any(c0 <= t <= c1 and role == "music" for c0, c1, role in audio_spans)
        has_sfx = any(abs(c0 - t) <= 0.5 and role in {"effect", "sfx", "foley"} for c0, c1, role in audio_spans)
        has_voice = any(c0 <= t <= c1 and role in {"dialogue", "speech", "voice"} for c0, c1, role in audio_spans)
        audio_proxy = min(1.0, (0.45 if has_music else 0.0) + (0.30 if has_voice else 0.0) + (0.35 if has_sfx else 0.0))
        arousal_proxy = min(1.0, 0.52 * m_norm + 0.24 * cut_proxy + 0.24 * audio_proxy)

        active_vis = sum(1 for c0, c1 in visual_spans if c0 <= t <= c1)
        if speech_words_s:
            words_near = sum(1 for wt in speech_words_s if abs(wt - t) <= 1.0)
            word_proxy = min(1.0, words_near / 6.0)
        elif sub_cues:
            sub_active = any(
                float(c.get("start_s", 0.0)) <= t <= float(c.get("end_s", 0.0))
                for c in sub_cues if isinstance(c, dict)
            )
            word_proxy = 0.55 if sub_active else 0.0
        else:
            word_proxy = 0.45 if has_voice else 0.0
        cog_proxy = min(1.0, 0.50 * word_proxy + 0.30 * min(1.0, active_vis / 4.0) + 0.20 * m_norm)
        raw_vectors.append([arousal_proxy, (v_vis + 1.0) / 2.0, cog_proxy, m_norm])

    affective_structure = compute_ssm_structure(raw_vectors, total_duration) if len(raw_vectors) >= 2 else None
    audio_chroma = analyze_media_chroma_valence(video_bytes, samples_t)
    affective_telemetry: dict[str, Any] = {
        "duration_s": round(total_duration, 3),
        "samples_t": samples_t,
        "motion_series": motion_series,
        "luma_series": luma_series,
        "warmth_series": warmth_series,
        "chroma_series": chroma_series,
        "visual_valence_series": visual_valence_series,
        "barcode_hexes": barcode_hexes,
        **(
            {
                "audio_chroma_valence_series": audio_chroma["values"],
                "audio_chroma_confidence_series": audio_chroma["confidence"],
            }
            if isinstance(audio_chroma, dict) and audio_chroma.get("values")
            else {}
        ),
        **({"color_telemetry": color_telemetry} if color_telemetry else {}),
        **({"affective_structure": affective_structure} if affective_structure else {}),
    }

    median_ratio = float(statistics.median(body_ratios)) if body_ratios else 0.0
    median_core = float(statistics.median(core_ratios)) if core_ratios else 0.0
    return {
        "sample_count": len(samples),
        "median_motion_ratio": round(median_ratio, 4),
        "median_core_motion_ratio": round(median_core, 4),
        "min_foreground_std": round(min(stds), 2),
        "static_hold_windows": static_hold_windows[:8],
        "near_blank_timestamps": near_blank_timestamps[:8],
        "flash_cuts": flash_cuts[:8],
        "affective_telemetry": affective_telemetry,
        **({"color_telemetry": color_telemetry} if color_telemetry else {}),
        **({"affective_structure": affective_structure} if affective_structure else {}),
    }


def _decode_mp4_sample_frames(
    video_bytes: bytes,
    indices: list[int],
    fps: Fraction,
    window_start: float,
) -> list[tuple[Any, float, int]]:
    if not video_bytes or not indices:
        return []
    wanted = set(indices)
    max_idx = max(wanted)
    out: list[tuple[Any, float, int]] = []
    try:
        with av.open(io.BytesIO(video_bytes)) as container:
            if not container.streams.video:
                return []
            for frame_idx, frame in enumerate(container.decode(video=0)):
                if frame_idx in wanted:
                    sec = round(window_start + float(frame_idx / fps), 6)
                    out.append((frame.to_image().convert("RGB"), sec, frame_idx))
                    if len(out) >= len(wanted):
                        break
                if frame_idx >= max_idx:
                    break
    except (av.FFmpegError, OSError, ValueError):
        return []
    return out


def _is_non_background_visual_clip(clip: dict[str, Any], width: float, height: float) -> bool:
    obj = clip.get("object") or {}
    kind = obj.get("kind")
    if kind not in {"image", "video", "text", "shape", "program"}:
        return False
    if float(obj.get("opacity", 1.0)) <= 0.0:
        return False
    if kind == "shape":
        shape_kind = obj.get("shape")
        stroke_w = float(obj.get("stroke_width") or 0.0)
        if shape_kind == "rect" and stroke_w <= 0.0 and not obj.get("rough") and not obj.get("mask"):
            lay = obj.get("layout") or {}
            x = float(lay.get("x", 0.0))
            y = float(lay.get("y", 0.0))
            w = float(lay.get("width", 0.0))
            h = float(lay.get("height", 0.0))
            if width > 0 and height > 0 and w >= width * 0.98 and h >= height * 0.98 and x <= width * 0.02 and y <= height * 0.02:
                return False
    return True


def _animation_changes_in_span(anim: dict[str, Any], local_start: int, local_end: int) -> bool:
    prop = str(anim.get("property") or "")
    if prop == "audio.gain":
        return False
    if anim.get("wiggle"):
        wr = anim.get("wiggle_range")
        if not wr or (wr[0] <= local_end and wr[1] >= local_start):
            return True
    keyframes = sorted(anim.get("keyframes") or [], key=lambda kf: int(kf.get("at", 0)))
    if len(keyframes) < 2:
        return False
    offset = int(anim.get("sample_offset") or 0)
    lo = local_start + offset
    hi = local_end + offset
    for prev_kf, next_kf in zip(keyframes, keyframes[1:]):
        if prev_kf.get("value") == next_kf.get("value"):
            continue
        t0 = int(prev_kf.get("at", 0))
        t1 = int(next_kf.get("at", 0))
        easing_kind = ((prev_kf.get("easing") or {}).get("kind") or "linear")
        if easing_kind == "hold":
            if lo < t1 <= hi:
                return True
        else:
            if t0 < hi and t1 > lo:
                return True
    return False


def pixel_readchecks(
    frames: list[Any],
    spec: dict[str, Any],
    *,
    window_start_seconds: float = 0.0,
) -> list[dict[str, Any]]:
    """Pure deterministic visual readchecks on already-rendered frames (blank_frame & frozen_span)."""
    from PIL import Image, ImageChops, ImageStat

    if not frames:
        return []
    fps_spec = spec.get("fps") or {}
    fps = float(fps_spec.get("num") or 30) / float(fps_spec.get("den") or 1)
    width = float(spec.get("width") or 0)
    height = float(spec.get("height") or 0)
    duration_frames = int(spec.get("duration_frames") or 0)

    visual_clips: list[dict[str, Any]] = [
        clip
        for track in spec.get("tracks") or []
        if track.get("kind", "visual") == "visual"
        for clip in track.get("clips") or []
    ]

    decoded: list[tuple[Any, float, int]] = []
    for item in frames:
        if isinstance(item, dict):
            raw_img = item["image"]
            sec = float(item["seconds"])
            f_idx = int(item["frame"]) if item.get("frame") is not None else round((sec - window_start_seconds) * fps)
        elif len(item) >= 3:
            raw_img, sec, f_idx = item[0], float(item[1]), int(item[2])
        else:
            raw_img, sec = item[0], float(item[1])
            f_idx = round((sec - window_start_seconds) * fps)
        if isinstance(raw_img, (bytes, bytearray, memoryview)):
            with Image.open(io.BytesIO(raw_img)) as opened:
                img = opened.convert("RGB")
        else:
            img = raw_img.convert("RGB")
        decoded.append((img, sec, max(0, f_idx)))

    checks: list[dict[str, Any]] = []

    # 1. blank_frame: near-solid uniform frame while at least one non-background visual clip is active.
    for img, sec, f_idx in decoded:
        stat = ImageStat.Stat(img)
        max_std = max(stat.stddev) if stat.stddev else 0.0
        if max_std < 1.5:
            check_f = min(f_idx, max(0, duration_frames - 1)) if duration_frames > 0 else f_idx
            active_clip_ids = [
                str(clip["clip_id"])
                for clip in visual_clips
                if int(clip.get("start_frame", 0)) <= check_f < int(clip.get("end_frame", 0))
                and _is_non_background_visual_clip(clip, width, height)
            ]
            if active_clip_ids:
                checks.append({
                    "kind": "blank_frame",
                    "seconds": sec,
                    "frame": f_idx,
                    "std_dev": round(float(max_std), 4),
                    "active_clip_ids": active_clip_ids,
                })

    # 2. frozen_span: 3+ consecutive sampled frames with mean abs pixel diff < 0.25 over active video/animated clip.
    if len(decoded) >= 3:
        run_start = 0

        def _flush_run(lo_idx: int, hi_idx: int) -> None:
            count = hi_idx - lo_idx + 1
            if count < 3:
                return
            span_start_f = decoded[lo_idx][2]
            span_end_f = decoded[hi_idx][2]
            if span_end_f <= span_start_f:
                return
            moving_clip_ids: list[str] = []
            for clip in visual_clips:
                c_start = int(clip.get("start_frame", 0))
                c_end = int(clip.get("end_frame", 0))
                if not (c_start <= span_start_f and c_end >= span_end_f and c_end > span_start_f):
                    continue
                obj = clip.get("object") or {}
                if float(obj.get("opacity", 1.0)) <= 0.0:
                    continue
                kind = obj.get("kind")
                is_video_driven = kind == "video" or (kind == "program" and bool(obj.get("video_slots")))
                local_lo = span_start_f - c_start
                local_hi = span_end_f - c_start
                is_animated = any(
                    _animation_changes_in_span(anim, local_lo, local_hi)
                    for anim in (clip.get("animations") or [])
                )
                if is_video_driven or is_animated:
                    moving_clip_ids.append(str(clip["clip_id"]))
            if moving_clip_ids:
                checks.append({
                    "kind": "frozen_span",
                    "start_seconds": decoded[lo_idx][1],
                    "end_seconds": decoded[hi_idx][1],
                    "frame_count": count,
                    "clip_ids": moving_clip_ids,
                })

        for i in range(1, len(decoded)):
            prev_img = decoded[i - 1][0]
            curr_img = decoded[i][0]
            if prev_img.size != curr_img.size:
                curr_cmp = curr_img.resize(prev_img.size)
            else:
                curr_cmp = curr_img
            diff = ImageChops.difference(prev_img, curr_cmp)
            mean_abs_diff = sum(ImageStat.Stat(diff).mean) / 3.0
            if mean_abs_diff >= 0.25:
                _flush_run(run_start, i - 1)
                run_start = i
        _flush_run(run_start, len(decoded) - 1)

    return checks


def sampled_frame_facts(frames, *, background):
    from PIL import Image, ImageChops

    facts = []
    previous = None
    for jpeg, seconds in frames:
        with Image.open(io.BytesIO(jpeg)) as source:
            current = source.convert("RGB")
        # Measure only the decoded pixels. A matching strip can also be
        # intentional artwork; its width is evidence for visual comparison.
        delta = ImageChops.difference(current, Image.new("RGB", current.size, background))
        bounds = delta.point(lambda channel: 255 if channel > 8 else 0).getbbox()
        facts.append({
            "sample_size_px": list(current.size),
            "edges_matching_canvas_color_px": ({
                "left": bounds[0], "top": bounds[1],
                "right": current.width - bounds[2], "bottom": current.height - bounds[3],
            } if bounds else None),
            "seconds": seconds,
            "frame_sha256": hashlib.sha256(jpeg).hexdigest(),
            "pixel_difference_from_previous_bbox_px": (
                None if previous is None else list(ImageChops.difference(previous, current).getbbox() or ())
            ),
        })
        previous = current
    return facts


async def saved_preview_media(previews: list[dict], version_id: UUID):
    """Return full-film MP4 video stream when supported and within budget, falling back to a 6-frame contact sheet.

    Each preview window always receives deterministic audio loudness and sampled frame pixel facts.
    """
    from PIL import Image, ImageDraw
    from app.providers.llm import get_llm_client

    caps = get_llm_client().capabilities
    supports_images = bool(getattr(caps, "supports_tool_result_images", False))
    supports_video = bool(getattr(caps, "supports_video_input", False))
    if not supports_images and not supports_video:
        raise ScrubTargetError("The configured model cannot inspect preview media.")
    candidates = []
    for i, preview in enumerate(previews):
        spec = preview["video_spec"]
        cuts = {0, spec["duration_frames"]}
        for track in spec["tracks"]:
            if track["kind"] == "visual":
                for clip in track["clips"]:
                    cuts.update((clip["start_frame"], clip["end_frame"]))
        edges = sorted(c for c in cuts if 0 <= c <= spec["duration_frames"])
        for frame in preview_sample_frames(list(zip(edges, edges[1:]))):
            candidates.append((i, frame))
    if len(candidates) > 6:
        candidates = [candidates[round(i * (len(candidates) - 1) / 5)] for i in range(6)]

    # Mid-edit preview() is for fast spot-checks (key frames + pixel_readchecks +
    # 4-bus loudness). Full-length native MP4 video streaming belongs to
    # review_video() (up to 300s); attaching a multi-minute MP4 on every mid-edit
    # preview() call inflates main-loop payload size and latency 5x.
    PREVIEW_NATIVE_VIDEO_MAX_DURATION_SECONDS = 18.0
    if len(previews) == 1 and supports_video:
        spec = previews[0]["video_spec"]
        bounds = previews[0]["scope"]["source_range_seconds"]
        duration_seconds = float(bounds["end"] - bounds["start"])
        from app.tools.video.review import (
            REVIEW_VIDEO_MAX_BYTES,
            fit_review_video_bytes,
        )

        if duration_seconds <= PREVIEW_NATIVE_VIDEO_MAX_DURATION_SECONDS:
            import asyncio

            fps = Fraction(spec["fps"]["num"], spec["fps"]["den"])
            indices = [frame for window, frame in candidates if window == 0]
            sampled_seconds = [round(bounds["start"] + float(frame / fps), 6) for frame in indices]

            async def _fetch_video() -> bytes:
                try:
                    return await render_preview(spec)
                except ScrubTargetError:
                    return b""

            async def _fetch_audio_only() -> dict[str, Any]:
                # Pure-CPU 4-bus loudness & masking diagnostics (frames=[] skips Chrome completely).
                resp = (await _preview_request("preview-frames", spec, frames=[])).json()
                return resp.get("audio") or {}

            raw_video_bytes, audio_levels = await asyncio.gather(_fetch_video(), _fetch_audio_only())
            video_bytes = await asyncio.to_thread(
                fit_review_video_bytes, raw_video_bytes, REVIEW_VIDEO_MAX_BYTES
            )
            if video_bytes:
                has_audio = False
                try:
                    with av.open(io.BytesIO(video_bytes)) as container:
                        has_audio = bool(container.streams.audio)
                except av.FFmpegError:
                    pass
                decoded_samples = _decode_mp4_sample_frames(raw_video_bytes, indices, fps, float(bounds["start"]))
                pixel_checks = pixel_readchecks(decoded_samples, spec, window_start_seconds=float(bounds["start"]))
                motion_telemetry = await asyncio.to_thread(motion_energy_telemetry, raw_video_bytes, spec)
                if isinstance(motion_telemetry, dict) and isinstance(motion_telemetry.get("affective_telemetry"), dict):
                    from app.editing.affective_analysis import cache_version_affective_telemetry

                    prov = spec.get("provenance") if isinstance(spec.get("provenance"), dict) else {}
                    cache_version_affective_telemetry(
                        str(version_id),
                        str(prov.get("content_digest") or ""),
                        motion_telemetry["affective_telemetry"],
                    )
                video_sha = hashlib.sha256(video_bytes).hexdigest()
                video_media = MediaInput(
                    type=MediaInputType.VIDEO,
                    mime="video/mp4",
                    caption=(
                        "Preview MP4. Provider sampling is unknown. Check visible stages, transitions, "
                        "and readability. See audio diagnostics separately."
                    ),
                    data_url="data:video/mp4;base64," + base64.b64encode(video_bytes).decode("ascii"),
                )
                evidence: dict[str, Any] = {
                    "version_id": str(version_id),
                    "windows": [{"window_seconds": bounds, "sample_seconds": sampled_seconds, "audio": audio_levels}],
                    "window_count": 1,
                    "sample_seconds": sampled_seconds,
                    "pixel_checks": pixel_checks,
                    **({"motion_telemetry": motion_telemetry} if motion_telemetry else {}),
                    "video_has_audio_stream": has_audio,
                    "audio_available_to_model": has_audio and bool(getattr(caps, "understands_video_audio", False)),
                    "sheet_sha256": video_sha,
                    "visual_evidence_mode": "native_video_stream",
                }
                return (video_media,), evidence

    frames, windows, pixel_checks, dom_telemetry = [], [], [], []
    for i, preview in enumerate(previews):
        spec = preview["video_spec"]
        bounds = preview["scope"]["source_range_seconds"]
        indices = [frame for window, frame in candidates if window == i]
        result = (await _preview_request("preview-frames", spec, frames=indices)).json()
        if [row["frame"] for row in result["frames"]] != indices:
            raise ScrubTargetError("Renderer returned different review frames than requested.")
        fps = Fraction(spec["fps"]["num"], spec["fps"]["den"])
        sampled_seconds = []
        window_frames = []
        for row in result["frames"]:
            seconds = round(bounds["start"] + float(row["frame"] / fps), 6)
            png_bytes = base64.b64decode(row["png"], validate=True)
            frames.append((png_bytes, seconds))
            window_frames.append((png_bytes, seconds, int(row["frame"])))
            sampled_seconds.append(seconds)
            if isinstance(row.get("dom_telemetry"), dict):
                dom_telemetry.append({"frame": int(row["frame"]), "seconds": seconds, **row["dom_telemetry"]})
        pixel_checks.extend(pixel_readchecks(window_frames, spec, window_start_seconds=float(bounds["start"])))
        windows.append({"window_seconds": bounds, "sample_seconds": sampled_seconds, "audio": result["audio"]})

    evidence = {
        "version_id": str(version_id),
        "windows": windows,
        "window_count": len(windows),
        "sample_seconds": [s for _, s in frames],
        "sample_frames": sampled_frame_facts(frames, background=previews[-1]["video_spec"]["background"]),
        "pixel_checks": pixel_checks,
        **({"dom_telemetry": dom_telemetry} if dom_telemetry else {}),
        "audio_available_to_model": False,
    }

    width, height = 640, 382
    columns = min(len(frames), 2)
    sheet = Image.new("RGB", (width * columns, height * ((len(frames) + columns - 1) // columns)))
    draw = ImageDraw.Draw(sheet)
    for i, (png, seconds) in enumerate(frames):
        with Image.open(io.BytesIO(png)) as img:
            img.thumbnail((width, height - 22))
            x, y = (i % columns) * width, (i // columns) * height
            sheet.paste(img, (x + (width - img.width) // 2, y))
            draw.text((x + 4, y + height - 18), f"F{i + 1:02d}  {seconds:g} s", fill="white")
    out = io.BytesIO()
    sheet.save(out, format="PNG")
    data = out.getvalue()
    media = MediaInput(type=MediaInputType.IMAGE, mime="image/png",
                       caption="Saved composition, sampled at the labelled times.",
                       data_url="data:image/png;base64," + base64.b64encode(data).decode("ascii"))
    evidence["sheet_sha256"] = hashlib.sha256(data).hexdigest()
    evidence["visual_evidence_mode"] = "contact_sheet"
    return (media,), evidence


def _grade_has_optics(grade: Any) -> bool:
    if grade is None:
        return False
    return bool(
        getattr(grade, "s_curve", 0.0)
        or getattr(grade, "halation", 0.0)
        or getattr(grade, "chromatic_aberration", 0.0)
        or getattr(grade, "bloom", 0.0)
        or getattr(grade, "anamorphic_streak", 0.0)
        or (getattr(grade, "surface_texture", "none") not in (None, "none") and getattr(grade, "surface_opacity", 0.0) > 0)
        or getattr(grade, "shadows_tint", None)
        or getattr(grade, "highlights_tint", None)
        or getattr(grade, "grain", 0.0)
        or getattr(grade, "vignette", 0.0)
    )


def extract_preview_focus_frames_from_mp4(
    video_bytes: bytes,
    preview: dict[str, Any],
    version_id: UUID,
    timestamps: list[float],
    *,
    max_dimension: int = 1280,
) -> tuple[tuple[MediaInput, ...], dict[str, Any]] | None:
    """Decode 1-4 crisp focus frames directly from an already-rendered full MP4 in memory (zero Chrome)."""
    if not video_bytes or not timestamps:
        return None
    from PIL import Image

    spec = preview["video_spec"]
    bounds = preview["scope"]["source_range_seconds"]
    fps = Fraction(spec["fps"]["num"], spec["fps"]["den"])
    max_frame = max(0, int(spec["duration_frames"]) - 1)
    indices = sorted({
        max(0, min(max_frame, round((ts - float(bounds["start"])) * float(fps))))
        for ts in timestamps[:4]
    })
    decoded = _decode_mp4_sample_frames(video_bytes, indices, fps, float(bounds["start"]))
    if not decoded:
        return None
    raw_frames: list[tuple[bytes, float]] = []
    indexed_frames: list[tuple[bytes, float, int]] = []
    media_items: list[MediaInput] = []
    hasher = hashlib.sha256()
    clamped_max = max(320, min(1920, int(max_dimension)))
    for img, sec, frame_idx in decoded:
        w, h = img.size
        long_edge = max(w, h)
        if long_edge > clamped_max:
            ratio = clamped_max / float(long_edge)
            img = img.resize((max(2, round(w * ratio)), max(2, round(h * ratio))), Image.Resampling.LANCZOS)
        buf = io.BytesIO()
        img.save(buf, format="PNG")
        png = buf.getvalue()
        sec_r = round(float(sec), 4)
        raw_frames.append((png, sec_r))
        indexed_frames.append((png, sec_r, int(frame_idx)))
        hasher.update(png)
        media_items.append(MediaInput(
            type=MediaInputType.IMAGE,
            mime="image/png",
            caption=f"High-resolution microscope frame at t={sec_r:g}s (frame {frame_idx}). Check collisions, typography, edges, and framing.",
            data_url="data:image/png;base64," + base64.b64encode(png).decode("ascii"),
        ))
    sampled_seconds = [sec for _, sec in raw_frames]
    evidence: dict[str, Any] = {
        "version_id": str(version_id),
        "windows": [{"window_seconds": bounds, "sample_seconds": sampled_seconds, "audio": {}}],
        "window_count": 1,
        "sample_seconds": sampled_seconds,
        "sample_frames": sampled_frame_facts(raw_frames, background=spec["background"]),
        "pixel_checks": pixel_readchecks(indexed_frames, spec, window_start_seconds=float(bounds["start"])),
        "audio_available_to_model": False,
        "sheet_sha256": hasher.hexdigest(),
        "visual_evidence_mode": "microscope_frames",
    }
    return tuple(media_items), evidence


async def inspect_preview_frames(
    preview: dict[str, Any],
    version_id: UUID,
    timestamps: list[float],
    *,
    max_dimension: int = 1280,
    picture_only: bool = False,
) -> tuple[tuple[MediaInput, ...], dict[str, Any]]:
    """Capture 1–4 crisp high-resolution frames at exact timeline seconds without encoding a full MP4."""
    from app.providers.llm import get_llm_client

    caps = get_llm_client().capabilities
    if not bool(getattr(caps, "supports_tool_result_images", False)):
        return await saved_preview_media([preview], version_id)
    spec = preview["video_spec"]
    bounds = preview["scope"]["source_range_seconds"]
    fps = Fraction(spec["fps"]["num"], spec["fps"]["den"])
    max_frame = max(0, int(spec["duration_frames"]) - 1)
    indices = sorted({
        max(0, min(max_frame, round((ts - float(bounds["start"])) * float(fps))))
        for ts in timestamps[:4]
    })
    request_kwargs = {"frames": indices, "max_dimension": max_dimension}
    if picture_only:
        request_kwargs["picture_only"] = True
    result = (await _preview_request("preview-frames", spec, **request_kwargs)).json()
    if [row["frame"] for row in result["frames"]] != indices:
        raise ScrubTargetError("Renderer returned different microscope frames than requested.")
    raw_frames: list[tuple[bytes, float]] = []
    indexed_frames: list[tuple[bytes, float, int]] = []
    dom_telemetry: list[dict[str, Any]] = []
    media_items: list[MediaInput] = []
    hasher = hashlib.sha256()
    for row in result["frames"]:
        png = base64.b64decode(row["png"], validate=True)
        sec = round(float(bounds["start"]) + float(row["frame"] / fps), 4)
        raw_frames.append((png, sec))
        indexed_frames.append((png, sec, int(row["frame"])))
        if isinstance(row.get("dom_telemetry"), dict):
            dom_telemetry.append({"frame": int(row["frame"]), "seconds": sec, **row["dom_telemetry"]})
        hasher.update(png)
        media_items.append(MediaInput(
            type=MediaInputType.IMAGE,
            mime="image/png",
            caption=f"High-resolution microscope frame at t={sec:g}s (frame {row['frame']}). Check collisions, typography, edges, and framing.",
            data_url="data:image/png;base64," + base64.b64encode(png).decode("ascii"),
        ))
    sampled_seconds = [sec for _, sec in raw_frames]
    evidence: dict[str, Any] = {
        "version_id": str(version_id),
        "windows": [{"window_seconds": bounds, "sample_seconds": sampled_seconds, "audio": result.get("audio") or {}}],
        "window_count": 1,
        "sample_seconds": sampled_seconds,
        "sample_frames": sampled_frame_facts(raw_frames, background=spec["background"]),
        "pixel_checks": pixel_readchecks(indexed_frames, spec, window_start_seconds=float(bounds["start"])),
        **({"dom_telemetry": dom_telemetry} if dom_telemetry else {}),
        "audio_available_to_model": False,
        "sheet_sha256": hasher.hexdigest(),
        "visual_evidence_mode": "microscope_frames",
    }
    return tuple(media_items), evidence


def _clip_peak_offset_ms(
    clip: dict[str, Any],
    source_metas: dict[str, dict[str, Any]] | None = None,
) -> float:
    """Return a clip's measured peak_offset_ms from compiled spec or source snapshot metadata."""
    src = clip.get("source") if isinstance(clip.get("source"), dict) else {}
    acoustics = src.get("acoustics") if isinstance(src.get("acoustics"), dict) else {}
    val = acoustics.get("peak_offset_ms")
    if isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(val) and val >= 0:
        return float(val)
    sid = src.get("snapshot_id")
    if sid and source_metas:
        meta = source_metas.get(str(sid)) or {}
        origin = meta.get("origin") if isinstance(meta.get("origin"), dict) else {}
        for candidate in (meta.get("acoustics"), origin.get("acoustics")):
            if isinstance(candidate, dict):
                mv = candidate.get("peak_offset_ms")
                if isinstance(mv, (int, float)) and not isinstance(mv, bool) and math.isfinite(mv) and mv >= 0:
                    return float(mv)
    return 0.0


def _av_sync_deltas(
    spec: dict[str, Any],
    source_metas: dict[str, dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    """Measure millisecond alignment between visual cut points and nearest music beat / SFX peak."""
    fps_spec = spec.get("fps") or {}
    fps = float(fps_spec.get("num") or 30) / float(fps_spec.get("den") or 1)
    rhythm = spec.get("rhythm") or {}
    beats = sorted(float(b) for b in (rhythm.get("beats_s") or []))
    sfx_times: list[float] = []
    visual_cuts: set[float] = set()
    for track in spec.get("tracks") or []:
        if track.get("kind") == "audio" and track.get("role") in {"effect", "sfx", "foley"}:
            for clip in track.get("clips") or []:
                peak_offset_ms = _clip_peak_offset_ms(clip, source_metas=source_metas)
                sfx_peak_s = round(float(clip["start_frame"]) / fps + peak_offset_ms / 1000.0, 4)
                sfx_times.append(sfx_peak_s)
        elif track.get("kind") == "visual" and track.get("role") in {"main", "title", "overlay"}:
            for clip in track.get("clips") or []:
                sf = int(clip.get("start_frame", 0))
                if sf > 0:
                    visual_cuts.add(round(sf / fps, 4))
    sfx_times.sort()
    if not visual_cuts or (not beats and not sfx_times):
        return []

    def _nearest(pts: list[float], target: float) -> tuple[float, int] | None:
        if not pts:
            return None
        best = min(pts, key=lambda p: abs(p - target))
        return best, round((target - best) * 1000)

    deltas: list[dict[str, Any]] = []
    for cut_s in sorted(visual_cuts)[:16]:
        entry: dict[str, Any] = {"cut_seconds": cut_s}
        nb = _nearest(beats, cut_s)
        if nb is not None:
            entry["nearest_beat_seconds"] = nb[0]
            entry["beat_delta_ms"] = nb[1]
            if abs(nb[1]) > 85:
                entry["off_beat"] = True
        ns = _nearest(sfx_times, cut_s)
        if ns is not None and abs(ns[1]) <= 350:
            entry["nearest_sfx_seconds"] = ns[0]
            entry["sfx_delta_ms"] = ns[1]
        deltas.append(entry)
    return deltas


def _macro_craft_diagnostics(
    content: CompositionContent,
    spec: dict[str, Any],
    source_metas: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Honest, deterministic macro pacing, layout diversity, FX visibility, and framing facts."""
    fps_spec = spec.get("fps") or {}
    fps = float(fps_spec.get("num") or 30) / float(fps_spec.get("den") or 1)
    dur_frames = int(spec.get("duration_frames") or 0)
    dur_s = dur_frames / fps if fps > 0 else 0.0
    width = float(spec.get("width") or 1920)
    height = float(spec.get("height") or 1080)

    # 1. Per-2s visual cut/start density curve
    buckets: dict[int, int] = {}
    visual_clips_spec: list[dict[str, Any]] = []
    for track in spec.get("tracks") or []:
        if track.get("kind") != "visual":
            continue
        for clip in track.get("clips") or []:
            visual_clips_spec.append(clip)
            s_sec = float(clip.get("start_frame", 0)) / fps if fps > 0 else 0.0
            b = int(s_sec // 2.0) * 2
            buckets[b] = buckets.get(b, 0) + 1
    pacing_by_window = [
        {
            "window_s": f"{b}-{min(round(dur_s, 1), b + 2):g}s",
            "visual_starts": buckets.get(b, 0),
            "starts_per_sec": round(buckets.get(b, 0) / max(0.5, min(2.0, dur_s - b)), 2),
        }
        for b in range(0, max(2, int(math.ceil(dur_s))), 2)
    ]

    # 2. Detect consecutive text clips sharing near-identical box & background template (PPT lower-third monotony)
    text_clips: list[tuple[int, str, tuple[float, float, float, float, str | None, str | None]]] = []
    for clip in visual_clips_spec:
        obj = clip.get("object") or {}
        if obj.get("kind") != "text":
            continue
        lay = obj.get("layout") or {}
        sty = obj.get("style") or {}
        sig = (
            round(float(lay.get("x", 0.0)) / max(1.0, width), 2),
            round(float(lay.get("y", 0.0)) / max(1.0, height), 2),
            round(float(lay.get("width", 0.0)) / max(1.0, width), 1),
            round(float(lay.get("height", 0.0)) / max(1.0, height), 2),
            sty.get("background"),
            sty.get("background_mode"),
        )
        text_clips.append((int(clip.get("start_frame", 0)), str(clip.get("clip_id", "")), sig))
    text_clips.sort(key=lambda item: item[0])
    max_repeat_run = 0
    repeat_sample_ids: list[str] = []
    cur_sig = None
    cur_ids: list[str] = []
    for _, cid, sig in text_clips:
        if cur_sig is not None and (
            abs(sig[0] - cur_sig[0]) <= 0.03
            and abs(sig[1] - cur_sig[1]) <= 0.03
            and abs(sig[3] - cur_sig[3]) <= 0.04
            and sig[4] == cur_sig[4]
        ):
            cur_ids.append(cid)
        else:
            if len(cur_ids) > max_repeat_run:
                max_repeat_run = len(cur_ids)
                repeat_sample_ids = cur_ids[:6]
            cur_sig = sig
            cur_ids = [cid]
    if len(cur_ids) > max_repeat_run:
        max_repeat_run = len(cur_ids)
        repeat_sample_ids = cur_ids[:6]

    # 3. FX visibility (static visual_fx + fx.* keyframe pulses with peak & active frames)
    fx_visibility: list[dict[str, Any]] = []
    advanced_primitives: set[str] = set()
    for clip in visual_clips_spec:
        cid = str(clip.get("clip_id", ""))
        sf = int(clip.get("start_frame", 0))
        ef = int(clip.get("end_frame", sf))
        obj = clip.get("object") or {}
        vfx = obj.get("visual_fx")
        if isinstance(vfx, dict):
            active_static = {k: v for k, v in vfx.items() if v not in (None, 0, 0.0, False)}
            if active_static:
                fx_visibility.append({
                    "clip_id": cid,
                    "start_s": round(sf / fps, 2) if fps > 0 else 0.0,
                    "duration_frames": max(1, ef - sf),
                    "static_fx": active_static,
                })
        for anim in clip.get("animations") or []:
            prop = str(anim.get("property", ""))
            if not prop.startswith("fx."):
                continue
            kfs = sorted(anim.get("keyframes") or [], key=lambda k: int(k.get("at", 0)))
            vals = [float(k["value"]) for k in kfs if isinstance(k.get("value"), (int, float))]
            if not vals:
                continue
            peak = max(abs(v) for v in vals)
            active_frames = 0
            for idx, kf in enumerate(kfs):
                v = float(kf.get("value", 0.0)) if isinstance(kf.get("value"), (int, float)) else 0.0
                if abs(v) > 1e-4:
                    next_at = int(kfs[idx + 1]["at"]) if idx + 1 < len(kfs) else max(1, ef - sf)
                    active_frames += max(1, next_at - int(kf.get("at", 0)))
            fx_visibility.append({
                "clip_id": cid,
                "start_s": round(sf / fps, 2) if fps > 0 else 0.0,
                "property": prop,
                "peak": round(peak, 3),
                "active_frames": active_frames,
            })
        prims = clip.get("primitives") or {}
        if isinstance(prims, dict):
            for pk, pv in prims.items():
                if pv is not None:
                    kind_label = pv.get("kind") if isinstance(pv, dict) and pv.get("kind") else pk
                    advanced_primitives.add(f"{pk}:{kind_label}")
        if obj.get("kind") == "program":
            advanced_primitives.add("program:html")

    # 4. Opening music energy & portrait-in-landscape cover crop facts (when source metadata is supplied)
    opening_music_energy: dict[str, Any] | None = None
    portrait_cover_crops: list[dict[str, Any]] = []
    if source_metas:
        rate = content.settings.timebase
        for track in content.timeline.tracks:
            if track.kind == "audio" and track.role == "music" and opening_music_energy is None:
                for clip in track.clips:
                    if not clip.source:
                        continue
                    meta = source_metas.get(str(clip.source.snapshot_id)) or {}
                    prof = meta.get("audio_profile")
                    if not isinstance(prof, dict) or not prof.get("sections"):
                        continue
                    src_start_s = (clip.source.source_range.start / 90000.0) if clip.source.source_range else 0.0
                    opening_end_s = src_start_s + 3.0
                    energies = [
                        str(sec.get("energy"))
                        for sec in prof["sections"]
                        if float(sec.get("end", 0.0)) > src_start_s and float(sec.get("start", 0.0)) < opening_end_s
                    ]
                    first_high = next(
                        (float(sec["start"]) for sec in prof["sections"] if sec.get("energy") == "high"),
                        None,
                    )
                    opening_music_energy = {
                        "music_source_start_s": round(src_start_s, 2),
                        "opening_0_3s_energies": list(dict.fromkeys(energies)),
                        **({"first_high_energy_source_s": round(first_high, 2)} if first_high is not None else {}),
                    }
                    break
            elif track.kind == "visual":
                for clip in track.clips:
                    if clip.object.kind != "image" or not clip.source:
                        continue
                    if clip.object.fit != "cover" or clip.object.crop is not None:
                        continue
                    lay = clip.object.layout
                    if lay.width <= lay.height * 1.15:
                        continue
                    meta = source_metas.get(str(clip.source.snapshot_id)) or {}
                    mw = meta.get("width") or (meta.get("media") or {}).get("width")
                    mh = meta.get("height") or (meta.get("media") or {}).get("height")
                    if mw and mh and float(mh) > float(mw) * 1.15:
                        portrait_cover_crops.append({
                            "clip_id": clip.clip_id,
                            "start_s": round(clip.range.start / rate, 2),
                            "source_dimensions": [int(mw), int(mh)],
                            "note": "Portrait image in landscape fit='cover' with no crop — vertical center crop may clip upper subject/head.",
                        })

    out: dict[str, Any] = {
        "pacing_by_window": pacing_by_window,
        "max_repeated_text_template_run": max_repeat_run,
        **({"repeated_text_template_clip_ids": repeat_sample_ids} if max_repeat_run >= 4 else {}),
        **({"fx_visibility": fx_visibility[:16]} if fx_visibility else {}),
        **({"advanced_primitives_used": sorted(advanced_primitives)} if advanced_primitives else {}),
        **({"opening_music_energy": opening_music_energy} if opening_music_energy else {}),
        **({"portrait_cover_crops": portrait_cover_crops[:8]} if portrait_cover_crops else {}),
    }
    return out


_HIGH_FREQ_UI_CATEGORIES = frozenset({"select", "notify", "pop", "callout"})
_AMBIENCE_CATEGORIES = frozenset({"ambience", "atmosphere", "room_tone"})


def _audio_health_diagnostics(
    content: CompositionContent,
    spec: dict[str, Any],
    source_metas: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Deterministic Track A audio palette, density, brightness, clustering, and peak-sync health."""
    from app.editing.catalog import SOUND_RECIPE_CATALOG

    fps_spec = spec.get("fps") or {}
    fps = float(fps_spec.get("num") or 30) / float(fps_spec.get("den") or 1)
    dur_frames = int(spec.get("duration_frames") or 0)
    dur_s = dur_frames / fps if fps > 0 else 0.0

    # Gather visual cuts from spec for peak-alignment checks.
    visual_cuts: list[float] = []
    for track in spec.get("tracks") or []:
        if track.get("kind") == "visual" and track.get("role") in {"main", "title", "overlay"}:
            for clip in track.get("clips") or []:
                sf = int(clip.get("start_frame", 0))
                if sf > 0 and fps > 0:
                    visual_cuts.append(round(sf / fps, 4))
    visual_cuts = sorted(set(visual_cuts))

    # Build quick lookup from spec clips for start_frame/acoustics consistency.
    spec_audio_clips: dict[str, dict[str, Any]] = {}
    for track in spec.get("tracks") or []:
        if track.get("kind") == "audio":
            for sc in track.get("clips") or []:
                cid = sc.get("clip_id")
                if cid:
                    spec_audio_clips[str(cid)] = sc

    dialogue_count = 0
    music_count = 0
    ambience_count = 0
    foley_count = 0
    sfx_count = 0
    sfx_events: list[dict[str, Any]] = []
    music_clips_summary: list[dict[str, Any]] = []
    vacuum_windows_summary: list[dict[str, Any]] = []
    rate = float(content.settings.timebase or 90000)

    for track in content.timeline.tracks:
        if track.kind != "audio":
            continue
        role = str(track.role or "").lower()
        for clip in track.clips:
            if role in {"dialogue", "speech", "voice"}:
                dialogue_count += 1
                continue
            if role == "music":
                music_count += 1
                obj = clip.object
                vacs = list(getattr(obj, "vacuum_windows", None) or [])
                for w in vacs:
                    vacuum_windows_summary.append({
                        "clip_id": str(clip.clip_id),
                        "start_s": round(float(w.start_s), 3),
                        "end_s": round(float(w.end_s), 3),
                        "mode": str(w.mode),
                    })
                sid = str(clip.source.snapshot_id) if clip.source else ""
                m_meta = (source_metas or {}).get(sid) or {}
                m_origin = m_meta.get("origin") if isinstance(m_meta.get("origin"), dict) else {}
                music_clips_summary.append({
                    "clip_id": str(clip.clip_id),
                    "start_s": round(clip.range.start / rate, 2),
                    "end_s": round(clip.range.end / rate, 2),
                    "gain_db": round(float(getattr(obj, "gain_db", 0.0)), 1),
                    "duck_mode": getattr(obj, "duck_mode", None) or "auto",
                    "arranged_stems": m_origin.get("kind") == "arranged_music" or bool(m_meta.get("arrangement")),
                    "vacuum_windows_count": len(vacs),
                })
                continue

            cid = str(clip.clip_id)
            sc = spec_audio_clips.get(cid) or {}
            sid = str(clip.source.snapshot_id) if clip.source else ""
            meta = (source_metas or {}).get(sid) or {}
            origin = meta.get("origin") if isinstance(meta.get("origin"), dict) else {}
            sound_recipe = meta.get("sound_recipe") if isinstance(meta.get("sound_recipe"), dict) else {}
            spec_src = sc.get("source") if isinstance(sc.get("source"), dict) else {}
            acoustics: dict[str, Any] = {}
            for cand in (origin.get("acoustics"), meta.get("acoustics"), spec_src.get("acoustics")):
                if isinstance(cand, dict):
                    acoustics.update(cand)

            recipe_id = str(
                origin.get("recipe_id")
                or sound_recipe.get("recipe_id")
                or spec_src.get("recipe_id")
                or ""
            ).removeprefix("dsp_")
            recipe_meta = SOUND_RECIPE_CATALOG.get(recipe_id) or {}
            recipe_category = str(
                origin.get("category")
                or meta.get("category")
                or recipe_meta.get("category")
                or ""
            ).lower()
            origin_kind = str(origin.get("kind") or "").lower()
            slug = str(origin.get("slug") or "").lower()

            if role == "ambience" or recipe_category in _AMBIENCE_CATEGORIES or origin_kind == "ambience":
                ambience_count += 1
                continue

            is_foley = (
                role == "foley"
                or origin_kind == "library_sfx"
                or str(meta.get("engine_kind") or "").lower() == "sample"
                or slug.startswith("foley_")
            )
            if is_foley:
                foley_count += 1
            else:
                sfx_count += 1

            start_s = (
                round(float(sc["start_frame"]) / fps, 4)
                if "start_frame" in sc and fps > 0
                else round(float(clip.range.start) / rate, 4)
            )
            raw_peak_ms = acoustics.get("peak_offset_ms")
            peak_offset_ms = (
                float(raw_peak_ms)
                if isinstance(raw_peak_ms, (int, float)) and not isinstance(raw_peak_ms, bool) and math.isfinite(raw_peak_ms) and raw_peak_ms >= 0
                else 0.0
            )
            peak_s = round(start_s + peak_offset_ms / 1000.0, 4)
            raw_bright = acoustics.get("bright_ratio")
            bright_ratio = (
                float(raw_bright)
                if isinstance(raw_bright, (int, float)) and not isinstance(raw_bright, bool) and math.isfinite(raw_bright)
                else None
            )
            sync_cue = str(acoustics.get("sync_cue") or recipe_meta.get("sync_cue") or "").lower()
            is_high_freq_ui = bool(
                (bright_ratio is not None and bright_ratio >= 0.45)
                or recipe_category in _HIGH_FREQ_UI_CATEGORIES
            )
            ident_blob = f"{recipe_id} {slug} {recipe_category}".lower()
            is_typing = any(tok in ident_blob for tok in ("typing", "keystroke", "typewriter", "keyboard"))
            sfx_events.append({
                "clip_id": cid,
                "start_s": start_s,
                "peak_offset_ms": peak_offset_ms,
                "peak_s": peak_s,
                "sync_cue": sync_cue,
                "is_high_freq_ui": is_high_freq_ui,
                "is_typing": is_typing,
            })

    total_sfx = sfx_count + foley_count
    sfx_per_10s = round(total_sfx / (dur_s / 10.0), 2) if dur_s > 0 else 0.0
    sfx_oversaturated = bool(dialogue_count > 0 and dur_s >= 10.0 and sfx_per_10s > 2.5)

    sfx_events.sort(key=lambda e: (e["peak_s"], e["start_s"], e["clip_id"]))
    high_freq_ui_count = sum(1 for e in sfx_events if e["is_high_freq_ui"])
    high_freq_ui_ratio = round(high_freq_ui_count / total_sfx, 3) if total_sfx > 0 else 0.0
    max_consecutive_high_freq_ui = 0
    cur_run = 0
    for e in sfx_events:
        if e["is_high_freq_ui"]:
            cur_run += 1
            if cur_run > max_consecutive_high_freq_ui:
                max_consecutive_high_freq_ui = cur_run
        else:
            cur_run = 0
    high_freq_ui_overload = bool(
        total_sfx >= 4 and (high_freq_ui_ratio > 0.35 or max_consecutive_high_freq_ui >= 3)
    )

    synthetic_ratio = round(sfx_count / max(1, total_sfx), 3)
    all_synthetic_palette = bool(sfx_count >= 8 and foley_count == 0)

    non_typing_peaks = [e["peak_s"] for e in sfx_events if not e["is_typing"]]
    sfx_cluster_collisions = sum(
        1 for i in range(1, len(non_typing_peaks)) if (non_typing_peaks[i] - non_typing_peaks[i - 1]) < 0.30
    )

    sfx_peak_misaligned: list[dict[str, Any]] = []
    if visual_cuts:
        for e in sfx_events:
            if e["peak_offset_ms"] < 200.0:
                continue
            if e["sync_cue"] not in {"", "energy_peak", "end_peak"}:
                continue
            nearest_cut = min(visual_cuts, key=lambda c: abs(e["start_s"] - c))
            if abs(e["start_s"] - nearest_cut) <= 0.10:
                peak_after_cut_ms = round((e["peak_s"] - nearest_cut) * 1000.0, 1)
                if peak_after_cut_ms >= 200.0:
                    sfx_peak_misaligned.append({
                        "clip_id": e["clip_id"],
                        "start_s": round(e["start_s"], 3),
                        "peak_s": round(e["peak_s"], 3),
                        "nearest_cut_s": round(nearest_cut, 3),
                        "peak_after_cut_ms": peak_after_cut_ms,
                    })

    warnings: list[str] = []
    if sfx_oversaturated:
        warnings.append("sfx_oversaturated")
    if high_freq_ui_overload:
        warnings.append("high_freq_ui_overload")
    if all_synthetic_palette:
        warnings.append("all_synthetic_palette")
    if sfx_peak_misaligned:
        warnings.append("sfx_peak_misaligned")
    if sfx_cluster_collisions > 0:
        warnings.append("sfx_cluster_collisions")

    return {
        "dialogue_count": dialogue_count,
        "music_count": music_count,
        "ambience_count": ambience_count,
        "foley_count": foley_count,
        "sfx_count": sfx_count,
        "sfx_per_10s": sfx_per_10s,
        "sfx_oversaturated": sfx_oversaturated,
        "high_freq_ui_ratio": high_freq_ui_ratio,
        "max_consecutive_high_freq_ui": max_consecutive_high_freq_ui,
        "high_freq_ui_overload": high_freq_ui_overload,
        "synthetic_ratio": synthetic_ratio,
        "all_synthetic_palette": all_synthetic_palette,
        "sfx_cluster_collisions": sfx_cluster_collisions,
        "sfx_peak_misaligned": sfx_peak_misaligned,
        "vacuum_windows_count": len(vacuum_windows_summary),
        **({"vacuum_windows": vacuum_windows_summary[:16]} if vacuum_windows_summary else {}),
        **({"music_clips": music_clips_summary[:8]} if music_clips_summary else {}),
        "warnings": warnings,
    }


def composition_diagnostics(
    content: CompositionContent,
    spec: dict[str, Any],
    *,
    source_metas: dict[str, dict[str, Any]] | None = None,
    pixel_checks: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Pure deterministic visual/audio/compositing facts handed directly to the main model and Director Reviewer."""
    layout_checks = _layout_checks(spec)
    clip_counts: dict[str, int] = {}
    sfx_count = 0
    music_count = 0
    dialogue_count = 0
    has_color_grade = content.settings.color_grade is not None
    has_post_process = content.settings.post_process is not None
    optics_active = _grade_has_optics(content.settings.color_grade) or _grade_has_optics(content.settings.post_process)
    has_adjustment_layer = False
    mask_count = 0
    track_matte_count = 0

    for track in content.timeline.tracks:
        for clip in track.clips:
            kind = clip.object.kind
            clip_counts[kind] = clip_counts.get(kind, 0) + 1
            if track.kind == "audio":
                if track.role in ("effect", "sfx", "foley"):
                    sfx_count += 1
                elif track.role == "music":
                    music_count += 1
                elif track.role in ("dialogue", "speech", "voice"):
                    dialogue_count += 1
            else:
                if kind == "adjustment":
                    has_adjustment_layer = True
                grade = getattr(clip.object, "color_grade", None)
                if grade is not None:
                    has_color_grade = True
                    if _grade_has_optics(grade):
                        optics_active = True
                mask = getattr(clip.object, "mask", None)
                prim_mask = (clip.primitives or {}).get("mask") if isinstance(clip.primitives, dict) else None
                if mask is not None or prim_mask is not None:
                    mask_count += 1
                    if mask is not None and getattr(mask, "shape", None) == "matte":
                        track_matte_count += 1

    av_sync = _av_sync_deltas(spec, source_metas=source_metas)
    audio_health = _audio_health_diagnostics(content, spec, source_metas=source_metas)
    rhythm = spec.get("rhythm") or {}
    rhythm_summary = {
        "has_rhythm": bool(rhythm),
        "bpm": rhythm.get("bpm"),
        "beats_count": len(rhythm.get("beats_s") or []),
        "onsets_count": len(rhythm.get("onsets_s") or []),
        "speech_words_count": len(rhythm.get("speech_words") or []),
    }
    macro = _macro_craft_diagnostics(content, spec, source_metas=source_metas)
    anchor_drifts = _track_anchor_drift(content)
    occlusions = _partial_occlusion_checks(content)
    return {
        "layout_checks": layout_checks,
        **({"pixel_checks": list(pixel_checks)} if pixel_checks is not None else {}),
        "rhythm_summary": rhythm_summary,
        "audio_health": audio_health,
        **({"av_sync_deltas": av_sync} if av_sync else {}),
        **({"track_anchor_drift": anchor_drifts} if anchor_drifts else {}),
        **({"partial_occlusion": occlusions} if occlusions else {}),
        "clip_counts": clip_counts,
        "transition_count": len(content.timeline.transitions),
        "sfx_count": sfx_count,
        "music_count": music_count,
        "dialogue_count": dialogue_count,
        "has_color_grade_or_optics": has_color_grade or has_post_process or optics_active,
        "has_post_process": has_post_process,
        "optics_active": optics_active,
        "has_adjustment_layer": has_adjustment_layer,
        "mask_count": mask_count,
        "track_matte_count": track_matte_count,
        **macro,
    }


def _track_anchor_drift(content) -> list[dict[str, Any]]:
    """Flag unintended small coordinate jitter (8-60px) across sequential matching titles on the same track."""
    findings: list[dict[str, Any]] = []
    for track in content.timeline.tracks:
        if track.kind != "visual" or track.role not in {"title", "caption"}:
            continue
        groups: dict[tuple[Any, ...], list[tuple[str, float, float]]] = {}
        for clip in track.clips:
            obj = clip.object
            if obj.kind != "text" or getattr(obj, "layout", None) is None:
                continue
            style = getattr(obj, "style", None)
            key = (
                getattr(style, "font_id", None),
                round(float(getattr(style, "font_size", 0) or 0), 1),
                getattr(style, "align", None),
            )
            groups.setdefault(key, []).append((clip.clip_id, float(obj.layout.x), float(obj.layout.y)))
        for entries in groups.values():
            if len(entries) < 3:
                continue
            xs = [x for _, x, _ in entries]
            ys = [y for _, _, y in entries]
            dx = max(xs) - min(xs)
            dy = max(ys) - min(ys)
            if (8.0 <= dx <= 60.0) or (8.0 <= dy <= 60.0):
                findings.append({
                    "track_id": track.track_id,
                    "clip_ids": [cid for cid, _, _ in entries],
                    **({"x_range_px": [round(min(xs), 1), round(max(xs), 1)]} if 8.0 <= dx <= 60.0 else {}),
                    **({"y_range_px": [round(min(ys), 1), round(max(ys), 1)]} if 8.0 <= dy <= 60.0 else {}),
                })
    return findings


def _partial_occlusion_checks(content) -> list[dict[str, Any]]:
    """Flag small overlay elements partially clipped (15%-95%) by a larger overlay on a higher track."""
    canvas_area = float(max(1, content.settings.width * content.settings.height))
    overlays: list[tuple[int, str, int, int, float, float, float, float]] = []
    for track in content.timeline.tracks:
        if track.kind != "visual" or track.role != "overlay":
            continue
        for clip in track.clips:
            obj = clip.object
            if obj.kind not in {"image", "video", "shape"} or getattr(obj, "layout", None) is None:
                continue
            lb = obj.layout
            if lb.width <= 0 or lb.height <= 0:
                continue
            overlays.append((
                track.order,
                clip.clip_id,
                clip.range.start,
                clip.range.end,
                float(lb.x),
                float(lb.y),
                float(lb.x + lb.width),
                float(lb.y + lb.height),
            ))
    findings: list[dict[str, Any]] = []
    for i, (ord_a, cid_a, s_a, e_a, x1_a, y1_a, x2_a, y2_a) in enumerate(overlays):
        area_a = (x2_a - x1_a) * (y2_a - y1_a)
        if area_a <= 0 or (area_a / canvas_area) > 0.18:
            continue
        for j, (ord_b, cid_b, s_b, e_b, x1_b, y1_b, x2_b, y2_b) in enumerate(overlays):
            if i == j or ord_b <= ord_a:
                continue
            if e_a <= s_b or e_b <= s_a:
                continue
            area_b = (x2_b - x1_b) * (y2_b - y1_b)
            if area_b <= area_a * 1.5:
                continue
            ix = max(0.0, min(x2_a, x2_b) - max(x1_a, x1_b))
            iy = max(0.0, min(y2_a, y2_b) - max(y1_a, y1_b))
            frac = (ix * iy) / area_a
            if 0.15 <= frac <= 0.95:
                findings.append({
                    "clip_id": cid_a,
                    "track_order": ord_a,
                    "occluded_by": cid_b,
                    "occluder_order": ord_b,
                    "occluded_pct": round(frac * 100.0, 1),
                    "start_seconds": round(max(s_a, s_b) / content.settings.timebase, 2),
                })
                break
    return findings[:8]


def _is_cjk_char(ch: str) -> bool:
    code = ord(ch)
    return (
        0x4E00 <= code <= 0x9FFF
        or 0x3400 <= code <= 0x4DBF
        or 0x3000 <= code <= 0x303F
        or 0x3040 <= code <= 0x30FF
        or 0xAC00 <= code <= 0xD7AF
        or 0xFF00 <= code <= 0xFFEF
    )


def _text_box_overflow_check(clip: dict[str, Any]) -> dict[str, Any] | None:
    obj = clip.get("object") or {}
    if obj.get("kind") != "text":
        return None
    raw_text = obj.get("text")
    if not isinstance(raw_text, str) or not raw_text.strip():
        return None
    style = obj.get("style") or {}
    font_size = float(style.get("font_size") or 0)
    if font_size <= 0:
        return None
    layout = obj.get("layout") or {}
    box_w = float(layout.get("width") or 0)
    box_h = float(layout.get("height") or 0)
    if box_w <= 0 or box_h <= 0:
        return None

    line_height = float(style.get("line_height") or 1.2)
    letter_spacing_em = float(style.get("letter_spacing") or 0.0)
    secondary_scale = float(style.get("secondary_line_scale") or 1.0)
    bg = style.get("background")
    bg_mode = style.get("background_mode") or "box"
    pad_x, pad_y = 0.0, 0.0
    raw_pad = style.get("background_padding")
    if bg and bg_mode in {"box", "pill"} and isinstance(raw_pad, (list, tuple)) and len(raw_pad) == 2:
        pad_x = max(0.0, float(raw_pad[0]))
        pad_y = max(0.0, float(raw_pad[1]))

    usable_w = max(font_size, box_w - 2.0 * pad_x)
    paragraphs = raw_text.splitlines() or [""]
    total_height = 2.0 * pad_y
    for idx, para in enumerate(paragraphs):
        eff_size = font_size * secondary_scale if idx > 0 else font_size
        eff_spacing = max(0.0, letter_spacing_em) * eff_size
        if not para:
            lines = 1
        else:
            para_width = 0.0
            for ch in para:
                if _is_cjk_char(ch):
                    para_width += eff_size * 1.0 + eff_spacing
                elif ch.isspace():
                    para_width += eff_size * 0.30 + eff_spacing
                else:
                    para_width += eff_size * 0.58 + eff_spacing
            lines = max(1, math.ceil(para_width / usable_w))
        total_height += lines * eff_size * line_height

    if total_height > box_h * 1.15:
        return {
            "kind": "text_box_overflow",
            "clip_id": clip["clip_id"],
            "frames": [clip["start_frame"], clip["end_frame"]],
            "estimated_height_px": round(total_height, 1),
            "box_height_px": round(box_h, 1),
            "hint": (
                f"Estimated text height ({round(total_height, 1)}px) exceeds box height ({round(box_h, 1)}px). "
                "Increase layout height/width, tighten copy, or reduce font_size."
            ),
        }
    return None


def _layout_checks(spec):
    """Compare native static layout boxes in their visible half-open frame windows."""
    from app.editing.safe_zones import resolve_safe_zone

    checks, texts, cards = [], [], []
    transitions = spec.get("transitions") or []
    portrait = spec["height"] > spec["width"]
    safe_margins = resolve_safe_zone(spec.get("safe_zone_profile"), portrait=portrait)

    def _check_portrait_safe_zone(cid, start, end, bounds):
        if not portrait or not safe_margins.has_feed_chrome:
            return
        left, top, right, bottom = bounds
        zones = []
        if top < spec["height"] * safe_margins.top_ratio:
            zones.append("top_ui_bar")
        if bottom > spec["height"] * (1.0 - safe_margins.bottom_ratio):
            zones.append("bottom_feed_ui")
        if (
            right > spec["width"] * (1.0 - safe_margins.right_ratio)
            and bottom > spec["height"] * safe_margins.right_rail_start_y_ratio
        ):
            zones.append("right_action_rail")
        if zones:
            checks.append({
                "kind": "feed_safe_zone",
                "clip_id": cid,
                "zones": zones,
                "frames": [start, end],
                "bbox": bounds,
            })

    min_overlap = min(16.0, max(1.0, min(spec["width"], spec["height"]) * 0.02))
    for track in spec.get("tracks", []):
        track_role = track.get("role")
        for clip in track["clips"]:
            obj = clip["object"]
            if obj.get("opacity") == 0:
                continue
            mask = obj.get("mask")
            if obj["kind"] in {"video", "image"} and isinstance(mask, dict):
                mshape = mask.get("shape")
                msize = mask.get("size")
                box0 = obj.get("layout") or {}
                w0, h0 = box0.get("width", 0), box0.get("height", 0)
                has_mask_anim = any(
                    a.get("property") in {"mask.size", "mask.progress"}
                    for a in (clip.get("animations") or [])
                )
                if (
                    mshape in {"circle", "ellipse"}
                    and not has_mask_anim
                    and w0 >= spec["width"] * 0.9
                    and h0 >= spec["height"] * 0.9
                    and isinstance(msize, (list, tuple))
                    and len(msize) == 2
                    and (msize[0] < 0.75 or msize[1] < 0.75)
                ):
                    checks.append({
                        "kind": "fullscreen_hole_mask",
                        "clip_id": clip["clip_id"],
                        "frames": [clip["start_frame"], clip["end_frame"]],
                        "mask_size": list(msize),
                        "hint": (
                            "Small circle/ellipse mask on a fullscreen clip punches a hole instead of scaling the subject into a PiP. "
                            "Shrink the clip box to a square PiP (e.g. width='44%', height='24.75%' on 9:16) with fit='cover' and head/shoulder crop, "
                            "then apply corner_radius=500 or mask={shape:'circle', center:[0.5,0.5], size:[1.0,1.0]}."
                        ),
                    })
            if obj["kind"] not in {"text", "shape", "image"}:
                continue
            box, tr = obj["layout"], obj.get("transform", {})
            x, y, w, h = (box[k] for k in ("x", "y", "width", "height"))
            angle, scale = math.radians(tr.get("rotation", 0)), tr.get("scale", 1)
            c, s = math.cos(angle)*scale, math.sin(angle)*scale
            ox, oy = (w/2, h/2) if tr.get("origin", "center") == "center" else (0, 0)
            corners = [(x+tr.get("x", 0)+ox+c*(i-ox)-s*(j-oy), y+tr.get("y", 0)+oy+s*(i-ox)+c*(j-oy))
                       for i in (0, w) for j in (0, h)]
            xs, ys = zip(*corners)
            bounds = left, top, right, bottom = min(xs), min(ys), max(xs), max(ys)
            cid, start, end = clip["clip_id"], clip["start_frame"], clip["end_frame"]
            if obj["kind"] == "image":
                if (w, h) != (spec["width"], spec["height"]) and (w * h) < (spec["width"] * spec["height"] * 0.85):
                    cards.append((cid, start, end, bounds))
                    _check_portrait_safe_zone(cid, start, end, bounds)
                continue
            if (w, h) != (spec["width"], spec["height"]) and (
                left < 0 or top < 0 or right > spec["width"] or bottom > spec["height"]
            ):
                checks.append({"kind":"out_of_bounds", "clip_id":cid, "frames":[start,end], "bbox":bounds})
            if obj["kind"] == "text":
                _check_portrait_safe_zone(cid, start, end, bounds)
                overflow = _text_box_overflow_check(clip)
                if overflow is not None:
                    checks.append(overflow)
                for other, lo, hi, (l,t,r,b), _ in texts:
                    a, z = max(start,lo), min(end,hi)
                    ix = min(right, r) - max(left, l)
                    iy = min(bottom, b) - max(top, t)
                    if a < z and ix > min_overlap and iy > min_overlap and not any(
                        {other, cid} == {tr["from_clip_id"], tr["to_clip_id"]}
                        and tr["start_frame"] <= a and z <= tr["end_frame"] for tr in transitions
                    ):
                        checks.append({"kind":"overlap", "clip_ids":[other,cid], "frames":[a,z]})
                texts.append((cid, start, end, bounds, track_role))
    for tid, tstart, tend, (tl, tt, tr_, tb), trole in texts:
        # Spoken captions naturally float over footage, UI, and cards; judge their readability on pixels, not box overlap.
        if trole == "caption":
            continue
        for cid, cstart, cend, (cl, ct, cr, cb) in cards:
            a, z = max(tstart, cstart), min(tend, cend)
            ix = min(tr_, cr) - max(tl, cl)
            iy = min(tb, cb) - max(tt, ct)
            if a < z and ix > min_overlap and iy > min_overlap:
                checks.append({"kind": "text_over_card", "clip_ids": [tid, cid], "frames": [a, z]})
    return checks


async def save_playback(preview, version_id, prefix, *, video_bytes: bytes | None = None):
    from botocore.exceptions import BotoCoreError, ClientError
    from app.providers import storage

    video = video_bytes if video_bytes else await render_preview(preview["video_spec"])
    if not video:
        raise ScrubTargetError("The renderer returned an empty playback clip.")
    key = f"{prefix}/{version_id}/{hashlib.sha256(video).hexdigest()}.mp4"
    try:
        await storage.save(key, video, content_type="video/mp4")
    except (BotoCoreError, ClientError, OSError) as exc:
        raise ScrubTargetError("Could not save the rendered range for playback.") from exc
    return storage.public_url(key)
