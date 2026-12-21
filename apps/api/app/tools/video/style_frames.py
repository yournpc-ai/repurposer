"""Render a single audited ProgramObject without creating an editable work."""

import base64
import hashlib
import io
from typing import Literal
from uuid import UUID

import httpx
from PIL import Image
from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.config import settings
from app.editing.schemas import CompositionContent, VersionSettings
from app.editing.sources import snapshot_accessible_in_project
from app.editing.video_spec import compile_video_spec
from app.models.schemas import MediaInput, MediaInputType, canonical_json_hash
from app.models.tables import SourceSnapshot
from app.observability import trace_headers
from app.pipeline.rendering import absolutize_video
from app.providers import storage
from app.tools.video.preparation import ensure_font_resources
from app.tools.video.programs import ProgramArgs, audited_program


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
    kind: Literal["html", "svg", "canvas2d", "webgl"]
    source: str = Field(
        min_length=1,
        max_length=32768,
        description=(
            "Self-contained insert_program export function render(ctx). Pose at t=0. "
            "Use ctx.width, height, root, ctx2d, assets[id] URL or assetMeta[id].image. "
            "No network, timers or random."
        ),
    )
    asset_ids: list[UUID] = Field(
        default_factory=list,
        max_length=24,
        description=(
            "List only fixed image snapshot IDs actually referenced verbatim in source. "
            "Empty for an illustration."
        ),
    )

    @model_validator(mode="after")
    def check_assets(self):
        if len(set(self.asset_ids)) != len(self.asset_ids) or any(
            str(s) not in self.source for s in self.asset_ids
        ):
            raise ValueError("Use each listed image by its exact ID in the drawing.")
        return self


class StoredStyleFrame(StyleFrameArgs):
    """Read older drawings with their original caption intact for digest checks."""

    intent: str = Field(min_length=1, max_length=500)


class ReadStyleFrameArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    snapshot_id: UUID


async def fixed_images(db, project, ids):
    images = {}
    for sid in ids:
        row = await db.get(SourceSnapshot, sid, populate_existing=True)
        if not snapshot_accessible_in_project(
            row, owner_id=project.user_id, project_id=project.id, kind="image"
        ) or (row.meta or {}).get("proposal_frame"):
            raise ValueError(
                "Use a project or library image. Read proposal drawings separately."
            )
        images[sid] = {"kind": "image", "storage_key": row.storage_key, "digest": row.digest}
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


async def render_png(args, images, work_id, opening_id):
    audit = await audited_program(
        ProgramArgs(kind=args.kind, source=args.source, asset_ids=args.asset_ids)
    )
    settings_for_frame = VersionSettings(width=args.width, height=args.height)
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
                                    "program_kind": args.kind,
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
                ]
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
    async with httpx.AsyncClient(timeout=30, trust_env=False) as client:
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
        response.raise_for_status()
    (shot,) = response.json()["frames"]
    if shot["frame"] != 0:
        raise ValueError("Unexpected sample.")
    data = base64.b64decode(shot["png"], validate=True)
    if hashlib.sha256(data).hexdigest() in {v["digest"] for v in images.values()}:
        raise ValueError("Compose the shot instead of copying a source.")
    return data


async def png_bytes(snapshot):
    try:
        data = await storage.read(snapshot.storage_key)
        if hashlib.sha256(data).hexdigest() == snapshot.digest:
            return data
    except Exception as exc:
        raise ValueError("Frame storage is unavailable.") from exc
    raise ValueError("The frame bytes have changed.")
