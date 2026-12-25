"""Direct revision Ops expanded into the ordinary editing algebra."""

from __future__ import annotations

import hashlib
import math
import unicodedata
from copy import deepcopy
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

from app.editing.edits import (
    AddClip,
    AddTrack,
    BindSource,
    Op,
    RemoveClip,
    SetSettings,
    SetSubtitles,
    SetTrackOrder,
    SetTransition,
    UpdateClip,
    apply_ops,
)
from app.editing.schemas import (
    Animation,
    AudioDuckMode,
    AudioObject,
    AudioTone,
    Clip,
    ClipSource,
    VersionSettings,
    CompositionContent,
    Easing,
    EditTarget,
    ImageObject,
    Keyframe,
    LayoutBox,
    SpeechObject,
    SubtitleCue,
    SubtitlePosition,
    SubtitleRenderMode,
    SubtitleStyle,
    SubtitleTrack,
    TimeRange,
    Track,
    Transform,
    VideoObject,
)
from app.editing.styles import (
    BackdropStyle,
    CompositionStyle,
    StylePresetId,
    contrast_ratio,
    pick_contrast_ink,
    relative_luminance,
    resolve_style_tokens,
)
from app.editing.caption_timing import is_cjk_char
from app.editing.fonts import FontId, font_ref_for_id
from app.editing.schemas import FontRef
from app.editing.text_presets import (
    KARAOKE_ACTIVE_SCALE,
    KARAOKE_DEFAULT_HIGHLIGHT_COLOR,
    TextBackgroundMode,
    TextStylePresetId,
    TextStylePresetToken,
    resolve_text_preset_token,
)
from app.editing.timing import (
    frames_to_ticks,
    output_ticks_to_source_ticks,
    source_ticks_to_output_ticks,
    seconds_to_ticks,
    ticks_to_frames,
)


class RevisionInputError(ValueError):
    def __init__(
        self,
        message: str,
        *,
        loc: list[str | int] | None = None,
        kind: str = "revision_input",
        issues: list[dict[str, Any]] | None = None,
    ):
        super().__init__(message)
        self.issues = issues or [{"loc": loc or [], "type": kind, "msg": message}]


def _keyframe(at: int, value: Any, *, bezier: bool = False) -> dict[str, Any]:
    return {
        "at": at,
        "value": value,
        "easing": {"kind": "cubic_bezier", "params": [0.16, 1.0, 0.3, 1.0]}
        if bezier
        else {"kind": "linear", "params": None},
    }


def _opacity(animation_id: str, object_id: str, duration: int) -> dict[str, Any]:
    from app.editing.timing import frames_to_ticks

    return {
        "animation_id": animation_id,
        "target_object_id": object_id,
        "text_part": None,
        "property": "opacity",
        "keyframes": [
            _keyframe(0, 0.0),
            _keyframe(min(frames_to_ticks(15, 90000, 30, 1), duration), 1.0, bezier=True),
        ],
    }


def _clip_locations(content: CompositionContent, clip_id: str) -> list[tuple[Any, Any]]:
    return [
        (track, clip)
        for track in content.timeline.tracks
        for clip in track.clips
        if clip.clip_id == clip_id
    ]


def fixed_visual_ops(content: CompositionContent, fact: dict[str, Any], *, source_id: UUID,
                     identity: str, scene_id: str | None, start: int, end: int, position: str,
                     width_ratio: float, margin_px: float, fade_in: bool = False) -> list[Op]:
    track_id = f"trk_overlay_{identity}"
    clip_id = f"clp_overlay_{identity}"
    object_id = f"obj_overlay_{identity}"
    existing_track = next(
        (track for track in content.timeline.tracks if track.track_id == track_id), None
    )
    if _clip_locations(content, clip_id):
        raise RevisionInputError(
            "this exact overlay already exists in the base version", kind="duplicate_overlay"
        )
    source_range = None
    if fact["kind"] == "video":
        source_duration = output_ticks_to_source_ticks(end - start, content.settings.timebase)
        if source_duration > (fact.get("duration_ticks") or 0):
            raise RevisionInputError(
                "overlay window exceeds the source video's real duration",
                loc=["action", "end_seconds"],
                kind="source_too_short",
            )
        source_range = TimeRange(start=0, end=source_duration)
    layout = _overlay_layout(content, fact, position, width_ratio, margin_px)
    obj = (
        VideoObject(kind="video", object_id=object_id, layout=layout, fit="contain")
        if fact["kind"] == "video"
        else ImageObject(kind="image", object_id=object_id, layout=layout, fit="contain")
    )
    animations = (
        [_opacity(f"anm_{clip_id}_fade", object_id, end - start)]
        if fade_in
        else []
    )
    order = (
        existing_track.order
        if existing_track is not None
        else (
            max(
                (track.order for track in content.timeline.tracks if track.kind == "visual"),
                default=-1,
            )
            + 1
        )
    )
    ops: list[Op] = []
    if source_id not in {binding.snapshot_id for binding in content.sources}:
        ops.append(BindSource(op="bind_source", snapshot_id=source_id))
    if existing_track is None:
        ops.append(
            AddTrack.model_validate(
                {
                    "op": "add_track",
                    "track": {
                        "track_id": track_id,
                        "kind": "visual",
                        "role": "effect",
                        "order": order,
                        "clips": [],
                    },
                }
            )
        )
    ops.append(
        AddClip.model_validate(
            {
                "op": "add_clip",
                "track_id": track_id,
                "clip": {
                    "clip_id": clip_id,
                    "range": {"start": start, "end": end},
                    "scene_id": scene_id,
                    "source": {
                        "snapshot_id": str(source_id),
                        "snapshot_digest": fact["digest"],
                        "source_range": source_range.model_dump(mode="json")
                        if source_range
                        else None,
                    },
                    "object": obj.model_dump(mode="json"),
                    "animations": animations,
                },
            }
        )
    )
    return ops


def music_clips_for_window(
    *, settings: VersionSettings, start: int, end: int, source_id: UUID, digest: str,
    source_ticks: int, id_stem: str, gain_db: float,
    fade_in_seconds: float | None, fade_out_seconds: float | None,
    source_start_ticks: int = 0,
    loop: bool = True,
    pan: float = 0.0,
    pitch_semitones: float = 0.0,
    tone: AudioTone = "none",
    duck_mode: AudioDuckMode | None = None,
    vacuum_windows: list | None = None,
) -> list[Clip]:
    """Build a single clean audio clip for music/ambience windows.

    Uses native ``AudioObject.loop=True`` instead of fragmenting long beds into
    multiple ``clp_xxx_2`` / ``clp_xxx_3`` slices.
    """
    rate = settings.timebase
    frame_clock = (rate, settings.fps.num, settings.fps.den)
    frame_ticks = frames_to_ticks(1, *frame_clock)
    if source_start_ticks < 0 or source_start_ticks >= source_ticks:
        raise ValueError("source_start_seconds must be within the music recording duration.")
    loop_ticks = source_ticks_to_output_ticks(source_ticks, rate)
    if loop_ticks < max(1, frame_ticks):
        raise ValueError("Music duration must span at least one output frame.")
    first_source_ticks = source_ticks - source_start_ticks
    first_out_ticks = source_ticks_to_output_ticks(first_source_ticks, rate)
    if first_out_ticks < max(1, frame_ticks):
        raise ValueError("Remaining music duration after source_start_seconds must span at least one output frame.")
    if ticks_to_frames(start, *frame_clock) >= ticks_to_frames(end, *frame_clock):
        raise ValueError("Music clip must span at least one output frame.")

    needed_source_ticks = output_ticks_to_source_ticks(end - start, rate)
    if loop:
        source_end = source_ticks if needed_source_ticks > first_source_ticks else (source_start_ticks + needed_source_ticks)
    else:
        if needed_source_ticks > first_source_ticks:
            raise ValueError("Only looping audio can extend past its recording duration.")
        source_end = source_start_ticks + needed_source_ticks
    object_id = f"obj_{id_stem}"
    gain = build_audio_gain_animation(
        object_id=object_id,
        clip_start_ticks=start,
        clip_end_ticks=end,
        timebase=rate,
        fps_num=settings.fps.num,
        fps_den=settings.fps.den,
        fade_in_seconds=fade_in_seconds,
        fade_out_seconds=fade_out_seconds,
    )
    return [
        Clip(
            clip_id=f"clp_{id_stem}",
            range=TimeRange(start=start, end=end),
            source=ClipSource(
                snapshot_id=source_id,
                snapshot_digest=digest,
                source_range=TimeRange(start=source_start_ticks, end=source_end),
            ),
            object=AudioObject(
                kind="audio",
                object_id=object_id,
                gain_db=gain_db,
                loop=loop,
                pan=pan,
                pitch_semitones=pitch_semitones,
                tone=tone,
                duck_mode=duck_mode,
                vacuum_windows=list(vacuum_windows or []),
            ),
            animations=[Animation.model_validate(gain)] if gain else [],
        )
    ]


def build_audio_gain_animation(
    *,
    object_id: str,
    clip_start_ticks: int,
    clip_end_ticks: int,
    timebase: int,
    fps_num: int,
    fps_den: int,
    fade_in_seconds: float | None = None,
    fade_out_seconds: float | None = None,
) -> dict[str, Any] | None:
    """Build one frame-safe piecewise linear `audio.gain` Animation dict.

    Evaluates fade-in and fade-out at deduplicated integer-frame breakpoints so
    keyframes never collapse on quantization and always stay inside [0.0, 1.0].
    Routine speech ducking is handled automatically by four-bus-v2.
    """
    from app.editing.timing import frames_to_ticks, ticks_to_frames

    dur_ticks = clip_end_ticks - clip_start_ticks
    if dur_ticks <= 0:
        return None
    fade_in_ticks = seconds_to_ticks(fade_in_seconds, timebase) if fade_in_seconds and fade_in_seconds > 0 else 0
    fade_out_ticks = seconds_to_ticks(fade_out_seconds, timebase) if fade_out_seconds and fade_out_seconds > 0 else 0
    fade_in_ticks = min(fade_in_ticks, dur_ticks)
    fade_out_ticks = min(fade_out_ticks, dur_ticks)

    if fade_in_ticks == 0 and fade_out_ticks == 0:
        return None

    max_frame = ticks_to_frames(dur_ticks, timebase, fps_num, fps_den)
    # Snap short sub-frame fades to at least 1 video frame so a short fade_in /
    # fade_out (e.g. 20ms at 24fps) never collapses onto frame 0 or max_frame
    # and turns the entire clip into a multi-second ramp from silence.
    eff_fade_in = fade_in_ticks
    if fade_in_ticks > 0 and max_frame >= 2:
        in_frame = max(1, min(max_frame - 1, ticks_to_frames(fade_in_ticks, timebase, fps_num, fps_den)))
        eff_fade_in = min(dur_ticks, frames_to_ticks(in_frame, timebase, fps_num, fps_den))
    eff_fade_out = fade_out_ticks
    if fade_out_ticks > 0 and max_frame >= 2:
        out_start_frame = min(
            max_frame - 1,
            max(1, ticks_to_frames(max(0, dur_ticks - fade_out_ticks), timebase, fps_num, fps_den)),
        )
        eff_fade_out = max(1, dur_ticks - min(dur_ticks, frames_to_ticks(out_start_frame, timebase, fps_num, fps_den)))

    raw_points: set[int] = {0, dur_ticks}
    if eff_fade_in > 0:
        raw_points.add(eff_fade_in)
    if eff_fade_out > 0:
        raw_points.add(max(0, dur_ticks - eff_fade_out))

    def eval_envelope(t: int) -> float:
        g = 1.0
        if eff_fade_in > 0 and t < eff_fade_in:
            g *= max(0.0, min(1.0, t / eff_fade_in))
        if eff_fade_out > 0 and t > dur_ticks - eff_fade_out:
            rem = dur_ticks - t
            g *= max(0.0, min(1.0, rem / eff_fade_out))
        return round(max(0.0, min(1.0, g)), 4)

    # Snap breakpoints to unique quantized frames inside [0, dur_ticks]
    by_frame: dict[int, int] = {}
    for t in sorted(raw_points):
        f = max(0, min(max_frame, ticks_to_frames(t, timebase, fps_num, fps_den)))
        tick = 0 if f == 0 else (dur_ticks if f == max_frame else min(dur_ticks, frames_to_ticks(f, timebase, fps_num, fps_den)))
        by_frame[f] = tick

    keyframes = [
        {
            "at": by_frame[f],
            "value": eval_envelope(by_frame[f]),
            "easing": {"kind": "linear", "params": None},
        }
        for f in sorted(by_frame)
    ]
    if len(keyframes) < 2:
        return None
    return {
        "animation_id": f"anim_gain_{object_id[:48]}",
        "target_object_id": object_id,
        "text_part": None,
        "property": "audio.gain",
        "keyframes": keyframes,
    }


def fixed_audio_ops(content, *, source_id, source_digest, track_id, role, clip_id, object_id,
                    scene_id, start, end, source_start, source_end, gain_db,
                    fade_in_seconds: float | None = None, fade_out_seconds: float | None = None,
                    loop: bool = False, pan: float = 0.0, pitch_semitones: float = 0.0,
                    tone: AudioTone = "none", duck_mode: AudioDuckMode | None = None,
                    vacuum_windows: list | None = None,
                    playback_rate: float = 1.0, preserve_pitch: bool = True):
    ops: list[Op] = []
    if source_id not in {binding.snapshot_id for binding in content.sources}:
        ops.append(BindSource(op="bind_source", snapshot_id=source_id))
    if not any(track.track_id == track_id for track in content.timeline.tracks):
        ops.append(AddTrack(
            op="add_track",
            track={
                "track_id": track_id,
                "kind": "audio",
                "role": role,
                "order": max(
                    (track.order for track in content.timeline.tracks if track.kind == "audio"),
                    default=-1,
                ) + 1,
                "clips": [],
            },
        ))
    gain_anim = (
        build_audio_gain_animation(
            object_id=object_id,
            clip_start_ticks=start,
            clip_end_ticks=end,
            timebase=content.settings.timebase,
            fps_num=content.settings.fps.num,
            fps_den=content.settings.fps.den,
            fade_in_seconds=fade_in_seconds,
            fade_out_seconds=fade_out_seconds,
        )
        if (fade_in_seconds is not None or fade_out_seconds is not None)
        else None
    )
    clip_payload: dict[str, Any] = {
        "clip_id": clip_id,
        "range": {"start": start, "end": end},
        "scene_id": scene_id,
        "source": {
            "snapshot_id": str(source_id),
            "snapshot_digest": source_digest,
            "source_range": {
                "start": source_start,
                "end": source_end,
            },
        },
        "object": AudioObject(
            kind="audio",
            object_id=object_id,
            gain_db=gain_db,
            loop=loop,
            pan=pan,
            pitch_semitones=pitch_semitones,
            tone=tone,
            duck_mode=duck_mode,
            vacuum_windows=list(vacuum_windows or []),
        ).model_dump(mode="json"),
        "animations": [gain_anim] if gain_anim else [],
    }
    if playback_rate != 1.0:
        clip_payload["playback_rate"] = playback_rate
    if not preserve_pitch:
        clip_payload["preserve_pitch"] = False
    ops.append(AddClip(
        op="add_clip",
        track_id=track_id,
        clip=clip_payload,
    ))
    return ops


def _overlay_layout(
    content: CompositionContent, fact: dict[str, Any], position: str, width_ratio: float, margin_px: float
) -> LayoutBox:
    media = fact.get("meta") or {}
    dimensions = media.get("media") or media
    width, height = dimensions.get("width"), dimensions.get("height")
    if not isinstance(width, int) or not isinstance(height, int) or width <= 0 or height <= 0:
        raise RevisionInputError(
            "overlay source lacks probed pixel dimensions",
            loc=["action", "source_id"],
            kind="source_not_ready",
        )
    box_width = content.settings.width * width_ratio
    box_height = box_width * height / width
    available_height = content.settings.height - 2 * margin_px
    if box_height > available_height or box_width > content.settings.width - 2 * margin_px:
        raise RevisionInputError(
            "width_ratio and source aspect do not fit inside the canvas margins",
            loc=["action", "width_ratio"],
            kind="layout_out_of_bounds",
        )
    x = (
        margin_px
        if position.endswith("left")
        else content.settings.width - margin_px - box_width
    )
    y = (
        margin_px
        if position.startswith("top")
        else content.settings.height - margin_px - box_height
    )
    return LayoutBox(x=x, y=y, width=box_width, height=box_height)


def composition_style_ops(
    content: CompositionContent,
    *,
    preset_id: StylePresetId,
    accent_color: str | None = None,
    canvas_bg: str | None = None,
    backdrop_style: BackdropStyle | None = None,
    theme: Literal["dark", "light"] | None = None,
    update_captions: bool = True,
    update_transitions: bool = False,
) -> tuple[list[Op], dict[str, Any]]:
    """Build atomic edit ops to apply a first-class CompositionStyle.

    Guardrails:
    - Never touches any audio track (``track.kind == "audio"``).
    - Preserve independent captions and readable titles. Apply the caption
      treatment only to derived captions when ``update_captions=True``.
    """
    new_style = CompositionStyle(
        preset_id=preset_id,
        accent_color=accent_color,
        canvas_bg=canvas_bg,
        backdrop_style=backdrop_style,
        theme=theme,
    )
    tokens = resolve_style_tokens(new_style)
    ops: list[Op] = []

    new_settings = content.settings.model_copy(
        update={"style": new_style, "background": tokens["canvas_bg"]}
    )
    if new_settings != content.settings:
        ops.append(SetSettings(op="set_settings", settings=new_settings))

    captions_updated = 0
    independent_captions_preserved = 0
    title_texts_contrast_adapted = 0
    transitions_updated = 0

    if update_captions and content.timeline.subtitles is not None and content.timeline.subtitles.cues:
        sub_ops, _ = set_subtitles_ops(
            content.model_copy(update={"settings": new_settings}),
            preset_id=content.timeline.subtitles.style.preset,
            highlight_color=tokens["accent"],
        )
        ops.extend(sub_ops)
        captions_updated = len(content.timeline.subtitles.cues)

    if update_transitions:
        target_kind = tokens["default_transition"]
        for trn in content.timeline.transitions:
            if trn.kind != target_kind:
                ops.append(
                    SetTransition(
                        op="set_transition",
                        transition=trn.model_copy(update={"kind": target_kind}),
                    )
                )
                transitions_updated += 1

    summary: dict[str, Any] = {
        "style": new_style.model_dump(mode="json"),
        "preset_id": new_style.preset_id,
        "canvas_bg": tokens["canvas_bg"],
        "theme": tokens["theme"],
        "backdrop_style": tokens["backdrop_style"],
        "accent": tokens["accent"],
        "captions_updated": captions_updated,
        "independent_captions_preserved": independent_captions_preserved,
        "title_texts_contrast_adapted": title_texts_contrast_adapted,
        "transitions_updated": transitions_updated,
    }
    return ops, summary


TextPosition = Literal[
    "bottom",
    "top",
    "center",
    "bottom_left",
    "top_left",
    "bottom_right",
    "top_right",
]


def text_safe_layout(
    width: int,
    height: int,
    position: TextPosition,
    *,
    role: Literal["title", "caption"] = "title",
) -> LayoutBox:
    """Compute a broadcast/feed-safe LayoutBox for a native text or caption clip."""
    if height > width:
        # 9:16 vertical feed safe zone (clears Douyin/TikTok/Reels/Xiaohongshu UI:
        # top ~13% status/tabs, bottom ~23% caption/cart/nav, right ~16% action rail).
        mx_left = float(round(width * 0.06))
        mx_right = float(round(width * 0.16))
        mx_sym = float(round(width * 0.08))
        mt = float(round(height * 0.13))
        mb = float(round(height * 0.23))

        if position == "bottom":
            if role == "caption":
                # Horizontally symmetric centered box that clears both bottom feed UI
                # (~22.5%) and the right action rail (>=14%), avoiding left-skewed subtitles.
                mx_cap = float(math.ceil(width * 0.14))
                mb_cap = float(round(height * 0.225))
                box_w = float(max(120, width - 2 * int(mx_cap)))
                box_h = float(max(140, round(height * 0.115)))
                y = float(max(0.0, height - mb_cap - box_h))
                return LayoutBox(x=mx_cap, y=y, width=box_w, height=box_h)
            box_w = float(max(120, width - int(mx_left) - int(mx_right)))
            box_h = float(max(130, round(height * 0.14)))
            y = float(max(0.0, height - mb - box_h))
            return LayoutBox(x=mx_left, y=y, width=box_w, height=box_h)
        if position in ("top", "center"):
            mx_row = float(round(width * (0.08 if position == "top" else 0.13)))
            box_w = float(max(120, width - 2 * int(mx_row)))
            box_h = float(max(130, round(height * (0.12 if role == "caption" else 0.15))))
            y = mt if position == "top" else float(max(0.0, (height - box_h) / 2.0))
            return LayoutBox(x=mx_row, y=y, width=box_w, height=box_h)

        corner_w = float(max(160, round(width * 0.56)))
        corner_h = float(max(110, round(height * 0.10)))
        x = mx_left if position.endswith("left") else float(max(0.0, width - mx_right - corner_w))
        y = mt if position.startswith("top") else float(max(0.0, height - mb - corner_h))
        return LayoutBox(x=x, y=y, width=corner_w, height=corner_h)

    mx = float(round(width * 0.08))
    mb = float(round(height * 0.055))
    mt = float(round(height * 0.065))

    if position in ("bottom", "top", "center"):
        box_w = float(max(120, width - 2 * int(mx)))
        box_h = float(max(130, round(height * (0.16 if role == "caption" else 0.18))))
        if position == "bottom":
            y = float(max(0.0, height - mb - box_h))
        elif position == "top":
            y = mt
        else:
            y = float(max(0.0, (height - box_h) / 2.0))
        return LayoutBox(x=mx, y=y, width=box_w, height=box_h)

    corner_w = float(max(160, round(width * 0.44)))
    corner_h = float(max(110, round(height * 0.12)))
    x = mx if position.endswith("left") else float(max(0.0, width - mx - corner_w))
    y = mt if position.startswith("top") else float(max(0.0, height - mb - corner_h))
    return LayoutBox(x=x, y=y, width=corner_w, height=corner_h)


def _default_align_for_position(position: TextPosition) -> Literal["left", "center", "right"]:
    if position.endswith("left"):
        return "left"
    if position.endswith("right"):
        return "right"
    return "center"


def _default_font_size(
    width: int,
    role: Literal["title", "caption"],
    *,
    height: int | None = None,
) -> int:
    if height is not None and height > width:
        if role == "caption":
            return max(36, round(width * 52 / 1080))
        return max(48, round(width * 76 / 1080))
    if role == "caption":
        return max(28, round(width * 40 / 1920))
    return max(36, round(width * 56 / 1920))


def _pick_or_create_text_track(
    content: CompositionContent,
    *,
    role: Literal["title", "caption"],
    ranges: list[TimeRange],
    preferred_prefix: str | None = None,
) -> tuple[str, list[Op]]:
    """Find a non-overlapping visual track for ``role``, or create one preserving main < title < caption."""
    visual_tracks = [t for t in content.timeline.tracks if t.kind == "visual"]

    def overlaps_any(track: Track) -> bool:
        return any(
            c.range.start < r.end and r.start < c.range.end
            for c in track.clips
            for r in ranges
        )

    candidates = sorted(
        (t for t in visual_tracks if t.role == role),
        key=lambda t: t.order,
    )
    reusable = next((t for t in candidates if not overlaps_any(t)), None)
    if reusable is not None:
        return reusable.track_id, []

    prefix = preferred_prefix or (f"trk_{role}")
    existing_ids = {t.track_id for t in content.timeline.tracks}
    track_id = prefix
    suffix = 2
    while track_id in existing_ids:
        track_id = f"{prefix}_{suffix}"
        suffix += 1

    ops: list[Op] = []
    if role == "caption":
        desired_order = max((t.order for t in visual_tracks), default=-1) + 1
    else:
        above_roles = {"caption"}
        below = [t for t in visual_tracks if t.role not in above_roles]
        above = sorted((t for t in visual_tracks if t.role in above_roles), key=lambda t: t.order)
        desired_order = max((t.order for t in below), default=-1) + 1
        to_bump = sorted(
            (t for t in visual_tracks if t.order >= desired_order),
            key=lambda t: t.order,
            reverse=True,
        )
        if any(t.role not in above_roles for t in to_bump):
            if above:
                min_above = min(t.order for t in above)
                non_above_below_min = [
                    t for t in visual_tracks if t.role not in above_roles and t.order < min_above
                ]
                desired_order = max((t.order for t in non_above_below_min), default=-1) + 1
                to_bump = sorted(
                    (t for t in visual_tracks if t.order >= desired_order),
                    key=lambda t: t.order,
                    reverse=True,
                )
            else:
                desired_order = max((t.order for t in visual_tracks), default=-1) + 1
                to_bump = []
        for track in to_bump:
            ops.append(SetTrackOrder(op="set_track_order", track_id=track.track_id, order=track.order + 1))

    ops.append(
        AddTrack(
            op="add_track",
            track=Track(track_id=track_id, kind="visual", role=role, order=desired_order, clips=[]),
        )
    )
    return track_id, ops


def _text_token(settings: VersionSettings, preset_id: TextStylePresetId) -> TextStylePresetToken:
    if settings.style is None:
        theme = "dark" if relative_luminance(settings.background) < 0.35 else "light"
    else:
        tokens = resolve_style_tokens(settings.style)
        theme = tokens["theme"]
        if tokens["preset_id"] == "custom":
            # Custom canvases can contradict the requested UI theme.
            if preset_id == "clean":
                return tokens["caption_style"]
            ink = pick_contrast_ink(tokens["canvas_bg"], dark_candidate="#000000")
            theme = "dark" if ink == "#FFFFFF" else "light"
    return resolve_text_preset_token(preset_id, theme)



def _default_subtitle_highlight(settings: VersionSettings, color: str | None) -> str:
    if color is not None:
        return color.upper()
    if settings.style is not None:
        return resolve_style_tokens(settings.style)["accent"]
    return KARAOKE_DEFAULT_HIGHLIGHT_COLOR


def resolve_subtitle_style(
    settings: VersionSettings,
    existing: SubtitleStyle | None = None,
    *,
    preset_id: TextStylePresetId | None = None,
    font_id: FontId | None = None,
    font_size: int | None = None,
    position: SubtitlePosition | None = None,
    y_offset_px: float | None = None,
    color: str | None = None,
    highlight_color: str | None = None,
    karaoke: bool | None = None,
    weight: int | None = None,
    line_height: float | None = None,
    letter_spacing: float | None = None,
    text_transform: Literal["none", "uppercase"] | None = None,
    secondary_line_scale: float | None = None,
    secondary_line_opacity: float | None = None,
    background: str | None = None,
    clear_background: bool = False,
    background_mode: TextBackgroundMode | None = None,
    background_opacity: float | None = None,
    background_padding: tuple[float, float] | None = None,
    background_radius: float | None = None,
    border_color: str | None = None,
    border_width: float | None = None,
    clear_border: bool = False,
) -> SubtitleStyle:
    """Resolve one unified whole-film SubtitleStyle from preset + incremental overrides."""
    base_preset: TextStylePresetId = preset_id or (existing.preset if existing else "clean")
    if existing is None or preset_id is not None:
        token = _text_token(settings, base_preset)
        default_font = font_id or settings.caption_font_id
        data: dict[str, Any] = {
            "preset": base_preset,
            "font_size": (
                existing.font_size
                if (existing is not None and font_size is None)
                else (font_size or _default_font_size(settings.width, "caption", height=settings.height))
            ),
            "font": FontRef(**font_ref_for_id(default_font)) if default_font else (existing.font if existing else FontRef()),
            "position": existing.position if (existing is not None and position is None) else (position or "bottom"),
            "y_offset_px": existing.y_offset_px if (existing is not None and y_offset_px is None) else (y_offset_px or 0.0),
            "color": token["color"],
            "highlight_color": (
                existing.highlight_color
                if (existing is not None and highlight_color is None)
                else _default_subtitle_highlight(settings, highlight_color)
            ),
            "karaoke": existing.karaoke if (existing is not None and karaoke is None) else bool(karaoke),
            "weight": token["weight"],
            "line_height": existing.line_height if (existing is not None and line_height is None) else (line_height or 1.22),
            "letter_spacing": existing.letter_spacing if (existing is not None and letter_spacing is None) else (letter_spacing or 0.0),
            "text_transform": token.get("text_transform", "none"),
            "secondary_line_scale": token.get("secondary_line_scale", 0.76),
            "secondary_line_opacity": token.get("secondary_line_opacity", 0.88),
            "background": token.get("background"),
            "background_mode": token.get("background_mode", "box"),
            "background_opacity": token.get("background_opacity", 1.0),
            "background_padding": tuple(token.get("background_padding") or (0.0, 0.0)),
            "background_radius": token.get("background_radius", 0.0),
            "border": token.get("border"),
            "strokes": list(token.get("strokes") or []),
            "shadows": list(token.get("shadows") or []),
        }
    else:
        data = existing.model_dump()

    if font_id is not None:
        data["font"] = FontRef(**font_ref_for_id(font_id))
    if font_size is not None:
        data["font_size"] = font_size
    if position is not None:
        data["position"] = position
    if y_offset_px is not None:
        data["y_offset_px"] = y_offset_px
    if color is not None:
        data["color"] = color.upper()
    if highlight_color is not None:
        data["highlight_color"] = highlight_color.upper()
    if karaoke is not None:
        data["karaoke"] = karaoke
    if weight is not None:
        data["weight"] = weight
    if line_height is not None:
        data["line_height"] = line_height
    if letter_spacing is not None:
        data["letter_spacing"] = letter_spacing
    if text_transform is not None:
        data["text_transform"] = text_transform
    if secondary_line_scale is not None:
        data["secondary_line_scale"] = secondary_line_scale
    if secondary_line_opacity is not None:
        data["secondary_line_opacity"] = secondary_line_opacity

    if clear_background:
        data.update(
            background=None,
            background_mode="box",
            background_opacity=1.0,
            background_padding=(0.0, 0.0),
            background_radius=0.0,
            border=None,
        )
    if background is not None:
        data["background"] = background.upper()
        if background_opacity is None and data.get("background_opacity", 1.0) == 1.0 and preset_id is None:
            data["background_opacity"] = 0.72
        if not any(data.get("background_padding") or ()):
            data["background_padding"] = (24.0, 12.0)
        if background_radius is None and not data.get("background_radius"):
            data["background_radius"] = 16.0
    if background_mode is not None:
        data["background_mode"] = background_mode
    if background_opacity is not None:
        data["background_opacity"] = background_opacity
    if background_padding is not None:
        data["background_padding"] = background_padding
    if background_radius is not None:
        data["background_radius"] = background_radius
    if clear_border:
        data["border"] = None
    elif border_color is not None or border_width is not None:
        prev_border = data.get("border") or {}
        b_col = (border_color or (prev_border.get("color") if isinstance(prev_border, dict) else None) or "#FFFFFF").upper()
        b_w = border_width if border_width is not None else (prev_border.get("width") if isinstance(prev_border, dict) else 1.0)
        data["border"] = {"color": b_col, "width": b_w}

    return SubtitleStyle.model_validate(data)


def set_subtitles_ops(
    content: CompositionContent,
    *,
    clear: bool = False,
    cues: list[SubtitleCue] | None = None,
    render_mode: SubtitleRenderMode | None = None,
    preset_id: TextStylePresetId | None = None,
    font_id: FontId | None = None,
    font_size: int | None = None,
    position: SubtitlePosition | None = None,
    y_offset_px: float | None = None,
    color: str | None = None,
    highlight_color: str | None = None,
    karaoke: bool | None = None,
    weight: int | None = None,
    line_height: float | None = None,
    letter_spacing: float | None = None,
    text_transform: Literal["none", "uppercase"] | None = None,
    secondary_line_scale: float | None = None,
    secondary_line_opacity: float | None = None,
    background: str | None = None,
    clear_background: bool = False,
    background_mode: TextBackgroundMode | None = None,
    background_opacity: float | None = None,
    background_padding: tuple[float, float] | None = None,
    background_radius: float | None = None,
    border_color: str | None = None,
    border_width: float | None = None,
    clear_border: bool = False,
) -> tuple[list[Op], dict[str, Any]]:
    """Build atomic SetSubtitles op replacing or updating the whole-film SubtitleTrack."""
    if clear:
        return [SetSubtitles(op="set_subtitles", subtitles=None)], {
            "cleared": True,
            "cue_count": 0,
        }

    existing = content.timeline.subtitles
    final_cues = list(cues) if cues is not None else (list(existing.cues) if existing is not None else [])
    if not final_cues:
        raise RevisionInputError(
            "set_subtitles needs cues (from dialogue word alignment or lines) when no subtitles exist yet.",
            loc=["lines"],
            kind="missing_subtitles",
        )
    style = resolve_subtitle_style(
        content.settings,
        existing.style if existing is not None else None,
        preset_id=preset_id,
        font_id=font_id,
        font_size=font_size,
        position=position,
        y_offset_px=y_offset_px,
        color=color,
        highlight_color=highlight_color,
        karaoke=karaoke,
        weight=weight,
        line_height=line_height,
        letter_spacing=letter_spacing,
        text_transform=text_transform,
        secondary_line_scale=secondary_line_scale,
        secondary_line_opacity=secondary_line_opacity,
        background=background,
        clear_background=clear_background,
        background_mode=background_mode,
        background_opacity=background_opacity,
        background_padding=background_padding,
        background_radius=background_radius,
        border_color=border_color,
        border_width=border_width,
        clear_border=clear_border,
    )
    mode: SubtitleRenderMode = render_mode or (existing.render_mode if existing is not None else "builtin")
    track = SubtitleTrack(style=style, cues=final_cues, render_mode=mode)
    return [SetSubtitles(op="set_subtitles", subtitles=track)], {
        "cleared": False,
        "render_mode": mode,
        "cue_count": len(final_cues),
        "style": {
            "preset": style.preset,
            "font_size": style.font_size,
            "position": style.position,
            "y_offset_px": style.y_offset_px,
            "color": style.color,
            "highlight_color": style.highlight_color,
            "karaoke": style.karaoke,
            "background": style.background,
            "background_mode": style.background_mode,
            "background_opacity": style.background_opacity,
            "background_radius": style.background_radius,
        },
        "cues": [
            {
                "cue_id": c.cue_id,
                "start_s": c.start_s,
                "end_s": c.end_s,
                "text": c.text,
                "word_count": len(c.words or []),
            }
            for c in final_cues
        ],
    }


__all__ = [
    "RevisionInputError",
    "TextPosition",
    "composition_style_ops",
    "resolve_subtitle_style",
    "set_subtitles_ops",
    "text_safe_layout",
]
