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
    "Medium physical strengths & limits (choose or combine freely per shot—no fixed quotas): "
    "(1) HTML + offline Tailwind CSS v4 utilities/@theme tokens (bg-bg, bg-surface, text-ink, text-muted, text-accent, text-accent-secondary, border-line, font-display, font-sans) + inline <svg> (ctx.libs.d3/rough) + <canvas> 2D: excels at crisp typography, cards, UI, diagrams, data charts, and rich 2D/2.5D editorial illustration; avoid hand-coding complex 3D polyhedron isometric projection math (easy back-face flips). "
    "(2) WebGL/TSL Three.js 3D Stage (auto-loaded when referenced; supports async render(ctx)): "
    "(a) Classic WebGLRenderer (`const renderer = ctx.getThreeRenderer(canvas?, opts?) -> THREE.WebGLRenderer`, `ctx.libs.THREE` incl. `THREE.ShaderMaterial`, `RoundedBoxGeometry`, `mergeGeometries`, `EffectComposer`, `RenderPass`, `UnrealBloomPass` [keep threshold >= 1.0 on bright backgrounds so only emissive accents glow], `BokehPass`, `OutputPass`, `ShaderPass`, `GLTFLoader`); "
    "(b) Modern TSL Node Shaders (`const THREE = ctx.libs.THREE_WEBGPU` — use `THREE_WEBGPU` as your single `THREE` namespace when using TSL, never mix `THREE` + `THREE_WEBGPU`; `const renderer = await ctx.getWebGPURenderer(canvas?, opts?)` pre-initialized with deterministic WebGL2 backend; `MeshPhysicalNodeMaterial`, `MeshStandardNodeMaterial`, `PostProcessing`; `ctx.libs.TSL` [`color`, `float`, `vec3`, `mix`, `pow`, `dot`, `mx_noise_float`, `positionLocal`, `normalView`, `positionViewDirection`, `pass`, `bloom`, `dof`, `chromaticAberration`, `film`]) for bespoke iridescent/translucent/fluid/volumetric shaders and node post-processing without fragile GLSL string bugs; "
    "(c) Studio lighting presets `scene.environment = ctx.createStudioEnv(renderer, 'studio' | 'warm_gallery' | 'obsidian_rim' | 'daylight_softbox') -> THREE.Texture`; "
    "(d) Real `.glb` 3D models fetched via `search_3d_models`, passed in `asset_ids`, and instantiated auto-normalized via `const obj = ctx.models[snapshotId].clone(targetSize)` (unit-scaled, centered X/Z, resting on y=0, shadows enabled). "
    "Excels at sculpted shader/PBR visuals, hard-surface/beveled geometry, real .glb props, dramatic lighting/bloom/DOF, and camera motion; never fake complex real-world objects with naked primitive spheres/cones when a real .glb model (search_3d_models) or photoreal pixel plate (generate_image/generate_video) fits better."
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
        "ctx provides: localTime, localDuration, localFrame, localDurationFrames, localProgress (0..1), global time/frame/durationFrames/progress/fps, width, height; "
        "state (persistent {} for caching WebGLRenderer/CanvasTexture/D3 layouts) & onDispose(fn); "
        "theme ({background, accent, surface, text, muted, primaryFont, aspect}), safeArea ({top, right, bottom, left} px), subtitles ({active, cues, style, renderMode}); "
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
