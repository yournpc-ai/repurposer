"""Audited, deterministic drawings attached to one main scene."""
import hashlib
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
    source: str = Field(min_length=1, max_length=16384, description=(
        "Export function draw(pen, frame, width, height). Coordinates are pixels. Use numeric const, "
        "+ - * / %, optionally import { speedGraph } from '@rookie/motion-math' (progress,x1,y1,x2,y2). "
        "Use pen.rect(x,y,w,h,color), circle(x,y,r,color), text(x,y,size,label,color), "
        "line(x1,y1,x2,y2,stroke,color) on SVG/Canvas. HTML supports rect/circle/text. "
        "WebGL uses pen.triangle(x1,y1,x2,y2,x3,y3,color) in draw order. Math.sin/cos/abs/min/max are available. Colors are literal #rrggbb. "
        "Each frame starts transparent. Put literal colors and labels directly in pen calls. "
        "Example: export function draw(pen,frame,width,height){const p=Math.min(1,frame/12);"
        "pen.rect(40,80,width*p,12,'#336699');} Up to 128 statements, no loops, DOM, URLs or timers."
    ))


async def audited_program(args: SceneProgramArgs) -> dict:
    digest = hashlib.sha256(args.source.encode()).hexdigest()
    endpoint = settings.render_url.removesuffix("/render") + "/audit-scene-program"
    try:
        async with httpx.AsyncClient(timeout=5, trust_env=False) as client:
            response = await client.post(endpoint, json={"kind": args.kind, "source": args.source})
            if response.status_code == 422:
                raise ValueError(f"Scene program audit rejected the drawing: {response.json()['error']}")
            response.raise_for_status()
    except httpx.HTTPError as exc:
        raise ValueError("The scene program audit service is unavailable.") from exc
    if response.json() != {"sha256": digest}:
        raise ValueError("Scene program audit digest mismatch.")
    return {"scene_id": args.scene_id, "module": f"authored-{args.kind}",
            "params": {"source": args.source}, "sha256": digest}
