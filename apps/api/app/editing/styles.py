"""First-class orthogonal CompositionStyle registry & deterministic token resolver.

Zero SQL tables: ``CompositionStyle`` persists in ``CompositionVersion.settings.style``
and ``SkillBlueprintV1.style``. Discovery metadata (``name``, ``desc``, ``bgm_mood``,
``sfx_palette``) lives in ``STYLE_PRESET_CATALOG`` and NEVER enters ``content_digest``
or ``video-spec``.

Mirror contract: ``packages/video-spec/src/styles.ts`` implements the
exact same presets and W3C relative-luminance contrast algorithm. Core tests verify
zero drift across all presets and custom override combinations via Node subprocess.
"""

from __future__ import annotations

import math
from typing import Any, Literal, TypedDict

from pydantic import BaseModel, ConfigDict, Field

from app.editing.text_presets import (
    TEXT_STYLE_PRESETS,
    TextShadowToken,
    TextStrokeToken,
    TextStylePresetToken,
    copy_text_preset_token,
)

StylePresetId = Literal[
    "custom",
    "institutional_dark",
    "swiss_paper",
    "vox_editorial",
    "kinetic_anime",
]

BackdropStyle = Literal[
    "ambient_mesh",
    "architectural_grid",
    "editorial_paper",
    "kinetic_diagonal",
    "studio_spotlight",
    "warm_obsidian",
    "editorial_studio",
    "clean",
]

CardTreatment = Literal[
    "glass_soft",
    "minimal_hairline",
    "editorial_rule",
    "brutal_offset",
]

HeadlineTreatment = Literal[
    "clean",
    "swiss_rule",
    "highlight_tape",
    "outlined_impact",
]

StyleTransitionKind = Literal[
    "crossfade",
    "dip_to_black",
    "dip_to_white",
    "luma_fade",
    "whip_pan",
    "whip_pan_up",
    "zoom_through",
    "zoom_pull",
    "film_flash",
    "wipe_reveal",
    "split_open",
    "iris_focus",
    "glitch_slice",
]

class CompositionStyle(BaseModel):
    """Minimal serializable style declaration stored on VersionSettings."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    preset_id: StylePresetId = "custom"
    accent_color: str | None = Field(
        default=None, pattern=r"^#[0-9a-fA-F]{6}$", exclude_if=lambda v: v is None
    )
    canvas_bg: str | None = Field(
        default=None, pattern=r"^#[0-9a-fA-F]{6}$", exclude_if=lambda v: v is None
    )
    backdrop_style: BackdropStyle | None = Field(
        default=None, exclude_if=lambda v: v is None
    )
    theme: Literal["dark", "light"] | None = Field(
        default=None, exclude_if=lambda v: v is None
    )


CaptionStrokeToken = TextStrokeToken
CaptionShadowToken = TextShadowToken
CaptionStyleToken = TextStylePresetToken


class ResolvedStyleTokens(TypedDict):
    preset_id: StylePresetId
    theme: Literal["dark", "light"]
    backdrop_style: BackdropStyle
    canvas_bg: str
    surface_bg: str
    ink: str
    secondary_ink: str
    line_color: str
    accent: str
    accent_secondary: str
    accent_ink: str
    accent_text: str
    card_treatment: CardTreatment
    headline_treatment: HeadlineTreatment
    heading_weight: Literal[700, 900]
    default_transition: StyleTransitionKind
    caption_style: CaptionStyleToken


# Closed deterministic token table (mirrors packages/video-spec/src/styles.ts).
STYLE_PRESETS: dict[StylePresetId, ResolvedStyleTokens] = {
    "institutional_dark": {
        "preset_id": "institutional_dark",
        "theme": "dark",
        "backdrop_style": "ambient_mesh",
        "canvas_bg": "#0C1015",
        "surface_bg": "#182027",
        "ink": "#F5F4EE",
        "secondary_ink": "#AEBCC4",
        "line_color": "#34434A",
        "accent": "#7CCAB8",
        "accent_secondary": "#C0AD91",
        "accent_ink": "#101916",
        "accent_text": "#A5DCD0",
        "card_treatment": "glass_soft",
        "headline_treatment": "clean",
        "heading_weight": 700,
        "default_transition": "crossfade",
        "caption_style": copy_text_preset_token(TEXT_STYLE_PRESETS["cinema_clean"]),
    },
    "swiss_paper": {
        "preset_id": "swiss_paper",
        "theme": "light",
        "backdrop_style": "architectural_grid",
        "canvas_bg": "#F8F6F1",
        "surface_bg": "#FFFEFA",
        "ink": "#201F1D",
        "secondary_ink": "#595750",
        "line_color": "#D8D4CA",
        "accent": "#C4452C",
        "accent_secondary": "#6D7066",
        "accent_ink": "#FFFFFF",
        "accent_text": "#A33722",
        "card_treatment": "minimal_hairline",
        "headline_treatment": "swiss_rule",
        "heading_weight": 700,
        "default_transition": "wipe_reveal",
        "caption_style": copy_text_preset_token(TEXT_STYLE_PRESETS["editorial_callout"]),
    },
    "vox_editorial": {
        "preset_id": "vox_editorial",
        "theme": "light",
        "backdrop_style": "editorial_paper",
        "canvas_bg": "#F7F0E6",
        "surface_bg": "#FFF9F1",
        "ink": "#281E20",
        "secondary_ink": "#665459",
        "line_color": "#CDB9AD",
        "accent": "#F7D375",
        "accent_secondary": "#903D51",
        "accent_ink": "#181315",
        "accent_text": "#773549",
        "card_treatment": "editorial_rule",
        "headline_treatment": "highlight_tape",
        "heading_weight": 900,
        "default_transition": "wipe_reveal",
        "caption_style": copy_text_preset_token(TEXT_STYLE_PRESETS["vox_label"]),
    },
    "kinetic_anime": {
        "preset_id": "kinetic_anime",
        "theme": "dark",
        "backdrop_style": "kinetic_diagonal",
        "canvas_bg": "#111220",
        "surface_bg": "#202132",
        "ink": "#FAFAFF",
        "secondary_ink": "#C2C4D8",
        "line_color": "#434659",
        "accent": "#C7F63D",
        "accent_secondary": "#A190FF",
        "accent_ink": "#171B12",
        "accent_text": "#D8F887",
        "card_treatment": "brutal_offset",
        "headline_treatment": "outlined_impact",
        "heading_weight": 900,
        "default_transition": "whip_pan",
        "caption_style": copy_text_preset_token(TEXT_STYLE_PRESETS["bold_impact"]),
    },
}

# Discovery & creative guidance metadata (never enters video-spec or content_digest).
STYLE_PRESET_CATALOG: dict[StylePresetId, dict[str, Any]] = {
    "institutional_dark": {
        "id": "institutional_dark",
        "name": "Institutional Dark",
        "desc": "Deep obsidian canvas with soft glass cards, teal-cyan accents, and restrained authority for flagship tech, research, and executive product films.",
        "visual_signature": "dark ambient_mesh, 22px soft glass cards, 700 weight clean headings, crossfade transitions",
        "default_transition": "crossfade",
        "bgm_mood": "Composed tech / restrained pulse",
        "sfx_palette": ["sub_swell", "deep_hit", "velvet_pass", "metric_chime", "callout_ping", "studio_air"],
    },
    "swiss_paper": {
        "id": "swiss_paper",
        "name": "Swiss Paper",
        "desc": "International Typographic Style on crisp alabaster coordinate grid with razor 1.5px hairlines, zero drop shadows, and vermilion accents.",
        "visual_signature": "light architectural_grid, 6px hairline cards, 700 weight swiss_rule headings, wipe_reveal transitions",
        "default_transition": "wipe_reveal",
        "bgm_mood": "Clean minimal / low intrusion",
        "sfx_palette": ["velvet_pass", "select_tick", "soft_pop", "callout_ping", "title_bloom"],
    },
    "vox_editorial": {
        "id": "vox_editorial",
        "name": "Vox Editorial",
        "desc": "Warm newsprint paper with 900 Black display headlines, left-to-right highlighter tape sweeps, 2px ink borders with hard print shadows, and compact dark editorial captions.",
        "visual_signature": "light editorial_paper, 4px ink-bordered cards with 4px hard shadow, 900 weight highlight_tape headings, wipe_reveal transitions",
        "default_transition": "wipe_reveal",
        "bgm_mood": "Curious narrative / crisp groove",
        "sfx_palette": ["page_turn", "soft_pop", "callout_ping", "velvet_pass", "confirm_chime", "metric_chime"],
    },
    "kinetic_anime": {
        "id": "kinetic_anime",
        "name": "Kinetic Anime",
        "desc": "High-energy dark poster aesthetic with 900 Black impact type, neon magenta & cyan accents, brutal 6px accent offset shadows, and diagonal kinetic scanlines.",
        "visual_signature": "dark kinetic_diagonal, 2px sharp brutal_offset cards, 900 weight outlined_impact headings, whip_pan transitions",
        "default_transition": "whip_pan",
        "bgm_mood": "High-energy beat / punchy impact",
        "sfx_palette": ["swoosh_cut", "kinetic_thud", "shimmer_lift", "stinger", "sub_drop", "toggle_on"],
    },
}

_THEME_BASES: dict[Literal["dark", "light"], dict[str, str]] = {
    "dark": {
        "canvas_bg": "#0A0F16",
        "surface_bg": "#141E28",
        "ink": "#F4F7FA",
        "secondary_ink": "#B8C7D4",
        "line_color": "#2D3F4F",
    },
    "light": {
        "canvas_bg": "#F6F5F0",
        "surface_bg": "#FFFFFF",
        "ink": "#111820",
        "secondary_ink": "#455360",
        "line_color": "#CBD3DA",
    },
}


def _parse_hex(hex_color: str) -> tuple[int, int, int]:
    clean = hex_color.lstrip("#")
    return int(clean[0:2], 16), int(clean[2:4], 16), int(clean[4:6], 16)


def _round_half_up(value: float) -> int:
    """Match JS Math.round for non-negative color channels."""
    return max(0, min(255, math.floor(value + 0.5)))


def _to_hex(r: int, g: int, b: int) -> str:
    return f"#{r:02X}{g:02X}{b:02X}"


def relative_luminance(hex_color: str) -> float:
    """W3C WCAG 2.x relative luminance."""
    r, g, b = _parse_hex(hex_color)
    channels = []
    for raw in (r, g, b):
        c = raw / 255.0
        channels.append(c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4)
    return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]


def contrast_ratio(hex_a: str, hex_b: str) -> float:
    """W3C WCAG 2.x contrast ratio in [1, 21]."""
    lum_a = relative_luminance(hex_a)
    lum_b = relative_luminance(hex_b)
    hi = max(lum_a, lum_b)
    lo = min(lum_a, lum_b)
    return (hi + 0.05) / (lo + 0.05)


def mix_hex(hex_a: str, hex_b: str, t: float) -> str:
    r1, g1, b1 = _parse_hex(hex_a)
    r2, g2, b2 = _parse_hex(hex_b)
    return _to_hex(
        _round_half_up(r1 + (r2 - r1) * t),
        _round_half_up(g1 + (g2 - g1) * t),
        _round_half_up(b1 + (b2 - b1) * t),
    )


def pick_contrast_ink(
    bg_hex: str,
    *,
    dark_candidate: str = "#111820",
    light_candidate: str = "#FFFFFF",
) -> str:
    c_dark = contrast_ratio(bg_hex, dark_candidate)
    c_light = contrast_ratio(bg_hex, light_candidate)
    return dark_candidate if c_dark >= c_light else light_candidate


def ensure_contrast_text(
    fg_hex: str,
    canvas_bg: str,
    surface_bg: str,
    *,
    dark_surface: bool,
    min_ratio: float = 4.5,
    dark_ink: str = "#111820",
) -> str:
    """Adjust an arbitrary accent hex until contrast >= min_ratio on both canvas and surface."""
    base = fg_hex.upper()
    if contrast_ratio(base, canvas_bg) >= min_ratio and contrast_ratio(base, surface_bg) >= min_ratio:
        return base
    target = "#FFFFFF" if dark_surface else dark_ink
    for step in range(1, 21):
        candidate = mix_hex(base, target, step / 20.0)
        if (
            contrast_ratio(candidate, canvas_bg) >= min_ratio
            and contrast_ratio(candidate, surface_bg) >= min_ratio
        ):
            return candidate
    return target


def _custom_tokens(style: CompositionStyle) -> ResolvedStyleTokens:
    canvas = (style.canvas_bg or _THEME_BASES[style.theme or "dark"]["canvas_bg"]).upper()
    ink = pick_contrast_ink(canvas, dark_candidate="#000000")
    dark = ink == "#FFFFFF"
    theme = style.theme or ("dark" if dark else "light")
    base = _THEME_BASES["dark" if dark else "light"]
    # Keep both surfaces on the same side of the WCAG black/white crossover.
    surface = mix_hex(canvas, "#000000" if dark else "#FFFFFF", 0.08) if style.canvas_bg else base["surface_bg"]
    accent = (style.accent_color or base["secondary_ink"]).upper()

    def readable(color: str) -> str:
        return ensure_contrast_text(color, canvas, surface, dark_surface=dark, dark_ink="#000000")

    caption = copy_text_preset_token(TEXT_STYLE_PRESETS["minimal_ink"])
    caption["color"] = readable(base["ink"])
    caption["secondary_line_opacity"] = 1.0
    return {
        "preset_id": "custom", "theme": theme, "backdrop_style": style.backdrop_style or "clean",
        "canvas_bg": canvas, "surface_bg": surface, "ink": caption["color"],
        "secondary_ink": readable(base["secondary_ink"]), "line_color": mix_hex(canvas, ink, 0.20),
        "accent": accent, "accent_secondary": mix_hex(accent, ink, 0.25),
        "accent_ink": pick_contrast_ink(accent, dark_candidate="#000000"), "accent_text": readable(accent),
        "card_treatment": "minimal_hairline", "headline_treatment": "clean", "heading_weight": 700,
        "default_transition": "crossfade", "caption_style": caption,
    }


def resolve_style_tokens(style: CompositionStyle) -> ResolvedStyleTokens:
    """Deterministically expand a CompositionStyle into closed render tokens."""
    if style.preset_id == "custom":
        return _custom_tokens(style)
    preset = STYLE_PRESETS[style.preset_id]
    tokens: ResolvedStyleTokens = {
        **preset,
        "caption_style": copy_text_preset_token(preset["caption_style"]),
    }

    theme_changed = style.theme is not None and style.theme != preset["theme"]
    if theme_changed and style.theme is not None:
        base = _THEME_BASES[style.theme]
        tokens["theme"] = style.theme
        tokens["canvas_bg"] = base["canvas_bg"]
        tokens["surface_bg"] = base["surface_bg"]
        tokens["ink"] = base["ink"]
        tokens["secondary_ink"] = base["secondary_ink"]
        tokens["line_color"] = base["line_color"]
        if tokens["caption_style"]["background"] is None:
            preserved_weight = tokens["caption_style"]["weight"]
            fallback_id = "cinema_clean" if style.theme == "dark" else "editorial_callout"
            tokens["caption_style"] = copy_text_preset_token(TEXT_STYLE_PRESETS[fallback_id])
            tokens["caption_style"]["weight"] = preserved_weight

    if style.canvas_bg is not None:
        custom_bg = style.canvas_bg.upper()
        custom_dark = relative_luminance(custom_bg) < 0.35
        target_theme: Literal["dark", "light"] = "dark" if custom_dark else "light"
        if target_theme != tokens["theme"]:
            base = _THEME_BASES[target_theme]
            tokens["theme"] = target_theme
            tokens["ink"] = base["ink"]
            tokens["secondary_ink"] = base["secondary_ink"]
            if tokens["caption_style"]["background"] is None:
                preserved_weight = tokens["caption_style"]["weight"]
                fallback_id = "cinema_clean" if target_theme == "dark" else "editorial_callout"
                tokens["caption_style"] = copy_text_preset_token(TEXT_STYLE_PRESETS[fallback_id])
                tokens["caption_style"]["weight"] = preserved_weight
            theme_changed = True
        tokens["canvas_bg"] = custom_bg
        if custom_dark:
            tokens["surface_bg"] = mix_hex(custom_bg, "#FFFFFF", 0.06)
            tokens["line_color"] = mix_hex(custom_bg, "#FFFFFF", 0.16)
        else:
            tokens["surface_bg"] = "#FFFFFF" if relative_luminance(custom_bg) < 0.96 else "#F1F5F9"
            tokens["line_color"] = mix_hex(custom_bg, "#111820", 0.16)

    if style.backdrop_style is not None:
        tokens["backdrop_style"] = style.backdrop_style

    is_dark = tokens["theme"] == "dark"
    if style.accent_color is not None:
        accent = style.accent_color.upper()
        tokens["accent"] = accent
        tokens["accent_ink"] = pick_contrast_ink(accent)
        tokens["accent_text"] = ensure_contrast_text(
            accent,
            tokens["canvas_bg"],
            tokens["surface_bg"],
            dark_surface=is_dark,
            min_ratio=4.5,
        )
    elif theme_changed or style.canvas_bg is not None:
        tokens["accent_text"] = ensure_contrast_text(
            tokens["accent"],
            tokens["canvas_bg"],
            tokens["surface_bg"],
            dark_surface=is_dark,
            min_ratio=4.5,
        )

    return tokens
