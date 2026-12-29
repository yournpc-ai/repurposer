"""Audited, deterministic drawings on the visual timeline."""
from __future__ import annotations

import hashlib
from uuid import UUID
from typing import Literal

import httpx
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.config import settings
from app.editing.canvas import CanvasBoxArg
from app.editing.schemas import BlendMode, validate_template_vars_map


class ProgramVideoSlotArg(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(
        pattern=r"^[a-zA-Z0-9_-]{1,32}$",
        description="Slot identifier mounted as ctx.videos[name] and <div data-video-slot='name'> in HTML.",
    )
    source_id: UUID = Field(description="Fixed video snapshot ID accessible to this project.")
    start_seconds: float = Field(default=0.0, ge=0.0, allow_inf_nan=False, description="Trim start in source video seconds.")
    end_seconds: float | None = Field(default=None, gt=0.0, allow_inf_nan=False, description="Optional trim end in source video seconds.")
    playback_rate: float = Field(default=1.0, gt=0.0, le=8.0, allow_inf_nan=False, description="Playback speed multiplier (default 1.0).")
    loop: bool = Field(default=False, description="Loop the trimmed source range when the program outlasts it.")

    @model_validator(mode="after")
    def _ordered_bounds(self) -> ProgramVideoSlotArg:
        if self.end_seconds is not None and self.end_seconds <= self.start_seconds:
            raise ValueError("video slot end_seconds must exceed start_seconds")
        return self


PROGRAM_STAGE_MEDIUM_CONTRACT = (
    "Sandbox rendering APIs (combine freely per shot—no 2D/3D/footage quotas; any color-wheel palette & visual medium is first-class): "
    "(1) Unlimited 2D/2.5D graphic canvas: HTML + offline Tailwind CSS v4 utilities/@theme tokens (`bg-bg`, `bg-surface`, `text-ink`, `text-muted`, `text-accent`, `text-accent-secondary`, `text-tone-cool`, `bg-tone-cool`, `text-tone-warm`, `bg-tone-warm`, `border-line`, `font-display`, `font-sans`) + inline `<svg>` (arbitrary vector art, custom surface/texture SVG filters, `ctx.libs.d3`, `ctx.libs.rough`) + `<canvas>` 2D (brushes, pixel art, kinetic textures, and compositing with `search_stickers`/`extract_subject`). "
    "(2) Three.js WebGPU / TSL / Path Tracing runtime (auto-loaded when referenced; supports `async render(ctx)`): "
    "(a) **Studio WebGPU + TSL standard (default choice for 60fps optical/procedural 3D, glass refraction/caustics, dispersion, fine textures, and custom shaders at crisp native 1080p)**: write `export async function render(ctx)`, use `const THREE = ctx.libs.THREE_WEBGPU` (single namespace—never mix `THREE` and `THREE_WEBGPU`), `await ctx.getWebGPURenderer(canvas?, opts?)` (automatically uses hardware WebGPU on Metal/D3D12/Vulkan and falls back to deterministic WebGL2 on CPU-only environments), call `await renderer.renderAsync(scene, camera)` (or `await postProcessing.renderAsync()`), and `const TSL = ctx.libs.TSL` (exports full `three/tsl` shader nodes including `color`, `float`, `vec2`, `vec3`, `vec4`, `mix`, `pow`, `dot`, `max`, `min`, `sin`, `cos`, `smoothstep`, `normalize`, `uv`, `Fn`, `uniform`, `positionLocal`, `normalView`, `positionViewDirection`, `mx_noise_float`, plus post-processing `pass`, `bloom`, `dof`, `chromaticAberration`, `film`). Prefer `ctx.theme.toneCool`, `ctx.theme.toneWarm`, `ctx.theme.accent`, `ctx.theme.accentSecondary`, and `ctx.theme.background` in 3D lights/materials/Canvas/SVG so color stays unified with the film's OKLCH palette; "
    "(b) **Dual-mode physical path tracing + Intel OIDN denoising** (`ctx.createPathTracer(renderer, { samples: 16, maxBounces: 5, denoise: true })` then `await pt.render(scene, camera)`): use ONLY for matte/diffuse studio global-illumination contact shadows (wood joinery, architectural clay, tabletop products) with classic `MeshStandardMaterial`/`MeshPhysicalMaterial`—NEVER pass custom TSL `NodeMaterial` shaders to `WebGPUPathTracer`, and note that multi-frame video export automatically runs path tracing at `0.5x` internal resolution (`<= 6 spp`, `<= 3 bounces`, OIDN denoised) for speed, so any scene needing razor-sharp 1080p thin edges, crisp glass refraction/dispersion, or glowing caustics renders sharper and faster via (a) WebGPU + TSL; use `pt.featherCanvas(canvas, { cx, cy, rx, ry })` over a matching matte studio floor to blend soft contact shadows into surrounding HTML/SVG/D3 layers; "
    "(c) **Classic WebGL2 option**: `ctx.getThreeRenderer(canvas?, opts?) -> THREE.WebGLRenderer` with `ctx.libs.THREE` (`RoundedBoxGeometry`, `mergeGeometries`, `EffectComposer`, `RenderPass`, `UnrealBloomPass` [on light backgrounds set threshold >= 1.0], `BokehPass`, `OutputPass`, `ShaderPass`, `GLTFLoader`); "
    "(d) **Unified HDR studio environment**: `ctx.createStudioEnv(renderer, 'neutral_studio' | 'soft_daylight' | 'high_contrast_rim' | 'warm_tungsten') -> THREE.Texture` (equirectangular HDR DataTexture on WebGPURenderer—compatible with both raster PBR and path tracing); "
    "(e) `.glb` models from `search_3d_models` (passed in `asset_ids`): `ctx.models[snapshotId].clone(targetSize)` returns a unit-scaled, X/Z-centered mesh resting on y=0 with shadows enabled. "
    "(3) Recommended layout & alignment craft: prefer CSS Flexbox (`flex items-center justify-center`) and CSS Grid for crisp centering and balanced UI cards/pills/callouts, `ctx.libs.d3` scales/arcs/lines or explicit SVG `viewBox` for geometric precision, and real `.glb` models (`search_3d_models`) or image/video plates (`generate_image`/`generate_video`) when staging physical subjects."
)


class ProgramArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")

    clip_id: str | None = Field(
        default=None,
        min_length=1,
        max_length=64,
        exclude_if=lambda v: v is None,
        description="Optional semantic clip_id when creating (usable in the same turn by set_mask/set_transition/animate_object/parent_clip_id), or an existing ProgramObject clip_id to update in place.",
    )
    scene_id: str | None = Field(default=None, min_length=1, max_length=64, description="Optional timing shortcut from inspect_timeline.")
    start_seconds: float | None = Field(default=None, exclude_if=lambda v: v is None, ge=0, allow_inf_nan=False, description="Clip start in seconds. Provide both times when creating, or use a scene_id for its exact window.")
    end_seconds: float | None = Field(default=None, exclude_if=lambda v: v is None, gt=0, allow_inf_nan=False, description="End of the drawing.")
    layout: CanvasBoxArg | None = Field(
        default=None,
        exclude_if=lambda v: v is None,
        description="Optional local canvas box in px or '%' (defaults to full canvas). Use a local box for self-contained HTML/CSS UI cards, callouts, or gauges so users can click and move them directly.",
    )
    parent_clip_id: str | None = Field(
        default=None,
        min_length=1,
        max_length=64,
        exclude_if=lambda v: v is None,
        description="Optional visual clip_id whose animated transform this program follows.",
    )
    label: str | None = Field(
        default=None,
        min_length=1,
        max_length=120,
        exclude_if=lambda v: v is None,
        description="Optional short human-readable title for this graphic/scene in the video breakdown (e.g. 'Opening price curve').",
    )
    asset_ids: list[UUID] | None = Field(
        default=None,
        max_length=24,
        exclude_if=lambda v: v is None,
        description="Fixed image or 3D .glb model snapshot IDs available as ctx.assets[id] / ctx.assetMeta[id] (images) and ctx.models[id] ({scene, size, clone(targetSize)}) (.glb models from search_3d_models). Optional when UUIDs appear in source (auto-bound by L1).",
    )
    video_slots: list[ProgramVideoSlotArg] | None = Field(
        default=None,
        max_length=6,
        exclude_if=lambda v: v is None,
        description="Named video snapshot slots mounted frame-exact as ctx.videos[name] ({url, width, height, source, currentTime}) and <div data-video-slot='name'> in HTML.",
    )
    template_vars: dict[str, str] | None = Field(
        default=None,
        exclude_if=lambda v: v is None,
        description="Optional declarative text slots exposed read-only as ctx.vars[key] (max 32 keys, ASCII identifier keys, <=1000 chars each). Automatically extracted as swappable text slots when this composition is saved as a CompositionTemplate.",
    )
    layer: Literal["main", "overlay", "above_main", "below_captions", "top"] | None = Field(
        default=None,
        exclude_if=lambda v: v is None,
        description="Visual track layer for a program clip (defaults to 'main'; use 'overlay' or 'above_main' above continuous footage).",
    )
    blend_mode: BlendMode | None = Field(
        default=None,
        exclude_if=lambda v: v is None,
        description="CSS mix-blend-mode for a program clip.",
    )
    opacity: float | None = Field(
        default=None,
        ge=0.0,
        le=1.0,
        allow_inf_nan=False,
        exclude_if=lambda v: v is None,
        description="Clip opacity for a program clip.",
    )
    post_process_bypass: bool | None = Field(
        default=None,
        exclude_if=lambda v: v is None,
        description="Set true to place this ProgramObject on the HUD stage immune to global bloom, grain, paper texture, and vignette.",
    )
    source: str = Field(min_length=1, max_length=524288, description=(
        "Unified HTML stage: export function render(ctx). ctx.root/ctx.el is a fresh <div> (position:relative;overflow:hidden). "
        + PROGRAM_STAGE_MEDIUM_CONTRACT + " "
        "On 9:16 portrait scenes with dialogue subtitles, leave the bottom ~22% clear of footers/key labels for set_subtitles. "
        "Keep the four corners clean by default—do not add decorative corner badges, chapter/plate indices, or running eyebrow headers unless numbering is an integral part of the story subject itself. "
        "ctx provides: localTime, localDuration, localFrame, localDurationFrames, localProgress (0..1), global time/frame/durationFrames/progress/fps, width, height; "
        "state (persistent {} for caching WebGLRenderer/CanvasTexture/D3 layouts) & onDispose(fn); "
        "theme ({background, accent, accentSecondary, surface, text, muted, line, toneCool, toneWarm, primaryFont, aspect}), safeArea ({top, right, bottom, left} px), subtitles ({active, cues, style, renderMode}); "
        "audio ({bpm, beats, onsets, words, rms(t?), speechActive(t?)}, clip-local); "
        "measureText(text, {font, size, weight, letterSpacing}) -> {width, height, ascent, descent}; "
        "rand(seed?), noise2D(x, y, seed?), spring(delaySec?, {stiffness, damping}?), mixColor(fromHex, toHex, p), keyframes(times, values, {ease}?), libs.motion (no live animate/RAF); "
        "assets (URL map), assetMeta ({url, width, height, image}), models (ctx.models[id] = {url, scene, size, clone(targetSize)} for .glb snapshots from search_3d_models), videos (ctx.videos[name] = {url, width, height, source, currentTime}, auto-mounted into <div data-video-slot=\"name\">), vars (read-only ctx.vars[key] map from template_vars for zero-rewrite template copy). "
        "Build DOM unconditionally every render(ctx) call (cache heavy WebGL canvases in ctx.state and re-append to ctx.root). "
        "Real-Chrome smoke-tested on save (rejects blank/pitch-black <canvas>). No Math.random/Date/performance/fetch. Static imports: motion, roughjs (fixed integer seed), d3, three, three/tsl, three/webgpu, three/addons/*."
    ))

    @field_validator("template_vars")
    @classmethod
    def _validate_template_vars(cls, value: dict[str, str] | None) -> dict[str, str] | None:
        if value is None:
            return None
        return validate_template_vars_map(value)


async def audited_program(args: ProgramArgs) -> dict:
    digest = hashlib.sha256(args.source.encode()).hexdigest()
    endpoint = settings.render_url.removesuffix("/render") + "/audit-program"
    from app.observability import trace_headers

    body: dict[str, object] = {"source": args.source}
    if args.template_vars:
        body["template_vars"] = dict(args.template_vars)
    try:
        async with httpx.AsyncClient(timeout=10, trust_env=False) as client:
            response = await client.post(
                endpoint,
                json=body,
                headers=trace_headers(),
            )
            if response.status_code == 422:
                raise ValueError(f"Program audit rejected the drawing: {response.json()['error']}")
            response.raise_for_status()
    except httpx.HTTPError as exc:
        raise ValueError("The program audit service is unavailable.") from exc
    payload = response.json()
    if payload.get("sha256") != digest:
        raise ValueError("Program audit digest mismatch.")
    return {"sha256": digest}
