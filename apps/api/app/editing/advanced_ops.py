"""Phase B1 advanced editing op builders & source-frame inspection helpers.

All timeline mutations return pure ``Op`` lists for the single write door
(``apply_composition_edits``); ``extract_source_frames`` is read-only.
"""

from __future__ import annotations

import asyncio
import copy
import io
import json
import math
import re
from collections.abc import Sequence
from fractions import Fraction
from pathlib import Path
from typing import Any
from uuid import NAMESPACE_URL, UUID, uuid5

from app.editing.canvas import CanvasBoxArg, resolve_canvas_box, resolve_corner_pin
from app.editing.color_grades import (
    ColorGrade,
    ColorGradePresetId,
    color_grade_from_preset,
    normalize_color_grade_fields,
)
from app.editing.post_process import (
    PostProcessPresetId,
    PostProcessStack,
    normalize_post_process_fields,
    post_process_from_preset,
)
from app.editing.edits import AddClip, AddTrack, BindSource, RemoveClip, SetSettings, SetTrackOrder, UpdateClip, UpdateScene
from app.editing.schemas import (
    AdjustmentObject,
    Animation,
    AudioObject,
    BlendMode,
    CameraTrack,
    ChromaKey,
    Clip,
    ClipSource,
    CompositionContent,
    CropBox,
    Easing,
    ImageObject,
    Keyframe,
    LayoutBox,
    LumaKey,
    MaskShape,
    MatteMode,
    ProgramObject,
    SpeechObject,
    SpringParams,
    WiggleParams,
    TimeRange,
    Track,
    Transform,
    VideoObject,
    VisualFrame,
    VisualFx,
    VisualMask,
)
from app.editing.timing import (
    SOURCE_TIMEBASE,
    frames_to_ticks,
    output_ticks_to_source_ticks,
    quantize_ticks,
    seconds_to_ticks,
    source_ticks_to_output_ticks,
    ticks_to_frames,
)

EASING_PRESETS: dict[str, Easing] = {
    "linear": Easing(kind="linear"),
    "hold": Easing(kind="hold"),
    "ease_in": Easing(kind="cubic_bezier", params=(0.42, 0.0, 1.0, 1.0)),
    "ease_out": Easing(kind="cubic_bezier", params=(0.16, 1.0, 0.3, 1.0)),
    "ease_in_out": Easing(kind="cubic_bezier", params=(0.42, 0.0, 0.58, 1.0)),
    "spring": Easing(kind="spring", spring=SpringParams()),
    "spring_snappy": Easing(kind="spring", spring=SpringParams(stiffness=280, damping=24)),
    "spring_smooth": Easing(kind="spring", spring=SpringParams(stiffness=140, damping=20)),
    "spring_bouncy": Easing(kind="spring", spring=SpringParams(stiffness=260, damping=14)),
}


def resolve_easing(spec: str | list[float] | tuple[float, float, float, float] | None) -> Easing:
    if spec is None:
        return EASING_PRESETS["linear"]
    if isinstance(spec, str):
        preset = EASING_PRESETS.get(spec)
        if preset is None:
            raise ValueError(
                f"Unsupported easing preset {spec!r}; choose from {sorted(EASING_PRESETS)} or a 4-number cubic bezier."
            )
        return preset
    if isinstance(spec, (list, tuple)) and len(spec) == 4:
        return Easing(kind="cubic_bezier", params=(float(spec[0]), float(spec[1]), float(spec[2]), float(spec[3])))
    raise ValueError("Easing must be a named preset or [x1, y1, x2, y2].")


def _key_easing(raw: dict[str, Any]) -> Easing:
    if raw.get("spring_params") is not None:
        return Easing(kind="spring", spring=SpringParams.model_validate(raw["spring_params"]))
    return resolve_easing(raw.get("bezier") or raw.get("easing"))


def _clip_focus_xy(content: CompositionContent, clip_id: str) -> tuple[float, float]:
    clip = next(
        (c for t in content.timeline.tracks for c in t.clips if c.clip_id == clip_id),
        None,
    )
    if clip is None:
        raise ValueError(f"Camera focus_clip_id {clip_id!r} was not found in the composition.")
    if isinstance(clip.object, (AudioObject, SpeechObject)):
        raise ValueError(f"Camera focus_clip_id {clip_id!r} refers to an audio clip; select a visual clip.")
    layout = clip.object.layout
    tf = clip.object.transform
    cx = (layout.x + tf.x + layout.width / 2.0) / content.settings.width
    cy = (layout.y + tf.y + layout.height / 2.0) / content.settings.height
    return (cx, cy)


def _has_3d_depth(content: CompositionContent, shots: list[dict[str, Any]]) -> bool:
    if any((shot.get("z") or 0) != 0 for shot in shots):
        return True
    for track in content.timeline.tracks:
        if track.kind != "visual":
            continue
        for clip in track.clips:
            if isinstance(clip.object, (AudioObject, SpeechObject)):
                continue
            if clip.object.transform.z != 0:
                return True
            if any(a.property == "transform.z" for a in clip.animations):
                return True
    return False


def build_camera_track(
    content: CompositionContent, shots: list[dict[str, Any]], *, perspective: float = 1200,
    wiggle: WiggleParams | None = None, wiggle_seconds: tuple[float, float] | None = None,
) -> CameraTrack:
    """Resolve normalized focal points once, before compiling absolute project ticks."""
    settings = content.settings
    rate = settings.timebase
    shots = sorted(shots, key=lambda shot: shot["at_seconds"])
    if not shots:
        shots = [{"at_seconds": 0}]
    elif shots[0]["at_seconds"] > 0:
        # A single destination implicitly starts from the neutral wide shot.
        shots.insert(0, {**{k: shots[0].get(k) for k in ("easing", "spring_params", "bezier")}, "at_seconds": 0})
    is_3d = _has_3d_depth(content, shots)
    emit_z = any(shot.get("z") is not None for shot in shots)
    state: dict[str, Any] = {
        "zoom": 1.0,
        "focus_xy": (0.5, 0.5),
        "pan_px": None,
        "z": 0.0,
        "rotation": 0.0,
        "rotate_x": 0.0,
        "rotate_y": 0.0,
    }
    curves: dict[str, list[Keyframe]] = {}
    props = ("zoom", "pan", "z", "rotation", "rotate_x", "rotate_y") if emit_z else ("zoom", "pan", "rotation", "rotate_x", "rotate_y")
    for shot in shots:
        has_focus_xy = shot.get("focus_xy") is not None
        has_focus_clip = shot.get("focus_clip_id") is not None
        has_pan_px = shot.get("pan_px") is not None
        if has_focus_xy and has_focus_clip and not has_pan_px:
            raise ValueError("Provide either focus_xy or focus_clip_id on a camera shot, not both.")
        if sum((has_focus_xy, has_focus_clip, has_pan_px)) > 1:
            raise ValueError("Provide at most one of focus_xy, focus_clip_id, or pan_px on a camera shot.")
        at = seconds_to_ticks(shot["at_seconds"], rate)
        if has_pan_px:
            px_pair = shot["pan_px"]
            state["pan_px"] = (float(px_pair[0]), float(px_pair[1]))
        elif has_focus_clip:
            state["pan_px"] = None
            state["focus_xy"] = _clip_focus_xy(content, shot["focus_clip_id"])
        elif has_focus_xy:
            state["pan_px"] = None
        state.update({k: shot[k] for k in ("zoom", "focus_xy", "z", "rotation", "rotate_x", "rotate_y") if shot.get(k) is not None})
        x, y = state["focus_xy"]
        zoom = state["zoom"]
        if state["pan_px"] is not None:
            pan = state["pan_px"]
        else:
            # Pan precedes the camera rotations, so a centered focus remains centered under tilt.
            raw_pan_x = (0.5 - x) * settings.width * zoom
            raw_pan_y = (0.5 - y) * settings.height * zoom
            if is_3d:
                pan = (raw_pan_x, raw_pan_y)
            else:
                # Clamp pan to the zoomed viewport overhang so flat 2D footage never pulls away
                # from canvas edges and exposes black bars (e.g. zoom=1.0 with focus_xy != 0.5).
                max_pan_x = max(0.0, (zoom - 1.0) * settings.width / 2.0)
                max_pan_y = max(0.0, (zoom - 1.0) * settings.height / 2.0)
                pan = (
                    max(-max_pan_x, min(max_pan_x, raw_pan_x)),
                    max(-max_pan_y, min(max_pan_y, raw_pan_y)),
                )
        easing = _key_easing(shot)
        for prop in props:
            value = pan if prop == "pan" else state[prop]
            curves.setdefault(prop, []).append(Keyframe(at=at, value=value, easing=easing))
    window = tuple(seconds_to_ticks(t, rate) for t in wiggle_seconds) if wiggle_seconds else None
    return CameraTrack(perspective=perspective, animations=[
        Animation(animation_id=f"camera_{prop}", target_object_id="camera", property=f"camera.{prop}",
                  keyframes=keys, wiggle=wiggle if prop == "pan" else None,
                  wiggle_range=window if prop == "pan" else None)
        for prop, keys in curves.items()
    ])


def snap_local_ticks(seconds: float, content: CompositionContent, max_ticks: int) -> int:
    settings = content.settings
    raw = seconds_to_ticks(seconds, settings.timebase)
    clamped = max(0, min(max_ticks, raw))
    frame = ticks_to_frames(clamped, settings.timebase, settings.fps.num, settings.fps.den)
    snapped = frames_to_ticks(frame, settings.timebase, settings.fps.num, settings.fps.den)
    return max(0, min(max_ticks, snapped))


def resolve_visual_layout_box(
    canvas_w: int,
    canvas_h: int,
    *,
    layout_preset: str | None = None,
    box: CanvasBoxArg | dict | None = None,
    position: str = "top_right",
    width_ratio: float = 0.25,
    media_width: float | None = None,
    media_height: float | None = None,
) -> LayoutBox:
    if box is not None:
        return resolve_canvas_box(box, canvas_w, canvas_h)
    if layout_preset == "custom":
        raise ValueError("layout_preset='custom' requires box={x, y, width, height} in canvas px or '%'.")
    if layout_preset == "fullscreen":
        return LayoutBox(x=0.0, y=0.0, width=float(canvas_w), height=float(canvas_h))
    if layout_preset == "split_left":
        return LayoutBox(x=0.0, y=0.0, width=round(canvas_w / 2, 2), height=float(canvas_h))
    if layout_preset == "split_right":
        half = round(canvas_w / 2, 2)
        return LayoutBox(x=half, y=0.0, width=float(canvas_w) - half, height=float(canvas_h))
    if layout_preset == "split_top":
        return LayoutBox(x=0.0, y=0.0, width=float(canvas_w), height=round(canvas_h / 2, 2))
    if layout_preset == "split_bottom":
        half = round(canvas_h / 2, 2)
        return LayoutBox(x=0.0, y=half, width=float(canvas_w), height=float(canvas_h) - half)

    if layout_preset in {
        "pip_circle_tr", "pip_circle_tl", "pip_circle_br", "pip_circle_bl",
        "pip_soft_tr", "pip_soft_tl", "pip_soft_br", "pip_soft_bl",
    }:
        ratio = width_ratio if width_ratio != 0.25 else 0.28
        side = max(48.0, round(min(canvas_w, canvas_h) * ratio, 2))
        is_portrait = canvas_h > canvas_w
        mx = round(canvas_w * (0.055 if is_portrait else 0.04), 2)
        top_my = round(canvas_h * (0.115 if is_portrait else 0.055), 2)
        bot_my = round(canvas_h * (0.24 if is_portrait else 0.065), 2)
        x = mx if layout_preset.endswith(("tl", "bl")) else round(canvas_w - side - mx, 2)
        y = top_my if layout_preset.endswith(("tr", "tl")) else round(canvas_h - side - bot_my, 2)
        return LayoutBox(x=x, y=y, width=side, height=side)

    corner = position
    if layout_preset and layout_preset.startswith("pip_"):
        corner = layout_preset[4:]
    ratio = width_ratio
    if layout_preset and layout_preset.startswith("pip_") and width_ratio == 0.25:
        ratio = 0.32
    w = round(canvas_w * ratio, 2)
    aspect = (
        media_width / media_height
        if media_width and media_height and media_height > 0
        else canvas_w / canvas_h
    )
    h = round(w / aspect, 2)
    max_h = canvas_h * 0.88
    if h > max_h:
        h = round(max_h, 2)
        w = round(h * aspect, 2)
    margin = min(canvas_h * 0.04, max(0.0, canvas_w * (1 - w / canvas_w) / 2))
    x = margin if "left" in corner else canvas_w - w - margin
    y = margin if "top" in corner else canvas_h - h - margin
    return LayoutBox(x=round(x, 2), y=round(y, 2), width=max(16.0, w), height=max(16.0, h))


def matches_visual_layer(track: Track, layer: str, layer_order: int | None = None) -> bool:
    if layer == "main":
        return track.role == "main"
    return (track.role == "overlay" and track.overlay_layer == layer
            and track.overlay_order == layer_order
            and (layer_order is None or track.order == layer_order))


def choose_visual_track_and_order(
    content: CompositionContent,
    *,
    start: int,
    end: int,
    layer: str,
    identity: str,
    layer_order: int | None = None,
) -> tuple[str, list[Any]]:
    visual_tracks = sorted(
        (t for t in content.timeline.tracks if t.kind == "visual"),
        key=lambda t: t.order,
    )

    def free(track: Track) -> bool:
        return all(c.range.end <= start or end <= c.range.start for c in track.clips)

    def reusable(track: Track) -> bool:
        return matches_visual_layer(track, layer, layer_order) and free(track)

    next_order = visual_tracks[-1].order + 1 if visual_tracks else 0
    if layer == "main":
        main = next((t for t in visual_tracks if reusable(t)), None)
        if main:
            return main.track_id, []
        upper = [t.order for t in visual_tracks if t.role in {"main", "caption", "title"}
                 or (t.overlay_layer and t.overlay_order is None)
                 or any(c.object.kind in {"image", "video"} for c in t.clips)]
        order = min(upper, default=next_order)
    elif layer_order is not None:
        at = next((t for t in visual_tracks if reusable(t)), None)
        if at:
            return at.track_id, []
        order = layer_order
    elif layer == "top":
        if visual_tracks and reusable(visual_tracks[-1]):
            return visual_tracks[-1].track_id, []
        order = next_order
    else:
        # Keep new overlays below higher semantic layers even before captions exist.
        higher = {"top", "below_captions"} if layer == "above_main" else {"top"}
        order = min((t.order for t in visual_tracks if t.role == "caption"
                     or (t.overlay_order is None and t.overlay_layer in higher)), default=next_order)
        # Overlapping clips retain painter's order within their slot.
        floor = max((t.order for t in visual_tracks if t.order < order and (
            t.role == "main" or (t.role == "overlay" and not free(t))
            or (t.overlay_layer == "above_main" and layer == "below_captions" and t.overlay_order is None)
        )), default=-1)
        for track in visual_tracks:
            if floor < track.order < order and reusable(track):
                return track.track_id, []

    ops: list[Any] = [
        SetTrackOrder(op="set_track_order", track_id=t.track_id, order=t.order + 1)
        for t in reversed(visual_tracks) if t.order >= order
    ]
    if layer == "main":
        track = Track(track_id=f"main_{identity[:12]}", kind="visual", role="main", order=order)
    else:
        track = Track(track_id=f"overlay_{identity[:8]}", kind="visual", role="overlay", order=order,
                      overlay_layer=layer, overlay_order=layer_order)
    ops.append(AddTrack(op="add_track", track=track))
    return track.track_id, ops


def build_insert_visual_ops(
    content: CompositionContent,
    *,
    source_id: UUID,
    source_kind: str,
    source_digest: str,
    source_meta: dict[str, Any],
    source_duration_ticks: int | None,
    identity: str,
    start_seconds: float,
    end_seconds: float,
    layout_preset: str | None = None,
    box: CanvasBoxArg | dict | None = None,
    position: str = "top_right",
    width_ratio: float = 0.25,
    fit: str | None = None,
    crop: dict[str, float] | None = None,
    corner_radius: float | None = None,
    border_color: str | None = None,
    border_width: float | None = None,
    shadow: str | None = None,
    device_frame: str | None = None,
    glow_color: str | None = None,
    glow_px: float | None = None,
    blend_mode: BlendMode = "normal",
    flip_x: bool = False,
    flip_y: bool = False,
    rotation: float = 0.0,
    z: float = 0.0,
    rotate_x: float = 0.0,
    rotate_y: float = 0.0,
    perspective: float = 1200.0,
    parent_clip_id: str | None = None,
    velocity_blur: float = 0.0,
    blur_px: float | None = None,
    corner_pin: Sequence[Sequence[float | str]] | None = None,
    opacity: float = 1.0,
    layer: str = "below_captions",
    source_start_seconds: float | None = None,
    source_end_seconds: float | None = None,
    muted: bool = True,
    gain_db: float = 0.0,
    audio_lead_seconds: float = 0.0,
    audio_trail_seconds: float = 0.0,
    playback_rate: float = 1.0,
    preserve_pitch: bool = True,
    post_process_bypass: bool = False,
    clip_id: str | None = None,
    match_clip_id: str | None = None,
    has_motion_preset: bool = False,
) -> tuple[list[Any], dict[str, Any]]:
    settings = content.settings
    rate = settings.timebase
    start = snap_local_ticks(start_seconds, content, max(seconds_to_ticks(start_seconds, rate), 0))
    end = seconds_to_ticks(end_seconds, rate)
    # Frame-align end cleanly
    end = frames_to_ticks(
        ticks_to_frames(end, rate, settings.fps.num, settings.fps.den),
        rate,
        settings.fps.num,
        settings.fps.den,
    )
    if end <= start:
        raise ValueError("end_seconds must be after start_seconds.")

    is_video = source_kind == "video"
    if not is_video and (source_start_seconds is not None or source_end_seconds is not None):
        raise ValueError("Static image snapshots do not accept source_start_seconds or source_end_seconds.")

    clip_source: ClipSource
    if is_video:
        if source_duration_ticks is None or source_duration_ticks <= 0:
            raise ValueError("The selected video snapshot has no probed duration.")
        if source_start_seconds is None or source_end_seconds is None:
            raise ValueError("Video overlays require both source_start_seconds and source_end_seconds.")
        if source_end_seconds <= source_start_seconds:
            raise ValueError("source_end_seconds must exceed source_start_seconds.")
        src_start = seconds_to_ticks(source_start_seconds, SOURCE_TIMEBASE)
        src_end = seconds_to_ticks(source_end_seconds, SOURCE_TIMEBASE)
        if src_end > source_duration_ticks:
            raise ValueError(
                f"source_end_seconds ({source_end_seconds}s) exceeds video duration "
                f"({source_duration_ticks / SOURCE_TIMEBASE}s)."
            )
        src_out_ticks = source_ticks_to_output_ticks(src_end - src_start, rate)
        expected_out_ticks = quantize_ticks(Fraction(src_out_ticks) / Fraction(str(playback_rate)))
        # Snap expected output duration to exact frame grid so validator & renderer agree.
        out_frames = max(1, ticks_to_frames(expected_out_ticks, rate, settings.fps.num, settings.fps.den))
        out_ticks = frames_to_ticks(out_frames, rate, settings.fps.num, settings.fps.den)
        end = start + out_ticks
        if playback_rate == 1.0:
            src_end = src_start + output_ticks_to_source_ticks(out_ticks, rate)
            if src_end > source_duration_ticks:
                src_end = source_duration_ticks
                out_ticks = source_ticks_to_output_ticks(src_end - src_start, rate)
                end = start + out_ticks
        clip_source = ClipSource(
            snapshot_id=source_id,
            snapshot_digest=source_digest,
            source_range=TimeRange(start=src_start, end=src_end),
        )
    else:
        clip_source = ClipSource(snapshot_id=source_id, snapshot_digest=source_digest)

    matched_obj: VideoObject | ImageObject | None = None
    if match_clip_id is not None:
        if box is not None or (layout_preset is not None and layout_preset != "fullscreen"):
            raise ValueError(
                "match_clip_id locks full-frame geometry to the target clip; omit box and any PiP/split layout_preset."
            )
        matched_clip = next(
            (
                c
                for t in content.timeline.tracks
                if t.kind == "visual"
                for c in t.clips
                if c.clip_id == match_clip_id
            ),
            None,
        )
        if matched_clip is None or not isinstance(matched_clip.object, (VideoObject, ImageObject)):
            raise ValueError(f"match_clip_id {match_clip_id!r} was not found among visual image/video clips.")
        matched_obj = matched_clip.object

    if box is not None:
        layout_preset = "custom"
    if matched_obj is not None and box is None:
        layout = matched_obj.layout.model_copy(deep=True)
    else:
        layout = resolve_visual_layout_box(
            settings.width,
            settings.height,
            layout_preset=layout_preset,
            box=box,
            position=position,
            width_ratio=width_ratio,
            media_width=source_meta.get("width"),
            media_height=source_meta.get("height"),
        )
    origin_val = source_meta.get("origin")
    origin_kind = origin_val.get("kind") if isinstance(origin_val, dict) else origin_val
    is_cutout = isinstance(origin_kind, str) and origin_kind == "extract_subject"
    is_pip_circle = isinstance(layout_preset, str) and layout_preset.startswith("pip_circle_")
    is_pip_soft = isinstance(layout_preset, str) and layout_preset.startswith("pip_soft_")
    if is_pip_circle:
        if corner_radius is None:
            corner_radius = 500.0
        if border_width is None and border_color is None:
            border_color = "#FFFFFF"
            border_width = 2.0
        elif border_width == 0:
            border_color = None
        if shadow is None:
            shadow = "soft"
    default_mask: VisualMask | None = None
    if is_pip_soft:
        default_mask = VisualMask(
            shape="circle",
            center=(0.5, 0.5),
            size=(0.84, 0.84),
            feather_px=24.0,
        )
    frame_obj: VisualFrame | None = None
    if device_frame not in (None, "none") or any(
        v is not None for v in (corner_radius, border_color, border_width, shadow, glow_color, glow_px)
    ):
        frame_obj = VisualFrame(
            corner_radius=corner_radius or 0.0,
            border_color=border_color,
            border_width=border_width or 0.0,
            shadow=shadow or "none",
            device_frame=device_frame or "none",
            glow_color=glow_color,
            glow_px=glow_px or 0.0,
        )
    media_w = source_meta.get("width") or (source_meta.get("media") or {}).get("width")
    media_h = source_meta.get("height") or (source_meta.get("media") or {}).get("height")
    if (is_pip_circle or is_pip_soft) and crop is None and media_w and media_h and float(media_h) > float(media_w):
        crop = {"x": 0.0, "y": 0.0, "width": 1.0, "height": 0.68}
    if crop is not None:
        crop_obj: CropBox | None = CropBox(**crop)
    elif matched_obj is not None and matched_obj.crop is not None:
        crop_obj = matched_obj.crop.model_copy(deep=True)
    else:
        crop_obj = None
    pin_tuple = resolve_corner_pin(corner_pin, settings.width, settings.height) if corner_pin is not None else None
    inherited_x = matched_obj.transform.x if matched_obj is not None else 0.0
    inherited_y = matched_obj.transform.y if matched_obj is not None else 0.0
    inherited_scale = matched_obj.transform.scale if matched_obj is not None else 1.0
    inherited_flip_x = matched_obj.transform.flip_x if (matched_obj is not None and not flip_x) else flip_x
    inherited_flip_y = matched_obj.transform.flip_y if (matched_obj is not None and not flip_y) else flip_y
    inherited_rotation = matched_obj.transform.rotation if (matched_obj is not None and rotation == 0.0) else rotation
    transform = Transform(
        x=inherited_x,
        y=inherited_y,
        scale=inherited_scale,
        flip_x=inherited_flip_x,
        flip_y=inherited_flip_y,
        corner_pin=pin_tuple,
        z=z,
        rotation=inherited_rotation,
        rotate_x=rotate_x,
        rotate_y=rotate_y,
        perspective=perspective,
    )
    is_web_image = not is_video and bool(
        source_meta.get("web_snapshot_id")
        or source_meta.get("view_id")
        or (isinstance(origin_kind, str) and origin_kind in {"web_view", "web_capture"})
    )
    crop_warning: str | None = None
    if matched_obj is not None and fit is None:
        resolved_fit = matched_obj.fit
    elif is_cutout and fit is None:
        resolved_fit = "contain"
    elif is_web_image and fit is None and crop_obj is None and layout_preset != "fullscreen":
        resolved_fit = "contain"
        # Shrink/center framed card box to match screenshot natural aspect ratio so rounded border & shadow hug the UI cleanly.
        if frame_obj is not None and media_w and media_h and media_h > 0 and layout.height > 0:
            nat_ar = float(media_w) / float(media_h)
            box_ar = float(layout.width) / float(layout.height)
            if abs(nat_ar - box_ar) / max(nat_ar, box_ar) > 0.02:
                if box_ar > nat_ar:
                    fitted_w = max(16.0, round(layout.height * nat_ar, 2))
                    layout = LayoutBox(
                        x=round(layout.x + (layout.width - fitted_w) / 2.0, 2),
                        y=layout.y,
                        width=fitted_w,
                        height=layout.height,
                    )
                else:
                    fitted_h = max(16.0, round(layout.width / nat_ar, 2))
                    layout = LayoutBox(
                        x=layout.x,
                        y=round(layout.y + (layout.height - fitted_h) / 2.0, 2),
                        width=layout.width,
                        height=fitted_h,
                    )
    else:
        resolved_fit = fit or "cover"
        if is_web_image and resolved_fit == "cover" and crop_obj is None and media_w and media_h and media_h > 0 and layout.height > 0:
            nat_ar = float(media_w) / float(media_h)
            box_ar = float(layout.width) / float(layout.height)
            mismatch = max(nat_ar / box_ar, box_ar / nat_ar)
            if mismatch > 1.2:
                crop_warning = (
                    f"Web UI image ({int(media_w)}x{int(media_h)}, AR={nat_ar:.2f}) placed with fit='cover' into "
                    f"box AR={box_ar:.2f} (mismatch {mismatch:.2f}x); top/bottom or side UI headers may be cropped. "
                    "Prefer omitting fit or using fit='contain'."
                )
    clip_id = (clip_id or "").strip() or f"visual_{identity[:12]}"
    object_id = f"obj_{identity[:12]}"
    scene = next((s for s in content.scenes if s.range.start <= start and end <= s.range.end), None)
    effective_muted = True if (is_cutout and is_video) else muted

    if not is_video and (audio_lead_seconds > 0 or audio_trail_seconds > 0):
        raise ValueError("audio_lead_seconds / audio_trail_seconds (J-Cut / L-Cut) apply only to video clips.")
    if is_video:
        obj: ImageObject | VideoObject = VideoObject(
            kind="video",
            object_id=object_id,
            layout=layout,
            fit=resolved_fit,
            transform=transform,
            opacity=opacity,
            gain_db=gain_db,
            muted=effective_muted,
            audio_lead_seconds=audio_lead_seconds,
            audio_trail_seconds=audio_trail_seconds,
            crop=crop_obj,
            frame=frame_obj,
            mask=default_mask,
            blur_px=blur_px if blur_px else None,
            blend_mode=blend_mode,
            post_process_bypass=post_process_bypass,
        )
    else:
        obj = ImageObject(
            kind="image",
            object_id=object_id,
            layout=layout,
            fit=resolved_fit,
            transform=transform,
            opacity=opacity,
            crop=crop_obj,
            frame=frame_obj,
            mask=default_mask,
            blur_px=blur_px if blur_px else None,
            blend_mode=blend_mode,
            post_process_bypass=post_process_bypass,
        )

    normalized_layer = "below_captions" if layer == "overlay" else layer
    resolved_layer = (
        "main"
        if layout_preset == "fullscreen" and normalized_layer == "below_captions" and matched_obj is None
        else normalized_layer
    )
    # Magnetic main track: absorb +/- 2-frame rounding overlaps against existing main-track neighbors
    # instead of silently spawning a second main_2 track that breaks set_transition.
    if resolved_layer == "main":
        snap_tol = frames_to_ticks(2, rate, settings.fps.num, settings.fps.den)
        main_tracks = [t for t in content.timeline.tracks if t.kind == "visual" and t.role == "main"]
        for m_track in main_tracks:
            prev_overlap = next(
                (c for c in m_track.clips if c.range.start < start < c.range.end and (c.range.end - start) <= snap_tol),
                None,
            )
            if prev_overlap is not None:
                shift = prev_overlap.range.end - start
                if end - prev_overlap.range.end > 0:
                    start = prev_overlap.range.end
                    if is_video and clip_source.source_range is not None:
                        src_shift = output_ticks_to_source_ticks(shift, rate)
                        new_src_start = clip_source.source_range.start + src_shift
                        if new_src_start < clip_source.source_range.end:
                            clip_source = clip_source.model_copy(
                                update={"source_range": TimeRange(start=new_src_start, end=clip_source.source_range.end)}
                            )
            next_overlap = next(
                (c for c in m_track.clips if c.range.start < end < c.range.end and (end - c.range.start) <= snap_tol),
                None,
            )
            if next_overlap is not None and next_overlap.range.start > start:
                trim_delta = end - next_overlap.range.start
                end = next_overlap.range.start
                if is_video and clip_source.source_range is not None:
                    src_trim = output_ticks_to_source_ticks(trim_delta, rate)
                    new_src_end = clip_source.source_range.end - src_trim
                    if new_src_end > clip_source.source_range.start:
                        clip_source = clip_source.model_copy(
                            update={"source_range": TimeRange(start=clip_source.source_range.start, end=new_src_end)}
                        )
            if all(c.range.end <= start or end <= c.range.start for c in m_track.clips):
                break

    clip = Clip(
        clip_id=clip_id,
        range=TimeRange(start=start, end=end),
        scene_id=scene.scene_id if scene else None,
        source=clip_source,
        parent_clip_id=parent_clip_id,
        velocity_blur=velocity_blur,
        object=obj,
        playback_rate=playback_rate,
        preserve_pitch=preserve_pitch,
    )

    dur_s = (end - start) / rate
    still_warning: str | None = None
    if (
        not is_video
        and not is_cutout
        and not is_web_image
        and not has_motion_preset
        and dur_s > 4.0
        and layout.width >= settings.width * 0.85
        and layout.height >= settings.height * 0.85
    ):
        still_warning = (
            f"Full-screen static image held for {dur_s:.1f}s with no motion_preset. "
            "Avoid frozen still-photo slideshows: add subtle optical motion (motion_preset / animate_object), "
            "upgrade to a living insert_program / video clip, or tighten below 4s."
        )

    ops: list[Any] = []
    if not any(b.snapshot_id == source_id for b in content.sources):
        ops.append(BindSource(op="bind_source", snapshot_id=source_id))
    track_id, track_ops = choose_visual_track_and_order(
        content, start=start, end=end, layer=resolved_layer, identity=identity
    )
    ops.extend(track_ops)
    ops.append(AddClip(op="add_clip", track_id=track_id, clip=clip))
    return ops, {
        "clip_id": clip_id,
        "object_id": object_id,
        "kind": obj.kind,
        "track_id": track_id,
        "start_seconds": start / rate,
        "end_seconds": end / rate,
        "playback_rate": playback_rate,
        **({"crop_warning": crop_warning} if crop_warning else {}),
        **({"still_warning": still_warning} if still_warning else {}),
    }


def build_update_visual_ops(
    content: CompositionContent,
    clip: Clip,
    *,
    layout_preset: str | None = None,
    box: CanvasBoxArg | dict | None = None,
    fit: str | None = None,
    crop: dict[str, float] | None = None,
    clear_crop: bool = False,
    corner_radius: float | None = None,
    border_color: str | None = None,
    border_width: float | None = None,
    shadow: str | None = None,
    device_frame: str | None = None,
    glow_color: str | None = None,
    glow_px: float | None = None,
    clear_frame: bool = False,
    blend_mode: BlendMode | None = None,
    x: float | None = None,
    y: float | None = None,
    z: float | None = None,
    scale: float | None = None,
    rotation: float | None = None,
    flip_x: bool | None = None,
    flip_y: bool | None = None,
    corner_pin: Sequence[Sequence[float | str]] | None = None,
    clear_corner_pin: bool = False,
    rotate_x: float | None = None,
    rotate_y: float | None = None,
    perspective: float | None = None,
    parent_clip_id: str | None = None,
    velocity_blur: float | None = None,
    blur_px: float | None = None,
    opacity: float | None = None,
    muted: bool | None = None,
    gain_db: float | None = None,
    audio_lead_seconds: float | None = None,
    audio_trail_seconds: float | None = None,
    post_process_bypass: bool | None = None,
) -> tuple[list[Any], dict[str, Any]]:
    obj = copy.deepcopy(clip.object)
    if isinstance(obj, (AudioObject, SpeechObject)):
        raise ValueError("update_visual applies only to visual clips.")
    changed: list[str] = []
    if layout_preset is not None or box is not None:
        obj.layout = resolve_visual_layout_box(
            content.settings.width,
            content.settings.height,
            layout_preset=layout_preset,
            box=box,
            media_width=obj.layout.width,
            media_height=obj.layout.height,
        )
        changed.append("layout")
    if fit is not None:
        if not isinstance(obj, (VideoObject, ImageObject)):
            raise ValueError("fit is supported only on video and image clips.")
        obj.fit = fit
        changed.append("fit")
    if opacity is not None:
        obj.opacity = opacity
        changed.append("opacity")
    if blur_px is not None:
        obj.blur_px = blur_px if isinstance(obj, AdjustmentObject) else (blur_px if blur_px > 0 else None)
        changed.append("blur_px")
    if blend_mode is not None:
        obj.blend_mode = blend_mode
        changed.append("blend_mode")
    if post_process_bypass is not None:
        if not hasattr(obj, "post_process_bypass"):
            raise ValueError("post_process_bypass is not supported on adjustment layers.")
        obj.post_process_bypass = post_process_bypass
        changed.append("post_process_bypass")
    tf_updates: dict[str, Any] = {
        k: v for k, v in (("rotate_x", rotate_x), ("rotate_y", rotate_y), ("perspective", perspective))
        if v is not None
    }
    if x is not None:
        tf_updates["x"] = x
    if y is not None:
        tf_updates["y"] = y
    if z is not None:
        tf_updates["z"] = z
    if scale is not None:
        tf_updates["scale"] = scale
    if rotation is not None:
        tf_updates["rotation"] = rotation
    if flip_x is not None:
        tf_updates["flip_x"] = flip_x
    if flip_y is not None:
        tf_updates["flip_y"] = flip_y
    if clear_corner_pin and corner_pin is not None:
        raise ValueError("Provide either corner_pin or clear_corner_pin=True, not both.")
    if clear_corner_pin:
        tf_updates["corner_pin"] = None
    elif corner_pin is not None:
        tf_updates["corner_pin"] = resolve_corner_pin(corner_pin, content.settings.width, content.settings.height)
    if tf_updates:
        obj.transform = Transform.model_validate({**obj.transform.model_dump(), **tf_updates})
        changed.append("transform")
    if clear_crop or crop is not None:
        if not isinstance(obj, (VideoObject, ImageObject)):
            raise ValueError("crop is supported only on video and image clips.")
        obj.crop = None if clear_crop else CropBox(**crop)
        changed.append("crop")
    if clear_frame or any(
        v is not None for v in (corner_radius, border_color, border_width, shadow, device_frame, glow_color, glow_px)
    ):
        if not isinstance(obj, (VideoObject, ImageObject)):
            raise ValueError(
                "frame (corner_radius/border/shadow/device_frame/glow) is supported only on video and image clips."
            )
        if clear_frame:
            obj.frame = None
        else:
            existing = obj.frame.model_dump() if obj.frame is not None else {}
            if corner_radius is not None:
                existing["corner_radius"] = corner_radius
            if border_color is not None:
                existing["border_color"] = border_color
            if border_width is not None:
                existing["border_width"] = border_width
            if shadow is not None:
                existing["shadow"] = shadow
            if device_frame is not None:
                existing["device_frame"] = device_frame
            if glow_color is not None:
                existing["glow_color"] = glow_color
            if glow_px is not None:
                existing["glow_px"] = glow_px
            obj.frame = VisualFrame(**existing)
        changed.append("frame")
    if any(v is not None for v in (muted, gain_db, audio_lead_seconds, audio_trail_seconds)):
        if not isinstance(obj, VideoObject):
            raise ValueError("muted/gain_db/audio_lead_seconds/audio_trail_seconds in update_visual apply only to video clips.")
        if muted is not None:
            obj.muted = muted
        if gain_db is not None:
            obj.gain_db = gain_db
        if audio_lead_seconds is not None:
            obj.audio_lead_seconds = audio_lead_seconds
        if audio_trail_seconds is not None:
            obj.audio_trail_seconds = audio_trail_seconds
        changed.append("audio")
    clip_updates = {}
    if parent_clip_id is not None:
        clip_updates["parent_clip_id"] = parent_clip_id or None
    if velocity_blur is not None:
        clip_updates["velocity_blur"] = velocity_blur
    changed.extend(clip_updates)
    if not changed:
        raise ValueError("Specify at least one visual property to update.")
    return [UpdateClip(op="update_clip", clip_id=clip.clip_id, object=obj, **clip_updates)], {
        "clip_id": clip.clip_id,
        "updated_fields": changed,
    }


def build_set_layer_order_ops(
    content: CompositionContent,
    *,
    clip_id: str,
    position: str,
    reference_clip_id: str | None,
    identity: str,
) -> tuple[list[Any], dict[str, Any]]:
    visual_tracks = sorted(
        (t for t in content.timeline.tracks if t.kind == "visual"),
        key=lambda t: t.order,
    )
    target_track = next((t for t in visual_tracks if any(c.clip_id == clip_id for c in t.clips)), None)
    if target_track is None:
        raise ValueError(f"Visual clip {clip_id!r} was not found.")
    target_clip = next(c for c in target_track.clips if c.clip_id == clip_id)

    ops: list[Any] = []
    # Work with an ordered list of track_ids representing final bottom→top stack.
    ordered_ids = [t.track_id for t in visual_tracks]
    roles_by_id = {t.track_id: t.role for t in visual_tracks}

    # If the target track holds multiple clips, peel this clip onto its own overlay track
    # so siblings don't move unexpectedly.
    if len(target_track.clips) > 1:
        moved_track_id = f"layer_{identity[:8]}"
        temp_order = (visual_tracks[-1].order + 1) if visual_tracks else 0
        ops.append(RemoveClip(op="remove_clip", clip_id=clip_id))
        ops.append(
            AddTrack(
                op="add_track",
                track=Track(
                    track_id=moved_track_id,
                    kind="visual",
                    role=target_track.role if target_track.role != "main" else "overlay",
                    order=temp_order,
                    clips=[copy.deepcopy(target_clip)],
                ),
            )
        )
        ordered_ids.append(moved_track_id)
        roles_by_id[moved_track_id] = target_track.role if target_track.role != "main" else "overlay"
        subject_track_id = moved_track_id
    else:
        subject_track_id = target_track.track_id

    ordered_ids.remove(subject_track_id)

    if position == "to_back":
        insert_idx = 0
    elif position == "below_captions":
        caption_indices = [i for i, tid in enumerate(ordered_ids) if roles_by_id.get(tid) == "caption"]
        insert_idx = caption_indices[0] if caption_indices else len(ordered_ids)
    elif position in {"above", "below"}:
        if not reference_clip_id:
            raise ValueError(f"position={position!r} requires reference_clip_id.")
        if reference_clip_id == clip_id:
            raise ValueError("reference_clip_id must differ from clip_id.")
        ref_track = next(
            (t for t in visual_tracks if any(c.clip_id == reference_clip_id for c in t.clips)),
            None,
        )
        if ref_track is None or ref_track.track_id not in ordered_ids:
            raise ValueError(f"Reference visual clip {reference_clip_id!r} was not found.")
        ref_idx = ordered_ids.index(ref_track.track_id)
        insert_idx = ref_idx + 1 if position == "above" else ref_idx
    else:
        raise ValueError(f"Unsupported layer position {position!r}.")

    ordered_ids.insert(insert_idx, subject_track_id)
    for final_order, tid in enumerate(ordered_ids):
        ops.append(SetTrackOrder(op="set_track_order", track_id=tid, order=final_order))

    receipt: dict[str, Any] = {
        "clip_id": clip_id,
        "track_id": subject_track_id,
        "new_order": insert_idx,
        "position": position,
    }
    subject_bypass = bool(getattr(target_clip.object, "post_process_bypass", False))
    ref_bypass = False
    if reference_clip_id:
        ref_clip = next(
            (c for t in visual_tracks for c in t.clips if c.clip_id == reference_clip_id),
            None,
        )
        ref_bypass = bool(getattr(ref_clip.object, "post_process_bypass", False)) if ref_clip else False
    if subject_bypass != ref_bypass and (subject_bypass or reference_clip_id):
        receipt["hud_stage_note"] = (
            "Clips with post_process_bypass=True composite on the topmost HUD stage above all non-bypass "
            "world-stage clips regardless of track order. Match post_process_bypass on both clips if you need "
            "track order to control which one covers the other."
        )
    return ops, receipt


def _wiggle_base(content: CompositionContent, obj: Any, prop: str) -> float | tuple[float, float]:
    if prop == "transform.position":
        return (0.0, 0.0)
    if prop.startswith("transform.corner_"):
        corner = prop[-2:]
        if obj.transform.corner_pin:
            return obj.transform.corner_pin[("tl", "tr", "br", "bl").index(corner)]
        # Same unpinned corners as the HTML layer, in normalized canvas space.
        box = obj.layout
        return (
            (box.x + (box.width if corner[1] == "r" else 0)) / content.settings.width,
            (box.y + (box.height if corner[0] == "b" else 0)) / content.settings.height,
        )
    if prop == "opacity":
        return obj.opacity
    family, name = prop.split(".")
    target = getattr(obj, {"text": "style", "fx": "visual_fx"}.get(family, family), None)
    if family == "filter":
        target = getattr(obj, "color_grade", None)
        if name == "blur":
            return getattr(obj, "blur_px", None) or 0.0
    if prop == "mask.feather":
        name = "feather_px"
    defaults = {"audio.gain": 1.0, "mask.progress": 1.0, "color_grade.intensity": 1.0}
    return getattr(target, name, defaults.get(prop, 0.0))


_XML_ITEM_RE = re.compile(r"<item>\s*([^<]+?)\s*</item>")


def _coerce_vec2(val: Any) -> tuple[float, float] | None:
    """Parse a 2D numeric pair from [x, y], {x, y}, JSON '[x, y]', or XML '<item>x</item><item>y</item>'."""
    raw_pair: Any = None
    if isinstance(val, (list, tuple)) and len(val) == 2:
        raw_pair = val
    elif isinstance(val, dict) and "x" in val and "y" in val and len(val) == 2:
        raw_pair = (val["x"], val["y"])
    elif isinstance(val, str):
        s = val.strip()
        if "<item>" in s:
            items = _XML_ITEM_RE.findall(s)
            if len(items) == 2:
                raw_pair = items
        elif s.startswith("[") and s.endswith("]"):
            try:
                parsed = json.loads(s)
                if isinstance(parsed, list) and len(parsed) == 2:
                    raw_pair = parsed
            except json.JSONDecodeError:
                return None
    if raw_pair is None:
        return None
    try:
        x, y = float(raw_pair[0]), float(raw_pair[1])
    except (TypeError, ValueError):
        return None
    if not (math.isfinite(x) and math.isfinite(y)):
        return None
    return (x, y)


def build_animate_object_ops(
    content: CompositionContent,
    clip: Clip,
    *,
    prop: str,
    mode: str,
    keyframes: list[dict[str, Any]],
    wiggle: WiggleParams | None = None,
    delay_seconds: float = 0.0,
    velocity_blur: float | None = None,
) -> tuple[list[Any], dict[str, Any]]:
    obj = clip.object
    if prop == "audio.gain" and not isinstance(obj, (AudioObject, SpeechObject, VideoObject)):
        raise ValueError("audio.gain can only animate audio, speech, or video clips.")
    if prop != "audio.gain" and isinstance(obj, (AudioObject, SpeechObject)):
        raise ValueError(f"{prop} cannot animate an audio clip.")
    has_primitive_mask = isinstance(clip.primitives, dict) and clip.primitives.get("mask") is not None
    if prop.startswith("mask.") and getattr(obj, "mask", None) is None and not has_primitive_mask:
        raise ValueError(f"{prop} requires a mask on the clip; call set_mask first.")
    if prop.startswith("color_grade.") and not isinstance(obj, (VideoObject, ImageObject, AdjustmentObject, ProgramObject)):
        raise ValueError(f"{prop} requires a video, image, adjustment, or program clip.")
    if prop.startswith("text.") and obj.kind != "text":
        raise ValueError(f"{prop} requires a text clip.")

    kept_others = [
        copy.deepcopy(a)
        for a in clip.animations
        if not (a.target_object_id == obj.object_id and a.text_part is None and a.property == prop)
    ]
    existing = next(
        (a for a in clip.animations if a.target_object_id == obj.object_id and a.text_part is None and a.property == prop),
        None,
    )

    if mode == "clear":
        return [UpdateClip(op="update_clip", clip_id=clip.clip_id, animations=kept_others, velocity_blur=velocity_blur)], {
            "clip_id": clip.clip_id,
            "property": prop,
            "mode": "clear",
            "removed": existing is not None,
        }

    if not keyframes and not wiggle:
        raise ValueError("Provide at least one keyframe or wiggle when replacing or upserting.")
    clip_ticks = clip.range.duration
    delay_ticks = snap_local_ticks(delay_seconds, content, clip_ticks)
    if delay_ticks >= clip_ticks:
        raise ValueError(f"Stagger starts beyond the end of clip {clip.clip_id}.")
    if not keyframes and not existing:
        keyframes = [{"at_seconds": 0, "value": _wiggle_base(content, obj, prop)}]
    vec2_props = {
        "transform.position",
        "transform.corner_tl",
        "transform.corner_tr",
        "transform.corner_br",
        "transform.corner_bl",
        "mask.center",
        "mask.size",
    }
    by_at: dict[int, Keyframe] = {}
    sample_offset = None
    if (mode == "upsert" or not keyframes) and existing is not None:
        sample_offset = existing.sample_offset
        for kf in existing.keyframes:
            by_at[kf.at] = copy.deepcopy(kf)

    for raw in keyframes:
        seconds = float(raw["at_seconds"]) + delay_seconds
        if delay_seconds and seconds_to_ticks(seconds, content.settings.timebase) > clip_ticks:
            raise ValueError(f"Staggered keyframe exceeds the duration of clip {clip.clip_id}.")
        at_tick = snap_local_ticks(seconds, content, clip_ticks) + (sample_offset or 0)
        val = raw["value"]
        if prop in vec2_props:
            pair = _coerce_vec2(val)
            if pair is None:
                raise ValueError(f"{prop} requires [x, y] pair values.")
            parsed_val: Any = pair
        elif prop in {"text.color", "text.stroke_color"}:
            if not isinstance(val, str) or not val.startswith("#") or len(val) != 7:
                raise ValueError("text.color requires '#RRGGBB' hex color strings.")
            parsed_val = val.upper()
        elif prop == "text.weight":
            if isinstance(val, (list, tuple, bool)):
                raise ValueError("text.weight requires a numeric font weight (e.g. 400..900).")
            parsed_val = int(round(float(val)))
        else:
            if isinstance(val, (list, tuple, bool)):
                raise ValueError(f"{prop} requires a numeric scalar value.")
            try:
                parsed_val = float(val)
            except (TypeError, ValueError) as exc:
                raise ValueError(f"{prop} requires a numeric scalar value.") from exc
            if not math.isfinite(parsed_val):
                raise ValueError(f"{prop} requires a finite numeric scalar value.")
        by_at[at_tick] = Keyframe(at=at_tick, value=parsed_val, easing=_key_easing(raw))

    sorted_kfs = [by_at[t] for t in sorted(by_at)]
    anim_id = (
        existing.animation_id
        if existing is not None
        else f"anim_{uuid5(NAMESPACE_URL, f'{clip.clip_id}:{prop}').hex[:12]}"
    )
    window = None
    if wiggle and delay_seconds:
        offset = sample_offset or 0
        window = (delay_ticks + offset, clip_ticks + offset)
    elif not wiggle and mode == "upsert" and existing:
        wiggle, window = existing.wiggle, existing.wiggle_range
    new_anim = Animation(
        animation_id=anim_id,
        target_object_id=obj.object_id,
        property=prop,  # type: ignore[arg-type]
        keyframes=sorted_kfs,
        sample_offset=sample_offset,
        wiggle=wiggle,
        wiggle_range=window,
    )
    all_anims = [*kept_others, new_anim]
    rate = content.settings.timebase
    return [UpdateClip(op="update_clip", clip_id=clip.clip_id, animations=all_anims, velocity_blur=velocity_blur)], {
        "clip_id": clip.clip_id,
        "animation_id": anim_id,
        "property": prop,
        "mode": mode,
        "keyframe_count": len(sorted_kfs),
        "keyframes_seconds": [
            {"at_seconds": round(kf.at / rate, 4), "value": list(kf.value) if isinstance(kf.value, tuple) else kf.value}
            for kf in sorted_kfs
        ],
        "semantics_note": (
            "transform.position is an offset in canvas pixels relative to the object's static layout/transform."
            if prop == "transform.position"
            else f"{prop} evaluates as an absolute value."
        ),
    }


def _polygon_points_to_svg_path(points: list[tuple[float, float]], width: float, height: float) -> str:
    if len(points) < 3:
        raise ValueError("polygon mask requires at least 3 normalized points.")
    coords = [f"{px * width:.2f} {py * height:.2f}" for px, py in points]
    return "M " + " L ".join(coords) + " Z"


def build_set_mask_ops(
    content: CompositionContent,
    clip: Clip,
    *,
    shape: str,
    center: tuple[float, float] | None = None,
    size: tuple[float, float] | None = None,
    corner_radius: float | None = None,
    angle_deg: float | None = None,
    progress: float | None = None,
    feather_px: float | None = None,
    invert: bool | None = None,
    points: list[tuple[float, float]] | None = None,
    to_points: list[tuple[float, float]] | None = None,
    bands: int | None = None,
    stagger: float | None = None,
    from_path: str | None = None,
    to_path: str | None = None,
    matte_clip_id: str | None = None,
    matte_mode: MatteMode | None = None,
    wipe_in_seconds: float | None = None,
    wipe_out_seconds: float | None = None,
) -> tuple[list[Any], dict[str, Any]]:
    obj = copy.deepcopy(clip.object)
    if isinstance(obj, (AudioObject, SpeechObject)):
        raise ValueError("set_mask applies only to visual clips.")

    prims: dict[str, Any] = copy.deepcopy(clip.primitives) if clip.primitives else {}

    if shape == "none":
        obj.mask = None
        prims.pop("mask", None)
        kept_anims = [copy.deepcopy(a) for a in clip.animations if not a.property.startswith("mask.")]
        return [
            UpdateClip(
                op="update_clip",
                clip_id=clip.clip_id,
                object=obj,
                primitives=prims or None,
                animations=kept_anims,
            )
        ], {
            "clip_id": clip.clip_id,
            "mask": None,
        }

    primitive_mask: dict[str, Any] | None = None
    if shape == "stepped_blinds":
        primitive_mask = {
            "kind": "stepped_blinds",
            "bands": int(bands if bands is not None else 8),
            "stagger": float(stagger if stagger is not None else 0.45),
        }
    elif shape == "diagonal_wipe":
        primitive_mask = {
            "kind": "diagonal_wipe",
            "angle_deg": float(angle_deg if angle_deg is not None else 45.0),
        }
    elif shape == "iris_circle":
        c = center if center is not None else (0.5, 0.5)
        primitive_mask = {"kind": "iris_circle", "center": (float(c[0]), float(c[1]))}
    elif shape == "inset_pill":
        primitive_mask = {"kind": "inset_pill", "radius_px": float(corner_radius if corner_radius is not None else 48.0)}
    elif shape == "svg_path_morph":
        if not from_path or not to_path:
            raise ValueError("shape='svg_path_morph' requires both from_path and to_path SVG path data.")
        primitive_mask = {"kind": "svg_path_mask", "from_path": from_path, "to_path": to_path}
    elif shape == "polygon" and to_points is not None:
        src_pts = points if points is not None else (obj.mask.points if obj.mask else None)
        if not src_pts or len(src_pts) < 3 or len(to_points) < 3:
            raise ValueError("polygon morph requires at least 3 points in both points and to_points.")
        w, h = obj.layout.width, obj.layout.height
        primitive_mask = {
            "kind": "svg_path_mask",
            "from_path": _polygon_points_to_svg_path(src_pts, w, h),
            "to_path": _polygon_points_to_svg_path(to_points, w, h),
        }

    if primitive_mask is not None:
        obj.mask = None
        prims["mask"] = primitive_mask
    else:
        prims.pop("mask", None)
        existing = obj.mask
        mask_kwargs: dict[str, Any] = {
            "shape": shape,
            "center": center if center is not None else (existing.center if existing else (0.5, 0.5)),
            "size": size if size is not None else (existing.size if existing else (1.0, 1.0)),
        }
        if corner_radius is not None:
            mask_kwargs["corner_radius"] = corner_radius
        elif existing is not None and existing.corner_radius:
            mask_kwargs["corner_radius"] = existing.corner_radius
        if angle_deg is not None:
            mask_kwargs["angle_deg"] = angle_deg
        elif existing is not None and existing.angle_deg:
            mask_kwargs["angle_deg"] = existing.angle_deg
        if progress is not None:
            mask_kwargs["progress"] = progress
        elif existing is not None and existing.progress != 1.0:
            mask_kwargs["progress"] = existing.progress
        if feather_px is not None:
            mask_kwargs["feather_px"] = feather_px
        elif existing is not None and existing.feather_px:
            mask_kwargs["feather_px"] = existing.feather_px
        if invert is not None:
            mask_kwargs["invert"] = invert
        elif existing is not None and existing.invert:
            mask_kwargs["invert"] = existing.invert
        if shape == "polygon":
            mask_kwargs["points"] = points if points is not None else (existing.points if existing else None)
        if shape == "matte":
            resolved_matte = matte_clip_id if matte_clip_id is not None else (existing.matte_clip_id if existing else None)
            if not resolved_matte:
                raise ValueError("shape='matte' requires matte_clip_id referencing another visual clip.")
            mask_kwargs["matte_clip_id"] = resolved_matte
            mask_kwargs["matte_mode"] = matte_mode if matte_mode is not None else (existing.matte_mode if existing else "alpha")
        obj.mask = VisualMask(**mask_kwargs)

    anims = [copy.deepcopy(a) for a in clip.animations]
    compiled_wipe = False

    if (wipe_in_seconds is not None and wipe_in_seconds > 0) or (
        wipe_out_seconds is not None and wipe_out_seconds > 0
    ):
        clip_ticks = clip.range.duration
        rate = content.settings.timebase
        clip_dur_s = clip_ticks / rate
        wi = float(wipe_in_seconds or 0.0)
        wo = float(wipe_out_seconds or 0.0)
        if wi < 0 or wo < 0 or wi + wo >= clip_dur_s:
            raise ValueError(
                f"wipe_in_seconds ({wi}s) + wipe_out_seconds ({wo}s) must be strictly less than clip duration ({clip_dur_s:.2f}s)."
            )
        kfs_by_at: dict[int, Keyframe] = {}
        ease_out = EASING_PRESETS["ease_out"]
        ease_io = EASING_PRESETS["ease_in_out"]
        if wi > 0:
            t_in = snap_local_ticks(wi, content, clip_ticks)
            if t_in <= 0:
                raise ValueError("wipe_in_seconds is too short to span one frame.")
            kfs_by_at[0] = Keyframe(at=0, value=0.0, easing=ease_out)
            kfs_by_at[t_in] = Keyframe(at=t_in, value=1.0, easing=Easing(kind="linear"))
        if wo > 0:
            t_out_start = snap_local_ticks(clip_dur_s - wo, content, clip_ticks)
            if t_out_start >= clip_ticks:
                raise ValueError("wipe_out_seconds is too short to span one frame.")
            if 0 not in kfs_by_at:
                kfs_by_at[0] = Keyframe(at=0, value=1.0, easing=Easing(kind="linear"))
            kfs_by_at[t_out_start] = Keyframe(at=t_out_start, value=1.0, easing=ease_io)
            kfs_by_at[clip_ticks] = Keyframe(at=clip_ticks, value=0.0, easing=Easing(kind="linear"))
        anims = [a for a in anims if not (a.target_object_id == obj.object_id and a.property == "mask.progress")]
        anims.append(
            Animation(
                animation_id=f"mask_wipe_{uuid5(NAMESPACE_URL, f'{clip.clip_id}:mask.progress').hex[:10]}",
                target_object_id=obj.object_id,
                property="mask.progress",
                keyframes=[kfs_by_at[t] for t in sorted(kfs_by_at)],
            )
        )
        compiled_wipe = True

    return [
        UpdateClip(
            op="update_clip",
            clip_id=clip.clip_id,
            object=obj,
            primitives=prims or None,
            animations=anims,
        )
    ], {
        "clip_id": clip.clip_id,
        "mask": primitive_mask if primitive_mask is not None else (obj.mask.model_dump(mode="json") if obj.mask else None),
        "compiled_wipe_keyframes": compiled_wipe,
    }


def build_set_visual_fx_ops(
    content: CompositionContent,
    clip: Clip,
    *,
    clear: bool = False,
    invert: float | None = None,
    thermal: float | None = None,
    gradient_map: dict[str, Any] | None = None,
    clear_gradient_map: bool = False,
    posterize: int | None = None,
    hue_rotate: float | None = None,
    fisheye: float | None = None,
    chroma_key: dict[str, Any] | None = None,
    clear_chroma_key: bool = False,
    luma_key: dict[str, Any] | None = None,
    clear_luma_key: bool = False,
    mirror_tile: dict[str, Any] | None = None,
    clear_mirror_tile: bool = False,
    motion_blur: dict[str, Any] | None = None,
    clear_motion_blur: bool = False,
) -> tuple[list[Any], dict[str, Any]]:
    """Apply, incrementally patch, or clear orthogonal per-clip pixel FX, keying, mirror_tile, and motion_blur."""
    obj = copy.deepcopy(clip.object)
    if isinstance(obj, (AudioObject, SpeechObject)):
        raise ValueError("set_visual_fx applies only to visual clips.")

    prims: dict[str, Any] = copy.deepcopy(clip.primitives) if clip.primitives else {}
    anims = [copy.deepcopy(a) for a in clip.animations]

    if clear:
        obj.visual_fx = None
        prims.pop("mirror_tile", None)
        prims.pop("motion_blur", None)
        anims = [a for a in anims if not a.property.startswith("fx.")]
        return [
            UpdateClip(
                op="update_clip",
                clip_id=clip.clip_id,
                object=obj,
                primitives=prims or None,
                animations=anims,
            )
        ], {"clip_id": clip.clip_id, "visual_fx": None, "mirror_tile": None, "motion_blur": None}

    base_fx = obj.visual_fx.model_dump() if obj.visual_fx is not None else {}
    if invert is not None:
        base_fx["invert"] = float(invert)
    if thermal is not None:
        base_fx["thermal"] = float(thermal)
    if clear_gradient_map:
        base_fx.pop("gradient_map", None)
        anims = [a for a in anims if a.property != "fx.gradient_map_mix"]
    elif gradient_map is not None:
        from app.editing.schemas import GradientMap

        base_fx["gradient_map"] = GradientMap(**gradient_map).model_dump()
    if posterize is not None:
        base_fx["posterize"] = int(posterize)
    if hue_rotate is not None:
        base_fx["hue_rotate"] = float(hue_rotate)
    if fisheye is not None:
        base_fx["fisheye"] = float(fisheye)
    if clear_chroma_key:
        base_fx.pop("chroma_key", None)
    elif chroma_key is not None:
        if not isinstance(obj, (VideoObject, ImageObject)):
            raise ValueError("chroma_key applies to video or image clips.")
        base_fx["chroma_key"] = ChromaKey(**chroma_key).model_dump()
    if clear_luma_key:
        base_fx.pop("luma_key", None)
    elif luma_key is not None:
        if not isinstance(obj, (VideoObject, ImageObject)):
            raise ValueError("luma_key applies to video or image clips.")
        base_fx["luma_key"] = LumaKey(**luma_key).model_dump()

    new_fx = VisualFx(**base_fx)
    obj.visual_fx = new_fx if new_fx.model_dump() else None

    if clear_mirror_tile:
        prims.pop("mirror_tile", None)
    elif mirror_tile is not None:
        if not isinstance(obj, (VideoObject, ImageObject)):
            raise ValueError("mirror_tile applies to video or image clips.")
        tx, ty = mirror_tile.get("translation_px", (0.0, 0.0))
        sx, sy = mirror_tile.get("scale", (1.0, 1.0))
        prims["mirror_tile"] = {
            "translation_px": (float(tx), float(ty)),
            "rotation_deg": float(mirror_tile.get("rotation_deg", 0.0)),
            "scale": (float(sx), float(sy)),
            "expansion": float(mirror_tile.get("expansion", 2.0)),
        }

    if clear_motion_blur:
        prims.pop("motion_blur", None)
    elif motion_blur is not None:
        if not isinstance(obj, (VideoObject, ImageObject)):
            raise ValueError("motion_blur primitive applies to video or image clips.")
        mb_kind = motion_blur["kind"]
        samples = int(motion_blur.get("samples", 9))
        if mb_kind == "radial":
            cx, cy = motion_blur.get("center", (0.5, 0.5))
            prims["motion_blur"] = {
                "kind": "radial",
                "samples": samples,
                "center_px": (float(cx) * obj.layout.width, float(cy) * obj.layout.height),
                "strength": float(motion_blur.get("strength", 0.25)),
            }
        elif mb_kind == "directional":
            vx, vy = motion_blur.get("velocity_px", (24.0, 0.0))
            prims["motion_blur"] = {
                "kind": "directional",
                "samples": samples,
                "velocity_px": (float(vx), float(vy)),
                "shutter_angle_deg": float(motion_blur.get("shutter_angle_deg", 180.0)),
            }
        else:
            raise ValueError(f"Unsupported motion_blur kind {mb_kind!r}.")

    return [
        UpdateClip(
            op="update_clip",
            clip_id=clip.clip_id,
            object=obj,
            primitives=prims or None,
            animations=anims,
        )
    ], {
        "clip_id": clip.clip_id,
        "visual_fx": obj.visual_fx.model_dump(mode="json") if obj.visual_fx else None,
        "mirror_tile": prims.get("mirror_tile"),
        "motion_blur": prims.get("motion_blur"),
    }


def build_set_clip_speed_ops(
    content: CompositionContent,
    clip: Clip,
    *,
    playback_rate: float,
    preserve_pitch: bool | None = None,
    ripple: bool = False,
) -> tuple[list[Any], dict[str, Any]]:
    if isinstance(clip.object, SpeechObject):
        raise ValueError(f"{clip.object.kind} clips do not support set_clip_speed.")
    settings = content.settings
    rate_tb = settings.timebase
    old_rate = Fraction(str(clip.playback_rate))
    new_rate = Fraction(str(playback_rate))
    ratio = old_rate / new_rate

    if isinstance(clip.object, (VideoObject, AudioObject)) and clip.source and clip.source.source_range:
        source_out_ticks = source_ticks_to_output_ticks(clip.source.source_range.duration, rate_tb)
        raw_new_duration = quantize_ticks(Fraction(source_out_ticks) / new_rate)
    else:
        raw_new_duration = quantize_ticks(Fraction(clip.range.duration) * ratio)

    new_frames = max(1, ticks_to_frames(raw_new_duration, rate_tb, settings.fps.num, settings.fps.den))
    new_duration = frames_to_ticks(new_frames, rate_tb, settings.fps.num, settings.fps.den)
    new_end = clip.range.start + new_duration
    delta = new_end - clip.range.end

    # Scale clip-local keyframes and text stagger proportionally.
    new_anims: list[Animation] = []
    for anim in clip.animations:
        scaled_anim = copy.deepcopy(anim)
        seen_frames: set[int] = set()
        scaled_kfs: list[Keyframe] = []
        for kf in anim.keyframes:
            scaled_tick = quantize_ticks(Fraction(kf.at) * ratio)
            frame = ticks_to_frames(
                max(0, min(new_duration, scaled_tick)),
                rate_tb,
                settings.fps.num,
                settings.fps.den,
            )
            if frame in seen_frames:
                frame = min(new_frames, frame + 1)
            seen_frames.add(frame)
            snapped = min(new_duration, frames_to_ticks(frame, rate_tb, settings.fps.num, settings.fps.den))
            scaled_kfs.append(Keyframe(at=snapped, value=kf.value, easing=kf.easing))
        scaled_anim.keyframes = scaled_kfs
        if scaled_anim.text_part is not None and scaled_anim.text_part.stagger:
            scaled_anim.text_part.stagger = quantize_ticks(Fraction(scaled_anim.text_part.stagger) * ratio)
        new_anims.append(scaled_anim)

    final_preserve = clip.preserve_pitch if preserve_pitch is None else preserve_pitch
    ops: list[Any] = [
        UpdateClip(
            op="update_clip",
            clip_id=clip.clip_id,
            range=TimeRange(start=clip.range.start, end=new_end),
            animations=new_anims,
            playback_rate=playback_rate,
            preserve_pitch=final_preserve,
        )
    ]

    owner_track = next(
        (t for t in content.timeline.tracks if any(c.clip_id == clip.clip_id for c in t.clips)),
        None,
    )
    if not ripple and delta > 0 and owner_track is not None:
        blocking = next(
            (
                c
                for c in sorted(owner_track.clips, key=lambda item: item.range.start)
                if c.clip_id != clip.clip_id and c.range.start >= clip.range.end and c.range.start < new_end
            ),
            None,
        )
        if blocking is not None:
            raise ValueError(
                f"Slowing {clip.clip_id} extends its end to {new_end / rate_tb:.2f}s, overlapping {blocking.clip_id} "
                f"(starts at {blocking.range.start / rate_tb:.2f}s). Pass ripple=true to shift downstream clips."
            )

    if ripple and delta != 0:
        if owner_track is not None:
            downstream = sorted(
                (c for c in owner_track.clips if c.clip_id != clip.clip_id and c.range.start >= clip.range.end),
                key=lambda c: c.range.start,
                reverse=(delta > 0),
            )
            for other in downstream:
                shifted_start = other.range.start + delta
                shifted_end = other.range.end + delta
                if shifted_start < 0:
                    raise ValueError("Ripple shift would place a downstream clip before time zero.")
                ops.append(
                    UpdateClip(
                        op="update_clip",
                        clip_id=other.clip_id,
                        range=TimeRange(start=shifted_start, end=shifted_end),
                    )
                )
        for scene in content.scenes:
            if scene.scene_id == clip.scene_id and scene.range.end == clip.range.end and new_end > scene.range.start:
                ops.append(
                    UpdateScene(
                        op="update_scene",
                        scene_id=scene.scene_id,
                        range=TimeRange(start=scene.range.start, end=new_end),
                    )
                )
            elif scene.range.start >= clip.range.end:
                ops.append(
                    UpdateScene(
                        op="update_scene",
                        scene_id=scene.scene_id,
                        range=TimeRange(start=scene.range.start + delta, end=scene.range.end + delta),
                    )
                )

    return ops, {
        "clip_id": clip.clip_id,
        "old_playback_rate": clip.playback_rate,
        "playback_rate": playback_rate,
        "preserve_pitch": final_preserve,
        "old_duration_seconds": round(clip.range.duration / rate_tb, 4),
        "new_duration_seconds": round(new_duration / rate_tb, 4),
        "ripple": ripple,
    }


def build_set_color_grade_ops(
    content: CompositionContent,
    *,
    scope: str,
    clip: Clip | None = None,
    preset_id: ColorGradePresetId | None = None,
    clear: bool = False,
    overrides: dict[str, Any] | None = None,
) -> tuple[list[Any], dict[str, Any]]:
    overrides = {k: v for k, v in (overrides or {}).items() if v is not None}

    def _resolve(existing: ColorGrade | None) -> ColorGrade | None:
        if clear:
            return None
        if preset_id is not None:
            return color_grade_from_preset(preset_id, **overrides)
        base = existing.model_dump() if existing is not None else {}
        base.update(overrides)
        return ColorGrade(**normalize_color_grade_fields(base))

    if scope == "composition":
        new_grade = _resolve(content.settings.color_grade)
        new_settings = content.settings.model_copy(update={"color_grade": new_grade})
        ops = [] if new_settings == content.settings else [SetSettings(op="set_settings", settings=new_settings)]
        return ops, {
            "scope": "composition",
            "color_grade": new_grade.model_dump(mode="json") if new_grade else None,
        }

    if clip is None:
        raise ValueError("scope='clip' requires clip_id.")
    obj = copy.deepcopy(clip.object)
    if not isinstance(obj, (VideoObject, ImageObject, AdjustmentObject, ProgramObject)):
        raise ValueError("Clip-level color_grade applies only to video, image, adjustment, or program clips.")
    new_grade = _resolve(obj.color_grade)
    obj.color_grade = new_grade
    ops = [] if obj == clip.object else [UpdateClip(op="update_clip", clip_id=clip.clip_id, object=obj)]
    return ops, {
        "scope": "clip",
        "clip_id": clip.clip_id,
        "color_grade": new_grade.model_dump(mode="json") if new_grade else None,
    }


def build_set_post_process_ops(
    content: CompositionContent,
    *,
    preset_id: PostProcessPresetId | None = None,
    clear: bool = False,
    overrides: dict[str, Any] | None = None,
) -> tuple[list[Any], dict[str, Any]]:
    """Apply, incrementally patch, or clear the composition-wide optical & substrate PostProcessStack."""
    clean_overrides = {k: v for k, v in (overrides or {}).items() if v is not None}
    if clear:
        new_post: PostProcessStack | None = None
    elif preset_id is not None:
        new_post = post_process_from_preset(preset_id, **clean_overrides)
    else:
        base = content.settings.post_process.model_dump() if content.settings.post_process is not None else {}
        base.update(clean_overrides)
        new_post = PostProcessStack(**normalize_post_process_fields(base))
    new_settings = content.settings.model_copy(update={"post_process": new_post})
    ops = [] if new_settings == content.settings else [SetSettings(op="set_settings", settings=new_settings)]
    return ops, {
        "scope": "composition",
        "post_process": new_post.model_dump(mode="json") if new_post else None,
    }


def build_insert_adjustment_ops(
    content: CompositionContent,
    *,
    identity: str,
    start_seconds: float,
    end_seconds: float,
    preset_id: ColorGradePresetId | None = None,
    grade_overrides: dict[str, Any] | None = None,
    blur_px: float = 0.0,
    bloom: float = 0.0,
    opacity: float = 1.0,
    blend_mode: BlendMode = "normal",
    layer: str = "below_captions",
    layer_order: int | None = None,
) -> tuple[list[Any], dict[str, Any]]:
    settings = content.settings
    rate = settings.timebase
    start = snap_local_ticks(start_seconds, content, max(seconds_to_ticks(start_seconds, rate), 0))
    end = frames_to_ticks(
        ticks_to_frames(seconds_to_ticks(end_seconds, rate), rate, settings.fps.num, settings.fps.den),
        rate,
        settings.fps.num,
        settings.fps.den,
    )
    if end <= start:
        raise ValueError("end_seconds must be after start_seconds.")

    clean_overrides = {k: v for k, v in (grade_overrides or {}).items() if v is not None}
    grade: ColorGrade | None = None
    if preset_id is not None:
        grade = color_grade_from_preset(preset_id, **clean_overrides)
    elif clean_overrides:
        grade = ColorGrade(**normalize_color_grade_fields(clean_overrides))

    clip_id = f"adj_{identity[:12]}"
    object_id = f"obj_adj_{identity[:12]}"
    scene = next((s for s in content.scenes if s.range.start <= start and end <= s.range.end), None)
    obj = AdjustmentObject(
        kind="adjustment",
        object_id=object_id,
        layout=LayoutBox(x=0.0, y=0.0, width=float(settings.width), height=float(settings.height)),
        opacity=opacity,
        blend_mode=blend_mode,
        color_grade=grade,
        blur_px=blur_px,
        bloom=bloom,
    )
    clip = Clip(
        clip_id=clip_id,
        range=TimeRange(start=start, end=end),
        scene_id=scene.scene_id if scene else None,
        object=obj,
    )
    track_id, ops = choose_visual_track_and_order(
        content, start=start, end=end, layer=layer, identity=identity, layer_order=layer_order
    )
    ops.append(AddClip(op="add_clip", track_id=track_id, clip=clip))
    return ops, {
        "clip_id": clip_id,
        "object_id": object_id,
        "kind": "adjustment",
        "track_id": track_id,
        "start_seconds": start / rate,
        "end_seconds": end / rate,
    }


def _extract_source_frames_sync(
    video_path: Path,
    timestamps: list[float],
) -> list[tuple[float, bytes]]:
    import av
    from PIL import Image

    from app.tools.video.review import _decode_frame

    results: list[tuple[float, bytes]] = []
    with av.open(str(video_path), mode="r") as container:
        stream = next((s for s in container.streams if s.type == "video"), None)
        if stream is None:
            raise ValueError("The selected source has no decodable video stream.")
        fps = Fraction(stream.average_rate or 30)
        for ts in timestamps:
            target = Fraction(str(max(0.0, ts)))
            decoded, actual = _decode_frame(container, stream, target, fps)
            im = decoded.to_image().convert("RGB")
            # Source pixels are evidence. Send timestamps and identity as adjacent text.
            im.thumbnail((960, 960), Image.Resampling.LANCZOS)
            buf = io.BytesIO()
            im.save(buf, format="JPEG", quality=82)
            results.append((round(float(actual), 3), buf.getvalue()))
    return results


async def extract_source_frames(
    video_path: Path,
    duration_seconds: float,
    timestamps_seconds: list[float] | None = None,
) -> list[tuple[float, bytes]]:
    if timestamps_seconds:
        clamped = sorted({round(max(0.0, min(max(0.0, duration_seconds - 0.05), float(t))), 3) for t in timestamps_seconds})
        targets = clamped[:6]
    else:
        count = 5 if duration_seconds >= 4.0 else 4
        span = max(0.2, duration_seconds)
        targets = [
            round(span * (0.08 + 0.84 * (i / max(1, count - 1))), 3)
            for i in range(count)
        ]
    return await asyncio.to_thread(_extract_source_frames_sync, video_path, targets)


_REVEAL_MASK_SPECS: dict[str, dict[str, Any]] = {
    "wipe_diagonal": {"shape": "diagonal_wipe", "angle_deg": -35.0},
    "wipe_left": {"shape": "linear_wipe", "angle_deg": 0.0},
    "wipe_right": {"shape": "linear_wipe", "angle_deg": 180.0},
    "iris_open": {"shape": "iris_circle", "center": (0.5, 0.5)},
    "blinds": {"shape": "stepped_blinds", "bands": 8, "stagger": 0.35},
}


def apply_stage_reveal(
    content: CompositionContent,
    clip: Clip,
    *,
    enter: dict[str, Any] | None = None,
    exit_spec: dict[str, Any] | None = None,
) -> Clip:
    """Compile declarative enter/exit stage transitions onto any visual or ProgramObject clip."""
    if not enter and not exit_spec:
        return clip

    settings = content.settings
    rate = settings.timebase
    dur_ticks = max(1, clip.range.duration)
    dur_s = dur_ticks / rate

    def _clamped_ticks(sec: float) -> int:
        capped = min(max(0.05, float(sec)), max(0.05, dur_s * 0.45))
        return max(1, snap_local_ticks(capped, content, dur_ticks))

    # 1. Mask-based wipe / iris / blinds reveals
    enter_kind = enter.get("kind") if enter else None
    exit_kind = exit_spec.get("kind") if exit_spec else None
    mask_spec = _REVEAL_MASK_SPECS.get(enter_kind or "") or _REVEAL_MASK_SPECS.get(exit_kind or "")
    if mask_spec is not None:
        wipe_in_s = float(enter.get("duration_seconds", 0.35)) if enter_kind in _REVEAL_MASK_SPECS else None
        wipe_out_s = float(exit_spec.get("duration_seconds", 0.30)) if exit_kind in _REVEAL_MASK_SPECS else None
        angle_override = (
            enter.get("angle_deg") if (enter and enter.get("angle_deg") is not None)
            else (exit_spec.get("angle_deg") if exit_spec else None)
        )
        mask_ops, _ = build_set_mask_ops(
            content,
            clip,
            shape=mask_spec["shape"],
            center=mask_spec.get("center"),
            angle_deg=angle_override if angle_override is not None else mask_spec.get("angle_deg"),
            bands=mask_spec.get("bands"),
            stagger=mask_spec.get("stagger"),
            wipe_in_seconds=wipe_in_s,
            wipe_out_seconds=wipe_out_s,
        )
        if mask_ops and isinstance(mask_ops[0], UpdateClip):
            upd = mask_ops[0]
            updates: dict[str, Any] = {}
            if upd.object is not None:
                updates["object"] = upd.object
            if upd.animations is not None:
                updates["animations"] = upd.animations
            if upd.primitives is not None:
                updates["primitives"] = upd.primitives
            if updates:
                clip = clip.model_copy(update=updates)

    # 2. Opacity / slide_up / scale_pop reveals (mask-free, composes with pip_circle/pip_soft/set_mask)
    op_kfs: list[Keyframe] = []
    pos_kfs: list[Keyframe] = []
    scale_kfs: list[Keyframe] = []
    base_op = float(getattr(clip.object, "opacity", 1.0))
    base_tf = getattr(clip.object, "transform", None)
    base_scale = float(getattr(base_tf, "scale", 1.0)) if base_tf is not None else 1.0
    ease_out = EASING_PRESETS["ease_out"]
    ease_in = EASING_PRESETS["ease_in"]
    spring_smooth = EASING_PRESETS["spring_smooth"]
    spring_snappy = EASING_PRESETS["spring_snappy"]

    if enter_kind in {"fade", "slide_up", "scale_pop"}:
        in_ticks = _clamped_ticks(enter.get("duration_seconds", 0.35 if enter_kind != "scale_pop" else 0.28))
        op_kfs.extend([
            Keyframe(at=0, value=0.0, easing=ease_out),
            Keyframe(at=in_ticks, value=base_op, easing=EASING_PRESETS["linear"]),
        ])
        if enter_kind == "slide_up":
            pos_kfs.extend([
                Keyframe(at=0, value=(0.0, 64.0), easing=spring_smooth),
                Keyframe(at=in_ticks, value=(0.0, 0.0), easing=EASING_PRESETS["linear"]),
            ])
        elif enter_kind == "scale_pop":
            scale_kfs.extend([
                Keyframe(at=0, value=round(base_scale * 0.84, 4), easing=spring_snappy),
                Keyframe(at=in_ticks, value=base_scale, easing=EASING_PRESETS["linear"]),
            ])

    if exit_kind in {"fade", "slide_up", "scale_pop"}:
        out_ticks = _clamped_ticks(exit_spec.get("duration_seconds", 0.30 if exit_kind != "scale_pop" else 0.22))
        out_start = max(0, dur_ticks - out_ticks)
        if not op_kfs:
            op_kfs.append(Keyframe(at=0, value=base_op, easing=EASING_PRESETS["linear"]))
        if op_kfs[-1].at < out_start:
            op_kfs.append(Keyframe(at=out_start, value=base_op, easing=ease_in))
        else:
            op_kfs[-1] = Keyframe(at=op_kfs[-1].at, value=base_op, easing=ease_in)
        op_kfs.append(Keyframe(at=dur_ticks, value=0.0, easing=EASING_PRESETS["linear"]))
        if exit_kind == "slide_up":
            if not pos_kfs:
                pos_kfs.append(Keyframe(at=0, value=(0.0, 0.0), easing=EASING_PRESETS["linear"]))
            if pos_kfs[-1].at < out_start:
                pos_kfs.append(Keyframe(at=out_start, value=(0.0, 0.0), easing=ease_in))
            pos_kfs.append(Keyframe(at=dur_ticks, value=(0.0, -48.0), easing=EASING_PRESETS["linear"]))
        elif exit_kind == "scale_pop":
            if not scale_kfs:
                scale_kfs.append(Keyframe(at=0, value=base_scale, easing=EASING_PRESETS["linear"]))
            if scale_kfs[-1].at < out_start:
                scale_kfs.append(Keyframe(at=out_start, value=base_scale, easing=ease_in))
            else:
                scale_kfs[-1] = Keyframe(at=scale_kfs[-1].at, value=base_scale, easing=ease_in)
            scale_kfs.append(Keyframe(at=dur_ticks, value=round(base_scale * 0.88, 4), easing=EASING_PRESETS["linear"]))

    new_anims = list(clip.animations)
    if op_kfs:
        new_anims = [a for a in new_anims if a.property != "opacity"]
        new_anims.append(
            Animation(
                animation_id=f"anim_rev_op_{clip.clip_id[:16]}",
                target_object_id=clip.object.object_id,
                property="opacity",
                keyframes=op_kfs,
            )
        )
    if pos_kfs:
        new_anims = [a for a in new_anims if a.property != "transform.position"]
        new_anims.append(
            Animation(
                animation_id=f"anim_rev_pos_{clip.clip_id[:16]}",
                target_object_id=clip.object.object_id,
                property="transform.position",
                keyframes=pos_kfs,
            )
        )
    if scale_kfs:
        new_anims = [a for a in new_anims if a.property != "transform.scale"]
        new_anims.append(
            Animation(
                animation_id=f"anim_rev_scale_{clip.clip_id[:16]}",
                target_object_id=clip.object.object_id,
                property="transform.scale",
                keyframes=scale_kfs,
            )
        )
    if len(new_anims) != len(clip.animations) or op_kfs or pos_kfs or scale_kfs:
        clip = clip.model_copy(update={"animations": new_anims})
    return clip
