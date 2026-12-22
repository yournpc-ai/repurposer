"""Direct revision Ops expanded into the ordinary editing algebra."""

from __future__ import annotations

import hashlib
import math
import unicodedata
from copy import deepcopy
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

from app.editing.animation import derive_text_parts
from app.editing.edits import (
    AddClip,
    AddTrack,
    BindSource,
    Op,
    RemoveClip,
    SetSettings,
    SetTrackOrder,
    SetTransition,
    UpdateClip,
    TextAnimationTargetLost,
    apply_ops,
    remap_text_animations,
    replace_text_ops,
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
    SourceCaptionDerivation,
    SpeechObject,
    TextObject,
    TextPartTarget,
    TextStyle,
    TimeRange,
    Track,
    Transform,
    VideoObject,
    speech_text_digest,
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

    for track in content.timeline.tracks:
        if track.kind != "visual":
            # Audio decoupling law: never touch dialogue, music, or effect audio tracks.
            continue
        for clip in track.clips:
            obj = clip.object
            if isinstance(obj, TextObject):
                if obj.caption is None:
                    # Preserve readable or surface-backed titles; adapt only unbacked low-contrast titles.
                    if (
                        obj.style.background is None
                        and contrast_ratio(obj.style.color, tokens["canvas_bg"]) < 3.0
                        and not any(
                            layer.width >= 1 and layer.opacity >= 0.5
                            and contrast_ratio(layer.color, tokens["canvas_bg"]) >= 3.0
                            for layer in obj.strokes or []
                        )
                    ):
                        adapted_color = (
                            tokens["ink"]
                            if (obj.style.weight >= 700 or obj.style.font_size >= 48)
                            else tokens["secondary_ink"]
                        )
                        updates = _text_appearance(obj, color=adapted_color)
                        updated_obj = TextObject.model_validate({**obj.model_dump(), **updates})
                        if updated_obj != obj:
                            ops.append(UpdateClip(
                                op="update_clip", clip_id=clip.clip_id, object=updated_obj,
                                animations=_recolor_karaoke(clip, obj.style.color, adapted_color),
                            ))
                            title_texts_contrast_adapted += 1
                    continue
                if obj.caption.state == "independent":
                    independent_captions_preserved += 1
                    continue
                if update_captions and obj.caption.state == "derived":
                    updates = _text_appearance(obj, token=tokens["caption_style"])
                    updated_obj = TextObject.model_validate({**obj.model_dump(), **updates})
                    if updated_obj != obj:
                        ops.append(UpdateClip(
                            op="update_clip", clip_id=clip.clip_id, object=updated_obj,
                            animations=_recolor_karaoke(clip, obj.style.color, updated_obj.style.color),
                        ))
                        captions_updated += 1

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


def _text_appearance(
    obj: TextObject | None,
    *,
    token: TextStylePresetToken | None = None,
    treatment: dict[str, Any] | None = None,
    clear_background: bool = False,
    font_id: FontId | None = None,
    color: str | None = None,
    background: str | None = None,
    background_mode: TextBackgroundMode | None = None,
    background_opacity: float | None = None,
    background_radius: float | None = None,
    background_padding: tuple[float, float] | None = None,
    **typography: Any,
) -> dict[str, Any]:
    """Merge the current object, optional preset and explicit CSS in that order."""
    style = obj.style.model_dump() if obj else {}
    updates: dict[str, Any] = {}
    if token is not None:
        style.update({k: v for k, v in token.items() if k not in ("strokes", "shadows")})
        updates.update(strokes=token["strokes"], shadows=token["shadows"])
    updates.update(treatment or {})
    if font_id is not None:
        style["font"] = FontRef(**font_ref_for_id(font_id))
    if color is not None:
        style["color"] = color.upper()
        if token is None and "shadows" not in updates and relative_luminance(color) < 0.35:
            shadows = obj.shadows if obj else None
            updates["shadows"] = [sh for sh in shadows or [] if relative_luminance(sh.color) >= 0.2]
    if clear_background:
        style.update(background=None, background_mode="box", background_opacity=1.0,
                     background_padding=(0.0, 0.0), background_radius=0.0, border=None)
    if background is not None:
        # A plain fill gets a fitted plate. Never rewrite an explicit mode or a preset's plate.
        if background_mode is None and not style.get("background") and style.get("background_mode", "box") == "box":
            background_mode = "pill"
            if background_opacity is None and style.get("background_opacity", 1.0) == 1.0:
                background_opacity = 0.78
        style["background"] = background.upper()
    if background_mode is not None:
        style["background_mode"] = background_mode
    if background_opacity is not None:
        style["background_opacity"] = background_opacity
    if background_padding is not None:
        style["background_padding"] = background_padding
    elif (background or background_mode) and not any(style.get("background_padding", ())):
        mode = style.get("background_mode", "box")
        if mode in ("pill", "box"):
            style["background_padding"] = {"pill": (20, 10), "box": (18, 10)}[mode]
            if not style.get("background_radius"):
                style["background_radius"] = {"pill": 10, "box": 0}[mode]
    if background_radius is not None:
        style["background_radius"] = background_radius
    style.update({k: v for k, v in typography.items() if v is not None})
    updates["style"] = TextStyle.model_validate(style)
    return updates


def _insert_text_appearance(
    settings: VersionSettings,
    *,
    role: Literal["title", "caption"],
    position: TextPosition,
    preset_id: TextStylePresetId | None,
    treatment: dict[str, Any] | None,
    font_id: FontId | None,
    font_size: int | None,
    align: Literal["left", "center", "right"] | None,
    line_height: float | None,
    color: str | None,
    **overrides: Any,
) -> dict[str, Any]:
    token = _text_token(settings, preset_id or "clean")
    if preset_id is None and color is not None and "shadows" not in (treatment or {}) and relative_luminance(color) < 0.35:
        token["shadows"] = [sh for sh in token["shadows"] if relative_luminance(sh["color"]) >= 0.2]
    return _text_appearance(
        None, token=token, treatment=treatment, color=color,
        font_id=font_id or (settings.caption_font_id if role == "caption" else None),
        font_size=font_size or _default_font_size(settings.width, role, height=settings.height),
        align=align or _default_align_for_position(position),
        line_height=line_height or (1.3 if role == "caption" else 1.25),
        **overrides,
    )


def _has_cjk(text: str) -> bool:
    return any(is_cjk_char(ch) for ch in text)


def _is_punct_or_space(text: str) -> bool:
    return bool(text) and all(unicodedata.category(ch)[0] in {"P", "S", "Z"} for ch in text)


def _needs_cjk_karaoke_chunks(lexical_words: list[Any]) -> bool:
    return (
        (len(lexical_words) == 1 and len(lexical_words[0].text) > 2 and _has_cjk(lexical_words[0].text))
        or (
            bool(lexical_words)
            and any(len(part.text) >= 5 and _has_cjk(part.text) for part in lexical_words)
        )
    )


def _distribute_karaoke_frames(weights: list[int], total_frames: int) -> list[tuple[int, int]]:
    """Allocate contiguous [start, end) frame spans proportional to token weights."""
    total_weight = sum(weights)
    if total_weight <= 0 or total_frames < 1:
        return []
    ranges: list[tuple[int, int]] = []
    acc_weight = 0
    prev_end = 0
    n_tokens = len(weights)
    for idx, weight in enumerate(weights):
        if prev_end >= total_frames:
            break
        sf = prev_end
        if idx == n_tokens - 1:
            ef = total_frames
        else:
            acc_weight += weight
            remaining = n_tokens - 1 - idx
            target = round(total_frames * acc_weight / total_weight)
            max_end = max(sf + 1, total_frames - remaining)
            ef = min(total_frames, max(sf + 1, min(max_end, target)))
        if sf < ef <= total_frames:
            ranges.append((sf, ef))
            prev_end = ef
    return ranges


def _karaoke_line_spans(text: str) -> list[tuple[int, int]]:
    """Return character [start, end) spans for each non-empty line in text."""
    spans: list[tuple[int, int]] = []
    pos = 0
    for segment in text.splitlines(keepends=True):
        stripped = segment.rstrip("\r\n")
        if stripped.strip():
            spans.append((pos, pos + len(stripped)))
        pos += len(segment)
    return spans


def _karaoke_line_tokens_for_kind(
    line_words: list[Any],
    line_graphemes: list[Any],
    part_kind: Literal["word", "grapheme"],
) -> list[tuple[list[str], int]]:
    """Build karaoke token groups for one line using the clip's unified TextPart kind."""
    lexical = [p for p in line_words if not _is_punct_or_space(p.text)]
    if part_kind == "word":
        chosen = lexical or line_words
        return [([p.part_id], max(1, len(p.text))) for p in chosen]
    if _needs_cjk_karaoke_chunks(lexical):
        chunks: list[tuple[list[str], int]] = []
        idx = 0
        while idx < len(line_graphemes):
            first = line_graphemes[idx]
            if (
                idx + 1 < len(line_graphemes)
                and line_graphemes[idx + 1].layout_range == first.layout_range
                and _has_cjk(first.text)
                and _has_cjk(line_graphemes[idx + 1].text)
            ):
                pair = [first, line_graphemes[idx + 1]]
                chunks.append(([p.part_id for p in pair], 2))
                idx += 2
            else:
                chunks.append(([first.part_id], 1))
                idx += 1
        return chunks
    # Keep non-CJK lines (e.g. English paired with Chinese) highlighting whole words atomically.
    word_groups: list[tuple[list[str], int]] = []
    for word in lexical or line_words:
        ids = [
            g.part_id for g in line_graphemes
            if g.text_range.start >= word.text_range.start and g.text_range.end <= word.text_range.end
        ]
        if ids:
            word_groups.append((ids, len(ids)))
    return word_groups


def _karaoke_tokens(
    text: str,
    *,
    force_words: bool = False,
) -> tuple[Literal["word", "grapheme"], list[tuple[list[str], int]]]:
    """Segment text into deterministic (part_ids, char_weight) karaoke groups."""
    word_parts = derive_text_parts(text, "word")
    lexical_words = [part for part in word_parts if not _is_punct_or_space(part.text)]
    use_cjk_chunks = not force_words and _needs_cjk_karaoke_chunks(lexical_words)
    if use_cjk_chunks:
        graphemes = [
            part
            for part in derive_text_parts(text, "grapheme")
            if part.text.strip() and not _is_punct_or_space(part.text)
        ]
        chunks: list[tuple[list[str], int]] = []
        idx = 0
        while idx < len(graphemes):
            first = graphemes[idx]
            if (
                idx + 1 < len(graphemes)
                and graphemes[idx + 1].layout_range == first.layout_range
                and _has_cjk(first.text)
                and _has_cjk(graphemes[idx + 1].text)
            ):
                pair = [first, graphemes[idx + 1]]
                chunks.append(([p.part_id for p in pair], 2))
                idx += 2
            else:
                chunks.append(([first.part_id], 1))
                idx += 1
        if chunks:
            return "grapheme", chunks

    chosen = lexical_words or word_parts
    return "word", [([part.part_id], max(1, len(part.text))) for part in chosen]


def _build_karaoke_animations(
    content: CompositionContent,
    clip: Clip,
    *,
    base_color: str,
    highlight_color: str,
    word_timings: list[tuple[float, float]] | list[dict[str, Any]] | None = None,
) -> list[Animation]:
    """Generate deterministic word/grapheme TextPart karaoke highlight & pop animations."""
    obj = clip.object
    if not isinstance(obj, TextObject):
        return []
    settings = content.settings
    clip_ticks = clip.range.duration
    timebase = settings.timebase
    fps_num, fps_den = settings.fps.num, settings.fps.den
    total_frames = ticks_to_frames(clip_ticks, timebase, fps_num, fps_den)
    if total_frames < 2:
        return []

    part_kind: Literal["word", "grapheme"]
    tokens: list[tuple[list[str], int]] = []
    frame_ranges: list[tuple[int, int]] = []
    line_spans = _karaoke_line_spans(obj.text)

    if len(line_spans) >= 2:
        # Bilingual / multi-line captions represent parallel translations of the same
        # utterance: animate every line simultaneously across [0, total_frames] instead
        # of finishing line 1 before starting line 2.
        all_words = derive_text_parts(obj.text, "word")
        all_graphemes = [
            p for p in derive_text_parts(obj.text, "grapheme")
            if p.text.strip() and not _is_punct_or_space(p.text)
        ]
        per_line_words = [
            [p for p in all_words if p.text_range.start >= ls and p.text_range.end <= le]
            for ls, le in line_spans
        ]
        per_line_graphemes = [
            [p for p in all_graphemes if p.text_range.start >= ls and p.text_range.end <= le]
            for ls, le in line_spans
        ]
        has_span_timings = bool(
            word_timings
            and all(isinstance(item, dict) and "text_start" in item and "text_end" in item for item in word_timings)
        )
        any_cjk_chunk = any(
            _needs_cjk_karaoke_chunks([p for p in lw if not _is_punct_or_space(p.text)])
            for lw in per_line_words
        )
        part_kind = "grapheme" if (any_cjk_chunk or has_span_timings) else "word"
        for line_idx, ((ls, le), l_words, l_graphemes) in enumerate(
            zip(line_spans, per_line_words, per_line_graphemes, strict=True)
        ):
            line_tokens: list[tuple[list[str], int]] = []
            line_ranges: list[tuple[int, int]] = []
            if has_span_timings and word_timings:
                used_ids: set[str] = set()
                for item in word_timings:
                    ts, te = int(item["text_start"]), int(item["text_end"])
                    if ts < ls or te > le:
                        continue
                    ids = [
                        g.part_id for g in l_graphemes
                        if g.text_range.start >= ts and g.text_range.end <= te and g.part_id not in used_ids
                    ]
                    if not ids:
                        continue
                    used_ids.update(ids)
                    sf = max(0, min(total_frames - 1, round(float(item["start_s"]) * fps_num / fps_den)))
                    ef = max(sf + 1, min(total_frames, round(float(item["end_s"]) * fps_num / fps_den)))
                    line_tokens.append((ids, len(ids)))
                    line_ranges.append((sf, ef))
            if not line_tokens:
                line_tokens = _karaoke_line_tokens_for_kind(l_words, l_graphemes, part_kind)
                if not line_tokens:
                    continue
                if line_idx == 0 and word_timings is not None and not has_span_timings and len(word_timings) == len(line_tokens):
                    for item in word_timings:
                        s_sec, e_sec = (
                            (float(item["start_s"]), float(item["end_s"]))
                            if isinstance(item, dict)
                            else (float(item[0]), float(item[1]))
                        )
                        sf = max(0, min(total_frames - 1, round(s_sec * fps_num / fps_den)))
                        ef = max(sf + 1, min(total_frames, round(e_sec * fps_num / fps_den)))
                        line_ranges.append((sf, ef))
                else:
                    line_ranges = _distribute_karaoke_frames([w for _, w in line_tokens], total_frames)
            for tok, rng in zip(line_tokens, line_ranges):
                tokens.append(tok)
                frame_ranges.append(rng)
    else:
        # When measured word timings include character spans (e.g. from NarrationAlignment),
        # align directly to exact word or grapheme TextParts even for unspaced CJK text.
        span_matched = False
        if word_timings and all(
            isinstance(item, dict) and "text_start" in item and "text_end" in item
            for item in word_timings
        ):
            word_parts = [p for p in derive_text_parts(obj.text, "word") if not _is_punct_or_space(p.text)]
            if len(word_parts) == len(word_timings):
                part_kind = "word"
                tokens = [([p.part_id], max(1, len(p.text))) for p in word_parts]
                for item in word_timings:
                    sf = max(0, min(total_frames - 1, round(float(item["start_s"]) * fps_num / fps_den)))
                    ef = max(sf + 1, min(total_frames, round(float(item["end_s"]) * fps_num / fps_den)))
                    frame_ranges.append((sf, ef))
                span_matched = True
            else:
                graphemes = [
                    p for p in derive_text_parts(obj.text, "grapheme")
                    if p.text.strip() and not _is_punct_or_space(p.text)
                ]
                matched_tokens: list[tuple[list[str], int]] = []
                matched_ranges: list[tuple[int, int]] = []
                used_ids: set[str] = set()
                for item in word_timings:
                    ts, te = int(item["text_start"]), int(item["text_end"])
                    ids = [
                        g.part_id for g in graphemes
                        if g.text_range.start >= ts and g.text_range.end <= te and g.part_id not in used_ids
                    ]
                    if not ids:
                        continue
                    used_ids.update(ids)
                    sf = max(0, min(total_frames - 1, round(float(item["start_s"]) * fps_num / fps_den)))
                    ef = max(sf + 1, min(total_frames, round(float(item["end_s"]) * fps_num / fps_den)))
                    matched_tokens.append((ids, len(ids)))
                    matched_ranges.append((sf, ef))
                if matched_tokens:
                    part_kind = "grapheme"
                    tokens = matched_tokens
                    frame_ranges = matched_ranges
                    span_matched = True

        if not span_matched:
            part_kind, tokens = _karaoke_tokens(obj.text, force_words=False)
            if not tokens:
                return []
            if word_timings is not None and len(word_timings) == len(tokens):
                for item in word_timings:
                    if isinstance(item, dict):
                        s_sec, e_sec = float(item["start_s"]), float(item["end_s"])
                    else:
                        s_sec, e_sec = float(item[0]), float(item[1])
                    sf = max(0, min(total_frames - 1, round(s_sec * fps_num / fps_den)))
                    ef = max(sf + 1, min(total_frames, round(e_sec * fps_num / fps_den)))
                    frame_ranges.append((sf, ef))
            else:
                # Also try exact lexical word match if word_timings matches lexical words directly
                word_kind, word_tokens = _karaoke_tokens(obj.text, force_words=True)
                if word_timings is not None and len(word_timings) == len(word_tokens):
                    part_kind, tokens = word_kind, word_tokens
                    for item in word_timings:
                        if isinstance(item, dict):
                            s_sec, e_sec = float(item["start_s"]), float(item["end_s"])
                        else:
                            s_sec, e_sec = float(item[0]), float(item[1])
                        sf = max(0, min(total_frames - 1, round(s_sec * fps_num / fps_den)))
                        ef = max(sf + 1, min(total_frames, round(e_sec * fps_num / fps_den)))
                        frame_ranges.append((sf, ef))
                else:
                    frame_ranges = _distribute_karaoke_frames([w for _, w in tokens], total_frames)

    if not tokens or not frame_ranges:
        return []

    def frame_to_tick(frame_idx: int) -> int:
        return min(clip_ticks, max(0, frames_to_ticks(frame_idx, timebase, fps_num, fps_den)))

    clip_hash = hashlib.sha256(clip.clip_id.encode("utf-8")).hexdigest()[:8]
    animations: list[Animation] = []
    pop_in = Easing(kind="cubic_bezier", params=(0.16, 1.0, 0.3, 1.0))
    pop_out = Easing(kind="cubic_bezier", params=(0.4, 0.0, 0.2, 1.0))
    hold = Easing(kind="hold")
    linear = Easing(kind="linear")

    def dedup_keyframes(raw: list[tuple[int, Any, Easing]]) -> list[Keyframe]:
        out: list[Keyframe] = []
        seen_ticks: set[int] = set()
        seen_frames: set[int] = set()
        for f_idx, val, easing in raw:
            tick = frame_to_tick(f_idx)
            q_frame = ticks_to_frames(tick, timebase, fps_num, fps_den)
            if tick in seen_ticks or q_frame in seen_frames:
                continue
            seen_ticks.add(tick)
            seen_frames.add(q_frame)
            out.append(Keyframe(at=tick, value=val, easing=easing))
        return out

    for idx, ((part_ids, _), (sf, ef)) in enumerate(zip(tokens, frame_ranges)):
        target = TextPartTarget(kind=part_kind, part_ids=part_ids, stagger=0)

        # Always close the active interval, even at the clip end. The active
        # key remains identifiable when the face and highlight share a color.
        color_raw: list[tuple[int, Any, Easing]] = [(sf, highlight_color, hold), (ef, base_color, hold)]
        if sf > 0:
            color_raw.insert(0, (0, base_color, hold))
        color_kfs = dedup_keyframes(color_raw)
        if color_kfs:
            animations.append(
                Animation(
                    animation_id=f"karaoke_color_{clip_hash}_{idx}",
                    target_object_id=obj.object_id,
                    text_part=target,
                    property="text.color",
                    keyframes=color_kfs,
                )
            )

        span = ef - sf
        if span >= 2:
            peak = sf + (2 if span >= 5 else 1)
            release = ef - 1 if ef - 1 > peak else peak
            scale_raw: list[tuple[int, Any, Easing]] = []
            if sf > 0:
                scale_raw.append((0, 1.0, hold))
            scale_raw.append((sf, 1.0, pop_in))
            if release > peak:
                scale_raw.append((peak, KARAOKE_ACTIVE_SCALE, hold))
                scale_raw.append((release, KARAOKE_ACTIVE_SCALE, pop_out))
            else:
                scale_raw.append((peak, KARAOKE_ACTIVE_SCALE, pop_out))
            scale_raw.append((ef, 1.0, linear))
            scale_kfs = dedup_keyframes(scale_raw)
            if len(scale_kfs) >= 2:
                animations.append(
                    Animation(
                        animation_id=f"karaoke_scale_{clip_hash}_{idx}",
                        target_object_id=obj.object_id,
                        text_part=target,
                        property="transform.scale",
                        keyframes=scale_kfs,
                    )
                )

    return animations


def _extract_karaoke_highlight_color(clip: Clip, base_color: str) -> str | None:
    for anim in clip.animations:
        if anim.animation_id.startswith("karaoke_color_") and anim.property == "text.color":
            for kf in anim.keyframes:
                if isinstance(kf.value, str) and kf.value.upper() != base_color.upper():
                    return kf.value.upper()
    return None


def _karaoke_highlight(settings: VersionSettings, color: str | None) -> str:
    if color is not None:
        return color.upper()
    if settings.style is not None:
        return resolve_style_tokens(settings.style)["accent"]
    return KARAOKE_DEFAULT_HIGHLIGHT_COLOR


def _recolor_karaoke(
    clip: Clip, old_base: str, new_base: str, highlight: str | None = None,
) -> list[Animation]:
    """Change paint in place on the time axis, preserving measured word boundaries."""
    animations = []
    for anim in clip.animations:
        if anim.animation_id.startswith("karaoke_color_") and anim.property == "text.color":
            keys = []
            same_color = all(key.value == old_base for key in anim.keyframes)
            for index, key in enumerate(anim.keyframes):
                active = index == len(anim.keyframes) - 2 if same_color else key.value != old_base
                keys.append(key.model_copy(update={"value": (highlight or key.value) if active else new_base}))
            anim = anim.model_copy(update={"keyframes": keys})
        animations.append(anim)
    return animations


def insert_text_ops(
    content: CompositionContent,
    *,
    text: str,
    start: int,
    end: int,
    clip_id: str,
    object_id: str,
    scene_id: str | None = None,
    role: Literal["title", "caption"] = "title",
    treatment: dict[str, Any] | None = None,
    position: TextPosition | None = None,
    box: LayoutBox | None = None,
    rotation: float | None = None,
    preset_id: TextStylePresetId | None = None,
    font_id: FontId | None = None,
    font_size: int | None = None,
    weight: Literal[400, 500, 600, 700, 800, 900] | None = None,
    letter_spacing: float | None = None,
    line_height: float | None = None,
    text_transform: Literal["none", "uppercase"] | None = None,
    color: str | None = None,
    karaoke: bool | None = None,
    highlight_color: str | None = None,
    background: str | None = None,
    background_mode: TextBackgroundMode | None = None,
    background_opacity: float | None = None,
    background_radius: float | None = None,
    background_padding: tuple[float, float] | None = None,
    align: Literal["left", "center", "right"] | None = None,
    secondary_line_scale: float | None = None,
    word_timings: list[tuple[float, float]] | list[dict[str, Any]] | None = None,
    post_process_bypass: bool = False,
    parent_clip_id: str | None = None,
    z: float = 0.0,
    rotate_x: float = 0.0,
    rotate_y: float = 0.0,
    perspective: float = 1200.0,
    blur_px: float | None = None,
) -> tuple[list[Op], dict[str, Any]]:
    """Build atomic edit ops to insert a direct native TextObject clip."""
    eff_position = position or ("bottom" if role == "caption" else "center")
    layout = box or text_safe_layout(content.settings.width, content.settings.height, eff_position, role=role)
    text_kwargs = _insert_text_appearance(
        content.settings,
        treatment=treatment,
        role=role,
        position=eff_position,
        preset_id=preset_id,
        font_id=font_id,
        font_size=font_size,
        weight=weight,
        letter_spacing=letter_spacing,
        line_height=line_height,
        text_transform=text_transform,
        color=color,
        background=background,
        background_mode=background_mode,
        background_opacity=background_opacity,
        background_radius=background_radius,
        background_padding=background_padding,
        align=align,
        secondary_line_scale=secondary_line_scale,
    )
    text_kwargs["transform"] = Transform(rotation=rotation or 0.0, z=z, rotate_x=rotate_x,
                                         rotate_y=rotate_y, perspective=perspective)
    if blur_px:
        text_kwargs["blur_px"] = blur_px
    if post_process_bypass:
        text_kwargs["post_process_bypass"] = True
    clip = Clip(
        clip_id=clip_id,
        range=TimeRange(start=start, end=end),
        scene_id=scene_id,
        parent_clip_id=parent_clip_id,
        source=None,
        object=TextObject(
            kind="text",
            object_id=object_id,
            text=text,
            layout=layout,
            **text_kwargs,
        ),
        animations=[],
    )
    if karaoke:
        karaoke_anims = _build_karaoke_animations(
            content,
            clip,
            base_color=text_kwargs["style"].color,
            highlight_color=_karaoke_highlight(content.settings, highlight_color),
            word_timings=word_timings,
        )
        clip = clip.model_copy(update={"animations": karaoke_anims})

    track_id, ops = _pick_or_create_text_track(
        content, role=role, ranges=[clip.range], preferred_prefix=f"trk_{role}"
    )
    ops.append(AddClip(op="add_clip", track_id=track_id, clip=clip))
    summary: dict[str, Any] = {
        "mode": "direct",
        "role": role,
        "track_id": track_id,
        "clip_ids": [clip.clip_id],
        "clips_inserted": 1,
        "position": eff_position,
        "preset_id": preset_id,
        "karaoke_active": bool(clip.animations),
    }
    return ops, summary


def insert_aligned_captions_ops(
    content: CompositionContent,
    *,
    audio_clip: Clip,
    cues: list[dict[str, Any]],
    id_prefix: str,
    treatment: dict[str, Any] | None = None,
    position: TextPosition | None = None,
    box: LayoutBox | None = None,
    rotation: float | None = None,
    preset_id: TextStylePresetId | None = None,
    font_id: FontId | None = None,
    font_size: int | None = None,
    weight: Literal[400, 500, 600, 700, 800, 900] | None = None,
    letter_spacing: float | None = None,
    line_height: float | None = None,
    text_transform: Literal["none", "uppercase"] | None = None,
    color: str | None = None,
    karaoke: bool | None = None,
    highlight_color: str | None = None,
    background: str | None = None,
    background_mode: TextBackgroundMode | None = None,
    background_opacity: float | None = None,
    background_radius: float | None = None,
    background_padding: tuple[float, float] | None = None,
    align: Literal["left", "center", "right"] | None = None,
    secondary_line_scale: float | None = None,
    post_process_bypass: bool = False,
    parent_clip_id: str | None = None,
    z: float = 0.0,
    rotate_x: float = 0.0,
    rotate_y: float = 0.0,
    perspective: float = 1200.0,
    blur_px: float | None = None,
) -> tuple[list[Op], dict[str, Any]]:
    """Build atomic edit ops to insert a full derived caption track from aligned audio/speech cues."""
    if not cues:
        raise RevisionInputError(
            f"Audio clip {audio_clip.clip_id!r} has no caption cues within its timeline window.",
            loc=["from_audio_clip_id"],
            kind="target_not_found",
        )
    eff_position = position or "bottom"
    layout = box or text_safe_layout(content.settings.width, content.settings.height, eff_position, role="caption")
    text_kwargs = _insert_text_appearance(
        content.settings,
        treatment=treatment,
        role="caption",
        position=eff_position,
        preset_id=preset_id,
        font_id=font_id,
        font_size=font_size,
        weight=weight,
        letter_spacing=letter_spacing,
        line_height=line_height,
        text_transform=text_transform,
        color=color,
        background=background,
        background_mode=background_mode,
        background_opacity=background_opacity,
        background_radius=background_radius,
        background_padding=background_padding,
        align=align,
        secondary_line_scale=secondary_line_scale,
    )
    text_kwargs["transform"] = Transform(rotation=rotation or 0.0, z=z, rotate_x=rotate_x,
                                         rotate_y=rotate_y, perspective=perspective)
    if blur_px:
        text_kwargs["blur_px"] = blur_px
    eff_highlight = _karaoke_highlight(content.settings, highlight_color) if karaoke else None

    clips: list[Clip] = []
    karaoke_count = 0
    for idx, cue in enumerate(cues, start=1):
        clip_id = f"clp_cap_{id_prefix}_{idx}"
        object_id = f"obj_cap_{id_prefix}_{idx}"
        clip_range = TimeRange(start=int(cue["output_start"]), end=int(cue["output_end"]))
        caption_obj = cue["caption"]
        cue_kwargs = deepcopy(text_kwargs)
        cue_spans = cue.get("spans")
        if cue_spans is not None:
            cue_kwargs["spans"] = [
                sp.model_copy(deep=True) if hasattr(sp, "model_copy") else deepcopy(sp)
                for sp in cue_spans
            ]
        clip = Clip(
            clip_id=clip_id,
            range=clip_range,
            scene_id=audio_clip.scene_id,
            parent_clip_id=parent_clip_id,
            source=None,
            object=TextObject(
                kind="text",
                object_id=object_id,
                text=str(cue["text"]),
                layout=layout.model_copy(deep=True),
                caption=caption_obj,
                post_process_bypass=post_process_bypass,
                **cue_kwargs,
            ),
            animations=[],
        )
        if eff_highlight is not None:
            anims = _build_karaoke_animations(
                content,
                clip,
                base_color=text_kwargs["style"].color,
                highlight_color=eff_highlight,
                word_timings=cue.get("word_timings"),
            )
            clip = clip.model_copy(update={"animations": anims})
            if anims:
                karaoke_count += 1
        clips.append(clip)

    track_id, ops = _pick_or_create_text_track(
        content,
        role="caption",
        ranges=[c.range for c in clips],
        preferred_prefix=f"trk_caption_{id_prefix}",
    )
    ops.extend(AddClip(op="add_clip", track_id=track_id, clip=clip) for clip in clips)
    summary: dict[str, Any] = {
        "mode": "from_audio_clip",
        "from_audio_clip_id": audio_clip.clip_id,
        "role": "caption",
        "track_id": track_id,
        "clip_ids": [c.clip_id for c in clips],
        "clips_inserted": len(clips),
        "position": eff_position,
        "preset_id": preset_id,
        "karaoke_clips": karaoke_count,
        "cues": [
            {
                "clip_id": c.clip_id,
                "start_seconds": round(c.range.start / content.settings.timebase, 3),
                "end_seconds": round(c.range.end / content.settings.timebase, 3),
                "text": c.object.text,
            }
            for c in clips
        ],
    }
    return ops, summary


def edit_text_ops(
    content: CompositionContent,
    *,
    scope: Literal["clip", "clips", "scenes", "track", "all_derived_captions"],
    clip_id: str | None = None,
    clip_ids: list[str] | None = None,
    scene_ids: list[str] | None = None,
    track_id: str | None = None,
    text: str | None = None,
    keep_derived: bool = False,
    preset_id: TextStylePresetId | None = None,
    font_id: FontId | None = None,
    color: str | None = None,
    karaoke: bool | None = None,
    highlight_color: str | None = None,
    font_size: int | None = None,
    weight: Literal[400, 500, 600, 700, 800, 900] | None = None,
    letter_spacing: float | None = None,
    line_height: float | None = None,
    text_transform: Literal["none", "uppercase"] | None = None,
    background: str | None = None,
    clear_background: bool = False,
    background_mode: TextBackgroundMode | None = None,
    background_opacity: float | None = None,
    background_radius: float | None = None,
    background_padding: tuple[float, float] | None = None,
    align: Literal["left", "center", "right"] | None = None,
    secondary_line_scale: float | None = None,
    treatment: dict[str, Any] | None = None,
    position: TextPosition | None = None,
    box: LayoutBox | None = None,
    rotation: float | None = None,
    word_timings_by_clip: dict[str, list[dict[str, Any]]] | None = None,
    post_process_bypass: bool | None = None,
    parent_clip_id: str | None = None,
    blur_px: float | None = None,
) -> tuple[list[Op], dict[str, Any]]:
    """Build atomic edit ops to update text content, style, preset, or position.

    Guardrails:
    - Never touches any audio track (``track.kind == "audio"``).
    - With ``scope="all_derived_captions"``, strictly skips ``independent``
      captions and non-caption text clips.
    - ``text`` edits are restricted to ``scope="clip"``; editing text on a
      ``derived`` caption promotes it to ``independent`` unless ``keep_derived=True``.
    - Only an explicit karaoke switch toggles word animation. Style changes
      preserve the timing of active words and text edits rebuild their targets.
    """
    effective_scope = scope
    if effective_scope == "clip" and not clip_id and clip_ids:
        effective_scope = "clips"
    if text is not None and effective_scope != "clip":
        raise RevisionInputError(
            "Editing text content requires scope='clip'.",
            loc=["text"],
            kind="revision_input",
        )
    if clear_background and background is not None:
        raise RevisionInputError(
            "Provide either background or clear_background=True, not both.",
            loc=["clear_background"],
            kind="revision_input",
        )
    has_change = any(
        v is not None
        for v in (
            text,
            preset_id,
            font_id,
            color,
            karaoke,
            highlight_color,
            font_size,
            weight,
            letter_spacing,
            line_height,
            text_transform,
            background,
            background_mode,
            background_opacity,
            background_radius,
            background_padding,
            align,
            secondary_line_scale,
            position,
            box,
            rotation,
            parent_clip_id,
            post_process_bypass,
            blur_px,
        )
    ) or clear_background or bool(treatment)
    if not has_change:
        raise RevisionInputError(
            "Provide text, preset_id, position, clear_background, or at least one style override.",
            kind="revision_input",
        )

    targets: list[tuple[Track, Clip]] = []
    independent_captions_preserved = 0
    non_caption_text_preserved = 0

    if effective_scope == "clip":
        if not clip_id:
            raise RevisionInputError("scope='clip' requires clip_id.", loc=["clip_id"])
        matches = _clip_locations(content, clip_id)
        if not matches:
            raise RevisionInputError(
                f"clip {clip_id!r} does not exist in the base version",
                loc=["clip_id"],
                kind="target_not_found",
            )
        track, clip = matches[0]
        if track.kind != "visual" or not isinstance(clip.object, TextObject):
            raise RevisionInputError(
                "edit_text targets visual TextObject clips only.",
                loc=["clip_id"],
                kind="unsupported_target",
            )
        targets.append((track, clip))
    elif effective_scope == "clips":
        ids = [cid.strip() for cid in (clip_ids or []) if isinstance(cid, str) and cid.strip()]
        if not ids:
            raise RevisionInputError("scope='clips' requires a non-empty clip_ids list.", loc=["clip_ids"])
        seen: set[str] = set()
        for cid in ids:
            if cid in seen:
                continue
            seen.add(cid)
            matches = _clip_locations(content, cid)
            if not matches:
                raise RevisionInputError(
                    f"clip {cid!r} does not exist in the base version",
                    loc=["clip_ids"],
                    kind="target_not_found",
                )
            track, clip = matches[0]
            if track.kind != "visual" or not isinstance(clip.object, TextObject):
                raise RevisionInputError(
                    f"clip {cid!r} is not a visual TextObject.",
                    loc=["clip_ids"],
                    kind="unsupported_target",
                )
            targets.append((track, clip))
    elif effective_scope == "scenes":
        sids = [sid.strip() for sid in (scene_ids or []) if isinstance(sid, str) and sid.strip()]
        if not sids:
            raise RevisionInputError("scope='scenes' requires a non-empty scene_ids list.", loc=["scene_ids"])
        scene_map = {s.scene_id: s for s in content.scenes}
        missing = [sid for sid in sids if sid not in scene_map]
        if missing:
            raise RevisionInputError(
                f"scene {missing[0]!r} does not exist in the base version",
                loc=["scene_ids"],
                kind="target_not_found",
            )
        selected_scenes = [scene_map[sid] for sid in dict.fromkeys(sids)]
        selected_ids = set(sids)
        for track in content.timeline.tracks:
            if track.kind != "visual":
                continue
            for clip in track.clips:
                if not isinstance(clip.object, TextObject):
                    continue
                if clip.scene_id in selected_ids or any(
                    sc.range.start < clip.range.end and clip.range.start < sc.range.end
                    for sc in selected_scenes
                ):
                    targets.append((track, clip))
        if not targets:
            raise RevisionInputError(
                "No TextObject clips found in the requested scene_ids.",
                loc=["scene_ids"],
                kind="target_not_found",
            )
    elif effective_scope == "track":
        if not track_id:
            raise RevisionInputError("scope='track' requires track_id.", loc=["track_id"])
        track = next((t for t in content.timeline.tracks if t.track_id == track_id), None)
        if track is None:
            raise RevisionInputError(
                f"track {track_id!r} does not exist in the base version",
                loc=["track_id"],
                kind="target_not_found",
            )
        if track.kind != "visual":
            raise RevisionInputError(
                "edit_text never operates on audio tracks.",
                loc=["track_id"],
                kind="unsupported_target",
            )
        targets.extend((track, c) for c in track.clips if isinstance(c.object, TextObject))
        if not targets:
            raise RevisionInputError(
                f"track {track_id!r} has no TextObject clips to edit.",
                loc=["track_id"],
                kind="target_not_found",
            )
    elif effective_scope == "all_derived_captions":
        for track in content.timeline.tracks:
            if track.kind != "visual":
                continue
            for clip in track.clips:
                obj = clip.object
                if not isinstance(obj, TextObject):
                    continue
                if obj.caption is None:
                    non_caption_text_preserved += 1
                    continue
                if obj.caption.state == "independent":
                    independent_captions_preserved += 1
                    continue
                if obj.caption.state == "derived":
                    targets.append((track, clip))
        if not targets:
            raise RevisionInputError(
                "No derived caption clips found to edit.",
                loc=["scope"],
                kind="target_not_found",
            )
    else:
        raise RevisionInputError(f"Unsupported scope {scope!r}.", loc=["scope"])

    token = _text_token(content.settings, preset_id) if preset_id else None
    highlight = _karaoke_highlight(content.settings, highlight_color) if karaoke or highlight_color else None

    ops: list[Op] = []
    updated_clip_ids: list[str] = []
    karaoke_clips_updated = 0
    karaoke_clips_cleared = 0
    text_updated = False
    promoted_independent = 0

    for track, clip in targets:
        obj = clip.object
        assert isinstance(obj, TextObject)
        obj_updates = _text_appearance(
            obj, token=token, treatment=treatment, clear_background=clear_background,
            font_id=font_id, font_size=font_size, weight=weight, color=color,
            letter_spacing=letter_spacing, line_height=line_height, text_transform=text_transform,
            background=background, background_mode=background_mode, background_opacity=background_opacity,
            background_radius=background_radius, background_padding=background_padding,
            align=align, secondary_line_scale=secondary_line_scale,
        )
        new_text = obj.text
        text_changed = False

        if text is not None and text != obj.text:
            new_text = text
            text_changed = True
            obj_updates["text"] = new_text
            # If caller updates text without supplying matching replacement spans, drop stale spans
            # rather than failing TextObject._span_text validation against the old spans.
            if "spans" not in obj_updates and obj.spans is not None:
                if "".join(s.text for s in obj.spans) != new_text:
                    obj_updates["spans"] = None
            if obj.caption is not None:
                if keep_derived and obj.caption.state == "derived":
                    if isinstance(obj.caption, SourceCaptionDerivation):
                        obj_updates["caption"] = obj.caption.model_copy(
                            update={"source_text_digest": speech_text_digest(new_text)}
                        )
                    # CaptionDerivation keeps state="derived" (validated against primary line).
                elif not keep_derived and obj.caption.state == "derived":
                    obj_updates["caption"] = obj.caption.model_copy(update={"state": "independent"})
                    promoted_independent += 1

        if box is not None:
            obj_updates["layout"] = box.model_copy()
            if obj.transform.x != 0.0 or obj.transform.y != 0.0:
                obj_updates["transform"] = obj.transform.model_copy(update={"x": 0.0, "y": 0.0})
        elif position is not None:
            role_for_layout: Literal["title", "caption"] = (
                "caption" if track.role == "caption" or obj.caption is not None else "title"
            )
            new_layout = text_safe_layout(
                content.settings.width, content.settings.height, position, role=role_for_layout
            )
            obj_updates["layout"] = new_layout
            if obj.transform.x != 0.0 or obj.transform.y != 0.0:
                obj_updates["transform"] = obj.transform.model_copy(update={"x": 0.0, "y": 0.0})
        if rotation is not None:
            base_tf = obj_updates.get("transform", obj.transform)
            obj_updates["transform"] = base_tf.model_copy(update={"rotation": rotation})
        if post_process_bypass is not None:
            obj_updates["post_process_bypass"] = post_process_bypass
        if blur_px is not None:
            obj_updates["blur_px"] = blur_px if blur_px > 0 else None

        updated_obj = TextObject.model_validate({**obj.model_dump(), **obj_updates})
        had_karaoke = any(a.animation_id.startswith("karaoke_") for a in clip.animations)
        kept_anims = [a for a in clip.animations if not a.animation_id.startswith("karaoke_")]
        new_animations = list(clip.animations)

        if text_changed and any(a.text_part is not None for a in kept_anims):
            try:
                kept_anims = remap_text_animations(obj.text, new_text, kept_anims)
            except TextAnimationTargetLost as exc:
                raise RevisionInputError(
                    str(exc), loc=["text"], kind="animation_target_lost"
                ) from exc
            new_animations = list(kept_anims)

        if karaoke is False and had_karaoke:
            new_animations = kept_anims
            karaoke_clips_cleared += 1
        elif karaoke or (had_karaoke and karaoke is None):
            if text_changed or not had_karaoke:
                new_animations = kept_anims + _build_karaoke_animations(
                    content,
                    clip.model_copy(update={"object": updated_obj}),
                    base_color=updated_obj.style.color,
                    highlight_color=(
                        highlight or _extract_karaoke_highlight_color(clip, obj.style.color)
                        or _karaoke_highlight(content.settings, None)
                    ),
                    word_timings=(word_timings_by_clip or {}).get(clip.clip_id),
                )
            elif obj.style.color != updated_obj.style.color or highlight is not None:
                new_animations = _recolor_karaoke(clip, obj.style.color, updated_obj.style.color, highlight)
            if new_animations != clip.animations:
                karaoke_clips_updated += 1

        parent = clip.parent_clip_id if parent_clip_id is None else parent_clip_id or None
        if updated_obj != obj or new_animations != clip.animations or parent != clip.parent_clip_id:
            ops.append(
                UpdateClip(
                    op="update_clip",
                    clip_id=clip.clip_id,
                    object=updated_obj,
                    parent_clip_id=parent,
                    animations=new_animations,
                )
            )
            updated_clip_ids.append(clip.clip_id)
            if text_changed:
                text_updated = True

    summary: dict[str, Any] = {
        "scope": scope,
        "preset_id": preset_id,
        "position": position,
        "text_updated": text_updated,
        "clips_updated": len(updated_clip_ids),
        "updated_clip_ids": updated_clip_ids,
        "independent_captions_preserved": independent_captions_preserved,
        "non_caption_text_preserved": non_caption_text_preserved,
        "promoted_independent": promoted_independent,
        "karaoke_clips_updated": karaoke_clips_updated,
        "karaoke_clips_cleared": karaoke_clips_cleared,
    }
    return ops, summary


__all__ = [
    "RevisionInputError",
    "TextPosition",
    "edit_text_ops",
    "insert_aligned_captions_ops",
    "insert_text_ops",
    "composition_style_ops",
    "text_safe_layout",
]
