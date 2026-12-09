"""Top 10 parameterized color-grade presets & deterministic ColorGrade schema.

Zero new SQL tables: ``ColorGrade`` persists inside ``CompositionVersion.settings.color_grade``
and optional per-clip ``VideoObject.color_grade`` / ``ImageObject.color_grade``.
Discovery metadata (``name``, ``name_zh``, ``summary``, ``use_for``, ``avoid``) stays in
``COLOR_GRADE_CATALOG`` and NEVER enters ``content_digest`` or ``video-spec``.
"""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from app.editing.post_process import (
    PostProcessCaptionScope,
    SurfaceTextureKind,
    normalize_post_process_fields,
)

ColorGradePresetId = Literal[
    "fuji_classic",
    "kodak_warm",
    "cinema_teal_orange",
    "soft_pastel",
    "editorial_mono",
    "moody_forest",
    "clean_studio",
    "golden_hour",
    "vintage_vhs",
    "cyber_neon",
]


class ColorGrade(BaseModel):
    """Deterministic parameterized color grade & unified post-processing optics for composition or single clip."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    preset_id: ColorGradePresetId | None = Field(
        default=None, exclude_if=lambda v: v is None
    )
    intensity: float = Field(default=1.0, ge=0.0, le=1.0, allow_inf_nan=False)
    exposure: float = Field(default=0.0, ge=-1.0, le=1.0, allow_inf_nan=False)
    contrast: float = Field(default=0.0, ge=-1.0, le=1.0, allow_inf_nan=False)
    saturation: float = Field(default=0.0, ge=-1.0, le=1.0, allow_inf_nan=False)
    temperature: float = Field(default=0.0, ge=-1.0, le=1.0, allow_inf_nan=False)
    tint: float = Field(default=0.0, ge=-1.0, le=1.0, allow_inf_nan=False)
    vignette: float = Field(default=0.0, ge=0.0, le=1.0, allow_inf_nan=False)
    grain: float = Field(default=0.0, ge=0.0, le=1.0, allow_inf_nan=False)
    s_curve: float = Field(default=0.0, ge=0.0, le=1.0, allow_inf_nan=False, exclude_if=lambda v: v == 0.0)
    shadows_tint: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$", exclude_if=lambda v: v is None)
    highlights_tint: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$", exclude_if=lambda v: v is None)
    halation: float = Field(default=0.0, ge=0.0, le=1.0, allow_inf_nan=False, exclude_if=lambda v: v == 0.0)
    chromatic_aberration: float = Field(default=0.0, ge=0.0, le=1.0, allow_inf_nan=False, exclude_if=lambda v: v == 0.0)
    bloom: float = Field(default=0.0, ge=0.0, le=1.0, allow_inf_nan=False, exclude_if=lambda v: v == 0.0)
    bloom_threshold: float = Field(default=0.72, ge=0.30, le=0.98, allow_inf_nan=False, exclude_if=lambda v: v == 0.72)
    anamorphic_streak: float = Field(default=0.0, ge=0.0, le=1.0, allow_inf_nan=False, exclude_if=lambda v: v == 0.0)
    anamorphic_tint: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$", exclude_if=lambda v: v is None)
    surface_texture: SurfaceTextureKind = Field(default="none", exclude_if=lambda v: v == "none")
    surface_opacity: float = Field(default=0.0, ge=0.0, le=0.5, allow_inf_nan=False, exclude_if=lambda v: v == 0.0)
    caption_scope: PostProcessCaptionScope = Field(
        default="exempt_captions", exclude_if=lambda v: v == "exempt_captions"
    )


COLOR_GRADE_PRESETS: dict[ColorGradePresetId, dict[str, Any]] = {
    "fuji_classic": {
        "intensity": 0.85,
        "exposure": 0.04,
        "contrast": 0.14,
        "saturation": -0.08,
        "temperature": -0.14,
        "tint": 0.16,
        "vignette": 0.18,
        "grain": 0.22,
        "s_curve": 0.24,
        "shadows_tint": "#1B3B3A",
        "highlights_tint": "#FFF6E8",
        "halation": 0.16,
    },
    "kodak_warm": {
        "intensity": 0.85,
        "exposure": 0.06,
        "contrast": 0.12,
        "saturation": 0.12,
        "temperature": 0.28,
        "tint": -0.06,
        "vignette": 0.2,
        "grain": 0.24,
        "s_curve": 0.3,
        "shadows_tint": "#2A1F1B",
        "highlights_tint": "#FFE5B8",
        "halation": 0.34,
    },
    "cinema_teal_orange": {
        "intensity": 0.9,
        "exposure": -0.04,
        "contrast": 0.28,
        "saturation": 0.14,
        "temperature": 0.18,
        "tint": -0.18,
        "vignette": 0.34,
        "grain": 0.12,
        "s_curve": 0.42,
        "shadows_tint": "#0E3D4B",
        "highlights_tint": "#FFB36B",
        "halation": 0.22,
    },
    "soft_pastel": {
        "intensity": 0.8,
        "exposure": 0.14,
        "contrast": -0.16,
        "saturation": -0.14,
        "temperature": 0.1,
        "tint": 0.08,
        "vignette": 0.08,
        "grain": 0.1,
        "halation": 0.18,
        "bloom": 0.18,
        "bloom_threshold": 0.74,
    },
    "editorial_mono": {
        "intensity": 1.0,
        "exposure": 0.02,
        "contrast": 0.36,
        "saturation": -1.0,
        "temperature": 0.0,
        "tint": 0.0,
        "vignette": 0.28,
        "grain": 0.3,
        "s_curve": 0.45,
    },
    "moody_forest": {
        "intensity": 0.85,
        "exposure": -0.12,
        "contrast": 0.22,
        "saturation": -0.22,
        "temperature": -0.18,
        "tint": 0.2,
        "vignette": 0.4,
        "grain": 0.18,
        "s_curve": 0.32,
        "shadows_tint": "#122B24",
    },
    "clean_studio": {
        "intensity": 0.75,
        "exposure": 0.06,
        "contrast": 0.08,
        "saturation": 0.06,
        "temperature": 0.02,
        "tint": 0.0,
        "vignette": 0.04,
        "grain": 0.0,
        "s_curve": 0.12,
    },
    "golden_hour": {
        "intensity": 0.9,
        "exposure": 0.08,
        "contrast": 0.16,
        "saturation": 0.22,
        "temperature": 0.42,
        "tint": -0.1,
        "vignette": 0.24,
        "grain": 0.14,
        "s_curve": 0.25,
        "highlights_tint": "#FFD48A",
        "halation": 0.42,
        "bloom": 0.22,
        "bloom_threshold": 0.76,
    },
    "vintage_vhs": {
        "intensity": 0.9,
        "exposure": -0.02,
        "contrast": -0.08,
        "saturation": -0.26,
        "temperature": 0.16,
        "tint": 0.12,
        "vignette": 0.44,
        "grain": 0.48,
        "halation": 0.36,
        "chromatic_aberration": 0.55,
    },
    "cyber_neon": {
        "intensity": 0.9,
        "exposure": -0.06,
        "contrast": 0.34,
        "saturation": 0.36,
        "temperature": -0.32,
        "tint": -0.28,
        "vignette": 0.32,
        "grain": 0.1,
        "s_curve": 0.38,
        "shadows_tint": "#12174A",
        "highlights_tint": "#FF75D8",
        "halation": 0.48,
        "chromatic_aberration": 0.32,
        "bloom": 0.32,
        "bloom_threshold": 0.7,
        "anamorphic_streak": 0.24,
    },
}

COLOR_GRADE_CATALOG: dict[ColorGradePresetId, dict[str, Any]] = {
    "fuji_classic": {
        "name": "Fuji Classic",
        "name_zh": "富士青绿",
        "category": "film",
        "moods": ["nostalgic", "airy", "travel"],
        "energy": "subtle",
        "summary": "Crisp cool-green shadows, gentle skin roll-off, and fine film grain for Japanese travel vlogs.",
        "use_for": ["Travel vlogs", "Street diaries", "Daylight cityscapes"],
        "avoid": ["High-key SaaS UI captures"],
    },
    "kodak_warm": {
        "name": "Kodak Warm",
        "name_zh": "柯达暖调",
        "category": "film",
        "moods": ["warm", "cozy", "human"],
        "energy": "subtle",
        "summary": "Golden midtones, soft contrast, and organic grain suited to cafes, food, and lifestyle stories.",
        "use_for": ["Cafe visits", "Food and daily vlogs", "Warm portraits"],
        "avoid": ["Cold futuristic tech demos"],
    },
    "cinema_teal_orange": {
        "name": "Cinema Teal & Orange",
        "name_zh": "电影青橙",
        "category": "cinematic",
        "moods": ["cinematic", "dramatic", "bold"],
        "energy": "medium",
        "summary": "Sculpted shadow separation with warm highlights and cool shadows for trailers and night reels.",
        "use_for": ["Cinematic b-roll", "Product launch films", "Match-cut montages"],
        "avoid": ["Delicate pastel lifestyle videos"],
    },
    "soft_pastel": {
        "name": "Soft Pastel",
        "name_zh": "日杂奶油",
        "category": "editorial",
        "moods": ["soft", "dreamy", "light"],
        "energy": "subtle",
        "summary": "Lifted exposure, muted contrast, and creamy tones inspired by Japanese magazine photography.",
        "use_for": ["Morning routines", "Design lookbooks", "Minimal desk tours"],
        "avoid": ["Dark thriller or high-contrast action"],
    },
    "editorial_mono": {
        "name": "Editorial Mono",
        "name_zh": "杂志黑白",
        "category": "editorial",
        "moods": ["minimal", "timeless", "artistic"],
        "energy": "medium",
        "summary": "High-contrast monochrome with sculpted vignette and silver-halide grain.",
        "use_for": ["Swiss grid films", "Documentary interviews", "Typographic statements"],
        "avoid": ["Color-coded product tutorials"],
    },
    "moody_forest": {
        "name": "Moody Forest",
        "name_zh": "森系暗调",
        "category": "cinematic",
        "moods": ["moody", "calm", "atmospheric"],
        "energy": "subtle",
        "summary": "Deepened exposure, desaturated emerald greens, and heavy vignette for rainy or outdoor footage.",
        "use_for": ["Nature retreats", "Overcast travel footage", "Reflective essays"],
        "avoid": ["Upbeat commercial ads"],
    },
    "clean_studio": {
        "name": "Clean Studio",
        "name_zh": "通透影棚",
        "category": "studio",
        "moods": ["clean", "crisp", "neutral"],
        "energy": "subtle",
        "summary": "Balanced daylight exposure with subtle punch and zero grain for talking heads and demos.",
        "use_for": ["Talking-head explainers", "Hardware reviews", "Clean studio portraits"],
        "avoid": ["Retro nostalgia pieces"],
    },
    "golden_hour": {
        "name": "Golden Hour",
        "name_zh": "黄金时刻",
        "category": "film",
        "moods": ["warm", "radiant", "romantic"],
        "energy": "medium",
        "summary": "Amber sunset warmth with rich saturation and soft edge falloff.",
        "use_for": ["Sunset travel climaxes", "Outdoor portraits", "Summer memories"],
        "avoid": ["Clinical laboratory or cold corporate clips"],
    },
    "vintage_vhs": {
        "name": "Vintage VHS",
        "name_zh": "复古胶片",
        "category": "retro",
        "moods": ["retro", "nostalgic", "gritty"],
        "energy": "medium",
        "summary": "Faded contrast, muted color wash, pronounced vignette, and tactile analog grain.",
        "use_for": ["Throwback montages", "Street skate edits", "Music-driven reels"],
        "avoid": ["Sharp UI legibility shots"],
    },
    "cyber_neon": {
        "name": "Cyber Neon",
        "name_zh": "赛博霓虹",
        "category": "stylized",
        "moods": ["electric", "futuristic", "kinetic"],
        "energy": "high",
        "summary": "Punchy dark contrast with cool cyan-magenta shift, luminance bloom, and horizontal streaks for night city edits.",
        "use_for": ["Night city b-roll", "Electronic beat cuts", "Gaming and AI reels"],
        "avoid": ["Natural skin-tone interviews", "Swiss minimalist typography", "SaaS UI walkthroughs"],
    },
}


def normalize_color_grade_fields(fields: dict[str, Any]) -> dict[str, Any]:
    """Ensure surface_texture and surface_opacity stay mutually coherent."""
    return normalize_post_process_fields(fields)


def color_grade_from_preset(
    preset_id: ColorGradePresetId,
    **overrides: Any,
) -> ColorGrade:
    """Expand a registered preset into deterministic ColorGrade parameters."""
    if preset_id not in COLOR_GRADE_PRESETS:
        valid = ", ".join(sorted(COLOR_GRADE_PRESETS))
        raise ValueError(f"Unknown color grade preset {preset_id!r}. Valid presets: {valid}.")
    base = dict(COLOR_GRADE_PRESETS[preset_id])
    for key, value in overrides.items():
        if value is not None:
            base[key] = value
    return ColorGrade(preset_id=preset_id, **normalize_color_grade_fields(base))
