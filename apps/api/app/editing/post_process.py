"""Orthogonal camera optics & physical substrate Post-Processing Stack.

Zero new SQL tables: ``PostProcessStack`` persists inside
``CompositionVersion.settings.post_process``.

Strictly orthogonal to ``ColorGrade`` (color/tone LUTs): changing a color grade
never overwrites optical bloom, anamorphic streaks, grain, or surface substrate,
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


class PostProcessStack(BaseModel):
    """Deterministic composition-wide optical & physical substrate post-processing volume."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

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


def normalize_post_process_fields(fields: dict[str, Any]) -> dict[str, Any]:
    """Ensure surface_texture and surface_opacity stay mutually coherent."""
    out = dict(fields)
    texture = out.get("surface_texture")
    if texture == "none":
        out["surface_opacity"] = 0.0
    elif texture is not None and not out.get("surface_opacity"):
        out["surface_opacity"] = 0.18
    return out
