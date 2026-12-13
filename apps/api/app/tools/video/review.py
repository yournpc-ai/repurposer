"""Frame-evidenced content review of one exact delivered video Output.

The reviewer sees decoded pixels from the Output's own media, never a fresh
render or the Composition's current head. ``render_probe`` remains the media
file's hard-check seat; this module adds advisory content review and separate
deterministic sampled-frame/audio-signal observations. Its report lives on
that Output's existing quality read face.
"""
from __future__ import annotations

import asyncio
import base64
import hashlib
import io
import json
import math
import re
from collections import Counter, defaultdict
from collections.abc import Iterator
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from fractions import Fraction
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

from app.editing.service import video_version_read
from app.models.schemas import CompareVideoFramesArgs, MediaInput, MediaInputType, ReviewVideoArgs
from app.models.tables import Asset, Composition, CompositionVersion, Conversation, Message, Output, Project, SourceSnapshot
from app.providers import storage
from app.providers.llm.base import LLMError
from app.tools.video.contact_sheet import SheetPage, build_comparison_sheet, build_contact_sheets, sheet_sample
from app.tools.video.output_checks import (
    OUTPUT_CHECKER_VERSION,
    FrameSample,
    OutputInspection,
    inspect_output_media,
)

_MAX_SCENE_FRAMES = 16
_MOTION_SAMPLES_PER_SECOND = 2
_FRAME_LONG_EDGE = 1280
_REVIEW_SCHEMA_VERSION = 5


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
                if role == "overlay" and obj["kind"] in {"image", "video", "web"}:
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
    video: bytes, spec: dict, args: ReviewVideoArgs,
) -> tuple[list[ReviewFrame], list[SheetPage], list[SceneWindow], float]:
    started = perf_counter_ns()
    windows = _scene_windows(spec)
    frames = _extract_frames(video, spec, args.at_seconds, args.motion_scene_id, windows=windows)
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


def _report_findings(
    answer: ContentReviewAnswer,
    frames: list[ReviewFrame],
    spec: dict[str, Any],
    requirements: str,
) -> list[dict[str, Any]]:
    by_id = {frame.frame_id: frame for frame in frames}
    findings: list[dict[str, Any]] = []
    for finding in answer.findings:
        frame = by_id.get(finding.frame_id)
        if frame is None:
            raise ReviewError(f"the reviewer cited unknown frame {finding.frame_id!r}")
        active = _active_clip_facts(spec, frame.frame)
        clip = next((item for item in active if item.get("clip_id") == finding.clip_id), None)
        object_id = finding.object_id if clip and clip.get("object_id") == finding.object_id else None
        findings.append(
            {
                "kind": finding.kind,
                "frame_id": frame.frame_id,
                "time_seconds": frame.time_seconds,
                "frame": frame.frame,
                "scene_id": frame.scene_id,
                "observed": finding.observed,
                # A missing prose slot must not erase an otherwise grounded
                # observation. Reuse the exact request / observed pixels rather
                # than inventing a more specific requirement or evidence claim.
                "requirement": finding.requirement or requirements,
                "evidence": finding.evidence or finding.observed,
                "suggestion": finding.suggestion,
                # Time evidence survives when identity cannot be proven.
                "clip_id": clip.get("clip_id") if clip else None,
                "object_id": object_id,
            }
        )
    return findings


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
    answer: ContentReviewAnswer,
    frames: list[ReviewFrame],
    spec: dict[str, Any],
    inspection: OutputInspection,
    contact_sheets: list[dict],
    extract_and_sheet_ms: float,
    editorial_rhythm: dict,
    motion_sampling: dict[str, Any] | None,
) -> dict[str, Any]:
    motion_scene_id = motion_sampling.get("scene_id") if motion_sampling else None
    limitations = [
        "Findings are based on the listed decoded frames and their actual sampling "
        "coverage, not continuous motion playback.",
    ]
    if motion_scene_id is not None:
        limitations.append(
            f"Only Scene {motion_scene_id!r} has an ordered discrete-frame motion sequence; "
            "other Scenes and all inter-Scene transitions were not motion-reviewed. "
            "Adjacent samples do not prove the state of every intermediate frame."
        )
    else:
        limitations.append(
            "No ordered per-Scene motion sequence was decoded; motion between samples "
            "and inter-Scene transitions were not checked."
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
        "requirements": requirements,
        "at_seconds": args.at_seconds,
        "motion_scene_id": motion_scene_id,
        "motion_sampling": motion_sampling,
        "summary": answer.summary or "",
        "scope": {
            "actual_output_decoded": True,
            "static_frames_checked": True,
            "deterministic_output_checks": True,
            "sampled_frame_signals_checked": True,
            "audio_signal_checked": inspection.audio.decode_ok,
            # Continuous playback and complete transition review remain unchecked;
            # the fine-grained list below is the actual discrete-motion scope.
            "motion_and_transitions_checked": False,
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
        "findings": _report_findings(answer, frames, spec, requirements),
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
        or saved.get("requirements") != requirements
        or saved.get("schema_version") != _REVIEW_SCHEMA_VERSION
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
    edit_marker = func.jsonb_build_array(func.jsonb_build_object("request", CompositionVersion.request_id))
    made_version = select(CompositionVersion.id).where(
        CompositionVersion.composition_id == pinned.composition_id,
        CompositionVersion.version <= pinned.version,
        CompositionVersion.request_id.is_not(None),
        Message.intent["editor_commits"].contains(edit_marker),
    ).exists()
    prior = list(await db.scalars(select(Message.content).where(
        Message.conversation_id == opening.conversation_id, Message.role == "user",
        Message.seq < opening.seq, made_version,
    ).order_by(Message.seq.desc()).limit(4)))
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


async def review_video(
    db: AsyncSession,
    *,
    owner_id: UUID,
    project_id: UUID,
    opening_id: UUID,
    args: ReviewVideoArgs,
) -> dict[str, Any]:
    output = await _delivered_output(db, owner_id=owner_id, project_id=project_id, output_id=args.output_id)
    video_key = output.files["video"]
    spec = output.render_spec
    pinned = spec["provenance"]

    # Cache identity includes the actual delivered bytes, not just the Output id.
    video = await read_output_video(video_key)
    video_sha256 = hashlib.sha256(video).hexdigest()
    requirements = await _user_review_requirements(db, opening_id=opening_id, output=output, owner_id=owner_id)
    execution_digest = (output.payload or {}).get("execution_digest")
    review_dir = f"{storage.get_project_output_dir(project_id, owner_id)}/review"
    saved = _reusable_report(output.quality, output.id, execution_digest, video_sha256, args, requirements, review_dir)
    if (saved is not None and saved.get("file") and
            all(saved.get(k) == v for k, v in pinned.items())):
        try:
            for page in saved["contact_sheets"]:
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

    # This read resolves the Output's exact version, including when it is old.
    read = await video_version_read(db, owner_id=owner_id, output_id=output.id)
    try:
        frames, pages, windows, elapsed_ms = await asyncio.to_thread(_observe, video, spec, args)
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
    from app.tools.video.agents import video_reviewer  # deferred: declaration/import cycle

    saved_report = (output.quality or {}).get("content_review")
    previous_report = (
        saved_report
        if isinstance(saved_report, dict)
        and saved_report.get("output_id") == str(output.id)
        and all(saved_report.get(k) == v for k, v in pinned.items())
        and saved_report.get("execution_digest") == execution_digest
        and saved_report.get("requirements") == requirements
        and saved_report.get("video_sha256") == output_facts["video_sha256"]
        else None
    )
    from app.providers.llm.base import bind_reasoning_effort

    # Compiled source URLs omit snapshot IDs. Read the exported timeline, never the current head.
    version = await db.get(CompositionVersion, output.composition_version_id)
    if version is None or version.composition_id != output.composition_id:
        raise ReviewError("The exported version is unavailable.")
    source_materials_manifest = await build_source_materials_manifest(
        db,
        project_id=project_id,
        owner_id=owner_id,
        timeline=version.timeline,
        requirements=requirements,
    )

    try:
        with bind_reasoning_effort("low"):
            answer = await video_reviewer.call(
                requirements=requirements,
                source_materials=json.dumps(source_materials_manifest, ensure_ascii=False),
                review_round=2 if previous_report else 1,
                output_facts=json.dumps({k: output_facts[k] for k in ("output_id", "composition_version_id",
                                                                     "duration_frames", "fps")}),
                storyboard=json.dumps([{k: scene[k] for k in ("scene_id", "intent", "visual_description")
                                        if scene.get(k)} for scene in read["storyboard"]["scenes"]], ensure_ascii=False),
                presentation_mode=_presentation_mode(args),
                editorial_rhythm=json.dumps(rhythm, ensure_ascii=False, separators=(",", ":")),
                frame_facts=_frame_facts(frames, spec),
                deterministic_checks=json.dumps(inspection.model_dump(mode="json"), ensure_ascii=False),
                motion_review=json.dumps(motion_sampling, ensure_ascii=False),
                previous_review_facts=json.dumps(
                    _previous_review_facts(previous_report), ensure_ascii=False
                ),
                frames=_media_inputs(frames, pages),
            )
    except LLMError as exc:
        # A failed focused recheck must not erase or inherit the earlier report's
        # success. The shared seat closes from these real world facts instead.
        raise ReviewAttemptFailed(previous_report=previous_report) from exc
    report = _build_review_report(
        output_facts=output_facts,
        args=args,
        requirements=requirements,
        answer=answer,
        frames=frames,
        spec=spec,
        inspection=inspection,
        contact_sheets=contact_sheets,
        extract_and_sheet_ms=elapsed_ms,
        editorial_rhythm=rhythm,
        motion_sampling=motion_sampling,
    )
    report["file"] = file_facts
    # Merge on the database row so a concurrent writer of another quality key survives.
    existing_quality = case((func.jsonb_typeof(Output.quality) == "object", Output.quality),
                            else_=cast({}, JSONB))
    await db.execute(update(Output).where(Output.id == output.id).values(
        quality=existing_quality.op("||")(cast({"content_review": report}, JSONB))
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
) -> dict[str, Any]:
    """Summarize the project's prepared raw source materials and which ones made it into the cut."""
    snaps = list(
        await db.scalars(
            select(SourceSnapshot)
            .where(
                SourceSnapshot.origin_project_id == project_id,
                SourceSnapshot.owner_id == owner_id,
            )
            .order_by(SourceSnapshot.captured_at.asc())
            .limit(48)
        )
    )
    asset_ids = [s.asset_id for s in snaps if s.asset_id is not None]
    assets_by_id: dict[UUID, Asset] = {}
    if asset_ids:
        asset_rows = list(await db.scalars(select(Asset).where(Asset.id.in_(asset_ids))))
        assets_by_id = {a.id: a for a in asset_rows}

    direct, bound, motion = _review_references(timeline, requirements)
    raw_items: list[dict[str, Any]] = []
    derived_count = 0
    for snap in snaps:
        meta = dict(snap.meta or {})
        if _is_derived_snapshot(meta):
            derived_count += 1
            continue
        asset = assets_by_id.get(snap.asset_id) if snap.asset_id else None
        title = str(meta.get("title") or (asset.title if asset else None) or snap.kind or "source").strip()
        item: dict[str, Any] = {
            "title": title[:100],
            "kind": str(snap.kind or (asset.type if asset else "unknown")),
            "used_in_cut": snap.id in direct or snap.id in bound,
        }
        if snap.id in bound:
            item.update(program_bound=True, direct_clip=snap.id in direct)
        w, h = meta.get("width"), meta.get("height")
        if w and h:
            item["dimensions"] = f"{int(w)}x{int(h)}"
        dur = (asset.duration_seconds if asset else None) or (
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
        transcript = (asset.transcript or asset.extracted_text) if asset else None
        if isinstance(transcript, str) and any(ch.isalnum() for ch in transcript):
            item["text_excerpt"] = transcript.strip()[:200]
        raw_items.append(item)
        if len(raw_items) >= 32:
            break

    unused_titles = [it["title"] for it in raw_items if not it["used_in_cut"]]
    return {
        **({"motion_source_hints": motion} if motion else {}),
        "raw_total": len(raw_items),
        "raw_used": len(raw_items) - len(unused_titles),
        "raw_unused_titles": unused_titles[:16],
        "derived_cutouts_or_frames": derived_count,
        "materials": raw_items,
    }


def _extract_qa_decisions(question: dict[str, Any], answer: dict[str, Any]) -> list[dict[str, str]]:
    from app.chat.turn_projection import question_pairs

    out: list[dict[str, str]] = []
    try:
        for pair in question_pairs(question, answer):
            q = str(pair.get("question") or "").strip()
            a = str(pair.get("answer") or "").strip()
            if q and a:
                out.append({"question": q[:200], "answer": a[:240]})
    except Exception:  # noqa: BLE001
        return out
    return out


async def build_draft_review_dossier(
    db: AsyncSession,
    *,
    conversation_id: UUID | None,
    project_id: UUID,
    owner_id: UUID,
    current_request: str,
    timeline: dict[str, Any],
    explicit_skill: str | None = None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Collect the user's full multi-turn intent/Q&A dossier and the project's raw material manifest."""
    opening_request = ""
    follow_ups: list[str] = []
    creative_decisions: list[dict[str, str]] = []
    skill_name = explicit_skill

    if conversation_id is not None:
        rows = list(
            await db.scalars(
                select(Message)
                .where(Message.conversation_id == conversation_id)
                .order_by(Message.seq.asc())
            )
        )
        for row in rows:
            intent = row.intent or {}
            if not skill_name and isinstance(intent.get("skill"), str) and intent["skill"].strip():
                skill_name = intent["skill"].strip()
            if row.role == "user" and isinstance(row.content, str) and row.content.strip():
                txt = row.content.strip()
                if not opening_request:
                    opening_request = txt[:2400]
                elif txt != opening_request:
                    follow_ups.append(txt[:800])
            if isinstance(row.question, dict) and isinstance(row.answer, dict):
                creative_decisions.extend(_extract_qa_decisions(row.question, row.answer))

    cur = (current_request or "").strip()
    if not opening_request and cur:
        opening_request = cur[:2400]
    follow_ups = [t for t in follow_ups if t != cur][-6:]

    dossier: dict[str, Any] = {
        "opening_request": opening_request or "Review this cut against the highest visual and editorial bar.",
    }
    if follow_ups:
        dossier["follow_up_requests"] = follow_ups
    if cur and cur != opening_request:
        dossier["current_turn_request"] = cur[:800]
    if creative_decisions:
        dossier["creative_decisions_from_qa"] = creative_decisions[-10:]
    if skill_name:
        dossier["selected_skill"] = skill_name

    manifest = await build_source_materials_manifest(
        db,
        project_id=project_id,
        owner_id=owner_id,
        timeline=timeline,
        requirements=json.dumps(dossier, ensure_ascii=False),
    )
    return dossier, manifest


async def run_preview_director_review(
    *,
    requirements: str | dict[str, Any],
    spec: dict[str, Any],
    diagnostics: dict[str, Any],
    media: tuple[MediaInput, ...],
    sample_seconds: list[float] | None = None,
    visual_evidence_mode: str = "contact_sheet",
    source_materials: dict[str, Any] | None = None,
    review_round: int = 1,
    previous_review_facts: list[dict[str, Any]] | None = None,
) -> dict[str, Any] | None:
    """Run an independent, fresh-context Executive Director review on a pre-export full-film preview.

    Sees the user's full verbatim intent & Q&A dossier, the project's raw source material manifest,
    the rendered preview pixels/video, and deterministic macro pacing/repetition/FX/layout diagnostics
    — zero authoring sunk-cost history.
    """
    if not media:
        return None
    if isinstance(requirements, dict):
        req_json = json.dumps(requirements, ensure_ascii=False)
    else:
        if not requirements.strip():
            return None
        req_json = json.dumps({"opening_request": requirements.strip()}, ensure_ascii=False)
    from app.tools.video.agents import video_reviewer

    fps = _fps(spec)
    dur_frames = int(spec.get("duration_frames") or 0)
    output_facts = {
        "stage": "pre_export_preview",
        "width": spec.get("width"),
        "height": spec.get("height"),
        "duration_frames": dur_frames,
        "duration_seconds": round(dur_frames / float(fps), 2) if dur_frames else 0.0,
        "fps": str(fps),
    }
    sample_index = [
        {"frame_id": f"F{i + 1:02d}", "time_seconds": round(float(sec), 2)}
        for i, sec in enumerate(sample_seconds or [])
    ]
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
            "has_post_process",
            "optics_active",
        )
        if k in diagnostics
    }
    det_checks = {
        "layout_checks": diagnostics.get("layout_checks") or [],
        "av_sync_deltas": diagnostics.get("av_sync_deltas") or [],
        "portrait_cover_crops": diagnostics.get("portrait_cover_crops") or [],
    }
    from app.providers.llm.base import bind_reasoning_effort

    try:
        with bind_reasoning_effort("low"):
            answer = await video_reviewer.call(
                requirements=req_json,
                source_materials=json.dumps(source_materials, ensure_ascii=False) if source_materials else "null",
                review_round=max(1, int(review_round)),
                output_facts=json.dumps(output_facts, ensure_ascii=False),
                storyboard="[]",
                presentation_mode=visual_evidence_mode,
                editorial_rhythm=json.dumps(macro_rhythm, ensure_ascii=False, separators=(",", ":")),
                frame_facts=json.dumps(sample_index, ensure_ascii=False),
                deterministic_checks=json.dumps(det_checks, ensure_ascii=False),
                motion_review="null",
                previous_review_facts=(
                    json.dumps(previous_review_facts, ensure_ascii=False) if previous_review_facts else "null"
                ),
                frames=list(media),
            )
    except Exception:  # noqa: BLE001 — never crash review if critic call fails or is unconfigured in offline tests
        return None

    hard_defects = [f.model_dump(mode="json", exclude_none=True) for f in answer.findings if f.kind == "observed_issue"]
    upgrades = [f.model_dump(mode="json", exclude_none=True) for f in answer.findings if f.kind == "aesthetic_suggestion"]
    verdict = answer.verdict or ("blocked" if hard_defects else ("needs_polish" if upgrades else "ready"))
    return {
        "review_round": max(1, int(review_round)),
        "verdict": verdict,
        "summary": answer.summary or "",
        "hard_defects": hard_defects,
        "director_upgrades": upgrades[:4],
    }
