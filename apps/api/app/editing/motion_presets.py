"""Motion and speed presets compile into ordinary editable clip data."""

from __future__ import annotations

import copy
import re
from typing import Any, Literal
from uuid import NAMESPACE_URL, uuid5

from app.editing.advanced_ops import EASING_PRESETS, snap_local_ticks
from app.editing.edits import UpdateClip
from app.editing.schemas import (
    Animation,
    AudioObject,
    Clip,
    CompositionContent,
    Easing,
    Keyframe,
    SourceTimePoint,
    SpeechObject,
    WiggleParams,
    VideoObject,
    VisualMask,
)
from app.editing.timing import SOURCE_TIMEBASE, frames_to_ticks, ticks_to_frames

MotionPresetId = Literal[
    "spring_pop", "float_3d_in", "slide_blur_in", "scale_reveal", "curtain_reveal",
    "focus_rack_in", "ken_burns_in", "ken_burns_out", "handheld_wiggle", "beat_punch",
]
MOTION_PRESET_DESCRIPTION = (
    "spring_pop bounces badges into view, float_3d_in lifts tilted UI cards, "
    "slide_blur_in slides headlines to a sharp stop, scale_reveal fades in understated titles, "
    "curtain_reveal wipes on charts, focus_rack_in runs a uniform 2D Gaussian blur pull (14px -> 0px) across the whole layer (not optical depth bokeh), "
    "ken_burns_in pushes into stills, ken_burns_out reveals a wider scene, "
    "handheld_wiggle adds organic camera drift, beat_punch snaps back on a music hit. "
    "For full-screen static photos held >3s, apply subtle optical motion (e.g. ken_burns_in/out) or stage living animation so shots never freeze into dead slides."
)

SpeedRampPresetId = Literal[
    "ramp_in_slow",
    "ramp_beat_dip",
    "ramp_whip_out",
]

MotionCategory = Literal["camera", "entrance", "accent", "speed_ramp"]

_EASE_OUT = EASING_PRESETS["ease_out"]
_LINEAR = EASING_PRESETS["linear"]
_SNAPPY = EASING_PRESETS["spring_snappy"]
_SMOOTH = EASING_PRESETS["spring_smooth"]

MOTION_PRESET_CATALOG: dict[MotionPresetId, dict[str, Any]] = {
    "ken_burns_in": {
        "id": "ken_burns_in",
        "name": "Ken Burns In",
        "name_zh": "慢推景运镜",
        "category": "camera",
        "energy": "subtle",
        "default_duration_seconds": None,
        "moods": ["cinematic", "documentary", "editorial", "calm"],
        "summary": "Slow, continuous push-in zoom with gentle diagonal pan across the full clip.",
        "summary_zh": "贯穿整段素材的平滑慢推与微幅斜移，让静帧或空镜立刻拥有纪录片呼吸感。",
        "use_for": ["Bringing still photos, UI screenshots, and hero product stills to life", "Establishing documentary shots"],
        "avoid": ["Avoid stacking on footage that already zooms aggressively"],
        "tags": ["ken_burns", "zoom_in", "push", "pan", "camera", "still"],
        "properties": ["transform.scale", "transform.position"],
    },
    "ken_burns_out": {
        "id": "ken_burns_out",
        "name": "Ken Burns Out",
        "name_zh": "慢拉景运镜",
        "category": "camera",
        "energy": "subtle",
        "default_duration_seconds": None,
        "moods": ["cinematic", "reveal", "calm", "spacious"],
        "summary": "Continuous smooth pull-out from a closer framing to reveal the full canvas composition.",
        "summary_zh": "从近景平滑拉远至全幅构图，自然展开画面空间感与收尾余韵。",
        "use_for": ["Closing hero shots and wide reveals", "Alternating with ken_burns_in across consecutive stills"],
        "avoid": ["Avoid when you want to direct attention into a tiny UI widget"],
        "tags": ["ken_burns", "zoom_out", "pull", "pan", "camera", "reveal"],
        "properties": ["transform.scale", "transform.position"],
    },
    "handheld_wiggle": {
        "id": "handheld_wiggle",
        "name": "Handheld Wiggle",
        "name_zh": "手持呼吸微晃",
        "category": "camera",
        "energy": "subtle",
        "default_duration_seconds": None,
        "moods": ["organic", "authentic", "cinematic", "lifestyle"],
        "summary": "Seeded handheld sway, micro-tilt and a gentle breathing zoom for documentary footage.",
        "summary_zh": "模拟自然手持微晃、轻微倾角与呼吸变焦，适合纪实空镜。",
        "use_for": ["Humanizing static B-roll, studio shots, or talking-head frames", "Documentary & vlog realism"],
        "avoid": ["Avoid on dense small-print UI tables where micro-tilt hurts legibility"],
        "tags": ["handheld", "drift", "organic", "camera", "float", "breathing"],
        "properties": ["transform.scale", "transform.position", "transform.rotation"],
    },
    "beat_punch": {
        "id": "beat_punch",
        "name": "Beat Punch",
        "name_zh": "踩点缩放冲击",
        "category": "camera",
        "energy": "high",
        "default_duration_seconds": 0.42,
        "moods": ["energetic", "rhythmic", "montage", "bold"],
        "summary": "A brief zoom impulse with subtle shutter blur and a snappy spring return on the beat.",
        "summary_zh": "在鼓点瞬时放大，伴随轻微动态模糊与快速回弹。",
        "use_for": ["Music beat drops and hook cuts", "High-energy montage accent clips"],
        "avoid": ["Avoid on slow calm corporate narration"],
        "tags": ["beat", "punch", "zoom", "drop", "rhythm", "montage", "camera"],
        "properties": ["transform.scale", "velocity_blur"],
    },
    "float_3d_in": {
        "id": "float_3d_in",
        "name": "3D Float In",
        "name_zh": "透视浮卡入场",
        "category": "entrance",
        "energy": "medium",
        "default_duration_seconds": 0.8,
        "moods": ["premium", "tech", "modern"],
        "summary": "A tilted UI card rises and levels out on a smooth spring.",
        "summary_zh": "卡片从斜下方浮起，双轴倾角随柔和弹簧回正。",
        "use_for": ["Feature cards and floating product screens"],
        "avoid": ["Avoid on corner-pinned screens"],
        "tags": ["3d", "float", "tilt", "apple", "linear", "perspective"],
        "properties": ["opacity", "transform.position", "transform.rotate_x", "transform.rotate_y"],
    },
    "scale_reveal": {
        "id": "scale_reveal",
        "name": "Scale Reveal",
        "name_zh": "轻推淡入",
        "category": "entrance",
        "energy": "subtle",
        "default_duration_seconds": 0.52,
        "moods": ["calm", "clean", "minimal"],
        "summary": "A restrained fade and small scale lift that ease to a stop.",
        "summary_zh": "微幅放大配合淡入，急起缓停，适合简洁标题。",
        "use_for": ["Quiet title cards and understated logos"],
        "avoid": ["Avoid for emphatic beat hits"],
        "tags": ["scale", "fade", "title", "minimal"],
        "properties": ["opacity", "transform.scale"],
    },
    "spring_pop": {
        "id": "spring_pop",
        "name": "Spring Pop",
        "name_zh": "弹性弹出",
        "category": "entrance",
        "energy": "medium",
        "default_duration_seconds": 0.48,
        "moods": ["playful", "snappy", "product", "modern"],
        "summary": "Tactile spring-overshoot pop-in scale with rapid alpha reveal for badges, cards, and stickers.",
        "summary_zh": "带轻盈过冲回弹的物理弹簧弹出动效，让卡片、图标与卖点标签鲜活跳出。",
        "use_for": ["Feature badges, PiP cards, UI callouts, and social hook titles", "Energetic product demos"],
        "avoid": ["Avoid on solemn or dramatic documentary portraits"],
        "tags": ["spring", "pop", "bounce", "scale", "entrance", "badge"],
        "properties": ["opacity", "transform.scale"],
    },
    "slide_blur_in": {
        "id": "slide_blur_in",
        "name": "Slide Blur In",
        "name_zh": "疾驰模糊入场",
        "category": "entrance",
        "energy": "high",
        "default_duration_seconds": 0.42,
        "moods": ["kinetic", "fast", "tech", "dynamic"],
        "summary": "Fast horizontal glide paired with decaying directional motion blur for high-speed graphic lock-in.",
        "summary_zh": "横向高速滑入叠加衰减方向动态模糊，打造俐落的速度感图文锁位。",
        "use_for": ["Fast promo headlines and kinetic B-roll cards", "Tech/AI product feature launches"],
        "avoid": ["Avoid on slow pastoral or handwritten explainer scenes"],
        "tags": ["slide", "motion_blur", "whip", "kinetic", "entrance", "fast"],
        "properties": ["opacity", "transform.position", "velocity_blur"],
    },
    "focus_rack_in": {
        "id": "focus_rack_in",
        "name": "Focus Rack In",
        "name_zh": "失焦拉焦入场",
        "category": "entrance",
        "energy": "subtle",
        "default_duration_seconds": 0.6,
        "moods": ["cinematic", "optical", "luxury", "atmospheric"],
        "summary": "Optical rack-focus pull from soft Gaussian defocus and slight scale down into razor-sharp focus.",
        "summary_zh": "模拟电影镜头由虚入实的拉焦入场，柔和收敛至锐利焦点。",
        "use_for": ["Luxury brand titles, hero product shots, and atmospheric B-roll intros", "Cinematic openers"],
        "avoid": ["Avoid on rapid-fire meme or comic cuts"],
        "tags": ["focus", "blur", "rack_focus", "lens", "cinematic", "entrance"],
        "properties": ["opacity", "filter.blur", "transform.scale"],
    },
    "curtain_reveal": {
        "id": "curtain_reveal",
        "name": "Curtain Reveal",
        "name_zh": "蒙版拉开",
        "category": "entrance",
        "energy": "medium",
        "default_duration_seconds": 0.55,
        "moods": ["editorial", "architectural", "structured", "clean"],
        "summary": "Applies a feathered linear wipe mask and animates mask.progress cleanly from 0 to 1.",
        "summary_zh": "自动附加柔边线性蒙版并将进度由 0 拉开至 1，精准呈现文字条、图表与分屏素材。",
        "use_for": ["Editorial titles, chart reveals, and split-screen comparisons", "Masked graphic overlays"],
        "avoid": ["Avoid if you need a custom circular or polygon mask shape (use set_mask directly)"],
        "tags": ["curtain", "mask", "wipe", "reveal", "entrance", "editorial"],
        "properties": ["mask.progress"],
    },
}

SPEED_RAMP_CATALOG: dict[SpeedRampPresetId, dict[str, Any]] = {
    "ramp_in_slow": {
        "id": "ramp_in_slow",
        "name": "Speed Ramp · Fast In → Slow",
        "name_zh": "快冲慢落曲线",
        "category": "speed_ramp",
        "energy": "high",
        "default_duration_seconds": None,
        "moods": ["cinematic", "fcp", "resolve", "montage"],
        "summary": "Rushes rapidly into the shot (~2x) then eases smoothly into buttery slow motion (~0.6x) for the payoff.",
        "summary_zh": "FCP / 达芬奇商业片招牌变速：开场快速冲入镜头，随即顺滑落入慢动作定格细节，不改变片段总时长。",
        "use_for": ["Product reveals, café pours, travel B-roll, and action landings", "Beat-drop visual hero shots"],
        "avoid": ["Avoid on talking-head dialogue where voice cadence must stay 1x"],
        "tags": ["speed_ramp", "time_remap", "slow_mo", "fast_in", "fcp", "resolve", "curve"],
        "properties": ["source_time_curve"],
    },
    "ramp_beat_dip": {
        "id": "ramp_beat_dip",
        "name": "Speed Ramp · Beat Dip",
        "name_zh": "中段踩点慢放",
        "category": "speed_ramp",
        "energy": "high",
        "default_duration_seconds": None,
        "moods": ["rhythmic", "montage", "bold", "fcp"],
        "summary": "Fast entry into dramatic mid-clip slow motion, then accelerates cleanly out into the next cut.",
        "summary_zh": "快进→中段高光慢放→快出三段式速度曲线，让高潮动作正好悬停在鼓点上。",
        "use_for": ["Hero action peaks, motion showcase spins, and music-synced B-roll"],
        "avoid": ["Avoid on static tripod clips with no motion to emphasize"],
        "tags": ["speed_ramp", "time_remap", "dip", "beat", "slow_mo", "fcp", "resolve"],
        "properties": ["source_time_curve"],
    },
    "ramp_whip_out": {
        "id": "ramp_whip_out",
        "name": "Speed Ramp · Whip Out",
        "name_zh": "末尾加速甩出",
        "category": "speed_ramp",
        "energy": "high",
        "default_duration_seconds": None,
        "moods": ["energetic", "kinetic", "transition", "fcp"],
        "summary": "Holds calm composed pacing through the subject, then ramps sharply (~2.5x) right into the outgoing cut.",
        "summary_zh": "前半段从容展示画面，结尾平滑加速冲向切点，搭配甩镜或硬切衔接极度丝滑。",
        "use_for": ["Leading into whip_pan or zoom_through cuts", "Building momentum at the end of a scenic beat"],
        "avoid": ["Avoid on final closing hero shots meant to linger"],
        "tags": ["speed_ramp", "time_remap", "whip_out", "fast_out", "accelerate", "fcp", "resolve"],
        "properties": ["source_time_curve"],
    },
}


def _anim_id(clip_id: str, preset_id: str, prop: str) -> str:
    return f"mp_{uuid5(NAMESPACE_URL, f'{clip_id}:{preset_id}:{prop}').hex[:10]}"


def compile_motion_preset_ops(
    content: CompositionContent,
    clip: Clip,
    *,
    preset_id: MotionPresetId,
    intensity: float = 1.0,
    duration_seconds: float | None = None,
    delay_seconds: float = 0.0,
    velocity_blur: float | None = None,
) -> tuple[list[Any], dict[str, Any]]:
    """Replace only the whole-object curves owned by the chosen preset."""
    if preset_id not in MOTION_PRESET_CATALOG:
        raise ValueError(f"Unsupported motion preset {preset_id!r}.")
    obj = clip.object
    if isinstance(obj, (AudioObject, SpeechObject)):
        raise ValueError(f"Motion preset {preset_id!r} applies only to visual clips.")

    clip_ticks = clip.range.duration
    rate = float(content.settings.timebase)
    remaining = clip_ticks / rate - delay_seconds
    if remaining <= 0:
        raise ValueError(f"Stagger starts beyond the end of clip {clip.clip_id}.")
    w, h = content.settings.width, content.settings.height
    strength = max(0.2, min(2.0, float(intensity)))
    default = MOTION_PRESET_CATALOG[preset_id]["default_duration_seconds"]
    dur_s = min(remaining, duration_seconds or default or remaining)
    start = snap_local_ticks(delay_seconds, content, clip_ticks)
    end = snap_local_ticks(delay_seconds + dur_s, content, clip_ticks)
    if start >= end:
        raise ValueError("Motion needs at least one frame after the stagger.")
    compiled: dict[str, list[Keyframe]] = {}
    noise: dict[str, WiggleParams] = {}
    updated_obj = None
    scale = obj.transform.scale

    def curve(prop: str, a: Any, b: Any, ease: Easing, portion: float = 1.0) -> None:
        stop = snap_local_ticks(delay_seconds + dur_s * portion, content, clip_ticks)
        compiled[prop] = [
            Keyframe(at=start, value=a, easing=ease),
            Keyframe(at=stop if stop > start else end, value=b, easing=_LINEAR),
        ]

    if preset_id in {"ken_burns_in", "ken_burns_out"}:
        push = preset_id == "ken_burns_in"
        close = scale * (1 + 0.12 * strength)
        pan = (-w * 0.012 * strength, -h * 0.01 * strength)
        curve("transform.scale", scale if push else close, close if push else scale, _LINEAR)
        curve("transform.position", (0, 0) if push else pan, pan if push else (0, 0), _LINEAR)
    elif preset_id == "handheld_wiggle":
        for prop, base, seed, hz, amplitude in (
            ("transform.position", (0, 0), 1, 1.7, min(w, h) * 0.006),
            ("transform.rotation", obj.transform.rotation, 23, 1.1, 0.45),
            ("transform.scale", scale * (1 + 0.03 * strength), 91, 0.5, 0.005),
        ):
            compiled[prop] = [Keyframe(at=start, value=base)]
            noise[prop] = WiggleParams(seed=seed, frequency=hz, amplitude=amplitude * strength)
    elif preset_id == "beat_punch":
        curve("transform.scale", scale * (1 + 0.14 * strength), scale, _SNAPPY)
        if start:
            compiled["transform.scale"].insert(0, Keyframe(at=0, value=scale, easing=EASING_PRESETS["hold"]))
        if velocity_blur is None:
            velocity_blur = 0.35
    elif preset_id == "curtain_reveal":
        updated_obj = obj.model_copy(update={"mask": VisualMask(shape="linear_wipe", feather_px=8 * strength)})
        curve("mask.progress", 0, 1, _SMOOTH)
    else:
        curve("opacity", 0, obj.opacity, _EASE_OUT, 0.5)
        if preset_id == "spring_pop":
            curve("transform.scale", scale * (1 - 0.3 * strength), scale, EASING_PRESETS["spring_bouncy"])
        elif preset_id == "float_3d_in":
            curve("transform.position", (0, h * 0.095 * strength), (0, 0), _SMOOTH)
            for axis, delta in (("rotate_x", 22), ("rotate_y", -14)):
                rest = getattr(obj.transform, axis)
                curve(f"transform.{axis}", max(-180, min(180, rest + delta * strength)), rest, _SMOOTH)
        elif preset_id == "slide_blur_in":
            curve("transform.position", (-w * 0.22 * strength, 0), (0, 0), _SNAPPY)
            if velocity_blur is None:
                velocity_blur = 0.65
        elif preset_id == "scale_reveal":
            curve("transform.scale", scale * (1 - 0.06 * strength), scale, _EASE_OUT)
        elif preset_id == "focus_rack_in":
            curve("filter.blur", 14 * strength, 0, _EASE_OUT)
            curve("transform.scale", scale * (1 - 0.04 * strength), scale, _EASE_OUT)

    replaced_props = set(compiled.keys())
    kept_others = [
        copy.deepcopy(a)
        for a in clip.animations
        if not (a.target_object_id == obj.object_id and a.text_part is None and a.property in replaced_props)
    ]
    new_anims = [
        Animation(
            animation_id=_anim_id(clip.clip_id, preset_id, prop),
            target_object_id=obj.object_id,
            text_part=None,
            property=prop,  # type: ignore[arg-type]
            keyframes=kfs,
            wiggle=noise.get(prop),
            wiggle_range=(start, end) if prop in noise and (start or end < clip_ticks) else None,
        )
        for prop, kfs in compiled.items()
    ]

    op_kwargs: dict[str, Any] = {
        "op": "update_clip",
        "clip_id": clip.clip_id,
        "animations": [*kept_others, *new_anims],
    }
    if velocity_blur is not None:
        op_kwargs["velocity_blur"] = velocity_blur
    if updated_obj is not None:
        op_kwargs["object"] = updated_obj

    return [UpdateClip(**op_kwargs)], {
        "clip_id": clip.clip_id,
        "preset_id": preset_id,
        "intensity": strength,
        "duration_seconds": round(dur_s, 3),
        "compiled_properties": sorted(compiled.keys()),
        "animation_ids": [a.animation_id for a in new_anims],
        "keyframe_count": sum(len(kfs) for kfs in compiled.values()),
    }


def compile_speed_ramp_ops(
    content: CompositionContent,
    clip: Clip,
    *,
    ramp_preset: SpeedRampPresetId,
    intensity: float = 1.0,
    preserve_pitch: bool | None = None,
) -> tuple[list[Any], dict[str, Any]]:
    """Compile an FCP/Resolve speed ramp preset into a validator-exact Clip.source_time_curve."""
    if ramp_preset not in SPEED_RAMP_CATALOG:
        raise ValueError(f"Unsupported speed ramp preset {ramp_preset!r}.")
    if not isinstance(clip.object, (VideoObject, AudioObject)) or clip.source is None or clip.source.source_range is None:
        raise ValueError(f"Speed ramp preset {ramp_preset!r} requires a video or audio clip with a source_range.")

    settings = content.settings
    fps = settings.fps
    tb = settings.timebase
    clip_frames = (
        ticks_to_frames(clip.range.end, tb, fps.num, fps.den)
        - ticks_to_frames(clip.range.start, tb, fps.num, fps.den)
    )
    # Match validators.py transition handle accounting so curves on transition-adjacent clips stay exact.
    head = 0
    tail = 0
    for tr in content.timeline.transitions:
        dur_f = ticks_to_frames(tr.duration, tb, fps.num, fps.den)
        half = dur_f // 2
        if tr.to_clip_id == clip.clip_id:
            head = half
        if tr.from_clip_id == clip.clip_id:
            tail = dur_f - half

    total_out = clip_frames + head + tail
    if total_out < 6:
        raise ValueError("Clip is too short for a speed ramp curve (needs at least 6 output frames).")

    src = clip.source.source_range
    start_src_frame = ticks_to_frames(src.start, SOURCE_TIMEBASE, fps.num, fps.den) - head
    end_src_frame = ticks_to_frames(src.end, SOURCE_TIMEBASE, fps.num, fps.den) + tail
    if start_src_frame < 0 or end_src_frame <= start_src_frame:
        raise ValueError("Clip source window is too narrow for a speed ramp curve.")

    t0 = frames_to_ticks(start_src_frame, SOURCE_TIMEBASE, fps.num, fps.den)
    t1 = frames_to_ticks(end_src_frame, SOURCE_TIMEBASE, fps.num, fps.den)
    span = t1 - t0
    strength = max(0.5, min(1.5, float(intensity)))

    def _lerp_ratio(base: float, target: float) -> float:
        val = base + (target - base) * strength
        return max(0.08, min(0.92, val))

    if ramp_preset == "ramp_in_slow":
        mid_f = max(2, min(total_out - 2, round(total_out * 0.28)))
        mid_t = t0 + round(span * _lerp_ratio(0.28, 0.56))
        curve: list[SourceTimePoint] = [
            {"out_frame": 0, "source_ticks": t0, "easing": "ease_out"},
            {"out_frame": mid_f, "source_ticks": mid_t, "easing": "ease_in_out"},
            {"out_frame": total_out, "source_ticks": t1},
        ]
    elif ramp_preset == "ramp_beat_dip":
        f1 = max(2, min(total_out - 4, round(total_out * 0.22)))
        f2 = max(f1 + 2, min(total_out - 2, round(total_out * 0.78)))
        s1 = t0 + round(span * _lerp_ratio(0.22, 0.38))
        s2 = t0 + round(span * _lerp_ratio(0.78, 0.62))
        if s2 < s1:
            s1, s2 = s2, s1
        curve = [
            {"out_frame": 0, "source_ticks": t0, "easing": "ease_out"},
            {"out_frame": f1, "source_ticks": s1, "easing": "ease_in_out"},
            {"out_frame": f2, "source_ticks": s2, "easing": "ease_in"},
            {"out_frame": total_out, "source_ticks": t1},
        ]
    else:  # ramp_whip_out
        mid_f = max(2, min(total_out - 2, round(total_out * 0.72)))
        mid_t = t0 + round(span * _lerp_ratio(0.72, 0.44))
        curve = [
            {"out_frame": 0, "source_ticks": t0, "easing": "ease_in_out"},
            {"out_frame": mid_f, "source_ticks": mid_t, "easing": "ease_in"},
            {"out_frame": total_out, "source_ticks": t1},
        ]

    final_preserve = clip.preserve_pitch if preserve_pitch is None else preserve_pitch
    return [
        UpdateClip(
            op="update_clip",
            clip_id=clip.clip_id,
            source_time_curve=curve,
            preserve_pitch=final_preserve,
        )
    ], {
        "clip_id": clip.clip_id,
        "ramp_preset": ramp_preset,
        "intensity": strength,
        "preserve_pitch": final_preserve,
        "curve_points": len(curve),
        "total_output_frames": total_out,
    }


def compile_custom_speed_curve_ops(
    content: CompositionContent,
    clip: Clip,
    *,
    curve_points: list[dict[str, Any]],
    preserve_pitch: bool | None = None,
) -> tuple[list[Any], dict[str, Any]]:
    """Compile custom normalized speed curve waypoints into validator-exact Clip.source_time_curve."""
    if not isinstance(clip.object, (VideoObject, AudioObject)) or clip.source is None or clip.source.source_range is None:
        raise ValueError("Custom speed curve requires a video or audio clip with a source_range.")
    if len(curve_points) < 2:
        raise ValueError("Custom speed curve requires at least 2 control points.")

    settings = content.settings
    fps = settings.fps
    tb = settings.timebase
    clip_frames = (
        ticks_to_frames(clip.range.end, tb, fps.num, fps.den)
        - ticks_to_frames(clip.range.start, tb, fps.num, fps.den)
    )
    head = 0
    tail = 0
    for tr in content.timeline.transitions:
        dur_f = ticks_to_frames(tr.duration, tb, fps.num, fps.den)
        half = dur_f // 2
        if tr.to_clip_id == clip.clip_id:
            head = half
        if tr.from_clip_id == clip.clip_id:
            tail = dur_f - half

    total_out = clip_frames + head + tail
    if total_out < 4:
        raise ValueError("Clip is too short for a speed curve (needs at least 4 output frames).")

    src = clip.source.source_range
    start_src_frame = ticks_to_frames(src.start, SOURCE_TIMEBASE, fps.num, fps.den) - head
    end_src_frame = ticks_to_frames(src.end, SOURCE_TIMEBASE, fps.num, fps.den) + tail
    if start_src_frame < 0 or end_src_frame <= start_src_frame:
        raise ValueError("Clip source window is too narrow for a speed curve.")

    t0 = frames_to_ticks(start_src_frame, SOURCE_TIMEBASE, fps.num, fps.den)
    t1 = frames_to_ticks(end_src_frame, SOURCE_TIMEBASE, fps.num, fps.den)
    span = t1 - t0

    ordered_pts = sorted(curve_points, key=lambda p: float(p["output_progress"]))
    first_sp = max(0.0, min(1.0, float(ordered_pts[0]["source_progress"])))
    last_sp = max(0.0, min(1.0, float(ordered_pts[-1]["source_progress"])))
    by_frame: dict[int, tuple[int, str]] = {
        0: (t0 + round(span * first_sp), ordered_pts[0].get("easing") or "ease_in_out"),
    }
    for pt in ordered_pts:
        op = max(0.0, min(1.0, float(pt["output_progress"])))
        sp = max(0.0, min(1.0, float(pt["source_progress"])))
        f_idx = round(total_out * op)
        if f_idx <= 0 or f_idx >= total_out:
            continue
        s_tick = max(t0, min(t1, t0 + round(span * sp)))
        by_frame[f_idx] = (s_tick, pt.get("easing") or "ease_in_out")
    by_frame[total_out] = (t0 + round(span * last_sp), "linear")

    frames = sorted(by_frame)
    curve: list[SourceTimePoint] = []
    for idx, f_idx in enumerate(frames):
        s_tick, easing = by_frame[f_idx]
        entry: SourceTimePoint = {"out_frame": f_idx, "source_ticks": s_tick}
        if idx < len(frames) - 1 and easing in {"linear", "ease_in", "ease_out", "ease_in_out"}:
            entry["easing"] = easing  # type: ignore[typeddict-item]
        curve.append(entry)

    final_preserve = clip.preserve_pitch if preserve_pitch is None else preserve_pitch
    return [
        UpdateClip(
            op="update_clip",
            clip_id=clip.clip_id,
            source_time_curve=curve,
            preserve_pitch=final_preserve,
        )
    ], {
        "clip_id": clip.clip_id,
        "custom_curve": True,
        "preserve_pitch": final_preserve,
        "curve_points": len(curve),
        "total_output_frames": total_out,
    }


def compile_reverse_clip_ops(
    content: CompositionContent,
    clip: Clip,
    *,
    preserve_pitch: bool | None = None,
) -> tuple[list[Any], dict[str, Any]]:
    """Compile reverse=True into a linear descending Clip.source_time_curve."""
    ops, extra = compile_custom_speed_curve_ops(
        content,
        clip,
        curve_points=[
            {"output_progress": 0.0, "source_progress": 1.0, "easing": "linear"},
            {"output_progress": 1.0, "source_progress": 0.0, "easing": "linear"},
        ],
        preserve_pitch=preserve_pitch,
    )
    extra["reversed"] = True
    return ops, extra


def search_motion_preset_catalog(
    *,
    query: str | None = None,
    queries: list[str] | None = None,
    category: str | None = None,
    categories: list[str] | None = None,
    mood: str | None = None,
    energy: str | None = None,
    ids: list[str] | None = None,
    limit: int = 20,
    offset: int = 0,
    gallery: bool = False,
) -> dict[str, Any]:
    """Filter and rank all Motion & Speed Ramp Presets for both Agent search and Presets UI."""
    cat_filter = set([*(categories or []), *([category] if category else [])])
    id_filter = list(dict.fromkeys(ids or []))
    tokens = list(dict.fromkeys(re.findall(r"\w+", " ".join([query or "", *(queries or [])]).lower())))

    combined = (*MOTION_PRESET_CATALOG.values(), *SPEED_RAMP_CATALOG.values())
    scored: list[tuple[float, int, dict[str, Any]]] = []
    for idx, item in enumerate(combined):
        if id_filter and item["id"] not in id_filter:
            continue
        if cat_filter and item["category"] not in cat_filter:
            continue
        if energy and item["energy"] != energy:
            continue
        if mood and mood.lower() not in {m.lower() for m in (*item["moods"], *item["tags"])}:
            continue
        score = 0.0
        if tokens:
            haystack = " ".join([
                item["id"], item["name"], item["name_zh"], item["category"],
                item["summary"], item["summary_zh"],
                *item["moods"], *item["tags"], *item["use_for"], *item["properties"],
            ]).lower()
            exact_terms = {t.lower() for t in (*item["moods"], *item["tags"], item["id"], item["category"])}
            matched = False
            for tok in tokens:
                if tok in exact_terms:
                    score += 6.0
                    matched = True
                elif tok in haystack:
                    score += 3.0
                    matched = True
            if not matched:
                continue
        scored.append((score, -idx, item))

    if id_filter:
        by_id = {entry["id"]: entry for _, _, entry in scored}
        ordered = [by_id[k] for k in id_filter if k in by_id]
    else:
        scored.sort(key=lambda pair: (pair[0], pair[1]), reverse=True)
        ordered = [entry for _, _, entry in scored]

    sliced = ordered[offset : offset + max(limit, len(id_filter))]
    if not sliced:
        return {"items": [], "hint": "请放宽关键词或移除筛选条件。"}

    items = []
    for entry in sliced:
        is_ramp = entry["category"] == "speed_ramp"
        row: dict[str, Any] = {
            "id": entry["id"],
            "name": entry["name"],
            "name_zh": entry["name_zh"],
            "category": entry["category"],
            "energy": entry["energy"],
            "moods": list(entry["moods"]),
            "summary": entry["summary"],
            "summary_zh": entry["summary_zh"],
            "default_duration_seconds": entry["default_duration_seconds"],
            "properties": list(entry["properties"]),
            "use_for": list(entry["use_for"]),
            "avoid": list(entry["avoid"]),
        }
        if not gallery:
            row["usage"] = (
                {
                    "tool": "set_clip_speed",
                    "example_args": {
                        "ramp_preset": entry["id"],
                        "intensity": 1.0,
                    },
                }
                if is_ramp
                else {
                    "tool": "animate_object",
                    "example_args": {
                        "preset_id": entry["id"],
                        "intensity": 1.0,
                    },
                }
            )
        items.append(row)
    return {"items": items}
