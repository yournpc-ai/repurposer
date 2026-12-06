"""Audited, deterministic drawings attached to one main scene."""
import hashlib
from uuid import UUID
from typing import Literal

import httpx
from pydantic import BaseModel, ConfigDict, Field

from app.config import settings


class SceneProgramArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")

    scene_id: str | None = Field(default=None, min_length=1, max_length=64, description="Scene from inspect_timeline. Omit for a single scene.")
    start_seconds: float | None = Field(default=None, exclude_if=lambda v: v is None, ge=0, allow_inf_nan=False, description="Identify a scene by its timeline position.")
    end_seconds: float | None = Field(default=None, exclude_if=lambda v: v is None, gt=0, allow_inf_nan=False, description="End of the drawing when placing it first on an empty timeline.")
    kind: Literal["html", "svg", "canvas2d", "webgl"]
    asset_ids: list[UUID] | None = Field(default=None, max_length=8, exclude_if=lambda v: v is None,
                                        description="Fixed image snapshot IDs available as ctx.assets[id].")
    source: str = Field(min_length=1, max_length=524288, description=(
        "Export function render(ctx). ctx provides: localFrame (0..localDurationFrames-1, scene-local), localDurationFrames, "
        "localProgress (0..1, scene-local — prefer these for scene animations!), plus global frame, durationFrames, progress, "
        "fps, width, height, assets, libs {motionMath, rough, d3, THREE (webgl only)}, el (DOM element), and ctx2d (CanvasRenderingContext2D for canvas2d). "
        "Note: for canvas2d, ctx.root === ctx.ctx2d (2D context) and ctx.canvas is the HTMLCanvasElement; for html/svg, ctx.root is the element; for webgl, ctx.root is the canvas. "
        "Audited with a 3-frame smoke test on save. Use deterministic frame-driven drawing (no Math.random/Date/performance/fetch) and seeded rough options. "
        "Static imports: @rookie/motion-math, roughjs, d3 (scale/shape/interpolate) and three (webgl)."
    ))


async def audited_program(args: SceneProgramArgs) -> dict:
    digest = hashlib.sha256(args.source.encode()).hexdigest()
    endpoint = settings.render_url.removesuffix("/render") + "/audit-scene-program"
    try:
        async with httpx.AsyncClient(timeout=10, trust_env=False) as client:
            response = await client.post(endpoint, json={"kind": args.kind, "source": args.source})
            if response.status_code == 422:
                raise ValueError(f"Scene program audit rejected the drawing: {response.json()['error']}")
            response.raise_for_status()
    except httpx.HTTPError as exc:
        raise ValueError("The scene program audit service is unavailable.") from exc
    if response.json() != {"sha256": digest}:
        raise ValueError("Scene program audit digest mismatch.")
    return {"scene_id": args.scene_id, "module": f"authored-{args.kind}",
            "params": {"source": args.source, **({"asset_ids": list(map(str, args.asset_ids))} if args.asset_ids else {})}, "sha256": digest}
