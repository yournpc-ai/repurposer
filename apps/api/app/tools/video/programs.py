"""Audited, deterministic drawings on the visual timeline."""
from __future__ import annotations

import hashlib
from uuid import UUID
from typing import Literal

import httpx
from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.config import settings
from app.editing.canvas import CanvasBoxArg
from app.editing.schemas import BlendMode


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


class ProgramArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")

    clip_id: str | None = Field(
        default=None,
        min_length=1,
        max_length=64,
        exclude_if=lambda v: v is None,
        description="Existing ProgramObject clip_id to update in place (preserves track order, masks, color grade, and adjacent transitions).",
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
    asset_ids: list[UUID] | None = Field(default=None, max_length=24, exclude_if=lambda v: v is None,
                                        description="Fixed image snapshot IDs available as ctx.assets[id] (URL) and ctx.assetMeta[id] ({url, width, height, image}).")
    video_slots: list[ProgramVideoSlotArg] | None = Field(
        default=None,
        max_length=6,
        exclude_if=lambda v: v is None,
        description="Named video snapshot slots mounted frame-exact as ctx.videos[name] ({url, width, height, source, currentTime}) and <div data-video-slot='name'> in HTML.",
    )
    layer: Literal["main", "above_main", "below_captions", "top"] | None = Field(
        default=None,
        exclude_if=lambda v: v is None,
        description="Visual track layer for a program clip (defaults to 'main').",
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
        "Unified HTML stage: export function render(ctx). ctx.root and ctx.el are always a fresh empty <div> (position:relative;overflow:hidden) — "
        "compose freely inside it using DOM + CSS/CSS 3D + offline Tailwind CSS v4 utilities & global @theme tokens "
        "(bg-bg, bg-surface, text-ink, text-muted, text-accent, text-accent-secondary, border-line, font-display, font-sans), "
        "inline <svg> (with ctx.libs.d3 / ctx.libs.rough), <canvas> 2D, and WebGL Three.js "
        "(ctx.libs.THREE, ctx.libs.RoomEnvironment, ctx.getThreeRenderer(canvas, opts?), ctx.createStudioEnv(renderer) — auto-loaded when referenced). "
        "ctx provides: localTime (fps-independent seconds), localDuration (seconds), localFrame (0..localDurationFrames-1), localDurationFrames, localProgress (0..1), "
        "plus global time, frame, durationFrames, progress, fps, and local layout width and height in px; "
        "state (persistent per-clip {} for caching <canvas>/WebGLRenderer/Shader/CanvasTexture/D3 layouts across frames) & onDispose(fn) (cleanup hook); "
        "theme ({background, accent, surface, text, muted, primaryFont, aspect}) & safeArea ({top, right, bottom, left} px); "
        "audio ({bpm, beats, onsets, words, rms(t?), speechActive(t?)}, auto-shifted to clip-local seconds); "
        "measureText(text, {font: 'Inter', size: 44, weight: 600, letterSpacing: 0}) -> {width, height, ascent, descent} in px; "
        "rand(seed?) & noise2D(x, y, seed?) (deterministic RNG/noise); "
        "assets (URL map), assetMeta ({url, width, height, image}), videos (named frame-synced video slots: ctx.videos[name] = {url, width, height, source, currentTime}; also auto-mounted into <div data-video-slot=\"name\">). "
        "ALWAYS prefer offline Tailwind CSS v4 utility classes + @theme tokens for static layout/typography, reserving inline style=\"...\" strictly for per-frame animated values. "
        "Build DOM/HTML unconditionally on each render(ctx) call (never guard DOM creation behind ctx.state; cache heavy WebGL canvases in ctx.state and re-append them to ctx.root). "
        "Audited with a real-Chrome smoke test on save (including rejecting blank/pitch-black <canvas> output). Never use Math.random/Date/performance/fetch; use ctx.rand()/ctx.noise2D() and ctx.localTime/ctx.localFrame. "
        "For springs, color interpolation, and multi-stage keyframes use ctx.spring(delaySec?, {stiffness, damping}?), ctx.mixColor(fromHex, toHex, p), and ctx.keyframes(times, values, {ease}?) (backed by Motion; full ctx.libs.motion available, no live animate()/RAF). "
        "Static imports supported: motion, roughjs, d3 (full D3 v7), three. Pass a fixed integer seed to roughjs so frames never flicker."
    ))


async def audited_program(args: ProgramArgs) -> dict:
    digest = hashlib.sha256(args.source.encode()).hexdigest()
    endpoint = settings.render_url.removesuffix("/render") + "/audit-program"
    from app.observability import trace_headers

    try:
        async with httpx.AsyncClient(timeout=10, trust_env=False) as client:
            response = await client.post(
                endpoint,
                json={"source": args.source},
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
