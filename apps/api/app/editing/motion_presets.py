"""Curated 80/20 Final Cut Pro / Montage 12-Motion Preset library & pure compiler.

Every motion preset compiles deterministically into standard atomic ``Animation``
keyframes (and ``VisualMask`` for ``curtain_reveal``) on the target clip:
- Zero new render-engine primitives or lock-in: compiled clips stay 100%
  inspectable and editable via ``animate_object`` / ``set_keyframe``.
- Discovery metadata never enters ``content_digest`` or ``video-spec``.
"""

from __future__ import annotations

import copy
import re
from typing import Any, Literal
from uuid import NAMESPACE_URL, uuid5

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
    TextObject,
    VideoObject,
    VisualMask,
)
from app.editing.timing import SOURCE_TIMEBASE, frames_to_ticks, seconds_to_ticks, ticks_to_frames

MotionPresetId = Literal[
    "ken_burns_in",
    "ken_burns_out",
    "handheld_drift",
    "beat_punch",
    "editorial_rise",
    "mask_rise",
    "tracking_expand",
    "spring_pop",
    "slide_blur_in",
    "focus_rack_in",
    "curtain_reveal",
    "float_idle",
    "bloom_pulse",
    "camera_shake",
]

SpeedRampPresetId = Literal[
    "ramp_in_slow",
    "ramp_beat_dip",
    "ramp_whip_out",
]

MotionCategory = Literal["camera", "entrance", "accent", "speed_ramp"]

_EASE_OUT = Easing(kind="cubic_bezier", params=(0.16, 1.0, 0.3, 1.0))
_EASE_IN_OUT = Easing(kind="cubic_bezier", params=(0.42, 0.0, 0.58, 1.0))
_SPRING_SOFT = Easing(kind="cubic_bezier", params=(0.22, 1.25, 0.36, 1.0))
_LINEAR = Easing(kind="linear")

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
    "handheld_drift": {
        "id": "handheld_drift",
        "name": "Handheld Drift",
        "name_zh": "手持呼吸微晃",
        "category": "camera",
        "energy": "subtle",
        "default_duration_seconds": None,
        "moods": ["organic", "authentic", "cinematic", "lifestyle"],
        "summary": "Subtle figure-8 handheld float with 1.03x safety scale and micro-tilt for organic cinema presence.",
        "summary_zh": "带 1.03x 防黑边安全缩放的有机手持微晃与轻度倾角，消除僵硬静态感。",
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
        "summary": "Snappy 1.14x impact zoom-snap with subtle highlight bloom settling cleanly back to 1.0x on the beat.",
        "summary_zh": "在鼓点瞬时放大冲击并伴随轻柔高光，随后快速回弹落稳，卡点感极强。",
        "use_for": ["Music beat drops and hook cuts", "High-energy montage accent clips"],
        "avoid": ["Avoid on slow calm corporate narration"],
        "tags": ["beat", "punch", "zoom", "drop", "rhythm", "montage", "camera"],
        "properties": ["transform.scale", "filter.bloom"],
    },
    "editorial_rise": {
        "id": "editorial_rise",
        "name": "Editorial Rise",
        "name_zh": "优雅浮现",
        "category": "entrance",
        "energy": "subtle",
        "default_duration_seconds": 0.55,
        "moods": ["editorial", "clean", "luxury", "modern"],
        "summary": "Crisp upward float-in with smooth opacity fade using Apple/Linear-grade ease-out timing.",
        "summary_zh": "克制的向上位移淡入与流畅缓出曲线，自带苹果发布会与杂志级高级感。",
        "use_for": ["Headlines, lower-thirds, UI cards, and callout overlays", "Clean product walkthrough reveals"],
        "avoid": ["Avoid on ultra-short (<0.3s) flash cuts"],
        "tags": ["rise", "fade_up", "slide_up", "entrance", "clean", "editorial"],
        "properties": ["opacity", "transform.position"],
    },
    "mask_rise": {
        "id": "mask_rise",
        "name": "Mask Rise",
        "name_zh": "基线遮罩切出",
        "category": "entrance",
        "energy": "medium",
        "default_duration_seconds": 0.5,
        "moods": ["keynote", "apple", "clean", "editorial"],
        "summary": "Apple/Stripe keynote-grade masked baseline reveal slicing typography or cards sharply up into view.",
        "summary_zh": "苹果与 Stripe 发布会标配的无形基线遮罩切出，字块与卡片利落滑出画框。",
        "use_for": ["Hero headlines, section titles, and crisp UI cards", "Modern SaaS/product launch intros"],
        "avoid": ["Avoid stacking on clips that already carry a circular spotlight mask"],
        "tags": ["mask", "rise", "keynote", "apple", "baseline", "track_matte", "ae", "entrance"],
        "properties": ["mask.progress", "transform.position", "opacity"],
    },
    "tracking_expand": {
        "id": "tracking_expand",
        "name": "Tracking Expand",
        "name_zh": "字距优雅展开",
        "category": "entrance",
        "energy": "subtle",
        "default_duration_seconds": 0.65,
        "moods": ["cinematic", "luxury", "minimal", "title"],
        "summary": "After Effects cinematic title classic: expands letter-spacing smoothly while fading cleanly into focus.",
        "summary_zh": "After Effects 电影片头经典字距拉开动效，配合柔和淡入营造品牌大片开场感（仅限文字片段）。",
        "use_for": ["Opening brand titles, luxury hero slogans, and end-card lockups", "Minimal dark-mode typography"],
        "avoid": ["Text clips only; avoid on dense multi-line spoken subtitles"],
        "tags": ["tracking", "letter_spacing", "typography", "title", "ae", "cinema", "entrance"],
        "properties": ["text.letter_spacing", "opacity"],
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
        "properties": ["opacity", "transform.position", "filter.motion_blur"],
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
    "float_idle": {
        "id": "float_idle",
        "name": "Float Idle",
        "name_zh": "悬浮呼吸",
        "category": "accent",
        "energy": "subtle",
        "default_duration_seconds": None,
        "moods": ["modern", "dreamy", "ui", "ambient"],
        "summary": "Gentle vertical levitation cycle across the clip duration so floating UI cards and stickers stay alive.",
        "summary_zh": "贯穿片段的轻柔上下悬浮循环，让悬浮 UI 卡片、贴纸与产品主体保持生命力。",
        "use_for": ["Floating product mockups, PiP callouts, and UI cards", "Ambient decorative badges"],
        "avoid": ["Avoid on full-canvas footage without overscan (edges would show)"],
        "tags": ["float", "hover", "idle", "bob", "ambient", "accent"],
        "properties": ["transform.position"],
    },
    "bloom_pulse": {
        "id": "bloom_pulse",
        "name": "Bloom Pulse",
        "name_zh": "高光呼吸",
        "category": "accent",
        "energy": "medium",
        "default_duration_seconds": 1.2,
        "moods": ["luminous", "highlight", "luxury", "emphasis"],
        "summary": "Luminous highlight bloom swell with a subtle 1.03x breath scale to spotlight a key moment.",
        "summary_zh": "柔和电影高光辉光呼吸叠加微幅缩放，温柔点亮核心卖点或品牌徽标。",
        "use_for": ["Logo end-cards, hero metrics, and glowing tech highlights", "Warm emphasis beats"],
        "avoid": ["Avoid on already overexposed bright white frames"],
        "tags": ["bloom", "glow", "pulse", "highlight", "luxury", "accent"],
        "properties": ["filter.bloom", "transform.scale"],
    },
    "camera_shake": {
        "id": "camera_shake",
        "name": "Camera Shake",
        "name_zh": "冲击震屏",
        "category": "accent",
        "energy": "explosive",
        "default_duration_seconds": 0.45,
        "moods": ["explosive", "impact", "kinetic", "dramatic"],
        "summary": "Deterministic damped micro-earthquake impulse with safety overscan for heavy bass drops and impacts.",
        "summary_zh": "确定性阻尼震屏冲击并自带防黑边缩放，完美契合重低音落点与高燃碰撞镜头。",
        "use_for": ["Heavy SFX hits, bass drops, and kinetic action cuts", "High-impact text slams"],
        "avoid": ["Avoid on calm corporate explainers or subtle lifestyle reels"],
        "tags": ["shake", "impact", "quake", "hit", "drop", "explosive", "accent"],
        "properties": ["transform.scale", "transform.position", "transform.rotation"],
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


def _snap_tick(seconds: float, content: CompositionContent, max_ticks: int) -> int:
    settings = content.settings
    raw = seconds_to_ticks(seconds, settings.timebase)
    clamped = max(0, min(max_ticks, raw))
    frame = ticks_to_frames(clamped, settings.timebase, settings.fps.num, settings.fps.den)
    snapped = frames_to_ticks(frame, settings.timebase, settings.fps.num, settings.fps.den)
    return max(0, min(max_ticks, snapped))


def _make_keyframes(
    content: CompositionContent,
    clip_ticks: int,
    points: list[tuple[float, float | tuple[float, float], Easing]],
) -> list[Keyframe]:
    """Build strictly-increasing clip-local keyframes snapped to frame boundaries."""
    by_at: dict[int, Keyframe] = {}
    for t_sec, val, easing in points:
        at = _snap_tick(t_sec, content, clip_ticks)
        by_at[at] = Keyframe(at=at, value=val, easing=easing)
    ordered = [by_at[k] for k in sorted(by_at)]
    if len(ordered) == 1 and clip_ticks > 0:
        # Ensure at least two distinct frames when clip duration allows.
        last_val = points[-1][1]
        end_at = clip_ticks if ordered[0].at < clip_ticks else 0
        if end_at != ordered[0].at:
            ordered.append(Keyframe(at=end_at, value=last_val, easing=_LINEAR))
            ordered.sort(key=lambda kf: kf.at)
    return ordered


def _anim_id(clip_id: str, preset_id: str, prop: str) -> str:
    return f"mp_{uuid5(NAMESPACE_URL, f'{clip_id}:{preset_id}:{prop}').hex[:10]}"


def compile_motion_preset_ops(
    content: CompositionContent,
    clip: Clip,
    *,
    preset_id: MotionPresetId,
    intensity: float = 1.0,
    duration_seconds: float | None = None,
) -> tuple[list[Any], dict[str, Any]]:
    """Compile one of the 12 Golden Motion Presets into standard Clip Animations (and optional Mask)."""
    if preset_id not in MOTION_PRESET_CATALOG:
        raise ValueError(f"Unsupported motion preset {preset_id!r}.")
    obj = clip.object
    if isinstance(obj, (AudioObject, SpeechObject)):
        raise ValueError(f"Motion preset {preset_id!r} applies only to visual clips.")

    clip_ticks = clip.range.duration
    rate = float(content.settings.timebase)
    clip_s = clip_ticks / rate
    w = float(content.settings.width)
    h = float(content.settings.height)
    strength = max(0.2, min(2.0, float(intensity)))
    meta = MOTION_PRESET_CATALOG[preset_id]

    default_dur = meta["default_duration_seconds"]
    if duration_seconds is not None:
        dur_s = max(0.08, min(clip_s, float(duration_seconds)))
    elif default_dur is not None:
        # Clamp entrance/accent presets cleanly so they never exceed the clip
        cap = clip_s * 0.85 if meta["category"] == "entrance" else clip_s
        dur_s = max(min(0.08, clip_s), min(cap, float(default_dur)))
    else:
        dur_s = clip_s

    compiled: dict[str, list[Keyframe]] = {}
    updated_obj = None

    if preset_id == "ken_burns_in":
        scale_end = round(1.0 + 0.12 * strength, 4)
        dx = round(-w * 0.012 * strength, 2)
        dy = round(-h * 0.01 * strength, 2)
        compiled["transform.scale"] = _make_keyframes(content, clip_ticks, [
            (0.0, 1.0, _EASE_IN_OUT),
            (dur_s, scale_end, _LINEAR),
        ])
        compiled["transform.position"] = _make_keyframes(content, clip_ticks, [
            (0.0, (0.0, 0.0), _EASE_IN_OUT),
            (dur_s, (dx, dy), _LINEAR),
        ])

    elif preset_id == "ken_burns_out":
        scale_start = round(1.0 + 0.12 * strength, 4)
        dx = round(w * 0.012 * strength, 2)
        dy = round(h * 0.008 * strength, 2)
        compiled["transform.scale"] = _make_keyframes(content, clip_ticks, [
            (0.0, scale_start, _EASE_IN_OUT),
            (dur_s, 1.0, _LINEAR),
        ])
        compiled["transform.position"] = _make_keyframes(content, clip_ticks, [
            (0.0, (dx, dy), _EASE_IN_OUT),
            (dur_s, (0.0, 0.0), _LINEAR),
        ])

    elif preset_id == "handheld_drift":
        safe_scale = round(1.0 + 0.03 * strength, 4)
        ax = round(w * 0.008 * strength, 2)
        ay = round(h * 0.008 * strength, 2)
        ar = round(0.65 * strength, 3)
        compiled["transform.scale"] = _make_keyframes(content, clip_ticks, [
            (0.0, safe_scale, _EASE_IN_OUT),
            (dur_s * 0.5, round(safe_scale + 0.012 * strength, 4), _EASE_IN_OUT),
            (dur_s, safe_scale, _LINEAR),
        ])
        compiled["transform.position"] = _make_keyframes(content, clip_ticks, [
            (0.0, (0.0, 0.0), _EASE_IN_OUT),
            (dur_s * 0.22, (ax, -ay * 0.6), _EASE_IN_OUT),
            (dur_s * 0.48, (-ax * 0.7, -ay), _EASE_IN_OUT),
            (dur_s * 0.74, (-ax * 0.5, ay * 0.8), _EASE_IN_OUT),
            (dur_s, (0.0, 0.0), _LINEAR),
        ])
        compiled["transform.rotation"] = _make_keyframes(content, clip_ticks, [
            (0.0, 0.0, _EASE_IN_OUT),
            (dur_s * 0.3, ar, _EASE_IN_OUT),
            (dur_s * 0.68, -ar * 0.85, _EASE_IN_OUT),
            (dur_s, 0.0, _LINEAR),
        ])

    elif preset_id == "beat_punch":
        punch_scale = round(1.0 + 0.14 * strength, 4)
        bloom_peak = round(min(1.5, 0.38 * strength), 3)
        compiled["transform.scale"] = _make_keyframes(content, clip_ticks, [
            (0.0, punch_scale, _EASE_OUT),
            (dur_s, 1.0, _LINEAR),
        ])
        compiled["filter.bloom"] = _make_keyframes(content, clip_ticks, [
            (0.0, bloom_peak, _EASE_OUT),
            (dur_s * 0.8, 0.0, _LINEAR),
        ])

    elif preset_id == "editorial_rise":
        dy = round(h * 0.042 * strength, 2)
        compiled["opacity"] = _make_keyframes(content, clip_ticks, [
            (0.0, 0.0, _EASE_OUT),
            (dur_s, 1.0, _LINEAR),
        ])
        compiled["transform.position"] = _make_keyframes(content, clip_ticks, [
            (0.0, (0.0, dy), _EASE_OUT),
            (dur_s, (0.0, 0.0), _LINEAR),
        ])

    elif preset_id == "mask_rise":
        dy = round(h * 0.052 * strength, 2)
        if getattr(obj, "mask", None) is None:
            updated_obj = copy.deepcopy(obj)
            updated_obj.mask = VisualMask(
                shape="rect",
                center=(0.5, 0.5),
                size=(1.0, 1.0),
                progress=1.0,
                feather_px=0.0,
            )
        compiled["mask.progress"] = _make_keyframes(content, clip_ticks, [
            (0.0, 0.0, _EASE_OUT),
            (dur_s, 1.0, _LINEAR),
        ])
        compiled["transform.position"] = _make_keyframes(content, clip_ticks, [
            (0.0, (0.0, dy), _EASE_OUT),
            (dur_s, (0.0, 0.0), _LINEAR),
        ])
        compiled["opacity"] = _make_keyframes(content, clip_ticks, [
            (0.0, 0.0, _EASE_OUT),
            (dur_s * 0.4, 1.0, _LINEAR),
        ])

    elif preset_id == "tracking_expand":
        if not isinstance(obj, TextObject):
            raise ValueError("Motion preset 'tracking_expand' applies only to text clips.")
        base_ls = float(obj.style.letter_spacing)
        start_ls = round(max(-0.2, min(0.5, base_ls - 0.06 * strength)), 4)
        end_ls = round(max(-0.2, min(0.5, base_ls + 0.06 * strength)), 4)
        compiled["text.letter_spacing"] = _make_keyframes(content, clip_ticks, [
            (0.0, start_ls, _EASE_OUT),
            (dur_s, end_ls, _LINEAR),
        ])
        compiled["opacity"] = _make_keyframes(content, clip_ticks, [
            (0.0, 0.0, _EASE_OUT),
            (dur_s * 0.6, 1.0, _LINEAR),
        ])

    elif preset_id == "spring_pop":
        start_scale = round(max(0.55, 1.0 - 0.24 * strength), 4)
        compiled["opacity"] = _make_keyframes(content, clip_ticks, [
            (0.0, 0.0, _EASE_OUT),
            (dur_s * 0.45, 1.0, _LINEAR),
        ])
        compiled["transform.scale"] = _make_keyframes(content, clip_ticks, [
            (0.0, start_scale, _SPRING_SOFT),
            (dur_s, 1.0, _LINEAR),
        ])

    elif preset_id == "slide_blur_in":
        dx = round(-w * 0.14 * strength, 2)
        mblur = round(min(40.0, 18.0 * strength), 2)
        compiled["opacity"] = _make_keyframes(content, clip_ticks, [
            (0.0, 0.0, _EASE_OUT),
            (dur_s * 0.55, 1.0, _LINEAR),
        ])
        compiled["transform.position"] = _make_keyframes(content, clip_ticks, [
            (0.0, (dx, 0.0), _EASE_OUT),
            (dur_s, (0.0, 0.0), _LINEAR),
        ])
        compiled["filter.motion_blur"] = _make_keyframes(content, clip_ticks, [
            (0.0, mblur, _EASE_OUT),
            (dur_s, 0.0, _LINEAR),
        ])

    elif preset_id == "focus_rack_in":
        blur_px = round(min(36.0, 14.0 * strength), 2)
        start_scale = round(1.0 + 0.06 * strength, 4)
        compiled["opacity"] = _make_keyframes(content, clip_ticks, [
            (0.0, 0.0, _EASE_OUT),
            (dur_s * 0.5, 1.0, _LINEAR),
        ])
        compiled["filter.blur"] = _make_keyframes(content, clip_ticks, [
            (0.0, blur_px, _EASE_OUT),
            (dur_s, 0.0, _LINEAR),
        ])
        compiled["transform.scale"] = _make_keyframes(content, clip_ticks, [
            (0.0, start_scale, _EASE_OUT),
            (dur_s, 1.0, _LINEAR),
        ])

    elif preset_id == "curtain_reveal":
        if getattr(obj, "mask", None) is None:
            updated_obj = copy.deepcopy(obj)
            updated_obj.mask = VisualMask(
                shape="linear_wipe",
                center=(0.5, 0.5),
                size=(1.0, 1.0),
                angle_deg=0.0,
                progress=1.0,
                feather_px=round(min(40.0, 8.0 * strength), 1),
            )
        compiled["mask.progress"] = _make_keyframes(content, clip_ticks, [
            (0.0, 0.0, _EASE_OUT),
            (dur_s, 1.0, _LINEAR),
        ])

    elif preset_id == "float_idle":
        ay = round(h * 0.014 * strength, 2)
        compiled["transform.position"] = _make_keyframes(content, clip_ticks, [
            (0.0, (0.0, 0.0), _EASE_IN_OUT),
            (dur_s * 0.25, (0.0, -ay), _EASE_IN_OUT),
            (dur_s * 0.5, (0.0, 0.0), _EASE_IN_OUT),
            (dur_s * 0.75, (0.0, round(ay * 0.7, 2)), _EASE_IN_OUT),
            (dur_s, (0.0, 0.0), _LINEAR),
        ])

    elif preset_id == "bloom_pulse":
        bloom_peak = round(min(1.6, 0.55 * strength), 3)
        scale_peak = round(1.0 + 0.03 * strength, 4)
        compiled["filter.bloom"] = _make_keyframes(content, clip_ticks, [
            (0.0, 0.0, _EASE_IN_OUT),
            (dur_s * 0.45, bloom_peak, _EASE_IN_OUT),
            (dur_s, 0.0, _LINEAR),
        ])
        compiled["transform.scale"] = _make_keyframes(content, clip_ticks, [
            (0.0, 1.0, _EASE_IN_OUT),
            (dur_s * 0.45, scale_peak, _EASE_IN_OUT),
            (dur_s, 1.0, _LINEAR),
        ])

    elif preset_id == "camera_shake":
        safe_scale = round(1.0 + 0.045 * strength, 4)
        ax = round(w * 0.016 * strength, 2)
        ay = round(h * 0.014 * strength, 2)
        ar = round(2.0 * strength, 3)
        compiled["transform.scale"] = _make_keyframes(content, clip_ticks, [
            (0.0, safe_scale, _EASE_OUT),
            (dur_s, 1.0, _LINEAR),
        ])
        compiled["transform.position"] = _make_keyframes(content, clip_ticks, [
            (0.0, (0.0, 0.0), _LINEAR),
            (dur_s * 0.14, (ax, -ay * 0.8), _LINEAR),
            (dur_s * 0.30, (-ax * 0.85, ay * 0.75), _LINEAR),
            (dur_s * 0.48, (ax * 0.55, ay * 0.4), _LINEAR),
            (dur_s * 0.68, (-ax * 0.3, -ay * 0.25), _LINEAR),
            (dur_s * 0.84, (ax * 0.12, ay * 0.1), _LINEAR),
            (dur_s, (0.0, 0.0), _LINEAR),
        ])
        compiled["transform.rotation"] = _make_keyframes(content, clip_ticks, [
            (0.0, 0.0, _LINEAR),
            (dur_s * 0.16, ar, _LINEAR),
            (dur_s * 0.34, -ar * 0.75, _LINEAR),
            (dur_s * 0.56, ar * 0.4, _LINEAR),
            (dur_s * 0.78, -ar * 0.15, _LINEAR),
            (dur_s, 0.0, _LINEAR),
        ])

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
        )
        for prop, kfs in compiled.items()
    ]

    op_kwargs: dict[str, Any] = {
        "op": "update_clip",
        "clip_id": clip.clip_id,
        "animations": [*kept_others, *new_anims],
    }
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
