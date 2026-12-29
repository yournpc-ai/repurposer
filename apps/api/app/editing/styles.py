"""First-class orthogonal CompositionStyle & deterministic OKLCH contrast token resolver.

Zero SQL tables: ``CompositionStyle`` persists in ``CompositionVersion.settings.style``.

Mirror contract: ``packages/video-spec/src/styles.ts`` implements the
exact same theme bases, Björn Ottosson OKLab/OKLCH perceptual math,
and W3C relative-luminance contrast algorithm.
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
    accent_secondary: str | None = Field(
        default=None, pattern=r"^#[0-9a-fA-F]{6}$", exclude_if=lambda v: v is None
    )
    canvas_bg: str | None = Field(
        default=None, pattern=r"^#[0-9a-fA-F]{6}$", exclude_if=lambda v: v is None
    )
    surface_bg: str | None = Field(
        default=None, pattern=r"^#[0-9a-fA-F]{6}$", exclude_if=lambda v: v is None
    )
    ink: str | None = Field(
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
    tone_cool: str
    tone_warm: str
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


def _clamp(value: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, value))


def _srgb_channel_to_linear(channel: int) -> float:
    c = channel / 255.0
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def _linear_to_srgb_channel(linear: float) -> int:
    c = _clamp(linear, 0.0, 1.0)
    srgb = 12.92 * c if c <= 0.0031308 else 1.055 * (c ** (1.0 / 2.4)) - 0.055
    return _round_half_up(srgb * 255.0)


def hex_to_oklab(hex_color: str) -> tuple[float, float, float]:
    """Convert sRGB hex to Björn Ottosson perceptual OKLab (L, a, b)."""
    r_raw, g_raw, b_raw = _parse_hex(hex_color)
    r = _srgb_channel_to_linear(r_raw)
    g = _srgb_channel_to_linear(g_raw)
    b = _srgb_channel_to_linear(b_raw)

    l_lin = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b
    m_lin = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b
    s_lin = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b

    l_ = math.cbrt(l_lin)
    m_ = math.cbrt(m_lin)
    s_ = math.cbrt(s_lin)

    L = 0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_
    a = 1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_
    b_ = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_
    return (L, a, b_)


def oklab_to_hex(L: float, a: float, b: float) -> str:
    """Convert perceptual OKLab (L, a, b) to gamut-clamped sRGB hex."""
    l_ = L + 0.3963377774 * a + 0.2158037573 * b
    m_ = L - 0.1055613458 * a - 0.0638541728 * b
    s_ = L - 0.0894841775 * a - 1.2914855480 * b

    l_lin = l_ * l_ * l_
    m_lin = m_ * m_ * m_
    s_lin = s_ * s_ * s_

    r = +4.0767416621 * l_lin - 3.3077115913 * m_lin + 0.2309699292 * s_lin
    g = -1.2684380046 * l_lin + 2.6097574011 * m_lin - 0.3413193965 * s_lin
    b_lin = -0.0041960863 * l_lin - 0.7034186147 * m_lin + 1.7076147010 * s_lin

    return _to_hex(
        _linear_to_srgb_channel(r),
        _linear_to_srgb_channel(g),
        _linear_to_srgb_channel(b_lin),
    )


def hex_to_oklch(hex_color: str) -> tuple[float, float, float]:
    """Convert sRGB hex to OKLCH (L in [0, 1], C >= 0, h in [0, 360))."""
    L, a, b = hex_to_oklab(hex_color)
    C = math.sqrt(a * a + b * b)
    h = 0.0 if C < 1e-7 else ((math.atan2(b, a) * 180.0) / math.pi + 360.0) % 360.0
    return (L, C, h)


def oklch_to_hex(L: float, C: float, h: float) -> str:
    """Convert OKLCH (L, C, h_deg) to gamut-clamped sRGB hex."""
    h_rad = (h * math.pi) / 180.0
    return oklab_to_hex(L, C * math.cos(h_rad), C * math.sin(h_rad))


def mix_oklab(hex_a: str, hex_b: str, t: float) -> str:
    """Perceptually interpolate two hex colors in OKLab space."""
    L1, a1, b1 = hex_to_oklab(hex_a)
    L2, a2, b2 = hex_to_oklab(hex_b)
    return oklab_to_hex(
        L1 + (L2 - L1) * t,
        a1 + (a2 - a1) * t,
        b1 + (b2 - b1) * t,
    )


def _lerp_hue(base_h: float, target_h: float, weight: float) -> float:
    """Pull base_h toward target_h along the shortest circular arc by weight in [0, 1]."""
    delta = ((target_h - base_h + 540.0) % 360.0) - 180.0
    return (base_h + delta * weight + 360.0) % 360.0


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
    """Deterministically expand a CompositionStyle into closed perceptual OKLCH render tokens."""
    canvas = (style.canvas_bg or _THEME_BASES[style.theme or "dark"]["canvas_bg"]).upper()
    dark = pick_contrast_ink(canvas, dark_candidate="#000000") == "#FFFFFF"
    canvas_theme: Literal["dark", "light"] = "dark" if dark else "light"
    theme = style.theme or canvas_theme
    base = _THEME_BASES[canvas_theme]

    canvas_L, canvas_C, canvas_h = hex_to_oklch(canvas)
    has_tint = False
    tint_h = 0.0
    if canvas_C >= 0.008:
        tint_h = canvas_h
        has_tint = True
    elif style.accent_color:
        _, accent_in_C, accent_in_h = hex_to_oklch(style.accent_color.upper())
        if accent_in_C >= 0.008:
            tint_h = accent_in_h
            has_tint = True

    if style.surface_bg:
        surface = style.surface_bg.upper()
    elif style.canvas_bg:
        surface_C = min(0.018, max(canvas_C * 0.85, 0.006 if has_tint else 0.0))
        surface_L = min(0.96, canvas_L + 0.045) if dark else max(0.06, canvas_L - 0.035)
        candidate_surface = oklch_to_hex(surface_L, surface_C, tint_h)
        extreme = "#FFFFFF" if dark else "#000000"
        if contrast_ratio(extreme, candidate_surface) < 4.5:
            safe_L = max(0.06, canvas_L - 0.045) if dark else min(0.96, canvas_L + 0.035)
            candidate_surface = oklch_to_hex(safe_L, surface_C, tint_h)
        surface = candidate_surface
    else:
        surface = base["surface_bg"]

    def readable(color: str) -> str:
        return ensure_contrast_text(color, canvas, surface, dark_surface=dark, dark_ink="#000000")

    if style.ink:
        resolved_ink = readable(style.ink)
    else:
        ink_L = 0.955 if dark else 0.175
        ink_C = (0.006 if dark else 0.010) if has_tint else 0.0
        resolved_ink = readable(oklch_to_hex(ink_L, ink_C, tint_h))

    sec_ink_L = 0.72 if dark else 0.44
    sec_ink_C = (0.012 if dark else 0.014) if has_tint else 0.0
    secondary_ink = readable(oklch_to_hex(sec_ink_L, sec_ink_C, tint_h))

    line_color = mix_oklab(canvas, resolved_ink, 0.18)

    accent = (style.accent_color or base["secondary_ink"]).upper()
    if style.accent_secondary:
        accent_secondary = style.accent_secondary.upper()
    else:
        accent_L, accent_C, accent_h = hex_to_oklch(accent)
        if accent_C >= 0.04:
            h_sec = (accent_h + 150.0) % 360.0
            c_sec = min(0.13, max(0.07, accent_C * 0.78))
            l_sec = _clamp(accent_L, 0.66, 0.78) if dark else _clamp(accent_L, 0.42, 0.56)
            accent_secondary = oklch_to_hex(l_sec, c_sec, h_sec)
        else:
            accent_secondary = mix_hex(accent, resolved_ink, 0.25)

    cool_h = _lerp_hue(220.0, tint_h, 0.15) if has_tint else 220.0
    warm_h = _lerp_hue(72.0, tint_h, 0.15) if has_tint else 72.0
    tone_cool = readable(oklch_to_hex(0.70 if dark else 0.46, 0.075 if dark else 0.085, cool_h))
    tone_warm = readable(oklch_to_hex(0.78 if dark else 0.50, 0.095 if dark else 0.105, warm_h))

    caption = resolve_text_preset_token("clean", canvas_theme)
    caption["color"] = readable(caption["color"])
    return {
        "theme": theme,
        "canvas_bg": canvas,
        "surface_bg": surface,
        "ink": resolved_ink,
        "secondary_ink": secondary_ink,
        "line_color": line_color,
        "accent": accent,
        "accent_secondary": accent_secondary,
        "accent_ink": pick_contrast_ink(accent, dark_candidate="#000000"),
        "accent_text": readable(accent),
        "tone_cool": tone_cool,
        "tone_warm": tone_warm,
        "caption_style": caption,
    }
