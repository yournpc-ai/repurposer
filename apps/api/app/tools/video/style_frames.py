"""Render a single audited ProgramObject without creating an editable work."""

import base64
import hashlib
import io
from typing import Any, Literal
from uuid import UUID

import httpx
from PIL import Image
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.config import settings
from app.editing.fonts import FontId
from app.editing.revisions import resolve_subtitle_style
from app.editing.schemas import (
    CompositionContent,
    SubtitleCue,
    SubtitlePosition,
    SubtitleTrack,
    TextBackgroundMode,
    VersionSettings,
)
from app.editing.sources import snapshot_accessible_in_project
from app.editing.styles import CompositionStyle, resolve_style_tokens
from app.editing.text_presets import TextStylePresetId
from app.editing.video_spec import compile_video_spec
from app.models.schemas import MediaInput, MediaInputType, canonical_json_hash
from app.models.tables import SourceSnapshot
from app.observability import trace_headers
from app.pipeline.rendering import absolutize_video
from app.providers import storage
from app.tools.video.preparation import ensure_font_resources
from app.tools.video.preview import summarize_dom_telemetry
from app.tools.video.programs import PROGRAM_STAGE_MEDIUM_CONTRACT, ProgramArgs, audited_program


class StyleFrameSubtitleStyle(BaseModel):
    """Shared WYSIWYG SubtitleTrack preview styling (reuses set_subtitles' exact L1 engine)."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    preset_id: TextStylePresetId | None = Field(
        default=None,
        description="Subtitle preset matching set_subtitles ('clean', 'outline', 'yellow_pop', 'glass', 'subtitle_box', 'label_strip').",
    )
    font_id: FontId | None = Field(default=None, description="Optional subtitle font family ID.")
    font_size: int | None = Field(
        default=None,
        gt=0,
        le=120,
        description="Optional subtitle font size in canvas px; omit to auto-size cleanly for the canvas (~38–42px at 16:9 1080p, ~42–46px at 9:16).",
    )
    position: SubtitlePosition | None = Field(default=None, description="'bottom' (default, auto-clears portrait bottom-22% safe zone), 'center', or 'top'.")
    y_offset_px: float | None = Field(
        default=None,
        ge=-400.0,
        le=400.0,
        allow_inf_nan=False,
        description="Optional vertical nudge in px from the safe-zone anchor; omit or keep 0 unless nudging intentionally.",
    )
    color: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")
    highlight_color: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")
    weight: Literal[400, 500, 600, 700, 800, 900] | None = None
    line_height: float | None = Field(default=None, gt=0.8, le=2.5, allow_inf_nan=False)
    secondary_line_scale: float | None = Field(default=None, ge=0.4, le=1.0, allow_inf_nan=False)
    secondary_line_opacity: float | None = Field(default=None, ge=0.2, le=1.0, allow_inf_nan=False)
    background: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")
    background_mode: TextBackgroundMode | None = None
    background_opacity: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False)
    background_padding: tuple[float, float] | None = Field(
        default=None,
        description="[horizontal_px, vertical_px] padding (NOT CSS [vertical, horizontal] order); omit for preset default (e.g. [26, 12]).",
    )
    background_radius: float | None = Field(
        default=None,
        ge=0.0,
        le=999.0,
        allow_inf_nan=False,
        description="Backplate corner radius in px (matches set_subtitles; up to 999 for full pill).",
    )
    border_color: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")
    border_width: float | None = Field(default=None, ge=0.0, le=16.0, allow_inf_nan=False)


class StyleFrameArgs(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    width: int = Field(ge=320, le=1920)
    height: int = Field(ge=320, le=1920)
    at_seconds: float = Field(
        ge=0,
        allow_inf_nan=False,
        description="Approximate moment in the proposed film. Draw its posed frame at localTime=0.",
    )
    intent: str = Field(
        min_length=1,
        max_length=120,
        description=(
            "Short single-line caption in the user's conversation language "
            "(e.g. '00:05 · Opening hook & live card'). Never write multi-sentence "
            "layout notes or repeat chat prose."
        ),
    )
    source: str = Field(
        min_length=1,
        max_length=32768,
        description=(
            "Complete ES module exporting `export function render(ctx)` or `export async function render(ctx)` (same contract as insert_program; for studio 3D optics, prefer `export async function render(ctx)` with `ctx.libs.THREE_WEBGPU`, `await ctx.getWebGPURenderer`, `ctx.libs.TSL`, and `await renderer.renderAsync`), posed at t=0 with full production craft faithful to the chosen visual world (spatial depth & directional lighting for 3D/photographic scenes, or bold color-wheel tension, composition hierarchy & authentic medium texture for 2D/illustrated/graphic scenes; no large dead voids). Keep the four corners clean by default—do not add decorative corner badges, chapter/plate indices, or running eyebrow headers unless numbering is an integral part of the story subject itself. "
            + PROGRAM_STAGE_MEDIUM_CONTRACT + " "
            "Use ctx.width, height, root, theme {background, surface, ink, muted, accent, accentSecondary, toneCool, toneWarm, line}, libs {d3, rough, THREE, THREE_WEBGPU, TSL, RoundedBoxGeometry, EffectComposer, UnrealBloomPass, BokehPass, RoomEnvironment}, assets[id], assetMeta[id].image, models[id].clone(targetSize). "
            "On 9:16 portrait frames that will carry dialogue subtitles, keep the bottom ~22% free of footers or key labels; pass subtitle_lines + subtitle_style instead of hand-coding fake HTML subtitles in source. No network, timers, or Math.random."
        ),
    )
    asset_ids: list[UUID] = Field(
        default_factory=list,
        max_length=24,
        description=(
            "List only fixed image or 3D .glb model snapshot IDs actually referenced verbatim in source (via ctx.assets[id] or ctx.models[id]). "
            "Empty for an illustration."
        ),
    )
    style: CompositionStyle | None = Field(
        default=None,
        exclude_if=lambda v: v is None,
        description=(
            "Optional theme and palette for @theme tokens (bg-bg, bg-surface, text-ink, text-muted, text-accent, border-line). "
            "Choose theme, canvas_bg, and accent_color organically from the film's own visual world; omit to inherit look_id or the current composition style."
        ),
    )
    look_id: str | None = Field(
        default=None,
        min_length=1,
        max_length=64,
        exclude_if=lambda v: v is None,
        description=(
            "Optional curated look_id (from search_visual_looks / user's look choice) to automatically apply its "
            "L1 palette, ColorGrade/PostProcess optics, and default subtitle typography onto the rendered style frame."
        ),
    )
    subtitle_lines: list[str] | None = Field(
        default=None,
        min_length=1,
        max_length=2,
        exclude_if=lambda v: v is None,
        description=(
            "Optional WYSIWYG dialogue/bilingual subtitle preview rendered by the exact same L1 SubtitleTrack engine as set_subtitles "
            "(1 item for single-language, 2 items for bilingual [primary, translation]). "
            "Plain clean text with no inline color highlight is the default cinematic baseline; optional **keyword** emphasis is supported when a punchy style or a rare turning-point phrase truly calls for it—avoid highlighting every line. "
            "Use on spoken/narrated films so the user reviews real caption styling before production; omit for silent/captionless frames."
        ),
    )
    subtitle_style: StyleFrameSubtitleStyle | None = Field(
        default=None,
        exclude_if=lambda v: v is None,
        description="Optional SubtitleTrack style for subtitle_lines (same parameters as set_subtitles).",
    )

    @model_validator(mode="after")
    def check_assets(self):
        if len(set(self.asset_ids)) != len(self.asset_ids) or any(
            str(s) not in self.source for s in self.asset_ids
        ):
            raise ValueError("Use each listed image by its exact ID in the drawing.")
        if self.look_id is not None:
            from app.catalog.visual_looks import get_visual_look

            if get_visual_look(self.look_id) is None:
                raise ValueError(f"Unknown curated look_id '{self.look_id}'. Call search_visual_looks first.")
        return self


class StyleFrameItem(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    at_seconds: float = Field(
        ge=0,
        allow_inf_nan=False,
        description="Approximate moment in the proposed film (ascending across frames). Pose its frame at localTime=0.",
    )
    intent: str = Field(
        min_length=1,
        max_length=120,
        description=(
            "Short single-line caption in the user's conversation language "
            "(e.g. '00:05 · Opening hook & live card'). Never write multi-sentence "
            "layout notes or repeat chat prose."
        ),
    )
    source: str = Field(
        min_length=1,
        max_length=32768,
        description=(
            "Complete ES module exporting `export function render(ctx)` or `export async function render(ctx)` (same contract as insert_program; for studio 3D optics, prefer `export async function render(ctx)` with `ctx.libs.THREE_WEBGPU`, `await ctx.getWebGPURenderer`, `ctx.libs.TSL`, and `await renderer.renderAsync`), posed at t=0 with full production craft faithful to the chosen visual world (spatial depth & directional lighting for 3D/photographic scenes, or bold color-wheel tension, composition hierarchy & authentic medium texture for 2D/illustrated/graphic scenes; no large dead voids). Keep the four corners clean by default—do not add decorative corner badges, chapter/plate indices, or running eyebrow headers unless numbering is an integral part of the story subject itself. "
            + PROGRAM_STAGE_MEDIUM_CONTRACT + " "
            "Use ctx.width, height, root, theme {background, surface, ink, muted, accent, accentSecondary, toneCool, toneWarm, line}, libs {d3, rough, THREE, THREE_WEBGPU, TSL, RoundedBoxGeometry, EffectComposer, UnrealBloomPass, BokehPass, RoomEnvironment}, assets[id], assetMeta[id].image, models[id].clone(targetSize). "
            "On 9:16 portrait frames that will carry dialogue subtitles, keep the bottom ~22% free of footers or key labels; pass subtitle_lines + subtitle_style instead of hand-coding fake HTML subtitles in source. No network, timers, or Math.random."
        ),
    )
    asset_ids: list[UUID] = Field(
        default_factory=list,
        max_length=24,
        description=(
            "List only fixed image or 3D .glb model snapshot IDs actually referenced verbatim in source (via ctx.assets[id] or ctx.models[id]). "
            "Empty for an illustration."
        ),
    )
    style: CompositionStyle | None = Field(
        default=None,
        exclude_if=lambda v: v is None,
        description="Optional per-frame theme/palette override; omit to inherit the batch style or look_id.",
    )
    look_id: str | None = Field(
        default=None,
        min_length=1,
        max_length=64,
        exclude_if=lambda v: v is None,
        description="Optional per-frame curated look_id override; omit to inherit the batch look_id.",
    )
    subtitle_lines: list[str] | None = Field(
        default=None,
        min_length=1,
        max_length=2,
        exclude_if=lambda v: v is None,
        description=(
            "Optional WYSIWYG dialogue/bilingual subtitle preview rendered by the exact same L1 SubtitleTrack engine as set_subtitles "
            "(1 line single-language, or 2 lines bilingual [primary, translation]). Omit or pass [] on silent/breath frames. "
            "Default to clean unhighlighted text; optional **keyword** emphasis is only for energetic formats or rare turning-point phrases, not every frame."
        ),
    )

    @field_validator("subtitle_lines", mode="before")
    @classmethod
    def _normalize_empty_subtitle_lines(cls, v: Any) -> Any:
        if isinstance(v, list):
            cleaned = [str(item).strip() for item in v if item is not None and str(item).strip()]
            return cleaned or None
        return v
    subtitle_style: StyleFrameSubtitleStyle | None = Field(
        default=None,
        exclude_if=lambda v: v is None,
        description="Optional per-frame subtitle style override; omit to inherit batch subtitle_style.",
    )

    @model_validator(mode="after")
    def check_assets(self):
        if len(set(self.asset_ids)) != len(self.asset_ids) or any(
            str(s) not in self.source for s in self.asset_ids
        ):
            raise ValueError("Use each listed image by its exact ID in the drawing.")
        if self.look_id is not None:
            from app.catalog.visual_looks import get_visual_look

            if get_visual_look(self.look_id) is None:
                raise ValueError(f"Unknown curated look_id '{self.look_id}'. Call search_visual_looks first.")
        return self


class RenderStyleFramesArgs(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    width: int = Field(ge=320, le=1920)
    height: int = Field(ge=320, le=1920)
    style: CompositionStyle | None = Field(
        default=None,
        exclude_if=lambda v: v is None,
        description=(
            "Shared theme and palette for @theme tokens (bg-bg, bg-surface, text-ink, text-muted, text-accent, border-line). "
            "Choose theme, canvas_bg, and accent_color organically from the film's own visual world; omit to inherit look_id or the current composition style."
        ),
    )
    look_id: str | None = Field(
        default=None,
        min_length=1,
        max_length=64,
        exclude_if=lambda v: v is None,
        description=(
            "Optional curated look_id (from search_visual_looks or the user's chosen look card). "
            "When provided, automatically applies the Look's L1 palette, ColorGrade/PostProcess optics, and default subtitle typography across all frames in this batch."
        ),
    )
    subtitle_style: StyleFrameSubtitleStyle | None = Field(
        default=None,
        exclude_if=lambda v: v is None,
        description=(
            "Optional shared WYSIWYG SubtitleTrack style applied to any frame with subtitle_lines "
            "(uses the exact same L1 renderer and parameters as set_subtitles so approved captions match the final MP4 1:1)."
        ),
    )
    frames: list[StyleFrameItem] = Field(
        min_length=1,
        max_length=6,
        description=(
            "1 to 6 key moments in chronological ascending at_seconds order "
            "(typically 5 key moments across the film in one single call; or 1–2 for targeted redraws)."
        ),
    )

    def to_single_args(self) -> list["StyleFrameArgs"]:
        return [
            StyleFrameArgs(
                width=self.width,
                height=self.height,
                at_seconds=item.at_seconds,
                intent=item.intent,
                source=item.source,
                asset_ids=item.asset_ids,
                style=item.style if item.style is not None else self.style,
                look_id=item.look_id if item.look_id is not None else self.look_id,
                subtitle_lines=item.subtitle_lines,
                subtitle_style=item.subtitle_style if item.subtitle_style is not None else self.subtitle_style,
            )
            for item in self.frames
        ]


class StoredStyleFrame(StyleFrameArgs):
    """Read persisted drawings (including forward-compatible metadata fields) for digest checks."""

    model_config = ConfigDict(extra="allow", str_strip_whitespace=True)
    intent: str = Field(min_length=1, max_length=500)


class ReadStyleFrameArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    snapshot_id: UUID


async def fixed_images(db, project, ids):
    images = {}
    for sid in ids:
        row = await db.get(SourceSnapshot, sid, populate_existing=True)
        if not snapshot_accessible_in_project(
            row, owner_id=project.user_id, project_id=project.id, kind=("image", "model_3d")
        ) or (row.meta or {}).get("proposal_frame"):
            raise ValueError(
                "Use a project or library image or 3D model snapshot. Read proposal drawings separately."
            )
        images[sid] = {"kind": row.kind, "storage_key": row.storage_key, "digest": row.digest}
    return images


def drawing_digest(args, images):
    return canonical_json_hash(
        {
            "drawing": args.model_dump(mode="json"),
            "images": {str(k): v["digest"] for k, v in images.items()},
        }
    )


def inspect_png(data, args):
    """Fully decode before issuing a receipt. Bound the separate model observation."""
    with Image.open(io.BytesIO(data), formats=["PNG"]) as image:
        if image.size != (args.width, args.height) or image.is_animated:
            raise ValueError("The preview did not return the requested still size.")
        image.load()
        image.thumbnail((960, 960))
        rgb = image.convert("RGB")
        if all(low == high for low, high in rgb.getextrema()):
            raise ValueError("The rendered frame is blank. Redraw the proposed moment.")
        buffer = io.BytesIO()
        rgb.save(buffer, format="JPEG", quality=90)
        return MediaInput(
            type=MediaInputType.IMAGE,
            mime="image/jpeg",
            data_url="data:image/jpeg;base64," + base64.b64encode(buffer.getvalue()).decode(),
        )


def extract_style_frame_swatches(data: bytes) -> tuple[str | None, list[str] | None]:
    """Extract representative OKLab barcode_hex & dominant_hexes from a rendered style frame PNG."""
    import numpy as np

    from app.editing.affective_analysis import analyze_rgb_frame_oklab

    try:
        with Image.open(io.BytesIO(data), formats=["PNG"]) as image:
            rgb = image.convert("RGB")
            w, h = rgb.size
            long_edge = max(w, h)
            if long_edge > 192:
                scale = 192.0 / long_edge
                rgb = rgb.resize(
                    (max(2, round(w * scale)), max(2, round(h * scale))),
                    Image.Resampling.BILINEAR,
                )
            oklab = analyze_rgb_frame_oklab(np.asarray(rgb, dtype=np.uint8))
            barcode = oklab.get("barcode_hex")
            doms = oklab.get("dominant_hexes")
            return (
                str(barcode) if isinstance(barcode, str) else None,
                [str(c) for c in doms[:3]] if isinstance(doms, list) and doms else None,
            )
    except Exception:
        return None, None


def measure_style_frame_telemetry(data: bytes, dom_telemetry: dict | None) -> dict | None:
    """Merge deterministic L1 DOM telemetry with fast objective pixel coverage and OKLab color cues (non-empty findings only)."""
    import numpy as np

    from app.editing.affective_analysis import analyze_rgb_frame_oklab

    summary: dict = {}
    if isinstance(dom_telemetry, dict):
        rows = summarize_dom_telemetry([dom_telemetry])
        if rows:
            summary.update(rows[0])
        bc = dom_telemetry.get("canvas_text_block_count")
        xc = dom_telemetry.get("canvas_text_x_center")
        if (
            isinstance(bc, (int, float))
            and not isinstance(bc, bool)
            and int(bc) >= 4
            and isinstance(xc, (int, float))
            and not isinstance(xc, bool)
        ):
            summary["_layout_probe"] = {
                "blocks": int(bc),
                "x_center": round(float(xc), 3),
            }
    try:
        with Image.open(io.BytesIO(data), formats=["PNG"]) as image:
            small = image.convert("L").resize((96, 96))
            pixels = small.tobytes()
            if pixels:
                dark_ratio = sum(1 for v in pixels if v < 24) / len(pixels)
                if dark_ratio >= 0.60:
                    summary["dark_pixel_ratio"] = round(dark_ratio, 3)

            rgb = image.convert("RGB")
            w, h = rgb.size
            long_edge = max(w, h)
            if long_edge > 192:
                scale = 192.0 / long_edge
                rgb = rgb.resize(
                    (max(2, round(w * scale)), max(2, round(h * scale))),
                    Image.Resampling.BILINEAR,
                )
            oklab = analyze_rgb_frame_oklab(np.asarray(rgb, dtype=np.uint8))
            if float(oklab.get("oversaturated_ratio") or 0.0) > 0.14:
                summary["color_telemetry"] = {
                    "oversaturated_ratio": oklab["oversaturated_ratio"],
                    "dominant_hexes": oklab["dominant_hexes"],
                    "luma": oklab["luma"],
                    "warmth": oklab["warmth"],
                    "warnings": ["oversaturated_ai_slop"],
                }
    except Exception:
        pass
    return summary or None


async def render_png_with_telemetry(args, images, work_id, opening_id, *, style=None):
    audit = await audited_program(
        ProgramArgs(source=args.source, asset_ids=args.asset_ids)
    )
    from app.catalog.visual_looks import get_visual_look

    curated_look = get_visual_look(getattr(args, "look_id", None))
    effective_style = style if style is not None else args.style
    if effective_style is None and curated_look is not None:
        effective_style = curated_look.to_composition_style()
    settings_kwargs: dict = {"width": args.width, "height": args.height}
    if effective_style is not None:
        settings_kwargs["style"] = effective_style
        settings_kwargs["background"] = resolve_style_tokens(effective_style)["canvas_bg"]
    if curated_look is not None:
        look_grade = curated_look.recipe.optics.build_color_grade()
        if look_grade is not None:
            settings_kwargs["color_grade"] = look_grade
        look_pp = curated_look.recipe.optics.build_post_process()
        if look_pp is not None:
            settings_kwargs["post_process"] = look_pp
    settings_for_frame = VersionSettings(**settings_kwargs)
    subtitle_track: SubtitleTrack | None = None
    cleaned_sub_lines = [line.strip() for line in (args.subtitle_lines or []) if line and line.strip()]
    if cleaned_sub_lines:
        sub_cfg = args.subtitle_style
        default_sub_preset = curated_look.recipe.typography.subtitle_preset if curated_look else None
        default_sub_font = curated_look.recipe.typography.subtitle_font if curated_look else None
        resolved_sub_style = resolve_subtitle_style(
            settings_for_frame,
            preset_id=(sub_cfg.preset_id if sub_cfg and sub_cfg.preset_id is not None else default_sub_preset),
            font_id=(sub_cfg.font_id if sub_cfg and sub_cfg.font_id is not None else default_sub_font),
            font_size=sub_cfg.font_size if sub_cfg else None,
            position=sub_cfg.position if sub_cfg else None,
            y_offset_px=sub_cfg.y_offset_px if sub_cfg else None,
            color=sub_cfg.color if sub_cfg else None,
            highlight_color=sub_cfg.highlight_color if sub_cfg else None,
            weight=sub_cfg.weight if sub_cfg else None,
            line_height=sub_cfg.line_height if sub_cfg else None,
            secondary_line_scale=sub_cfg.secondary_line_scale if sub_cfg else None,
            secondary_line_opacity=sub_cfg.secondary_line_opacity if sub_cfg else None,
            background=sub_cfg.background if sub_cfg else None,
            background_mode=sub_cfg.background_mode if sub_cfg else None,
            background_opacity=sub_cfg.background_opacity if sub_cfg else None,
            background_padding=sub_cfg.background_padding if sub_cfg else None,
            background_radius=sub_cfg.background_radius if sub_cfg else None,
            border_color=sub_cfg.border_color if sub_cfg else None,
            border_width=sub_cfg.border_width if sub_cfg else None,
        )
        subtitle_track = SubtitleTrack(
            style=resolved_sub_style,
            cues=[
                SubtitleCue(
                    cue_id="sf_sub_0",
                    start_s=0.0,
                    end_s=1.0,
                    text="\n".join(cleaned_sub_lines),
                )
            ],
            render_mode="builtin",
        )
    content = CompositionContent.model_validate(
        {
            "settings": settings_for_frame,
            "sources": [
                {"snapshot_id": sid, "snapshot_digest": image["digest"]}
                for sid, image in images.items()
            ],
            "timeline": {
                "tracks": [
                    {
                        "track_id": "picture",
                        "kind": "visual",
                        "role": "main",
                        "order": 0,
                        "clips": [
                            {
                                "clip_id": "pose",
                                "range": {
                                    "start": 0,
                                    "end": round(settings_for_frame.timebase / 30),
                                },
                                "object": {
                                    "object_id": "drawing",
                                    "kind": "program",
                                    "source": args.source,
                                    **audit,
                                    "asset_ids": [str(sid) for sid in images],
                                    "layout": {
                                        "x": 0,
                                        "y": 0,
                                        "width": args.width,
                                        "height": args.height,
                                    },
                                },
                            }
                        ],
                    }
                ],
                **({"subtitles": subtitle_track.model_dump(mode="json")} if subtitle_track is not None else {}),
            },
        }
    )
    spec = compile_video_spec(
        content,
        images,
        composition_id=work_id,
        version_id=opening_id,
        content_digest=drawing_digest(args, images),
    )
    await ensure_font_resources({font["digest"] for font in spec["fonts"]})
    async with httpx.AsyncClient(timeout=60, trust_env=False) as client:
        response = await client.post(
            settings.render_url.removesuffix("/render") + "/preview-frames",
            json={
                "spec": absolutize_video(spec),
                "frames": [0],
                "max_dimension": 1920,
                "picture_only": True,
            },
            headers=trace_headers(),
        )
        status_code = getattr(response, "status_code", 200)
        if isinstance(status_code, int) and status_code >= 400:
            detail = getattr(response, "text", "").strip()[:400]
            try:
                body = response.json()
                if isinstance(body, dict) and body.get("error"):
                    detail = str(body["error"])
            except Exception:
                pass
            raise ValueError(f"Style frame render failed ({status_code}): {detail}")
        response.raise_for_status()
    (shot,) = response.json()["frames"]
    if shot["frame"] != 0:
        raise ValueError("Unexpected sample.")
    data = base64.b64decode(shot["png"], validate=True)
    if hashlib.sha256(data).hexdigest() in {v["digest"] for v in images.values()}:
        raise ValueError("Compose the shot instead of copying a source.")
    return data, shot.get("dom_telemetry")


async def render_png(args, images, work_id, opening_id, *, style=None):
    data, _ = await render_png_with_telemetry(args, images, work_id, opening_id, style=style)
    return data


async def png_bytes(snapshot):
    try:
        data = await storage.read(snapshot.storage_key)
        if hashlib.sha256(data).hexdigest() == snapshot.digest:
            return data
    except Exception as exc:
        raise ValueError("Frame storage is unavailable.") from exc
    raise ValueError("The frame bytes have changed.")


async def render_cover_frame(db, project, composition, version, opening_id, cover_frame) -> dict[str, str]:
    """Render an audited single-frame standalone cover PNG at the composition's exact canvas & theme."""
    from uuid import uuid5

    from sqlalchemy import select

    from app.editing.store import content_of

    content = content_of(version)
    comp_settings = content.settings
    images = await fixed_images(db, project, cover_frame.asset_ids)
    frame_args = StyleFrameArgs(
        width=comp_settings.width,
        height=comp_settings.height,
        at_seconds=0.0,
        intent="Cover poster frame",
        source=cover_frame.source,
        asset_ids=cover_frame.asset_ids,
    )
    png_data = await render_png(
        frame_args,
        images,
        composition.id,
        opening_id,
        style=comp_settings.style,
    )
    inspect_png(png_data, frame_args)
    digest = hashlib.sha256(png_data).hexdigest()
    key = f"{storage.get_project_output_dir(project.id, project.user_id)}/covers/cover-{digest[:16]}.png"
    if not await storage.exists(key):
        await storage.save(key, png_data, content_type="image/png")
    existing = await db.scalar(
        select(SourceSnapshot)
        .where(
            SourceSnapshot.owner_id == project.user_id,
            SourceSnapshot.origin_project_id == project.id,
            SourceSnapshot.digest == digest,
            SourceSnapshot.kind == "image",
        )
        .order_by(SourceSnapshot.id)
        .limit(1)
    )
    if existing is not None:
        snap = existing
        if not snap.storage_key:
            snap.storage_key = key
    else:
        snap_id = uuid5(composition.id, f"cover:{digest}")
        snap = await db.get(SourceSnapshot, snap_id)
        if snap is None:
            snap = SourceSnapshot(
                id=snap_id,
                owner_id=project.user_id,
                origin_project_id=project.id,
                kind="image",
                storage_key=key,
                digest=digest,
                meta={
                    "cover_frame": True,
                    "width": comp_settings.width,
                    "height": comp_settings.height,
                    "content_type": "image/png",
                },
            )
            db.add(snap)
            await db.flush()
    return {
        "snapshot_id": str(snap.id),
        "storage_key": snap.storage_key or key,
        "digest": digest,
    }
