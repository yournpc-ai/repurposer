"""Orthogonal camera optics & physical substrate Post-Processing Stack.

Zero new SQL tables: ``PostProcessStack`` persists inside
``CompositionVersion.settings.post_process`` (omitted via ``exclude_if`` when
``None`` so historical ``content_digest`` values stay 100% byte-identical).

Strictly orthogonal to ``ColorGrade`` (color/tone LUTs): changing a color grade
never overwrites optical bloom, anamorphic streaks, grain, or paper substrate,
and clearing post-processing never alters color grading.
"""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

SurfaceTextureKind = Literal[
    "none",
    "warm_paper",
    "rice_paper",
    "newsprint",
    "film_matte",
]

PostProcessCaptionScope = Literal[
    "exempt_captions",
    "include_all",
]

PostProcessPresetId = Literal[
    "cinema_anamorphic",
    "film_35mm",
    "tactile_paper",
    "ink_rice_paper",
    "vintage_analog",
]


class PostProcessStack(BaseModel):
    """Deterministic composition-wide optical & physical substrate post-processing volume."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    preset_id: PostProcessPresetId | None = Field(
        default=None, exclude_if=lambda v: v is None
    )
    intensity: float = Field(default=1.0, ge=0.0, le=1.0, allow_inf_nan=False)
    bloom: float = Field(default=0.0, ge=0.0, le=1.0, allow_inf_nan=False, exclude_if=lambda v: v == 0.0)
    bloom_threshold: float = Field(default=0.72, ge=0.30, le=0.98, allow_inf_nan=False, exclude_if=lambda v: v == 0.72)
    anamorphic_streak: float = Field(default=0.0, ge=0.0, le=1.0, allow_inf_nan=False, exclude_if=lambda v: v == 0.0)
    anamorphic_tint: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$", exclude_if=lambda v: v is None)
    halation: float = Field(default=0.0, ge=0.0, le=1.0, allow_inf_nan=False, exclude_if=lambda v: v == 0.0)
    chromatic_aberration: float = Field(default=0.0, ge=0.0, le=1.0, allow_inf_nan=False, exclude_if=lambda v: v == 0.0)
    vignette: float = Field(default=0.0, ge=0.0, le=1.0, allow_inf_nan=False, exclude_if=lambda v: v == 0.0)
    grain: float = Field(default=0.0, ge=0.0, le=1.0, allow_inf_nan=False, exclude_if=lambda v: v == 0.0)
    surface_texture: SurfaceTextureKind = Field(default="none", exclude_if=lambda v: v == "none")
    surface_opacity: float = Field(default=0.0, ge=0.0, le=0.5, allow_inf_nan=False, exclude_if=lambda v: v == 0.0)
    caption_scope: PostProcessCaptionScope = Field(
        default="exempt_captions", exclude_if=lambda v: v == "exempt_captions"
    )


POST_PROCESS_PRESETS: dict[PostProcessPresetId, dict[str, Any]] = {
    "cinema_anamorphic": {
        "intensity": 0.9,
        "bloom": 0.3,
        "bloom_threshold": 0.74,
        "anamorphic_streak": 0.28,
        "halation": 0.2,
        "vignette": 0.18,
        "grain": 0.06,
    },
    "film_35mm": {
        "intensity": 0.88,
        "bloom": 0.14,
        "bloom_threshold": 0.78,
        "halation": 0.24,
        "vignette": 0.2,
        "grain": 0.22,
    },
    "tactile_paper": {
        "intensity": 0.9,
        "bloom": 0.0,
        "anamorphic_streak": 0.0,
        "surface_texture": "warm_paper",
        "surface_opacity": 0.2,
        "vignette": 0.06,
        "grain": 0.04,
    },
    "ink_rice_paper": {
        "intensity": 0.9,
        "bloom": 0.0,
        "anamorphic_streak": 0.0,
        "surface_texture": "rice_paper",
        "surface_opacity": 0.18,
        "grain": 0.06,
        "vignette": 0.05,
    },
    "vintage_analog": {
        "intensity": 0.9,
        "bloom": 0.18,
        "bloom_threshold": 0.74,
        "halation": 0.34,
        "chromatic_aberration": 0.42,
        "vignette": 0.38,
        "grain": 0.42,
    },
}

POST_PROCESS_CATALOG: dict[PostProcessPresetId, dict[str, Any]] = {
    "cinema_anamorphic": {
        "name": "Cinema Anamorphic",
        "name_zh": "宽银幕光学",
        "summary": "Blowout-safe screen luminance bloom, subtle halation, and high-threshold (>=0.88) horizontal anamorphic streaks.",
        "use_for": ["Luxury launches", "Gala and firework reels", "Night cinema and concerts"],
        "avoid": ["Swiss minimalist typography", "SaaS UI walkthroughs", "Dense data tables"],
    },
    "film_35mm": {
        "name": "35mm Film Optics",
        "name_zh": "35mm 胶片光学",
        "summary": "Organic 35mm highlight halation, subtle optical bloom, soft edge falloff, and silver-halide soft-light grain.",
        "use_for": ["Travel vlogs", "Lifestyle films", "Warm memories and photo diaries"],
        "avoid": ["Swiss minimalist typography", "SaaS UI walkthroughs"],
    },
    "tactile_paper": {
        "name": "Tactile Paper",
        "name_zh": "温润纸纹",
        "summary": "Zero-bloom archival warm cotton paper substrate (multiply blend) unifying illustrations, footage, and typography.",
        "use_for": ["Hand-drawn science explainers", "Warm editorial essays", "Photo scrapbooks"],
        "avoid": ["Glossy dark tech UI", "Neon cyber reels"],
    },
    "ink_rice_paper": {
        "name": "Ink Rice Paper",
        "name_zh": "宣纸墨韵",
        "summary": "Zero-bloom mulberry rice-paper fibers (multiply blend) for contemporary gallery posters and East Asian typography.",
        "use_for": ["Neo-ink dynamic posters", "Exhibition trailers", "Literary quote films"],
        "avoid": ["High-saturation action reels", "SaaS dashboards"],
    },
    "vintage_analog": {
        "name": "Vintage Analog",
        "name_zh": "复古模拟胶片",
        "summary": "Pronounced halation, RGB edge fringing, tactile grain, and heavy optical vignette for retro reels.",
        "use_for": ["Throwback montages", "Street skate edits", "Music-driven retro reels"],
        "avoid": ["Sharp UI legibility shots", "Clean corporate explainers"],
    },
}


def normalize_post_process_fields(fields: dict[str, Any]) -> dict[str, Any]:
    """Ensure surface_texture and surface_opacity stay mutually coherent."""
    out = dict(fields)
    texture = out.get("surface_texture")
    if texture == "none":
        out["surface_opacity"] = 0.0
    elif texture is not None and not out.get("surface_opacity"):
        out["surface_opacity"] = 0.18
    return out


def post_process_from_preset(
    preset_id: PostProcessPresetId,
    **overrides: Any,
) -> PostProcessStack:
    """Expand a registered post-processing preset into deterministic PostProcessStack parameters."""
    if preset_id not in POST_PROCESS_PRESETS:
        valid = ", ".join(sorted(POST_PROCESS_PRESETS))
        raise ValueError(f"Unknown post-process preset {preset_id!r}. Valid presets: {valid}.")
    base = dict(POST_PROCESS_PRESETS[preset_id])
    for key, value in overrides.items():
        if value is not None:
            base[key] = value
    return PostProcessStack(preset_id=preset_id, **normalize_post_process_fields(base))
