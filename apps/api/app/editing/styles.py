"""First-class orthogonal CompositionStyle & deterministic contrast token resolver.

Zero SQL tables: ``CompositionStyle`` persists in ``CompositionVersion.settings.style``.

Mirror contract: ``packages/video-spec/src/styles.ts`` implements the
exact same theme bases and W3C relative-luminance contrast algorithm.
"""

from __future__ import annotations

import math
from typing import Literal, TypedDict

from pydantic import BaseModel, ConfigDict, Field

from app.editing.text_presets import (
    TextStylePresetToken,
    resolve_text_preset_token,
)


class CompositionStyle(BaseModel):
    """Minimal serializable palette/theme declaration stored on VersionSettings."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    accent_color: str | None = Field(
        default=None, pattern=r"^#[0-9a-fA-F]{6}$", exclude_if=lambda v: v is None
    )
    canvas_bg: str | None = Field(
        default=None, pattern=r"^#[0-9a-fA-F]{6}$", exclude_if=lambda v: v is None
    )
    theme: Literal["dark", "light"] | None = Field(
        default=None, exclude_if=lambda v: v is None
    )


class ResolvedStyleTokens(TypedDict):
    theme: Literal["dark", "light"]
    canvas_bg: str
    surface_bg: str
    ink: str
    secondary_ink: str
    line_color: str
    accent: str
    accent_secondary: str
    accent_ink: str
    accent_text: str
    caption_style: TextStylePresetToken


# Neutral monochrome fallbacks (mirrors packages/video-spec/src/styles.ts).
_THEME_BASES: dict[Literal["dark", "light"], dict[str, str]] = {
    "dark": {
        "canvas_bg": "#0D0D0F",
        "surface_bg": "#18181C",
        "ink": "#F5F5F7",
        "secondary_ink": "#A1A1AA",
        "line_color": "#2E2E35",
    },
    "light": {
        "canvas_bg": "#FFFFFF",
        "surface_bg": "#F4F4F5",
        "ink": "#111113",
        "secondary_ink": "#52525B",
        "line_color": "#D4D4D8",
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
    dark_candidate: str = "#111113",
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
    dark_ink: str = "#111113",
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


def resolve_style_tokens(style: CompositionStyle) -> ResolvedStyleTokens:
    """Deterministically expand a CompositionStyle into closed render tokens."""
    canvas = (style.canvas_bg or _THEME_BASES[style.theme or "dark"]["canvas_bg"]).upper()
    ink = pick_contrast_ink(canvas, dark_candidate="#000000")
    dark = ink == "#FFFFFF"
    canvas_theme: Literal["dark", "light"] = "dark" if dark else "light"
    theme = style.theme or canvas_theme
    base = _THEME_BASES[canvas_theme]
    # Keep both surfaces on the same side of the WCAG black/white crossover.
    surface = mix_hex(canvas, "#000000" if dark else "#FFFFFF", 0.08) if style.canvas_bg else base["surface_bg"]
    accent = (style.accent_color or base["secondary_ink"]).upper()

    def readable(color: str) -> str:
        return ensure_contrast_text(color, canvas, surface, dark_surface=dark, dark_ink="#000000")

    caption = resolve_text_preset_token("clean", canvas_theme)
    caption["color"] = readable(caption["color"])
    return {
        "theme": theme,
        "canvas_bg": canvas,
        "surface_bg": surface,
        "ink": readable(base["ink"]),
        "secondary_ink": readable(base["secondary_ink"]),
        "line_color": mix_hex(canvas, ink, 0.20),
        "accent": accent,
        "accent_secondary": mix_hex(accent, ink, 0.25),
        "accent_ink": pick_contrast_ink(accent, dark_candidate="#000000"),
        "accent_text": readable(accent),
        "caption_style": caption,
    }
