"""Centered transitions over adjacent opaque media, with real source handles.

Also hosts ``TRANSITION_CATALOG`` — the curated 80/20 Final Cut Pro / Montage
12-transition library shared by ``search_transitions`` and the Presets gallery.
Discovery metadata never enters ``content_digest`` or ``video-spec``.
"""
from __future__ import annotations

from typing import Any

from app.editing.schemas import ImageObject, TransitionKind, VideoObject, WebObject
from app.editing.timing import SOURCE_TIMEBASE, ticks_to_frames

TRANSITION_CATALOG: dict[TransitionKind, dict[str, Any]] = {
    "crossfade": {
        "id": "crossfade",
        "name": "Crossfade",
        "name_zh": "叠化溶图",
        "category": "cut_basics",
        "energy": "subtle",
        "default_duration_seconds": 0.4,
        "moods": ["cinematic", "smooth", "narrative", "calm"],
        "summary": "Classic alpha dissolve that blends outgoing and incoming shots smoothly across the cut.",
        "summary_zh": "经典叠化溶图，让前后画面柔和过渡，适合叙事推进与情绪延续。",
        "use_for": ["Time passage or calm narrative continuity", "Emotional or documentary B-roll transitions"],
        "avoid": ["Avoid overusing on rapid high-BPM montage beats where hard cuts or whip pans punch harder"],
        "tags": ["dissolve", "fade", "blend", "smooth", "classic", "cut_basics"],
        "recommended_sfx": ["dsp_velvet_pass"],
    },
    "dip_to_black": {
        "id": "dip_to_black",
        "name": "Dip to Black",
        "name_zh": "黑场呼吸",
        "category": "cut_basics",
        "energy": "subtle",
        "default_duration_seconds": 0.5,
        "moods": ["cinematic", "dramatic", "editorial", "chapter"],
        "summary": "Fades outgoing footage down to pure black at the midpoint, then rises cleanly into the next act.",
        "summary_zh": "中点淡入纯黑后再淡出至下一幕，形成明确的章节停顿与电影感呼吸。",
        "use_for": ["Act or chapter breaks", "Dramatic reveal pauses before a flagship product shot"],
        "avoid": ["Avoid between closely related micro-cuts inside the same beat"],
        "tags": ["black", "dip", "fade_to_black", "chapter", "pause", "cut_basics"],
        "recommended_sfx": ["dsp_sub_swell"],
    },
    "dip_to_white": {
        "id": "dip_to_white",
        "name": "Dip to White",
        "name_zh": "白闪过渡",
        "category": "cut_basics",
        "energy": "medium",
        "default_duration_seconds": 0.35,
        "moods": ["bright", "clean", "flash", "launch"],
        "summary": "Blooms cleanly into pure white across the cut point, then resolves sharply into the incoming frame.",
        "summary_zh": "在切点处瞬时提亮至纯白再落入新镜头，带来干净利落的闪回与发布感。",
        "use_for": ["Flashbacks or before-and-after reveals", "Bright tech/product launch peaks"],
        "avoid": ["Avoid stacking repeatedly on dark moody sequences"],
        "tags": ["white", "flash", "bright", "bloom", "launch", "cut_basics"],
        "recommended_sfx": ["dsp_shimmer_lift"],
    },
    "luma_fade": {
        "id": "luma_fade",
        "name": "Luma Fade",
        "name_zh": "亮度通道溶图",
        "category": "cut_basics",
        "energy": "subtle",
        "default_duration_seconds": 0.45,
        "moods": ["cinematic", "organic", "atmospheric", "film"],
        "summary": "Luminance-weighted dissolve where highlights emerge first while shadows melt smoothly across the cut.",
        "summary_zh": "按明暗层次先后溶解的亮度通道转场：新镜头高光率先浮现、旧画面暗部柔和退场，电影感极强。",
        "use_for": ["Cinematic travel reels, dark-mode product films, and atmospheric B-roll", "Upgrading plain crossfades"],
        "avoid": ["Avoid on flat bright-white UI screenshots with minimal tonal range"],
        "tags": ["luma", "luminance", "fade", "dissolve", "cinema", "fcp", "resolve", "cut_basics"],
        "recommended_sfx": ["dsp_velvet_pass"],
    },
    "whip_pan": {
        "id": "whip_pan",
        "name": "Whip Pan",
        "name_zh": "横向甩镜",
        "category": "montage_energy",
        "energy": "high",
        "default_duration_seconds": 0.25,
        "moods": ["energetic", "kinetic", "fast", "montage"],
        "summary": "High-velocity horizontal camera whip with midpoint motion blur sweeping the outgoing frame off-screen.",
        "summary_zh": "带中点动态模糊的高速横向甩镜推进，将旧画面甩出画框同时锁入新镜头，节奏感极强。",
        "use_for": ["Fast montage sequences and product UI tours", "Beat-synced topic switches"],
        "avoid": ["Avoid on slow meditative dialogue shots"],
        "tags": ["whip", "pan", "horizontal", "slide", "kinetic", "montage_energy"],
        "recommended_sfx": ["dsp_swoosh_cut"],
    },
    "whip_pan_up": {
        "id": "whip_pan_up",
        "name": "Whip Pan Up",
        "name_zh": "纵向甩镜",
        "category": "montage_energy",
        "energy": "high",
        "default_duration_seconds": 0.25,
        "moods": ["energetic", "vertical", "social", "mobile"],
        "summary": "Snappy vertical upward whip transition tailored for mobile UI flows, vertical reels, and escalations.",
        "summary_zh": "利落的纵向向上甩镜，贴合竖屏信息流、页面滚动与情绪抬升。",
        "use_for": ["9:16 vertical shorts and app screen scrolls", "Upward momentum reveals"],
        "avoid": ["Avoid fighting horizontal camera pans in the same cut"],
        "tags": ["whip", "vertical", "up", "scroll", "reels", "montage_energy"],
        "recommended_sfx": ["dsp_swoosh_cut"],
    },
    "zoom_through": {
        "id": "zoom_through",
        "name": "Zoom Through",
        "name_zh": "穿镜推近",
        "category": "montage_energy",
        "energy": "high",
        "default_duration_seconds": 0.3,
        "moods": ["kinetic", "immersive", "bold", "impact"],
        "summary": "Pushes forward through the outgoing frame into the incoming shot with seamless scale momentum.",
        "summary_zh": "沿景深向前穿镜推进，旧画面放大淡出、新画面顺势冲入，极具沉浸冲击力。",
        "use_for": ["Diving from overview into UI detail or hero macro", "Music drop transitions"],
        "avoid": ["Avoid consecutive zoom-throughs without breathing room"],
        "tags": ["zoom", "push", "in", "crash_zoom", "impact", "montage_energy"],
        "recommended_sfx": ["dsp_kinetic_thud"],
    },
    "zoom_pull": {
        "id": "zoom_pull",
        "name": "Zoom Pull",
        "name_zh": "抽镜拉远",
        "category": "montage_energy",
        "energy": "medium",
        "default_duration_seconds": 0.32,
        "moods": ["kinetic", "reveal", "spatial", "dynamic"],
        "summary": "Pulls backward out of a tight detail to reveal the broader incoming scene with smooth easing.",
        "summary_zh": "从特写快速抽镜拉远，平滑展开更宏大的下一幕全景。",
        "use_for": ["Stepping back from detail to big-picture context", "Pairing with zoom_through for push-pull rhythm"],
        "avoid": ["Avoid when transitioning into an even tighter macro"],
        "tags": ["zoom", "pull", "out", "reveal", "spatial", "montage_energy"],
        "recommended_sfx": ["dsp_velvet_pass"],
    },
    "film_flash": {
        "id": "film_flash",
        "name": "Film Flash",
        "name_zh": "胶片漏光闪切",
        "category": "montage_energy",
        "energy": "high",
        "default_duration_seconds": 0.28,
        "moods": ["analog", "warm", "lifestyle", "cinematic"],
        "summary": "Warm analog overexposure and sepia light-leak burn across the cut for tactile 35mm montage energy.",
        "summary_zh": "模拟胶片过曝与暖色漏光闪切，赋予实拍或品牌混剪复古胶片张力。",
        "use_for": ["Lifestyle, coffee, fashion, and documentary montages", "Warm highlight reel beats"],
        "avoid": ["Avoid on clinical minimal white SaaS dashboards"],
        "tags": ["film", "burn", "light_leak", "analog", "flash", "montage_energy"],
        "recommended_sfx": ["dsp_shimmer_lift"],
    },
    "wipe_reveal": {
        "id": "wipe_reveal",
        "name": "Wipe Reveal",
        "name_zh": "线性划像",
        "category": "geometric_reveal",
        "energy": "medium",
        "default_duration_seconds": 0.35,
        "moods": ["editorial", "clean", "swiss", "structured"],
        "summary": "Crisp left-to-right geometric edge wipe that sweeps the incoming shot cleanly across the canvas.",
        "summary_zh": "利落的左向右直线划像揭示，像翻阅杂志或前后对比滑块般克制精准。",
        "use_for": ["Before/after comparisons", "Swiss editorial, product feature, and explainer decks"],
        "avoid": ["Avoid on organic handheld cinema where hard edges feel artificial"],
        "tags": ["wipe", "linear", "editorial", "compare", "clean", "geometric_reveal"],
        "recommended_sfx": ["dsp_page_turn"],
    },
    "split_open": {
        "id": "split_open",
        "name": "Split Open",
        "name_zh": "对开帷幕",
        "category": "geometric_reveal",
        "energy": "medium",
        "default_duration_seconds": 0.35,
        "moods": ["editorial", "stage", "architectural", "launch"],
        "summary": "Symmetrical center-outward curtain split revealing the incoming frame with crisp architectural balance.",
        "summary_zh": "从画面中轴向两侧对称展开，像舞台帷幕拉开般呈现核心画面。",
        "use_for": ["Hero product unveils and title-to-footage reveals", "Symmetrical architectural layouts"],
        "avoid": ["Avoid on heavily off-center compositions"],
        "tags": ["split", "curtain", "center", "doors", "reveal", "geometric_reveal"],
        "recommended_sfx": ["dsp_velvet_pass"],
    },
    "iris_focus": {
        "id": "iris_focus",
        "name": "Iris Focus",
        "name_zh": "光圈聚焦",
        "category": "geometric_reveal",
        "energy": "medium",
        "default_duration_seconds": 0.35,
        "moods": ["spotlight", "playful", "editorial", "focus"],
        "summary": "Circular radial iris opening from center to frame edges, spotlighting a focal subject.",
        "summary_zh": "由中心向外绽放的圆形光圈转场，天然聚焦主体或引出亮点镜头。",
        "use_for": ["Spotlight reveals and centered icons/logos", "Playful editorial punctuation"],
        "avoid": ["Avoid on somber institutional films"],
        "tags": ["iris", "circle", "radial", "spotlight", "focus", "geometric_reveal"],
        "recommended_sfx": ["dsp_title_bloom"],
    },
    "glitch_slice": {
        "id": "glitch_slice",
        "name": "Glitch Slice",
        "name_zh": "故障切片",
        "category": "geometric_reveal",
        "energy": "explosive",
        "default_duration_seconds": 0.22,
        "moods": ["tech", "cyber", "edgy", "electronic"],
        "summary": "Deterministic horizontal digital slice jitter and contrast snap for high-voltage tech/AI cuts.",
        "summary_zh": "确定性横向数字切片抖动与反差瞬切，自带科技、AI 与电子音乐张力。",
        "use_for": ["AI/developer tool promos and electronic beat drops", "System-override or glitch accents"],
        "avoid": ["Avoid on luxury, warm craft, or calm corporate narration"],
        "tags": ["glitch", "slice", "digital", "cyber", "tech", "geometric_reveal"],
        "recommended_sfx": ["dsp_stinger"],
    },
}


def search_transition_catalog(
    *,
    query: str | None = None,
    queries: list[str] | None = None,
    category: str | None = None,
    categories: list[str] | None = None,
    mood: str | None = None,
    energy: str | None = None,
    ids: list[str] | None = None,
    limit: int = 12,
    offset: int = 0,
    gallery: bool = False,
) -> dict[str, Any]:
    """Filter and rank the 12 Golden Transitions for both Agent search and Presets UI."""
    import re

    cat_filter = set([*(categories or []), *([category] if category else [])])
    id_filter = list(dict.fromkeys(ids or []))
    tokens = list(dict.fromkeys(re.findall(r"\w+", " ".join([query or "", *(queries or [])]).lower())))

    scored: list[tuple[float, int, dict[str, Any]]] = []
    for idx, item in enumerate(TRANSITION_CATALOG.values()):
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
                *item["moods"], *item["tags"], *item["use_for"],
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
            "use_for": list(entry["use_for"]),
            "avoid": list(entry["avoid"]),
            "recommended_sfx": list(entry["recommended_sfx"]),
        }
        if not gallery:
            row["usage"] = {
                "tool": "set_transition",
                "example_args": {
                    "kind": entry["id"],
                    "duration_seconds": entry["default_duration_seconds"],
                },
            }
        items.append(row)
    return {"items": items}


def transition_windows(content, snapshots):
    settings = content.settings
    frame = lambda ticks: ticks_to_frames(ticks, settings.timebase, settings.fps.num, settings.fps.den)
    rows = []
    used_pairs = set()
    for transition in content.timeline.transitions:
        track = next((track for track in content.timeline.tracks
                      if any(c.clip_id == transition.from_clip_id for c in track.clips)
                      and any(c.clip_id == transition.to_clip_id for c in track.clips)), None)
        if track is None or track.kind != "visual":
            raise ValueError("transition needs two clips on the same visual track")
        a = next(c for c in track.clips if c.clip_id == transition.from_clip_id)
        b = next(c for c in track.clips if c.clip_id == transition.to_clip_id)
        if a.range.end != b.range.start:
            raise ValueError("transition needs adjacent clips; it does not move their cut")
        cut, duration = frame(a.range.end), frame(transition.duration)
        if duration < 2:
            raise ValueError("transition needs at least two output frames")
        start, end = cut-duration//2, cut+(duration-duration//2)
        if start < frame(a.range.start) or end > frame(b.range.end):
            raise ValueError("transition window exceeds its adjacent clips")
        pair = (a.clip_id, b.clip_id)
        if pair in used_pairs:
            raise ValueError("one transition per adjacent pair")
        used_pairs.add(pair)
        for clip, before, after in ((a, 0, end-cut), (b, cut-start, 0)):
            obj = clip.object
            if not isinstance(obj, (VideoObject, ImageObject, WebObject)):
                raise ValueError("transition requires fixed image, web or video media")
            box = obj.layout
            if (box.x, box.y, box.width, box.height) != (0, 0, settings.width, settings.height) or obj.fit != "cover":
                raise ValueError("transition requires full-canvas opaque media with cover fit")
            if obj.opacity <= 0:
                raise ValueError("transition requires visible full-canvas media")
            if clip.source and clip.source.source_range:
                src = clip.source.source_range
                total = snapshots[clip.source.snapshot_id].get("duration_ticks")
                source_frame = lambda ticks: ticks_to_frames(ticks, SOURCE_TIMEBASE, settings.fps.num, settings.fps.den)
                rate = clip.playback_rate
                before_src = max(1, round(before * rate)) if before else 0
                after_src = max(1, round(after * rate)) if after else 0
                if source_frame(src.start) < before_src or total is None or source_frame(src.end) + after_src > source_frame(total):
                    raise ValueError("transition needs real source handles; choose a shorter transition or a wider source window")
        if any(row["start_frame"] < end and start < row["end_frame"]
               and set(pair) & {row["from_clip_id"], row["to_clip_id"]} for row in rows):
            raise ValueError("transitions sharing a clip must not overlap")
        rows.append({"transition_id": transition.transition_id, "kind": transition.kind,
                     "from_clip_id": a.clip_id, "to_clip_id": b.clip_id,
                     "start_frame": start, "end_frame": end, "cut_frame": cut})
    return rows
