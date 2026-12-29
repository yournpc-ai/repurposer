"""Independent review of one pinned preview or a delivered Output's own bytes."""
from __future__ import annotations

import asyncio
import base64
import hashlib
import io
import json
import math
import os
import re
import shutil
import subprocess
import tempfile
from collections import Counter, defaultdict
from collections.abc import Iterator, Sequence
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from fractions import Fraction
from pathlib import Path
from statistics import median
from time import perf_counter_ns
from typing import Any, Literal
from uuid import UUID

import av
from botocore.exceptions import BotoCoreError, ClientError
from PIL import Image
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import case, cast, func, select, update
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.schemas import CompareVideoFramesArgs, MediaInput, MediaInputType, ReviewVideoArgs
from app.models.tables import (
    Composition,
    CompositionVersion,
    Conversation,
    Message,
    Output,
    Project,
    SourceSnapshot,
)
from app.providers import storage
from app.providers.llm.base import LLMError
from app.tools.video.contact_sheet import (
    SheetPage,
    build_comparison_sheet,
    build_contact_sheets,
    sheet_sample,
)
from app.tools.video.output_checks import (
    OUTPUT_CHECKER_VERSION,
    FrameSample,
    OutputInspection,
    inspect_output_media,
)
from app.tools.video.review_style import (
    StyleComparison, append_references, assessed_styles, load_references,
)
from app.tools.video.review_evidence import (
    attachment_facts,
    execution_map,
    focus_times,
    review_requirements,
    source_pins,
)

_MAX_SCENE_FRAMES = 16
_MOTION_SAMPLES_PER_SECOND = 2
_FRAME_LONG_EDGE = 1280
_REVIEW_SCHEMA_VERSION = 6
REVIEW_VIDEO_MAX_BYTES = 12 * 1024 * 1024
REVIEW_VIDEO_MAX_DURATION_SECONDS = 300.0


class ReviewError(ValueError):
    """An honest review refusal (wrong identity, undelivered or undecodable)."""


class ReviewAttemptFailed(ReviewError):
    """The reviewer exhausted its bounded repair without a legal report."""

    def __init__(self, *, previous_report: dict[str, Any] | None) -> None:
        super().__init__("the reviewer did not produce a valid content report")
        self.previous_report = previous_report


class ReviewFinding(BaseModel):
    model_config = ConfigDict(extra="forbid")

    @model_validator(mode="before")
    @classmethod
    def _normalize_observed_aliases(cls, data: Any) -> Any:
        """Accept only witnessed synonyms; server-owned facts stay server-owned."""
        if not isinstance(data, dict):
            return data
        data = dict(data)
        for alias, canonical in (
            ("type", "kind"),
            ("observed_issue", "observed"),
            ("visual_evidence", "evidence"),
            ("smallest_useful_change", "suggestion"),
        ):
            if alias in data and data.get(canonical) is None:
                data[canonical] = data.pop(alias)
        # These frequently echoed values never override decoded/spec facts.
        data.pop("actual_time_seconds", None)
        data.pop("scene_id", None)
        return data

    kind: Literal["observed_issue", "aesthetic_suggestion"]
    category: Literal["correctness", "commitment", "upgrade", "preference", "unknown"] | None = None
    channel: Literal["pixels", "video", "audio", "signal", "word_axis", "timeline"] | None = None
    style_id: str | None = Field(default=None, max_length=8)
    impact: str | None = Field(default=None, max_length=300)
    preserve: str | None = Field(default=None, max_length=300)
    recheck_seconds: tuple[float, float] | None = None
    frame_id: str = Field(min_length=2, max_length=8)
    observed: str = Field(min_length=1, max_length=600)
    requirement: str | None = Field(default=None, max_length=400)
    evidence: str | None = Field(default=None, max_length=600)
    suggestion: str = Field(min_length=1, max_length=400)
    clip_id: str | None = Field(default=None, max_length=100)
    object_id: str | None = Field(default=None, max_length=100)


class ContentReviewAnswer(BaseModel):
    model_config = ConfigDict(extra="forbid")

    @model_validator(mode="before")
    @classmethod
    def _drop_identity_echoes(cls, data: Any) -> Any:
        if not isinstance(data, dict):
            return data
        data = dict(data)
        # The report's identity comes only from the fetched Output. These three
        # known prompt echoes are discarded, not trusted; every other extra
        # field remains a schema error and receives the normal repair feedback.
        for key in ("output_id", "composition_id", "composition_version_id"):
            data.pop(key, None)
        if data.get("findings") is None:
            data["findings"] = []
        return data

    verdict: Literal["ready", "needs_polish", "blocked"] | None = None
    summary: str | None = Field(default=None, max_length=1000)
    findings: list[ReviewFinding] = Field(default=[], max_length=8)
    style_comparisons: list[StyleComparison] = Field(default_factory=list, max_length=6)


@dataclass
class ReviewFrame:
    frame_id: str
    frame: int
    time_seconds: float
    scene_id: str | None
    jpeg: bytes
    digest: str
    storage_key: str | None


def _fps(spec: dict[str, Any]) -> Fraction:
    raw = spec.get("fps") or {}
    fps = Fraction(int(raw.get("num") or 30), int(raw.get("den") or 1))
    if fps <= 0:
        raise ReviewError("the executed video spec has no usable frame rate")
    return fps


def _active_transitions(spec: dict[str, Any], frame: int) -> list[dict[str, Any]]:
    active: list[dict[str, Any]] = []
    for tr in spec.get("transitions") or []:
        t_start = int(tr.get("start_frame") or 0)
        t_end = int(tr.get("end_frame") or 0)
        if t_start <= frame < t_end:
            active.append({
                "kind": tr.get("kind"),
                "start_frame": t_start,
                "end_frame": t_end,
            })
    return active


def _settled_subinterval(
    start: int, stop: int, transitions: list[tuple[int, int]]
) -> tuple[int, int] | None:
    """Return the widest sub-interval of [start, stop) outside transition windows, or None."""
    segments = [(start, stop)]
    for t_start, t_end in transitions:
        next_segments: list[tuple[int, int]] = []
        for s_start, s_stop in segments:
            if t_end <= s_start or t_start >= s_stop:
                next_segments.append((s_start, s_stop))
            else:
                if s_start < t_start:
                    next_segments.append((s_start, t_start))
                if t_end < s_stop:
                    next_segments.append((t_end, s_stop))
        segments = next_segments
        if not segments:
            return None
    return max(segments, key=lambda seg: seg[1] - seg[0])


def _visual_targets(spec: dict[str, Any]) -> list[tuple[Fraction, str | None]]:
    """Sample each distinct visual interval, preferring settled frames outside transitions."""
    end = int(spec["duration_frames"])
    clips = [clip for track in spec.get("tracks", []) if track.get("kind") == "visual"
             for clip in track.get("clips", [])]
    cuts = sorted({0, end, *(clip[key] for clip in clips for key in ("start_frame", "end_frame")
                             if 0 < clip[key] < end)})
    transitions = [
        (int(tr.get("start_frame") or 0), int(tr.get("end_frame") or 0))
        for tr in (spec.get("transitions") or [])
        if int(tr.get("end_frame") or 0) > int(tr.get("start_frame") or 0)
    ]
    raw_intervals = list(zip(cuts, cuts[1:]))
    settled_intervals = [
        settled
        for start, stop in raw_intervals
        if (settled := _settled_subinterval(start, stop, transitions)) is not None
    ]
    intervals = settled_intervals or raw_intervals
    if len(intervals) > _MAX_SCENE_FRAMES:
        intervals = [intervals[round(i * (len(intervals) - 1) / (_MAX_SCENE_FRAMES - 1))]
                     for i in range(_MAX_SCENE_FRAMES)]
    targets = []
    for start, stop in intervals:
        frame = Fraction(start + stop, 2)
        scenes = {c.get("scene_id") for c in clips if c["start_frame"] <= frame < c["end_frame"]}
        targets.append((frame, scenes.pop() if len(scenes) == 1 else None))
    return targets


@dataclass
class SceneWindow:
    scene_id: str | None
    spans: list[tuple[int, int]]


def _picture_windows(spec: dict) -> Iterator[tuple[dict, dict, int, int]]:
    """Yield nominal visual clip windows before transition handles were extended."""
    cuts_in = {t["to_clip_id"]: t["cut_frame"] for t in spec.get("transitions", [])}
    cuts_out = {t["from_clip_id"]: t["cut_frame"] for t in spec.get("transitions", [])}
    for track in spec["tracks"]:
        if track["kind"] == "visual":
            for clip in track["clips"]:
                start = max(0, cuts_in.get(clip["clip_id"], clip["start_frame"]))
                stop = min(spec["duration_frames"], cuts_out.get(clip["clip_id"], clip["end_frame"]))
                if start < stop:
                    yield track, clip, start, stop


def _scene_windows(spec: dict[str, Any]) -> list[SceneWindow]:
    """Partition executed picture time, undoing transition handles at their actual cut."""
    end = int(spec["duration_frames"])
    events: dict[int, list[tuple[bool, str, bool, str | None]]] = defaultdict(list)
    for track, clip, start, stop in _picture_windows(spec):
        identity = (clip["clip_id"], track.get("role") == "main", clip.get("scene_id"))
        events[start].append((True, *identity))
        events[stop].append((False, *identity))

    windows: list[SceneWindow] = []
    named: dict[str, SceneWindow] = {}
    active: dict[str, tuple[bool, str | None]] = {}
    previous = None
    previous_key = None
    ordered = sorted({0, end, *events})
    for start, stop in zip(ordered, ordered[1:]):
        for entering, clip_id, main, scene_id in events[start]:
            if entering:
                active[clip_id] = (main, scene_id)
            else:
                del active[clip_id]
        primary = {cid: sid for cid, (main, sid) in active.items() if main}
        candidates = {s for s in primary.values() if s} or {s for _, s in active.values() if s}
        scene = next(iter(candidates)) if len(candidates) == 1 else None
        # Without a provable Scene, preserve distinct primary picture cuts as unnamed samples.
        key = scene if scene is not None else frozenset(primary or active)
        if previous is not None and key == previous_key:
            previous.spans[-1] = (previous.spans[-1][0], stop)
            continue
        window = named.get(scene) if scene is not None else None
        if window is None:
            window = SceneWindow(scene, [])
            windows.append(window)
            if scene is not None:
                named[scene] = window
        window.spans.append((start, stop))
        previous, previous_key = window, key
    return windows


def _scene_targets(spec: dict[str, Any], windows: list[SceneWindow]) -> list[tuple[Fraction, str | None]]:
    transitions = [(t["start_frame"], t["end_frame"]) for t in spec.get("transitions", [])]
    targets = []
    for window in windows:
        settled = [span for start, stop in window.spans
                   if (span := _settled_subinterval(start, stop, transitions)) is not None]
        start, stop = max(settled or window.spans, key=lambda span: span[1] - span[0])
        targets.append((Fraction(start + stop, 2), window.scene_id))
    return targets


def _covered_frames(spans: list[tuple[int, int]]) -> int:
    """Length of a union, so simultaneous dialogue clips count only once."""
    total = end = 0
    for lo, hi in sorted(spans):
        total += max(0, hi - max(lo, end))
        end = max(end, hi)
    return total


def _visual_layers(clip: dict, role: str) -> set[str]:
    obj = clip["object"]
    kind = obj["kind"]
    layers = {kind}
    if obj.get("mask"):
        layers.add("mask")
    if obj.get("color_grade"):
        layers.add("object_grade")
    if clip.get("animations"):
        layers.add("animated")
    if role == "overlay":
        layers.add("overlay")
    return layers


def _editorial_rhythm(spec: dict[str, Any], windows: list[SceneWindow]) -> dict[str, Any]:
    rows = []
    layer_counts: Counter[str] = Counter()
    dialogue_scenes: dict[str, set[str]] = defaultdict(set)
    exact_count = 0
    clips = list(_picture_windows(spec))
    clips.extend((t, c, c["start_frame"], c["end_frame"])
                 for t in spec["tracks"] if t["kind"] == "audio" for c in t["clips"])
    for window in windows:
        duration = sum(hi - lo for lo, hi in window.spans)
        voices = []
        speech_spans = []
        picture_spans = []
        inset_spans = []
        sound = set()
        layers = set()
        for track, clip, lo, hi in clips:
            spans = [(max(lo, a), min(hi, b)) for a, b in window.spans if lo < b and a < hi]
            if not spans:
                continue
            obj = clip["object"]
            role = track.get("role", "")
            if track["kind"] == "audio":
                sound.add(role or "audio")
                if role == "dialogue":
                    speech_spans.extend(spans)
                    voices.append((lo, hi))
                    if window.scene_id:
                        dialogue_scenes[clip["clip_id"]].add(window.scene_id)
                continue
            if obj.get("opacity") != 0 or clip.get("animations"):
                layers.update(_visual_layers(clip, role))
                if role == "main":
                    picture_spans.extend(spans)
                box = obj.get("layout") or {}
                if role == "overlay" and obj["kind"] in {"image", "video"}:
                    if 0 < box.get("width", 0) < spec["width"] and 0 < box.get("height", 0) < spec["height"]:
                        inset_spans.extend(spans)
            if obj["kind"] == "video" and not obj.get("muted", False):
                sound.add("source_audio")
        if any(a < d and c < b for a, b in picture_spans for c, d in inset_spans):
            layers.add("inset_overlay")
        row = {"scene_id": window.scene_id, "duration_frames": duration,
               "dialogue_free_frames": duration - _covered_frames(speech_spans),
               "sound_roles": sorted(sound), "visual_layers": sorted(layers)}
        rows.append(row)
        if window.scene_id is not None:
            layer_counts.update(layers)
            if len(voices) == 1 and voices == window.spans:
                exact_count += 1
    named_rows = [r for r in rows if r["scene_id"] is not None]
    durations = [r["duration_frames"] for r in named_rows]
    return {
        "fps": str(_fps(spec)), "scenes": rows,
        "duration_frames": ({"min": min(durations), "median": median(durations), "max": max(durations)}
                            if durations else None),
        "dialogue": {"no_dialogue_scenes": sum(r["dialogue_free_frames"] == r["duration_frames"] for r in named_rows),
                     "no_declared_sound_scenes": sum(not r["sound_roles"] for r in named_rows),
                     "one_to_one_scenes": exact_count, "named_scenes": len(durations),
                     "one_to_one_ratio": round(exact_count / len(durations), 4) if durations else None,
                     "cross_scene_clip_ids": sorted(k for k, scenes in dialogue_scenes.items() if len(scenes) > 1)},
        "visual_layer_scene_counts": dict(layer_counts),
        "transition_counts": dict(Counter(t["kind"] for t in spec.get("transitions", []))),
        "global_grade": bool(spec.get("color_grade")),
        "global_post_process": bool(spec.get("post_process")),
    }


def _scene_window(spec: dict[str, Any], scene_id: str) -> tuple[int, int]:
    """Resolve one exact executed Scene's union of clip windows."""
    duration_frames = int(spec.get("duration_frames") or 0)
    if duration_frames <= 0:
        raise ReviewError("the executed video spec has no duration")
    windows: list[tuple[int, int]] = []
    for track in spec.get("tracks") or []:
        for clip in track.get("clips") or []:
            if clip.get("scene_id") != scene_id:
                continue
            start, end = clip.get("start_frame"), clip.get("end_frame")
            if type(start) is not int or type(end) is not int:
                raise ReviewError(f"Scene {scene_id!r} has a non-integer clip window")
            if end == start:
                raise ReviewError(f"Scene {scene_id!r} has an empty clip window")
            if end < start:
                raise ReviewError(f"Scene {scene_id!r} has an inverted clip window")
            if start < 0 or end > duration_frames:
                raise ReviewError(f"Scene {scene_id!r} has a clip window outside this Output")
            windows.append((start, end))
    if not windows:
        raise ReviewError(f"Scene {scene_id!r} does not exist in this Output's executed spec")
    return min(start for start, _ in windows), max(end for _, end in windows)


def _motion_frame_numbers(window: tuple[int, int], fps: Fraction) -> list[int]:
    """Plan unique ordered frames at about 2fps, including both scene edges."""
    start, end = window
    frame_count = end - start
    if frame_count <= 0:
        raise ReviewError("the requested motion Scene has no executable frames")
    if frame_count <= _MAX_SCENE_FRAMES:
        return list(range(start, end))
    duration = Fraction(frame_count, 1) / fps
    desired = max(2, math.ceil(duration * _MOTION_SAMPLES_PER_SECOND) + 1)
    count = min(frame_count, _MAX_SCENE_FRAMES, desired)
    if count == 1:
        return [start]
    if desired <= _MAX_SCENE_FRAMES:
        step = fps / _MOTION_SAMPLES_PER_SECOND
        return sorted({start + min(frame_count - 1, round(index * step))
                       for index in range(count - 1)} | {end - 1})
    # count <= frame_count keeps the rounded targets unique without decoding
    # the same frame repeatedly to fill a quota.
    return [
        start + round(index * (frame_count - 1) / (count - 1))
        for index in range(count)
    ]


def _active_clip_facts(spec: dict[str, Any], frame: int) -> list[dict[str, Any]]:
    facts: list[dict[str, Any]] = []
    for track in spec.get("tracks") or []:
        for clip in track.get("clips") or []:
            if not (int(clip.get("start_frame") or 0) <= frame < int(clip.get("end_frame") or 0)):
                continue
            obj = clip.get("object") or {}
            fact = {
                "clip_id": clip.get("clip_id"),
                "object_id": obj.get("object_id"),
                "kind": obj.get("kind"),
            }
            if obj.get("text") is not None:
                fact["text"] = obj["text"]
            facts.append(fact)
    return facts


def _frame_facts(frames: list[ReviewFrame], spec: dict[str, Any]) -> str:
    rows: list[str] = []
    for frame in frames:
        active_transitions = _active_transitions(spec, frame.frame)
        row: dict[str, Any] = {
            "frame_id": frame.frame_id,
            "actual_time_seconds": frame.time_seconds,
            "actual_frame": frame.frame,
            "scene_id": frame.scene_id,
            "active_clips": _active_clip_facts(spec, frame.frame),
        }
        if active_transitions:
            row["in_transition"] = True
            row["active_transitions"] = active_transitions
        rows.append(json.dumps(row, ensure_ascii=False))
    return "\n".join(rows)


def _jpeg(frame: av.VideoFrame) -> bytes:
    image = frame.to_image().convert("RGB")
    image.thumbnail((_FRAME_LONG_EDGE, _FRAME_LONG_EDGE), Image.Resampling.LANCZOS)
    out = io.BytesIO()
    image.save(out, "JPEG", quality=90)
    return out.getvalue()


def _decode_frame(
    container: av.container.InputContainer,
    stream: av.VideoStream,
    target: Fraction,
    fps: Fraction,
) -> tuple[av.VideoFrame, Fraction]:
    timestamp = int(target / stream.time_base)
    container.seek(max(0, timestamp), stream=stream, backward=True, any_frame=False)
    tolerance = Fraction(1, 2) / fps
    for frame in container.decode(stream):
        if frame.time is None:
            continue
        actual = Fraction(frame.time).limit_denominator(1000000)
        if actual + tolerance >= target:
            return frame, actual
    raise ReviewError(f"no decodable frame at requested time {float(target):.3f}s")


def representative_source_frames(
    path: Any, *, duration_seconds: float, max_frames: int = 3
) -> list[ReviewFrame]:
    """Decode bounded source stills with the review path's real frame decoder."""
    if duration_seconds <= 0 or max_frames < 1:
        raise ReviewError("representative source frames need a real duration and frame budget")
    with av.open(str(path), mode="r") as container:
        stream = next((s for s in container.streams if s.type == "video"), None)
        if stream is None:
            raise ReviewError("the source has no decodable video stream")
        fps = Fraction(stream.average_rate or 30)
        duration = Fraction(str(duration_seconds))
        targets = [Fraction(0)] if max_frames == 1 else [
            duration * index / (max_frames - 1) for index in range(max_frames)
        ]
        targets[-1] = max(Fraction(0), duration - 1 / fps)
        frames: list[ReviewFrame] = []
        for index, target in enumerate(targets, start=1):
            decoded, actual = _decode_frame(container, stream, target, fps)
            jpeg = _jpeg(decoded)
            frames.append(ReviewFrame(
                frame_id=f"F{index:02d}",
                frame=max(0, int(actual * fps)),
                time_seconds=float(actual),
                scene_id=None,
                jpeg=jpeg,
                digest=hashlib.sha256(jpeg).hexdigest(),
                storage_key="",
            ))
        return frames


async def _store_frame(data: bytes, owner_id: UUID, project_id: UUID) -> tuple[str, str]:
    digest = hashlib.sha256(data).hexdigest()
    key = f"{storage.get_project_output_dir(project_id, owner_id)}/review/{digest}.jpg"
    try:
        if await storage.exists(key):
            if hashlib.sha256(await storage.read(key)).hexdigest() != digest:
                raise ReviewError("immutable review evidence does not match its digest")
        else:
            await storage.save(key, data, content_type="image/jpeg")
    except (BotoCoreError, ClientError, OSError) as exc:
        raise ReviewError("The review evidence could not be stored or verified.") from exc
    return key, digest


async def delivery_evidence_image(page: dict, owner_id: UUID, project_id: UUID) -> MediaInput:
    """Resolve an immutable evidence page for the director or its owning Chat."""
    digest = page["digest"]
    if not re.fullmatch(r"[a-f0-9]{64}", digest) or page["storage_key"] != f"{storage.get_project_output_dir(project_id, owner_id)}/review/{digest}.jpg":
        raise ReviewError("Unexpected delivery evidence location.")
    try:
        data = await storage.read(page["storage_key"])
    except (BotoCoreError, ClientError, OSError) as exc:
        raise ReviewError("The delivery evidence could not be read.") from exc
    if hashlib.sha256(data).hexdigest() != digest:
        raise ReviewError("Delivery evidence does not match its recorded bytes.")
    return MediaInput(type=MediaInputType.IMAGE, mime="image/jpeg",
                      data_url="data:image/jpeg;base64," + base64.b64encode(data).decode("ascii"),
                      caption=f"Delivery check · frames {', '.join(page['frame_ids'])}")


def _extract_frames(
    video: bytes,
    spec: dict[str, Any],
    at_seconds: list[float] | None,
    motion_scene_id: str | None = None,
    *, windows: list[SceneWindow] | None = None, in_request_order: bool = False,
    focus: list[float] | None = None,
) -> list[ReviewFrame]:
    fps = _fps(spec)
    duration_frames = int(spec.get("duration_frames") or 0)
    if duration_frames <= 0:
        raise ReviewError("the executed video spec has no duration")
    if at_seconds is not None and motion_scene_id is not None:
        raise ReviewError("at_seconds and motion_scene_id are mutually exclusive")
    targets: list[tuple[Fraction, str | None]] = []
    motion_window: tuple[int, int] | None = None
    if motion_scene_id is not None:
        # A motion review consumes only its own Scene sequence. It is never
        # stacked with the default whole-film sample to evade either budget.
        motion_window = _scene_window(spec, motion_scene_id)
        targets.extend(
            (Fraction(frame_number), motion_scene_id)
            for frame_number in _motion_frame_numbers(motion_window, fps)
        )
    elif at_seconds:
        # A focused recheck is defined by its requested times; do not inflate it
        # with a second whole-film scene sample.
        for seconds in at_seconds:
            if seconds < 0 or seconds * float(fps) >= duration_frames:
                raise ReviewError(f"requested review time {seconds:g}s is outside this Output")
            targets.append((Fraction(str(seconds)) * fps, None))
    elif at_seconds is not None:  # Explicit [] retains the individual-frame interval sample.
        targets.extend(_visual_targets(spec))
    else:
        targets.extend(_scene_targets(spec, windows if windows is not None else _scene_windows(spec)))

        for sec in (focus or [])[:4]:
            n = round(sec * float(fps))
            scene = next((w.scene_id for w in windows or [] if any(a <= n < b for a, b in w.spans)), None)
            targets.append((Fraction(n), scene))

    # Exact requested times take priority; duplicate targets decode only once.
    unique: dict[int, tuple[Fraction, str | None]] = {}
    for target, scene_id in targets:
        frame_number = max(0, min(duration_frames - 1, int(target)))
        unique.setdefault(frame_number, (target, scene_id))
    if (motion_scene_id is not None or at_seconds is not None) and len(unique) > _MAX_SCENE_FRAMES:
        raise ReviewError("the review frame budget is exhausted")

    frames: list[ReviewFrame] = []
    with av.open(io.BytesIO(video), mode="r") as container:
        stream = next((s for s in container.streams if s.type == "video"), None)
        if stream is None:
            raise ReviewError("the Output has no decodable video stream")
        if in_request_order and (stream.width, stream.height) != (spec.get("width"), spec.get("height")):
            raise ReviewError("The decoded Output size differs from its executed spec.")
        for frame_number, (target, scene_id) in sorted(unique.items()):
            decoded, actual = _decode_frame(container, stream, Fraction(frame_number) / fps, fps)
            if at_seconds is None and motion_scene_id is None:
                decoded = sheet_sample(decoded)
            jpeg = _jpeg(decoded)
            actual_frame = max(0, min(duration_frames - 1, int(actual * fps)))
            if motion_window is not None and not (
                motion_window[0] <= actual_frame < motion_window[1]
            ):
                raise ReviewError("a decoded motion sample fell outside the requested Scene")
            if windows is not None and motion_window is None and at_seconds != []:
                actual_scene = next((w.scene_id for w in windows
                                     if any(lo <= actual_frame < hi for lo, hi in w.spans)), None)
                if at_seconds is None and scene_id != actual_scene:
                    raise ReviewError("a decoded whole-film sample fell outside its planned Scene")
                scene_id = actual_scene
            frames.append(
                ReviewFrame(
                    frame_id="",
                    frame=actual_frame,
                    time_seconds=float(actual),
                    scene_id=scene_id,
                    jpeg=jpeg,
                    digest=hashlib.sha256(jpeg).hexdigest(),
                    storage_key=None,
                )
            )
    if in_request_order:
        by_target = dict(zip(sorted(unique), frames, strict=True))
        return [by_target[int(target)] for target, _ in targets]
    frames.sort(key=lambda item: (item.time_seconds, item.digest))
    for index, frame in enumerate(frames, start=1):
        frame.frame_id = f"F{index:02d}"
    if not frames:
        raise ReviewError("no actual video frames could be decoded")
    return frames


def _presentation_mode(args: ReviewVideoArgs) -> str:
    if args.at_seconds is None and args.motion_scene_id is None:
        return "contact_sheet_3x3"
    return "individual_frames"


def _observe(
    video: bytes, spec: dict, args: ReviewVideoArgs, focus=None,
) -> tuple[list[ReviewFrame], list[SheetPage], list[SceneWindow], float]:
    started = perf_counter_ns()
    windows = _scene_windows(spec)
    frames = _extract_frames(video, spec, args.at_seconds, args.motion_scene_id, windows=windows, focus=focus)
    pages = []
    if _presentation_mode(args) == "contact_sheet_3x3":
        pages = build_contact_sheets(frames, width=spec["width"], height=spec["height"])
    elapsed_ms = round((perf_counter_ns() - started) / 1_000_000, 3)
    return frames, pages, windows, elapsed_ms


def _motion_sampling_facts(
    frames: list[ReviewFrame], spec: dict[str, Any], scene_id: str
) -> dict[str, Any]:
    """Describe only the actual decoded sequence, never its requested plan."""
    if not frames or any(frame.scene_id != scene_id for frame in frames):
        raise ReviewError("the requested Scene produced no coherent motion sequence")
    start, end = _scene_window(spec, scene_id)
    fps = _fps(spec)
    ordered = sorted(frames, key=lambda frame: (frame.time_seconds, frame.frame))
    intervals = [
        later.time_seconds - earlier.time_seconds
        for earlier, later in zip(ordered, ordered[1:], strict=False)
    ]
    return {
        "scene_id": scene_id,
        "scene_start_frame": start,
        "scene_end_frame_exclusive": end,
        "last_executable_frame": end - 1,
        "scene_start_time_seconds": float(Fraction(start, 1) / fps),
        "scene_end_time_seconds_exclusive": float(Fraction(end, 1) / fps),
        "first_sample_frame": ordered[0].frame,
        "first_sample_time_seconds": ordered[0].time_seconds,
        "last_sample_frame": ordered[-1].frame,
        "last_sample_time_seconds": ordered[-1].time_seconds,
        "sampled_frame_count": len(ordered),
        "min_adjacent_sample_interval_seconds": (
            round(min(intervals), 6) if intervals else None
        ),
        "max_adjacent_sample_interval_seconds": (
            round(max(intervals), 6) if intervals else None
        ),
        "ordered_frame_ids": [frame.frame_id for frame in ordered],
    }


def _minor_highlight_shift(observed: str) -> bool:
    # Only an explicit offset measures drift. A short recheck window does not.
    shift = re.search(
        r"(?:高亮|highlight\w*)[^\d.,，。！？\n]{0,32}(\d*\.?\d+)\s*"
        r"(毫秒|秒|ms|s(?:ec(?:onds?)?)?)(?![a-z])(?:\s+(?:early|late|ahead|behind))?",
        observed, re.I,
    )
    if not shift or not re.search(
        r"[早晚慢快]|提前|[滞落延]后|延迟|偏[差移]|误差|相差|lag|lead|delay|offset|off by|early|late|ahead|behind",
        shift[0], re.I,
    ):
        return False
    return float(shift[1]) < (500 if shift[2].lower() in {"ms", "毫秒"} else 0.5)


_DURATION_SUBJECT_RE = re.compile(
    r"(?:成片|视频|全片|总|输出|草稿)?(?:时长|长度)"
    r"|\b(?:total|video|film|output|final|cut|clip)?\s*(?:duration|runtime|length)\b",
    re.I,
)
_DURATION_OVERRUN_RE = re.compile(
    r"(?:超过|超出|超标|多出|多\s*\d|长于|偏长|偏差|超出目标|超时)"
    r"|\b(?:exceed(?:s|ed|ing)?|longer\s+than|over\s+(?:the\s+)?(?:target|requested|\d+)|above\s+(?:the\s+)?target|beyond\s+(?:the\s+)?target|overrun)\b",
    re.I,
)
_NON_DURATION_HARD_DEFECT_RE = re.compile(
    r"(?:黑屏|空洞|卡死|僵死|静音|削波|爆音|裁[剪切]|截断|遮挡|重叠|错别字|错字|拼写|漏用|错用|重影|穿帮)"
    r"|\b(?:black\s+(?:screen|frame)|blank\s+frame|frozen|freeze|silent|silence|clipping|truncat\w*|cut\s+off|occlu\w*|overlap\w*|typo|misspell\w*|wrong\s+(?:name|price|number|logo|asset)|missing\s+(?:asset|clip|audio|voice|narration))\b",
    re.I,
)


def _duration_overrun_only(observed: str, evidence: str | None = None) -> bool:
    """Target duration in a brief is a pacing ballpark, never a hard correctness block."""
    combined = f"{observed} {evidence or ''}"
    if not _DURATION_SUBJECT_RE.search(observed):
        return False
    if not _DURATION_OVERRUN_RE.search(combined):
        return False
    return not _NON_DURATION_HARD_DEFECT_RE.search(observed)


def _judgment(answer, index, spec, access, *, review_round=1, dossier=None):
    """Server owns evidence identity, coverage and severity ceilings on both paths."""
    fps = float(_fps(spec))
    duration = spec["duration_frames"] / fps
    findings = []
    comparisons = assessed_styles(answer, access, index, dossier)
    video_compared = any(r.get("frame_id") == "VIDEO" for r in comparisons.values())
    unverified = any(r["result"] == "unknown" for r in comparisons.values())
    summary = answer.summary or ""
    # Catch explicit perception claims even in legacy replies without a modality label.
    hearing = re.compile(
        r"(?:我(?:已经|已|能|可以)?(?:听到|听见|听清|听过|试听)|(?:旁白|口播|人声)(?:非常|很|依然)?清晰"
        r"|\bI (?:can hear|heard|listened to)\b|\b(?:narration|voiceover) (?:is|sounds) clear\b)", re.I
    )
    playback = re.compile(
        r"(?:^|[\s，。]|我(?:已经|已)?|可以|(?<!不)能够?)(?:看到|看见|观看|看完|观察到)了?"
        r"(?:整段|完整的?)?(?:连续的?(?:动作|画面|播放|视频)|视频流)"
        r"|(?:连续播放|连续画面|视频回放)(?:中|时|里)(?:可以|能)?(?:看到|看见|可见|观察到)"
        r"|\bI (?:can see|saw|watched|viewed) (?:the )?(?:continuous (?:motion|action|footage|playback|video)|video stream)\b"
        r"|\bI (?:watched|played|viewed) (?:the )?(?:full )?video\b", re.I
    )

    def unsupported_claim(text: str) -> bool:
        return bool(
            not access["audio_available_to_model"] and hearing.search(text)
            or not access.get("video_attached") and playback.search(text)
        )

    unsupported_summary = unsupported_claim(summary)
    if unsupported_summary or unverified:
        summary = ""
    for item in answer.findings:
        # A timed signal or word-axis observation can stand on its own. Never
        # manufacture a sampled frame (or its active clips) for a VIDEO citation.
        point = index.get(item.frame_id)
        missing_video = point is None
        if missing_video:
            if item.frame_id != "VIDEO":
                raise ReviewError(f"the reviewer cited unknown frame {item.frame_id!r}")
            point = {}
        t = point.get("time_seconds")
        window = item.recheck_seconds
        if window and not (0 <= window[0] < window[1] <= duration + 1e-5):
            window = None
        if t is None and window:
            t = sum(window) / 2
        if t is not None and (not window or not window[0] <= t <= window[1]):
            window = (max(0, t - .35), min(duration, t + .35))
        category = item.category or "upgrade"
        reference = comparisons.get(item.style_id, {})
        unsupported = (
            item.style_id is not None and (
                reference.get("result") not in {"departure", "drifted"}
                or reference.get("frame_id") != item.frame_id
            )
            or unsupported_claim(item.observed + " " + (item.evidence or ""))
            or item.channel == "audio" and not access["audio_available_to_model"]
            or missing_video and item.channel not in ("signal", "word_axis")
            or item.frame_id == "VIDEO" and not window
            or item.channel == "video" and not access.get("video_attached")
            or item.channel == "word_axis" and not access.get("word_count")
            or item.channel == "signal" and not access.get("audio_signal_checked")
        )
        row = item.model_dump(mode="json", exclude_none=True)
        if unsupported:
            category = "unknown"
            summary = ""
            row = {"frame_id": item.frame_id, "channel": item.channel,
                   "observed": "Requested evidence was unavailable.",
                   "suggestion": "Verify the missing modality before drawing a conclusion."}
        # A difference from the planned staging is advisory. Hard requirements
        # and missing key actions are reported as correctness issues.
        if category == "correctness" and _duration_overrun_only(item.observed, item.evidence):
            category = "preference"
        elif category == "commitment" or (
            category == "correctness" and (item.kind == "aesthetic_suggestion" or _minor_highlight_shift(item.observed))
        ):
            category = "upgrade"
        active = _active_clip_facts(spec, point["frame"]) if "frame" in point else []
        clip = next((c for c in active if c["clip_id"] == item.clip_id), None)
        findings.append({
            **row, **point, "category": category, "time_seconds": t,
            "kind": "observed_issue" if category == "correctness" else "aesthetic_suggestion",
            "clip_id": item.clip_id if clip else None,
            "object_id": item.object_id if clip and clip["object_id"] == item.object_id else None,
            "recheck_seconds": list(window) if window else None,
        })
    defects = [f for f in findings if f["category"] == "correctness"]
    upgrades = [f for f in findings if f["category"] == "upgrade"]
    gaps = [f for f in findings if f["category"] == "unknown"]
    if defects:
        verdict = "blocked"
    elif review_round >= 2:
        verdict = "ready"
        if upgrades and not summary:
            summary = upgrades[0]["observed"]
    elif upgrades and answer.verdict != "ready":
        verdict = "needs_polish"
    else:
        verdict = "ready"
    return {
        "verdict": verdict, "summary": summary, "findings": findings,
        "hard_defects": defects, "director_upgrades": upgrades[:3],
        "evidence_gaps": gaps, "evidence_scope": access,
        **({"style_comparisons": list(comparisons.values())} if comparisons else {}),
        "verification_incomplete": bool(
            unverified or unsupported_summary or gaps or (access.get("focus_missing") and not video_compared)
        ),
    }


def reviewer_supports_video() -> bool:
    from app.tools.video.agents import video_reviewer

    return getattr(getattr(video_reviewer.client, "capabilities", None), "supports_video_input", False)


def fit_review_video_bytes(video: bytes, max_bytes: int = REVIEW_VIDEO_MAX_BYTES) -> bytes | None:
    """Return MP4 bytes within max_bytes, compacting oversized long cuts locally via FFmpeg."""
    if not video:
        return None
    if len(video) <= max_bytes:
        return video
    ffmpeg = os.environ.get("ROOKIE_FFMPEG") or "ffmpeg"
    profiles = (
        ("scale='if(gt(iw,ih),-2,360)':'if(gt(iw,ih),360,-2)'", "15", "30", ["-c:a", "aac", "-b:a", "48k"]),
        ("scale='if(gt(iw,ih),-2,288)':'if(gt(iw,ih),288,-2)'", "12", "33", ["-an"]),
    )
    try:
        with tempfile.TemporaryDirectory(prefix="rookie-review-fit-") as tmp:
            src = Path(tmp) / "in.mp4"
            src.write_bytes(video)
            for idx, (vf, fps, crf, audio_args) in enumerate(profiles):
                dst = Path(tmp) / f"out_{idx}.mp4"
                cmd = [
                    ffmpeg, "-y", "-nostdin", "-hide_banner", "-v", "error",
                    "-i", str(src),
                    "-vf", vf, "-r", fps,
                    "-c:v", "libx264", "-crf", crf, "-preset", "veryfast",
                    "-movflags", "+faststart",
                    *audio_args,
                    str(dst),
                ]
                res = subprocess.run(cmd, capture_output=True, timeout=60, check=False)
                if res.returncode == 0 and dst.exists():
                    out = dst.read_bytes()
                    if 0 < len(out) <= max_bytes:
                        return out
    except (OSError, subprocess.SubprocessError):
        return None
    return None


class AudioCriticFinding(BaseModel):
    model_config = ConfigDict(extra="ignore")

    kind: Literal["observed_issue", "aesthetic_suggestion"] = "aesthetic_suggestion"
    category: Literal["correctness", "upgrade", "preference", "unknown"] = "upgrade"
    observed: str = Field(min_length=1, max_length=600)
    evidence: str = Field(default="", max_length=600)
    impact: str = Field(default="", max_length=300)
    suggestion: str = Field(default="", max_length=600)
    preserve: str = Field(default="", max_length=300)
    recheck_seconds: tuple[float, float] | None = None


class AudioCriticAnswer(BaseModel):
    model_config = ConfigDict(extra="ignore")

    findings: list[AudioCriticFinding] = Field(default_factory=list, max_length=3)


def _extract_compact_audio_mp3(video_bytes: bytes) -> bytes | None:
    """Extract a compact 64 kbps stereo MP3 audio track from MP4 bytes via ffmpeg."""
    if not video_bytes:
        return None
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        return None
    try:
        with tempfile.TemporaryDirectory(prefix="rookie_audio_critic_") as tmpdir:
            src = Path(tmpdir) / "input.mp4"
            dst = Path(tmpdir) / "audio.mp3"
            src.write_bytes(video_bytes)
            proc = subprocess.run(
                [ffmpeg, "-y", "-hide_banner", "-loglevel", "error",
                 "-i", str(src), "-vn", "-c:a", "libmp3lame", "-b:a", "64k", "-ac", "2", str(dst)],
                capture_output=True,
                timeout=30,
                check=False,
            )
            if proc.returncode == 0 and dst.exists() and dst.stat().st_size > 0:
                return dst.read_bytes()
    except (OSError, subprocess.SubprocessError):
        return None
    return None


_extract_compact_audio_m4a = _extract_compact_audio_mp3


async def run_audio_critic(
    audio_bytes: bytes,
    audio_health: dict[str, Any],
    requirements: str,
    *,
    audio_format: Literal["mp3", "m4a", "wav"] = "mp3",
    raise_on_error: bool = False,
) -> list[dict[str, Any]]:
    """Optional lightweight audio-only listening critic when review_audio_provider is configured."""
    import structlog
    from app.providers.llm import get_audio_review_client

    client = get_audio_review_client()
    if client is None or not audio_bytes:
        return []
    b64 = base64.b64encode(audio_bytes).decode("ascii")
    prompt = (
        "You are an audio finishing critic listening to the film's mixed audio track. "
        "Report at most 3 concrete listening issues (voice masking, clipping, awkward silence, "
        "SFX fatigue/oversaturation, harsh highs, bad ducking, abrupt ending, or misaligned peaks). "
        "Return strict JSON matching {findings: [{kind, category, observed, evidence, impact, suggestion, preserve, recheck_seconds}]}.\n"
        f"Deterministic audio_health: {json.dumps(audio_health, ensure_ascii=False)}\n"
        f"Requirements context: {requirements[:1200]}"
    )
    messages = [
        {"role": "system", "content": "Return only a valid JSON object."},
        {
            "role": "user",
            "content": [
                {"type": "text", "text": prompt},
                {"type": "input_audio", "input_audio": {"data": b64, "format": audio_format}},
            ],
        },
    ]
    try:
        ans = await client.generate(messages, AudioCriticAnswer, temperature=0.2, timeout_s=60.0)
    except Exception as exc:
        structlog.get_logger().warning(
            "audio_critic_failed",
            provider=getattr(client, "provider", None),
            model=getattr(client, "model", None),
            audio_format=audio_format,
            error=str(exc),
        )
        if raise_on_error:
            raise
        return []
    merged: list[dict[str, Any]] = []
    for item in ans.findings[:3]:
        category = item.category if item.category in {"correctness", "upgrade", "preference", "unknown"} else "upgrade"
        merged.append({
            "kind": "observed_issue" if category == "correctness" else "aesthetic_suggestion",
            "category": category,
            "channel": "audio",
            "frame_id": "VIDEO",
            "observed": item.observed,
            "evidence": item.evidence or "Audio-only listening critic",
            "impact": item.impact or "Listening clarity and mix balance",
            "suggestion": item.suggestion,
            "preserve": item.preserve or "Keep working dialogue and pacing",
            "recheck_seconds": list(item.recheck_seconds) if item.recheck_seconds else None,
            "time_seconds": round(sum(item.recheck_seconds) / 2.0, 2) if item.recheck_seconds else None,
            "clip_id": None,
            "object_id": None,
        })
    return merged


def _video_bytes_from_media(media: Sequence[MediaInput]) -> bytes | None:
    for item in media:
        if item.type == MediaInputType.VIDEO and item.data_url.startswith("data:video/mp4;base64,"):
            try:
                return base64.b64decode(item.data_url.split(",", 1)[1])
            except (ValueError, TypeError):
                return None
    return None


def review_video_input(video: bytes) -> MediaInput:
    return MediaInput(
        type=MediaInputType.VIDEO, mime="video/mp4",
        data_url="data:video/mp4;base64," + base64.b64encode(video).decode("ascii"),
        caption="VIDEO · Full MP4 for motion and transition review. Provider sampling is unknown.",
    )


def _media_inputs(
    frames: list[ReviewFrame], pages: list[SheetPage], *, layout: str = "3×3",
) -> list[MediaInput]:
    if pages:
        return [MediaInput(
            type=MediaInputType.IMAGE, mime="image/jpeg",
            data_url="data:image/jpeg;base64," + base64.b64encode(page.jpeg).decode("ascii"),
            caption=f"{layout} page {page.page_index} · row-major: {', '.join(page.frame_ids)}",
        ) for page in pages]
    return [
        MediaInput(
            type=MediaInputType.IMAGE,
            mime="image/jpeg",
            data_url="data:image/jpeg;base64," + base64.b64encode(frame.jpeg).decode("ascii"),
            caption=(
                f"{frame.frame_id} — actual decoded Output frame {frame.frame}, "
                f"t={frame.time_seconds:.3f}s, scene={frame.scene_id or 'unspecified'}"
            ),
        )
        for frame in frames
    ]


def _build_review_report(
    *,
    output_facts: dict[str, Any],
    args: ReviewVideoArgs,
    requirements: str,
    judgment: dict,
    frames: list[ReviewFrame],
    spec: dict[str, Any],
    inspection: OutputInspection,
    contact_sheets: list[dict],
    extract_and_sheet_ms: float,
    editorial_rhythm: dict,
    motion_sampling: dict[str, Any] | None,
) -> dict[str, Any]:
    motion_scene_id = motion_sampling.get("scene_id") if motion_sampling else None
    video_attached = judgment["evidence_scope"]["video_attached"]
    limitations = []
    if video_attached:
        limitations.append(
            "The full MP4 was supplied for motion review. Provider sampling is unknown "
            "and individual intermediate frames may be missed."
        )
    elif motion_scene_id is not None:
        limitations.append(
            f"Only Scene {motion_scene_id!r} has an ordered discrete-frame motion sequence; "
            "other Scenes and all inter-Scene transitions were not motion-reviewed. "
            "Adjacent samples do not prove the state of every intermediate frame."
        )
    else:
        limitations.append(
            "Only the listed frames were reviewed. Motion between samples and "
            "inter-Scene transitions were not checked."
        )
    limitations.extend([
        "Flat or repeated sampled frames are candidates for inspection, not proof of a "
        "defect; an intentional final reading hold is not by itself a defect.",
        "Audio stream presence and PCM levels are measured; perceived mix quality and "
        "audio-visual synchronization are not reviewed.",
        "RMS and peak dBFS are not BS.1770 integrated LUFS.",
    ])
    return {
        "schema_version": _REVIEW_SCHEMA_VERSION,
        "presentation_mode": _presentation_mode(args),
        "contact_sheets": contact_sheets,
        "extract_and_sheet_ms": extract_and_sheet_ms,
        "editorial_rhythm": editorial_rhythm,
        "output_id": output_facts["output_id"],
        "composition_id": output_facts["composition_id"],
        "composition_version_id": output_facts["composition_version_id"],
        "content_digest": output_facts["content_digest"],
        "execution_digest": output_facts["execution_digest"],
        "video_sha256": output_facts["video_sha256"],
        "reviewed_at": datetime.now(UTC).isoformat(),
        "requirements_sha256": requirements,
        "at_seconds": args.at_seconds,
        "motion_scene_id": motion_scene_id,
        "motion_sampling": motion_sampling,
        **judgment,
        "scope": {
            "actual_output_decoded": True,
            "static_frames_checked": True,
            "deterministic_output_checks": True,
            "sampled_frame_signals_checked": True,
            "audio_signal_checked": inspection.audio.decode_ok,
            "motion_and_transitions_checked": video_attached,
            "motion_reviewed_scene_ids": (
                [motion_scene_id] if motion_scene_id is not None else []
            ),
            "audio_and_av_sync_checked": False,
        },
        "limitations": limitations,
        "media_inspection": inspection.model_dump(mode="json"),
        "frames": [
            {
                "frame_id": frame.frame_id,
                "time_seconds": frame.time_seconds,
                "frame": frame.frame,
                "scene_id": frame.scene_id,
                **({"in_transition": True} if _active_transitions(spec, frame.frame) else {}),
                "storage_key": frame.storage_key,
                "digest": frame.digest,
            }
            for frame in frames
        ],
    }


def _complete_presentation(report: dict, mode: str, review_dir: str) -> bool:
    if report.get("presentation_mode") != mode:
        return False
    timing = report.get("extract_and_sheet_ms")
    rhythm = report.get("editorial_rhythm")
    pages = report.get("contact_sheets")
    frames = report.get("frames")
    if (type(timing) not in (int, float) or not math.isfinite(timing) or timing < 0
            or not isinstance(rhythm, dict) or not isinstance(rhythm.get("scenes"), list)
            or not {"fps", "duration_frames", "dialogue", "visual_layer_scene_counts",
                    "transition_counts", "global_grade"} <= rhythm.keys()
            or not isinstance(pages, list) or not isinstance(frames, list) or not frames):
        return False
    frame_ids = [f"F{i:02d}" for i in range(1, len(frames) + 1)]
    for frame, expected in zip(frames, frame_ids, strict=True):
        if not isinstance(frame, dict) or frame.get("frame_id") != expected:
            return False
    artifacts = frames if mode == "individual_frames" else pages
    if any(not isinstance(item, dict) or not isinstance(item.get("digest"), str)
           or not re.fullmatch(r"[0-9a-f]{64}", item["digest"])
           or item.get("storage_key") != f"{review_dir}/{item['digest']}.jpg" for item in artifacts):
        return False
    if mode == "individual_frames":
        return not pages
    return len(pages) == (len(frames) + 8) // 9 and all(
        p.get("page_index") == i + 1 and p.get("frame_ids") == frame_ids[i * 9:(i + 1) * 9]
        for i, p in enumerate(pages)
    )


def _reusable_report(
    quality: dict[str, Any] | None,
    output_id: UUID,
    execution_digest: str | None,
    video_sha256: str,
    args: ReviewVideoArgs,
    requirements: str,
    review_dir: str,
) -> dict[str, Any] | None:
    saved = (quality or {}).get("content_review")
    if (
        args.refresh
        or not isinstance(saved, dict)
        or saved.get("output_id") != str(output_id)
        or saved.get("video_sha256") != video_sha256
        or saved.get("requirements_sha256") != requirements
        or saved.get("schema_version") != _REVIEW_SCHEMA_VERSION
        or not isinstance(saved.get("evidence_scope"), dict)
        or (
            saved.get("style_comparisons")
            and saved["evidence_scope"].get("video_attached")
            and not saved["evidence_scope"].get("visual_evidence_mode")
        )
        or saved.get("verdict") not in ("ready", "needs_polish", "blocked")
        or "execution_digest" not in saved or saved["execution_digest"] != execution_digest
        or not _complete_presentation(saved, _presentation_mode(args), review_dir)
        or not isinstance(saved.get("media_inspection"), dict)
        or saved["media_inspection"].get("checker_version")
        != OUTPUT_CHECKER_VERSION
        # Older reports have no sampling metadata: they cannot prove that
        # they cover this request, so they are never reused by implication.
        or "at_seconds" not in saved
        or saved["at_seconds"] != args.at_seconds
        or "motion_scene_id" not in saved
        or saved["motion_scene_id"] != args.motion_scene_id
    ):
        return None
    if args.motion_scene_id is None:
        return saved if saved.get("motion_sampling") is None else None
    sampling = saved.get("motion_sampling")
    scope = saved.get("scope")
    required_sampling_facts = {
        "scene_id",
        "scene_start_frame",
        "scene_end_frame_exclusive",
        "last_executable_frame",
        "scene_start_time_seconds",
        "scene_end_time_seconds_exclusive",
        "first_sample_frame",
        "first_sample_time_seconds",
        "last_sample_frame",
        "last_sample_time_seconds",
        "sampled_frame_count",
        "min_adjacent_sample_interval_seconds",
        "max_adjacent_sample_interval_seconds",
        "ordered_frame_ids",
    }
    if (
        not isinstance(sampling, dict)
        or not required_sampling_facts.issubset(sampling)
        or sampling.get("scene_id") != args.motion_scene_id
        or not isinstance(scope, dict)
        or scope.get("motion_reviewed_scene_ids") != [args.motion_scene_id]
    ):
        return None
    return saved


def _previous_review_facts(report: dict[str, Any] | None) -> dict[str, Any] | None:
    """Carry earlier world facts forward without recycling prose as evidence."""
    if report is None:
        return None
    inspection = report.get("media_inspection")
    issues = inspection.get("issues") if isinstance(inspection, dict) else None
    return {
        "schema_version": report.get("schema_version"),
        "at_seconds": report.get("at_seconds"),
        "motion_scene_id": report.get("motion_scene_id"),
        "motion_sampling": report.get("motion_sampling"),
        "reviewed_at": report.get("reviewed_at"),
        "scope": report.get("scope"),
        "issue_codes": [issue.get("code") for issue in issues if isinstance(issue, dict)]
                       if isinstance(issues, list) else [],
    }


async def read_output_video(key: str) -> bytes:
    try:
        return await storage.read(key)
    except (BotoCoreError, ClientError, OSError) as exc:
        raise ReviewError("The delivered MP4 cannot be read from storage.") from exc


async def _legacy_user_edits(db, pinned, opening):
    """Only old user messages that produced a version on this exact ancestry."""
    lineage = select(CompositionVersion.id, CompositionVersion.base_version_id,
                     CompositionVersion.request_id).where(CompositionVersion.id == pinned.id).cte(
                         "review_lineage", recursive=True)
    lineage = lineage.union(select(
        CompositionVersion.id, CompositionVersion.base_version_id, CompositionVersion.request_id,
    ).join(lineage, CompositionVersion.id == lineage.c.base_version_id).where(
        CompositionVersion.composition_id == pinned.composition_id))
    marker = func.jsonb_build_array(func.jsonb_build_object("request", lineage.c.request_id))
    made_version = select(lineage.c.id).where(
        lineage.c.request_id.is_not(None), Message.intent["editor_commits"].contains(marker)
    ).exists()
    return list(await db.scalars(select(Message.content).where(
        Message.conversation_id == opening.conversation_id, Message.role == "user",
        Message.turn_state.is_distinct_from("retracted"),
        Message.seq < opening.seq, made_version,
    ).order_by(Message.seq.desc()).limit(4)))


async def _user_review_requirements(db, *, opening_id: UUID, output: Output, owner_id: UUID) -> str:
    opening = await db.scalar(select(Message).join(Conversation).where(
        Message.id == opening_id, Message.role == "user", Conversation.user_id == owner_id,
        Conversation.project_id == output.project_id,
    ))
    if opening is None:
        raise ReviewError("The review requires the user's opening in this project.")
    # The creation and edit requests refer to the exact exported lineage, including
    # when a later opening has already changed the composition's current version.
    pinned = await db.get(CompositionVersion, output.composition_version_id)
    if pinned is None or pinned.composition_id != output.composition_id:
        raise ReviewError("The exported version is unavailable.")
    prior = [] if (pinned.creative_state or {}).get("commitments") else await _legacy_user_edits(db, pinned, opening)
    comparison = {}
    if pinned.base_version_id:
        from app.editing.store import content_of
        from app.editing.temporal import timeline_duration

        parent = await db.get(CompositionVersion, pinned.base_version_id)
        if parent and parent.composition_id == pinned.composition_id:
            durations = {}
            for label, version in (("parent", parent), ("exported", pinned)):
                content = content_of(version, project_scenes=True)
                durations[label] = {"version": version.version,
                                    "seconds": timeline_duration(content) / content.settings.timebase}
            comparison["immutable_version_durations"] = durations
    return json.dumps({
        **comparison,
        "current_user_request": opening.content,
        "prior_user_requests_for_this_work": list(reversed(prior)),
    }, ensure_ascii=False)


async def _delivered_output(
    db: AsyncSession, *, owner_id: UUID, project_id: UUID, output_id: UUID,
) -> Output:
    output = await db.scalar(
        select(Output)
        .join(Project, Output.project_id == Project.id)
        .join(Composition, Composition.id == Output.composition_id)
        .join(CompositionVersion, CompositionVersion.id == Output.composition_version_id)
        .where(Output.id == output_id, Output.project_id == project_id, Project.user_id == owner_id,
               Composition.owner_id == owner_id, CompositionVersion.composition_id == Composition.id,
               CompositionVersion.content_digest == Output.payload["composition_digest"].as_string())
    )
    if output is None or output.type != "video":
        raise ReviewError("no accessible delivered video Output at this exact id")
    video_key = (output.files or {}).get("video")
    render_status = getattr(output.render_status, "value", output.render_status)
    if render_status != "completed" or not isinstance(video_key, str) or not video_key:
        raise ReviewError("this Output has no completed delivered video file")
    location = video_key.lstrip("/")
    if location.startswith(storage.EXPORT_PREFIX):
        location = storage.export_root() + location.removeprefix(storage.EXPORT_PREFIX)
    if storage.is_export_location(location) and not storage.matches_export_location(location, owner_id, project_id, output.id):
        raise ReviewError("This export location does not belong to the selected Output.")
    if ".." in location.split("/") or (
        "/projects/" in location and "/outputs/" in location
        and not location.startswith(storage.get_project_output_dir(project_id, owner_id) + "/")
    ):
        raise ReviewError("This file location does not belong to the selected project.")
    spec = output.render_spec or {}
    pinned = {
        "composition_id": str(output.composition_id or ""),
        "composition_version_id": str(output.composition_version_id or ""),
        "content_digest": (output.payload or {}).get("composition_digest"),
    }
    if (
        spec.get("family") != "video"
        or not all(pinned.values())
        or spec.get("provenance") != pinned
    ):
        raise ReviewError("the Output's executed spec does not match its pinned content version")

    return output


def _compare_decoded_frames(
    videos: dict[UUID, bytes], outputs: dict[UUID, Output], args: CompareVideoFramesArgs,
) -> tuple[dict, tuple[MediaInput, ...]]:
    left_id = args.left_output_id
    right_id = args.right_output_id or left_id
    sources = {}
    for output_id, output in outputs.items():
        digest = hashlib.sha256(videos[output_id]).hexdigest()
        if "video_sha256" in output.files and output.files["video_sha256"] != digest:
            raise ReviewError("Delivered MP4 bytes do not match the selected Output digest.")
        sources[output_id] = {**output.render_spec["provenance"], "video_sha256": digest}
    left_times = [pair.left_seconds for pair in args.pairs]
    right_times = [pair.right_seconds if pair.right_seconds is not None else pair.left_seconds
                   for pair in args.pairs]
    if left_id == right_id:
        frames = _extract_frames(videos[left_id], outputs[left_id].render_spec, left_times + right_times,
                                 in_request_order=True)
        left, right = frames[:len(left_times)], frames[len(left_times):]
    else:
        left = _extract_frames(videos[left_id], outputs[left_id].render_spec, left_times, in_request_order=True)
        right = _extract_frames(videos[right_id], outputs[right_id].render_spec, right_times, in_request_order=True)
    pairs = []
    for index, (a, b) in enumerate(zip(left, right, strict=True), start=1):
        if left_id == right_id and a.time_seconds == b.time_seconds:
            raise ReviewError("Both times select the same decoded frame in this Output.")
        pairs.append((replace(a, frame_id=f"L{index:02d}"), replace(b, frame_id=f"R{index:02d}")))
    labels = ("Before", "After") if args.labels == "before_after" else ("Option A", "Option B")
    spec = outputs[left_id].render_spec
    pages = build_comparison_sheet(pairs, width=spec["width"], height=spec["height"], labels=labels)
    facts = {
        "left_output_id": str(left_id), "right_output_id": str(right_id), "labels": list(labels),
        "left_source": sources[left_id], "right_source": sources[right_id],
        "pairs": [{"left_seconds": a.time_seconds, "right_seconds": b.time_seconds,
                   "left_frame": a.frame, "right_frame": b.frame} for a, b in pairs],
        "pages": [{"page_index": p.page_index, "frame_ids": p.frame_ids,
                   "sha256": hashlib.sha256(p.jpeg).hexdigest()} for p in pages],
    }
    return facts, tuple(_media_inputs([], pages, layout=" | ".join(labels)))


async def compare_video_frames(
    db: AsyncSession, *, owner_id: UUID, project_id: UUID, args: CompareVideoFramesArgs,
) -> tuple[dict, tuple[MediaInput, ...]]:
    """Authorize both delivered files before reading either. Decode the exact pinned bytes."""
    outputs = {}
    for output_id in dict.fromkeys((args.left_output_id, args.right_output_id or args.left_output_id)):
        outputs[output_id] = await _delivered_output(db, owner_id=owner_id, project_id=project_id,
                                                     output_id=output_id)
    videos = {key: await read_output_video(output.files["video"]) for key, output in outputs.items()}
    try:
        return await asyncio.to_thread(_compare_decoded_frames, videos, outputs, args)
    except (av.FFmpegError, OSError) as exc:
        raise ReviewError("The delivered MP4 could not be decoded for comparison.") from exc


def _reviewer_craft_skills(active_skills: Sequence[str] = ()) -> str:
    """Share the review budget across active built-ins and the retention lens."""
    from app.skills import SKILL_REGISTRY

    retention = "viral-storytelling-craft"
    names = dict.fromkeys([*active_skills, retention])
    packs = [SKILL_REGISTRY[name] for name in names if name in SKILL_REGISTRY]
    limit = 6000 // max(1, len(packs)) - 2
    sections = []
    for pack in packs:
        body = pack.body.strip()
        if pack.name == retention:
            body = body.partition("\n## 二、")[0].rstrip()
        text = f"[{pack.name}] {pack.description}\n{body}"
        if len(text) > limit:
            text = text[:limit].rsplit("\n", 1)[0]
        sections.append(text)
    return "\n\n".join(sections)


def _compact_affective_for_reviewer(
    raw_motion: dict[str, Any] | None,
    diagnostics: dict[str, Any] | None = None,
) -> tuple[dict[str, Any] | None, dict[str, Any] | None, dict[str, Any] | None]:
    """Strip bulky 60-point arrays from motion_telemetry and extract concise affective/color summaries."""
    diag = diagnostics if isinstance(diagnostics, dict) else {}
    mt = raw_motion if isinstance(raw_motion, dict) else None
    compact_mt: dict[str, Any] | None = None
    if mt:
        compact_mt = {
            k: v
            for k, v in mt.items()
            if k not in {"affective_telemetry", "affective_structure", "color_telemetry"}
        } or None

    raw_struct = (mt or {}).get("affective_structure") or diag.get("affective_structure")
    aff_struct: dict[str, Any] | None = None
    if isinstance(raw_struct, dict) and (
        raw_struct.get("stagnant_block_windows")
        or raw_struct.get("physical_turns_s")
        or raw_struct.get("bookend_echo")
    ):
        aff_struct = {
            "physical_turns_s": list(raw_struct.get("physical_turns_s") or [])[:8],
            "stagnant_block_windows": list(raw_struct.get("stagnant_block_windows") or [])[:4],
            "bookend_echo": bool(raw_struct.get("bookend_echo")),
            "bookend_similarity": raw_struct.get("bookend_similarity"),
        }

    raw_color = (mt or {}).get("color_telemetry") or diag.get("color_telemetry")
    col_tel: dict[str, Any] | None = None
    if isinstance(raw_color, dict) and raw_color.get("warnings"):
        col_tel = {
            "oversaturated_ratio": raw_color.get("oversaturated_ratio"),
            "hue_cluster_count": raw_color.get("hue_cluster_count"),
            "cross_scene_bg_drift": raw_color.get("cross_scene_bg_drift"),
            "warnings": list(raw_color.get("warnings") or [])[:6],
        }

    return compact_mt, aff_struct, col_tel


async def review_video(
    db: AsyncSession,
    *,
    owner_id: UUID,
    project_id: UUID,
    opening_id: UUID,
    args: ReviewVideoArgs,
    active_skills: Sequence[str] = (),
) -> dict[str, Any]:
    output = await _delivered_output(db, owner_id=owner_id, project_id=project_id, output_id=args.output_id)
    video_key = output.files["video"]
    spec = output.render_spec
    pinned = spec["provenance"]

    # Cache identity includes the actual delivered bytes, not just the Output id.
    video = await read_output_video(video_key)
    video_sha256 = hashlib.sha256(video).hexdigest()
    from app.chat.creative_review import read_review_basis
    from app.tools.video.agents import video_reviewer

    basis = await read_review_basis(db, owner_id=owner_id, project_id=project_id, output_id=output.id)
    version = await db.get(CompositionVersion, output.composition_version_id)
    legacy = json.loads(await _user_review_requirements(db, opening_id=opening_id, output=output, owner_id=owner_id))
    dossier = review_requirements(basis, legacy.pop("current_user_request"))
    if basis["commitments"]:
        legacy.pop("prior_user_requests_for_this_work", None)
    dossier.update(legacy)
    style_images = await load_references(
        db, owner_id, dossier, supports_images=_reviewer_supports_images(video_reviewer),
    )
    req_json = json.dumps(dossier, ensure_ascii=False)
    execution = await execution_map(db, owner_id, version, spec)
    manifest = await build_source_materials_manifest(
        db, project_id=project_id, owner_id=owner_id, timeline=version.timeline,
        requirements=req_json, pins=source_pins(basis),
    )
    fitted_video = (
        await asyncio.to_thread(fit_review_video_bytes, video)
        if args.motion_scene_id is None and reviewer_supports_video()
        else None
    )
    attach_video = fitted_video is not None
    craft_skills = _reviewer_craft_skills(active_skills)
    # A frame-only report cannot satisfy a video review, or a different craft brief.
    requirements = hashlib.sha256(json.dumps(
        [dossier, manifest, execution, attach_video, craft_skills], sort_keys=True, ensure_ascii=False
    ).encode()).hexdigest()
    execution_digest = (output.payload or {}).get("execution_digest")
    review_dir = f"{storage.get_project_output_dir(project_id, owner_id)}/review"
    saved = _reusable_report(output.quality, output.id, execution_digest, video_sha256, args, requirements, review_dir)
    if (saved is not None and saved.get("file") and
            all(saved.get(k) == v for k, v in pinned.items())):
        try:
            for page in saved["contact_sheets"] or saved["frames"]:
                if not await storage.exists(page["storage_key"]):
                    break
            else:
                return saved
        except (BotoCoreError, ClientError, OSError) as exc:
            raise ReviewError("Cached review evidence could not be verified.") from exc
    try:
        with av.open(io.BytesIO(video)) as container:
            stream = container.streams.video[0]
            file_facts = {
                "bytes": len(video), "width": stream.width, "height": stream.height,
                "video_codec": stream.codec_context.name, "video_frames": stream.frames,
                "video_seconds": float(stream.duration * stream.time_base) if stream.duration else None,
                "audio_codecs": [s.codec_context.name for s in container.streams.audio],
            }
    except (av.FFmpegError, IndexError) as exc:
        raise ReviewError("The Output contains no readable video stream.") from exc
    if [file_facts["width"], file_facts["height"]] != [spec.get("width"), spec.get("height")]:
        raise ReviewError("The decoded Output size differs from its executed spec.")

    mode = _presentation_mode(args)
    focus = focus_times(spec, execution, dossier) if mode == "contact_sheet_3x3" else []
    try:
        frames, pages, windows, elapsed_ms = await asyncio.to_thread(_observe, video, spec, args, focus)
    except (av.FFmpegError, OSError) as exc:
        raise ReviewError("The Output could not be decoded into review evidence.") from exc
    rhythm = _editorial_rhythm(spec, windows)
    contact_sheets = []
    if pages:
        for page in pages:
            key, digest = await _store_frame(page.jpeg, owner_id, project_id)
            contact_sheets.append({"page_index": page.page_index, "frame_ids": page.frame_ids,
                                   "storage_key": key, "digest": digest})
    else:
        for frame in frames:
            frame.storage_key, frame.digest = await _store_frame(frame.jpeg, owner_id, project_id)
    motion_sampling = (
        _motion_sampling_facts(frames, spec, args.motion_scene_id)
        if args.motion_scene_id is not None
        else None
    )
    inspection = await asyncio.to_thread(
        inspect_output_media, video,
        spec,
        [FrameSample(frame.frame, frame.time_seconds, frame.jpeg) for frame in frames],
    )
    output_facts = {
        "output_id": str(output.id),
        **pinned,
        "execution_digest": execution_digest,
        "video_sha256": video_sha256, "file": file_facts,
        "duration_frames": spec.get("duration_frames"),
        "fps": str(_fps(spec)),
    }

    saved_report = (output.quality or {}).get("content_review")
    previous_report = (
        saved_report
        if isinstance(saved_report, dict)
        and saved_report.get("output_id") == str(output.id)
        and all(saved_report.get(k) == v for k, v in pinned.items())
        and saved_report.get("execution_digest") == execution_digest
        and saved_report.get("requirements_sha256") == requirements
        and saved_report.get("video_sha256") == output_facts["video_sha256"]
        else None
    )
    from app.agents.tool_progress import report_progress

    # Keep decoded samples and sheets for the report, but index only the stills sent.
    if attach_video and mode == "contact_sheet_3x3":
        mode = "native_video_stream"
        review_frames = []
        media = []
    else:
        review_frames = frames
        media = _media_inputs(frames, pages)
    index = {f.frame_id: {"time_seconds": f.time_seconds, "frame": f.frame, "scene_id": f.scene_id}
             for f in review_frames}
    if attach_video and fitted_video is not None:
        media.insert(0, review_video_input(fitted_video))
        index["VIDEO"] = {}
    media, style_scope = append_references(media, style_images, dossier, execution, spec, index)
    reviewer_provider = getattr(video_reviewer.client, "provider", None)
    reviewer_model = getattr(video_reviewer.client, "model", None)
    access = {
        **style_scope,
        "visual_evidence_mode": mode,
        "video_attached": attach_video,
        **({"reviewer_provider": reviewer_provider} if isinstance(reviewer_provider, str) and reviewer_provider else {}),
        **({"reviewer_model": reviewer_model} if isinstance(reviewer_model, str) and reviewer_model else {}),
        "audio_available_to_model": bool(
            attach_video
            and inspection.audio.decode_ok
            and getattr(getattr(video_reviewer.client, "capabilities", None), "understands_video_audio", False)
        ),
        "audio_signal_checked": inspection.audio.decode_ok, "word_count": len(execution["words"]),
        "attachments": attachment_facts(media), "sample_seconds": [f.time_seconds for f in review_frames],
        "continuous_playback_verified": False,
    }
    audio_critic_task = None
    from app.providers.llm import get_audio_review_client

    if not access["audio_available_to_model"] and inspection.audio.decode_ok and get_audio_review_client() is not None:
        async def _run_output_audio_critic() -> tuple[str, list[dict[str, Any]]]:
            try:
                mp3 = await asyncio.to_thread(_extract_compact_audio_mp3, video)
                if not mp3:
                    return "extract_failed", []
                findings = await run_audio_critic(
                    mp3,
                    inspection.audio.model_dump(mode="json"),
                    req_json,
                    audio_format="mp3",
                    raise_on_error=True,
                )
                return "ok", findings
            except Exception:
                return "error", []

        audio_critic_task = asyncio.create_task(_run_output_audio_critic())
    output_motion_telemetry: dict[str, Any] | None = None
    try:
        from app.tools.video.preview import motion_energy_telemetry

        output_motion_telemetry = await asyncio.to_thread(motion_energy_telemetry, video, spec)
    except Exception:
        output_motion_telemetry = None
    output_aff_tel = (
        output_motion_telemetry.get("affective_telemetry")
        if isinstance(output_motion_telemetry, dict)
        else None
    )
    if isinstance(output_aff_tel, dict) and version is not None:
        from app.editing.affective_analysis import cache_version_affective_telemetry

        cache_version_affective_telemetry(str(version.id), version.content_digest, output_aff_tel)

    output_aff_model_compact: dict[str, Any] | None = None
    if version is not None:
        try:
            from app.editing.service import video_version_read

            aff_read = await video_version_read(
                db,
                owner_id=owner_id,
                version_id=version.id,
                include_dialogue=True,
                include_waveforms=True,
            )
            aff_model = (aff_read.get("director_score") or {}).get("affective_model") or {}
            if aff_model:
                compact_beats = [
                    {
                        k: b[k]
                        for k in ("number", "story_role", "causal_shift", "arousal", "valence")
                        if b.get(k) is not None
                    }
                    for b in (aff_model.get("planned_beats") or [])[:12]
                    if isinstance(b, dict)
                ]
                output_aff_model_compact = {
                    "arc_shape": aff_model.get("arc_shape"),
                    **({"planned_beats": compact_beats} if compact_beats else {}),
                    "diagnostics": (aff_model.get("diagnostics") or [])[:6],
                    "ssm_summary": aff_model.get("ssm_summary"),
                    "color_telemetry": aff_model.get("color_telemetry"),
                }
        except Exception:
            output_aff_model_compact = None

    _, output_aff_struct, output_col_tel = _compact_affective_for_reviewer(
        output_motion_telemetry,
        {"affective_structure": (output_aff_model_compact or {}).get("ssm_summary")}
        if output_aff_model_compact and isinstance(output_aff_model_compact.get("ssm_summary"), dict)
        else None,
    )
    if output_aff_model_compact and isinstance(output_aff_model_compact.get("ssm_summary"), dict):
        output_aff_struct = output_aff_model_compact["ssm_summary"]
    det_checks_payload = inspection.model_dump(mode="json")
    if output_aff_model_compact:
        det_checks_payload["affective_model"] = output_aff_model_compact
    if output_aff_struct:
        det_checks_payload["affective_structure"] = output_aff_struct
    if output_col_tel:
        det_checks_payload["color_telemetry"] = output_col_tel

    try:
        await report_progress("review")
        answer = await video_reviewer.call(
            requirements=req_json,
            source_materials=json.dumps(manifest, ensure_ascii=False),
            review_round=1,
            output_facts=json.dumps({k: output_facts[k] for k in ("output_id", "composition_version_id",
                                                                 "duration_frames", "fps")}),
            storyboard=json.dumps(execution, ensure_ascii=False),
            presentation_mode=mode,
            editorial_rhythm=json.dumps(rhythm, ensure_ascii=False, separators=(",", ":")),
            frame_facts=_frame_facts(review_frames, spec) or "[]",
            deterministic_checks=json.dumps(det_checks_payload, ensure_ascii=False),
            motion_review=json.dumps({"access": access, "sequence": motion_sampling}, ensure_ascii=False),
            previous_review_facts=json.dumps(_previous_review_facts(previous_report), ensure_ascii=False),
            craft_skills=craft_skills,
            frames=media,
        )
    except LLMError as exc:
        if audio_critic_task is not None:
            audio_critic_task.cancel()
        raise ReviewAttemptFailed(previous_report=previous_report) from exc
    judgment = _judgment(answer, index, spec, access, dossier=dossier)
    if audio_critic_task is not None:
        critic_status, extra_audio = await audio_critic_task
        judgment["evidence_scope"]["audio_critic_status"] = critic_status
        if critic_status == "ok":
            judgment["evidence_scope"]["audio_critic_ran"] = True
            judgment["evidence_scope"]["audio_critic_findings_count"] = len(extra_audio)
        if extra_audio:
            judgment["findings"] = [*judgment["findings"], *extra_audio]
            if any(f["category"] == "correctness" for f in extra_audio):
                judgment["verdict"] = "blocked"
            elif judgment["verdict"] == "ready" and any(f["category"] == "upgrade" for f in extra_audio):
                judgment["verdict"] = "needs_polish"
    report = _build_review_report(
        output_facts=output_facts, args=args, requirements=requirements,
        judgment=judgment,
        frames=frames, spec=spec, inspection=inspection, contact_sheets=contact_sheets,
        extract_and_sheet_ms=elapsed_ms, editorial_rhythm=rhythm, motion_sampling=motion_sampling,
    )
    report["file"] = file_facts
    # Merge on the database row so a concurrent writer of another quality key survives.
    existing_quality = case((func.jsonb_typeof(Output.quality) == "object", Output.quality),
                            else_=cast({}, JSONB))
    update_values: dict[str, Any] = {
        "quality": existing_quality.op("||")(cast({"content_review": report}, JSONB)),
    }
    output_aff_tel = (
        output_motion_telemetry.get("affective_telemetry")
        if isinstance(output_motion_telemetry, dict)
        else None
    )
    if isinstance(output_aff_tel, dict) and not (output.payload or {}).get("affective_telemetry"):
        existing_payload = case((func.jsonb_typeof(Output.payload) == "object", Output.payload),
                                else_=cast({}, JSONB))
        update_values["payload"] = existing_payload.op("||")(
            cast({"affective_telemetry": output_aff_tel}, JSONB)
        )
    await db.execute(update(Output).where(Output.id == output.id).values(
        **update_values
    ).execution_options(synchronize_session=False))
    await db.commit()
    return report


def _review_references(
    timeline: dict[str, Any], requirements: str,
) -> tuple[set[UUID], set[UUID], list[str]]:
    """Report bindings in this version only. Declared assets need not be drawn."""
    direct: set[UUID] = set()
    bound: set[UUID] = set()
    motion: set[str] = set()
    check_motion = bool(re.search(r"(?<![a-zA-Z])motion(?![a-zA-Z])", requirements, re.I))
    for track in timeline.get("tracks") or []:
        for clip in track.get("clips") or []:
            source = clip.get("source") or {}
            if source.get("snapshot_id"):
                direct.add(UUID(str(source["snapshot_id"])))
            if override := clip.get("audio_override"):
                direct.add(UUID(str(override["snapshot_id"])))
            obj = clip.get("object") or {}
            if obj.get("kind") != "program":
                continue
            bound.update(UUID(str(sid)) for sid in obj.get("asset_ids") or [])
            if check_motion:
                # Only relay fixed labels, never code or comments from an authored program.
                code = obj.get("source") or ""
                if re.search(r"""\bfrom\s*['"]motion['"]""", code):
                    motion.add("import from motion")
                if re.search(r"\blibs\s*\.\s*motion\b", code):
                    motion.add("libs.motion")
    return direct, bound, sorted(motion)


def _is_derived_snapshot(meta: dict[str, Any]) -> bool:
    origin = meta.get("origin")
    derived_kinds = {
        "extract_subject",
        "subject_matting",
        "extract_frame",
        "frame_extract",
        "cutout",
        "sound_recipe",
        "sound_graph",
        "sfx",
        "sticker",
    }
    if isinstance(origin, dict):
        return str(origin.get("kind") or "") in derived_kinds
    if isinstance(origin, str):
        return origin in derived_kinds
    return False


async def build_source_materials_manifest(
    db: AsyncSession,
    *,
    project_id: UUID,
    owner_id: UUID,
    timeline: dict[str, Any],
    requirements: str,
    pins: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Use immutable snapshot text only. Mutable asset names and later transcripts are excluded."""
    from app.editing.sources import snapshot_accessible_in_project
    from app.tools.material_evidence import snapshot_evidence

    query = select(SourceSnapshot).where(SourceSnapshot.owner_id == owner_id)
    if pins is not None:
        query = query.where(SourceSnapshot.id.in_([UUID(str(sid)) for sid in pins]))
    else:
        query = query.where(SourceSnapshot.origin_project_id == project_id)
    snaps = list(await db.scalars(query.order_by(SourceSnapshot.captured_at, SourceSnapshot.id).limit(48)))
    direct, bound, motion = _review_references(timeline, requirements)
    raw_items: list[dict[str, Any]] = []
    derived_count = 0
    for snap in snaps:
        if pins is not None and (
            not snapshot_accessible_in_project(snap, owner_id=owner_id, project_id=project_id)
            or pins.get(str(snap.id)) != snap.digest
        ):
            continue
        meta = dict(snap.meta or {})
        if _is_derived_snapshot(meta) or meta.get("proposal_frame"):
            derived_count += 1
            continue
        title = str(meta.get("title") or snap.kind or "source").strip()
        item: dict[str, Any] = {
            "title": title[:100],
            "kind": str(snap.kind), "snapshot_id": str(snap.id), "digest": getattr(snap, "digest", None),
            "used_in_cut": snap.id in direct or snap.id in bound,
        }
        if snap.id in bound:
            item.update(program_bound=True, direct_clip=snap.id in direct)
        w, h = meta.get("width"), meta.get("height")
        if w and h:
            item["dimensions"] = f"{int(w)}x{int(h)}"
        dur = (
            round(float(snap.duration_ticks) / 90000.0, 2) if snap.duration_ticks else None
        )
        if dur:
            item["duration_s"] = round(float(dur), 2)
        ap = meta.get("audio_profile")
        if isinstance(ap, dict) and isinstance(ap.get("sections"), list):
            item["audio_sections"] = [
                {
                    "start_s": round(
                        float(sec.get("start") if sec.get("start") is not None else (sec.get("start_seconds") or sec.get("start_s") or 0)),
                        1,
                    ),
                    "end_s": round(
                        float(sec.get("end") if sec.get("end") is not None else (sec.get("end_seconds") or sec.get("end_s") or 0)),
                        1,
                    ),
                    "energy": sec.get("energy"),
                }
                for sec in ap["sections"][:8]
                if isinstance(sec, dict)
            ]
        if isinstance(meta.get("transcript"), dict):
            text = meta["transcript"].get("text")
            if text:
                item["text_excerpt"] = str(text)[:600]
        else:
            item["evidence"] = snapshot_evidence(snap, limit=600)
        raw_items.append(item)
        if len(raw_items) >= 32:
            break

    unused_titles = [it["title"] for it in raw_items if not it["used_in_cut"]]
    return {
        **({"motion_source_hints": motion} if motion else {}),
        "unavailable_or_omitted": sorted(set(pins or {}) - {it["snapshot_id"] for it in raw_items})[:48],
        "raw_total": len(raw_items),
        "raw_used": len(raw_items) - len(unused_titles),
        "raw_unused_titles": unused_titles[:16],
        "derived_cutouts_or_frames": derived_count,
        "materials": raw_items,
    }


def _reviewer_supports_images(reviewer):
    return getattr(getattr(reviewer.client, "capabilities", None), "supports_image_input", True)


async def build_draft_review_dossier(
    db: AsyncSession, *, project_id: UUID, owner_id: UUID, version_id: UUID, current_request: str,
    opening_id: UUID | None = None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    from app.chat.creative_review import read_review_basis

    basis = await read_review_basis(db, owner_id=owner_id, project_id=project_id, version_id=version_id)
    version = await db.get(CompositionVersion, version_id)
    dossier = review_requirements(basis, current_request)
    if opening_id and not basis["commitments"]:
        opening = await db.scalar(select(Message).join(Conversation).where(
            Message.id == opening_id, Message.role == "user", Conversation.user_id == owner_id,
            Conversation.project_id == project_id,
        ))
        if opening:
            dossier["prior_user_requests_for_this_work"] = list(reversed(
                await _legacy_user_edits(db, version, opening)
            ))
    manifest = await build_source_materials_manifest(
        db, project_id=project_id, owner_id=owner_id, timeline=version.timeline,
        requirements=json.dumps(dossier, ensure_ascii=False), pins=source_pins(basis),
    )
    from app.tools.video.agents import video_reviewer

    images = await load_references(
        db, owner_id, dossier, supports_images=_reviewer_supports_images(video_reviewer),
    )
    if images:
        # Transport separately from the serializable dossier and the preview cache.
        dossier["_reference_media"] = images
    return dossier, manifest


async def run_preview_director_review(
    *,
    requirements: str | dict[str, Any],
    spec: dict[str, Any],
    diagnostics: dict[str, Any],
    media: tuple[MediaInput, ...],
    sample_seconds: list[float] | None = None,
    evidence: dict | None = None,
    execution: dict | None = None,
    visual_evidence_mode: str = "contact_sheet",
    source_materials: dict[str, Any] | None = None,
    review_round: int = 1,
    active_skills: Sequence[str] = (),
    previous_review_facts: list[dict[str, Any]] | None = None,
) -> dict[str, Any] | None:
    """One independent reviewer request over the explicitly attached media and pinned evidence."""
    evidence = evidence or {}
    execution = execution or {}
    if not media:
        return None
    dossier = {}
    style_images = []
    if isinstance(requirements, dict):
        dossier = dict(requirements)
        style_images = dossier.pop("_reference_media", [])
        req_json = json.dumps(dossier, ensure_ascii=False)
    else:
        if not requirements.strip():
            return None
        req_json = json.dumps({"opening_request": requirements.strip()}, ensure_ascii=False)
    from app.tools.video.agents import video_reviewer

    fps = _fps(spec)
    dur_frames = int(spec.get("duration_frames") or 0)
    output_facts = {
        "stage": "pre_export_preview",
        "provenance": spec.get("provenance"),
        "width": spec.get("width"),
        "height": spec.get("height"),
        "duration_frames": dur_frames,
        "duration_seconds": round(dur_frames / float(fps), 2) if dur_frames else 0.0,
        "fps": str(fps),
    }
    video = any(m.type == MediaInputType.VIDEO for m in media)
    caps = getattr(video_reviewer.client, "capabilities", None)
    reviewer_provider = getattr(video_reviewer.client, "provider", None)
    reviewer_model = getattr(video_reviewer.client, "model", None)
    windows = evidence.get("windows") or []
    if video:
        # The preview plan never establishes which frames a video provider decoded.
        windows = [{k: v for k, v in w.items() if k != "sample_seconds"} for w in windows]
    access = {
        "visual_evidence_mode": visual_evidence_mode,
        "video_attached": video,
        **({"reviewer_provider": reviewer_provider} if isinstance(reviewer_provider, str) and reviewer_provider else {}),
        **({"reviewer_model": reviewer_model} if isinstance(reviewer_model, str) and reviewer_model else {}),
        "picture_source": "saved_version_server_preview",
        "workbench_playback_verified": False,
        "audio_available_to_model": bool(video and evidence.get("video_has_audio_stream")
                                         and getattr(caps, "understands_video_audio", False)),
        "audio_signal_checked": any(w.get("audio") for w in windows),
        "word_count": len(execution.get("words", [])),
        "sample_seconds": sample_seconds or [],
        "continuous_playback_verified": False,
        "focus_requested": evidence.get("focus_requested", []),
        "focus_returned": evidence.get("focus_returned", []),
        "focus_missing": [t for t in evidence.get("focus_requested", [])
                          if not any(abs(t - actual) <= .5 / float(fps)
                                     for actual in evidence.get("focus_returned", []))],
    }
    index = {}
    sample_index = []
    for i, sec in enumerate(sample_seconds or []):
        fid = f"F{i + 1:02d}"
        n = round(float(sec) * float(fps))
        index[fid] = {"frame": n, "time_seconds": sec}
        sample_index.append({"frame_id": fid, **index[fid], "active_clips": _active_clip_facts(spec, n),
                             "transitions": _active_transitions(spec, n)})
    if video:
        index["VIDEO"] = {}
    if not index:
        return None
    media, style_scope = append_references(media, style_images, dossier, execution, spec, index)
    access.update(style_scope, attachments=attachment_facts(media))
    macro_rhythm = {
        k: diagnostics[k]
        for k in (
            "pacing_by_window",
            "opening_music_energy",
            "max_repeated_text_template_run",
            "repeated_text_template_clip_ids",
            "fx_visibility",
            "advanced_primitives_used",
            "portrait_cover_crops",
            "rhythm_summary",
            "clip_counts",
            "transition_count",
            "sfx_count",
            "music_count",
            "audio_health",
            "has_post_process",
            "optics_active",
        )
        if k in diagnostics
    }
    raw_mt = evidence.get("motion_telemetry") or diagnostics.get("motion_telemetry")
    compact_mt, aff_struct, col_tel = _compact_affective_for_reviewer(raw_mt, diagnostics)
    aff_model_diag = diagnostics.get("affective_model")
    if isinstance(aff_model_diag, dict) and isinstance(aff_model_diag.get("ssm_summary"), dict):
        # Prefer the calm/steady-exempted 4D SSM summary from affective_model over raw motion-only SSM.
        aff_struct = aff_model_diag["ssm_summary"]
    det_checks = {
        "audio_windows": windows,
        "audio_health": diagnostics.get("audio_health") or {},
        "sample_frames": evidence.get("sample_frames", []),
        "partial_occlusion": diagnostics.get("partial_occlusion", []),
        "track_anchor_drift": diagnostics.get("track_anchor_drift", []),
        "layout_checks": diagnostics.get("layout_checks") or [],
        "av_sync_deltas": diagnostics.get("av_sync_deltas") or [],
        "portrait_cover_crops": diagnostics.get("portrait_cover_crops") or [],
        **({"motion_telemetry": compact_mt} if compact_mt else {}),
        **({"affective_model": aff_model_diag} if isinstance(aff_model_diag, dict) and aff_model_diag else {}),
        **({"affective_structure": aff_struct} if aff_struct else {}),
        **({"color_telemetry": col_tel} if col_tel else {}),
        **({"dom_telemetry": evidence.get("dom_telemetry") or diagnostics["dom_telemetry"]} if (evidence.get("dom_telemetry") or diagnostics.get("dom_telemetry")) else {}),
    }
    from app.agents.tool_progress import report_progress
    from app.providers.llm import get_audio_review_client

    audio_critic_task = None
    if (
        not access["audio_available_to_model"]
        and evidence.get("video_has_audio_stream")
        and get_audio_review_client() is not None
    ):
        raw_mp4 = _video_bytes_from_media(media)
        if raw_mp4:
            async def _run_preview_audio_critic() -> tuple[str, list[dict[str, Any]]]:
                try:
                    mp3 = await asyncio.to_thread(_extract_compact_audio_mp3, raw_mp4)
                    if not mp3:
                        return "extract_failed", []
                    findings = await run_audio_critic(
                        mp3,
                        diagnostics.get("audio_health") or {},
                        req_json,
                        audio_format="mp3",
                        raise_on_error=True,
                    )
                    return "ok", findings
                except Exception:
                    return "error", []

            audio_critic_task = asyncio.create_task(_run_preview_audio_critic())

    try:
        await report_progress("review")
        answer = await video_reviewer.call(
            requirements=req_json,
            source_materials=json.dumps(source_materials, ensure_ascii=False) if source_materials else "null",
            review_round=max(1, int(review_round)),
            output_facts=json.dumps(output_facts, ensure_ascii=False),
            storyboard=json.dumps(execution, ensure_ascii=False),
            presentation_mode=visual_evidence_mode,
            editorial_rhythm=json.dumps(macro_rhythm, ensure_ascii=False, separators=(",", ":")),
            frame_facts=json.dumps(sample_index, ensure_ascii=False),
            deterministic_checks=json.dumps(det_checks, ensure_ascii=False),
            motion_review=json.dumps({"access": access}, ensure_ascii=False),
            previous_review_facts=(
                json.dumps(previous_review_facts, ensure_ascii=False) if previous_review_facts else "null"
            ),
            craft_skills=_reviewer_craft_skills(active_skills),
            frames=list(media),
        )
    except LLMError:
        if audio_critic_task is not None:
            audio_critic_task.cancel()
        return None

    judgment = _judgment(answer, index, spec, access, review_round=review_round, dossier=dossier)
    if audio_critic_task is not None:
        critic_status, extra_audio = await audio_critic_task
        judgment["evidence_scope"]["audio_critic_status"] = critic_status
        if critic_status == "ok":
            judgment["evidence_scope"]["audio_critic_ran"] = True
            judgment["evidence_scope"]["audio_critic_findings_count"] = len(extra_audio)
        if extra_audio:
            judgment["findings"] = [*judgment["findings"], *extra_audio]
            if any(f["category"] == "correctness" for f in extra_audio):
                judgment["verdict"] = "blocked"
            elif review_round < 2 and judgment["verdict"] == "ready" and any(f["category"] == "upgrade" for f in extra_audio):
                judgment["verdict"] = "needs_polish"
    return {"review_round": review_round, **judgment}
