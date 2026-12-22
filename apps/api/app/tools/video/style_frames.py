"""Render a single audited ProgramObject without creating an editable work."""

import base64
import hashlib
import io
from uuid import UUID

import httpx
from PIL import Image
from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.config import settings
from app.editing.schemas import CompositionContent, VersionSettings
from app.editing.sources import snapshot_accessible_in_project
from app.editing.styles import CompositionStyle, resolve_style_tokens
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
    source: str = Field(
        min_length=1,
        max_length=32768,
        description=(
            "Self-contained insert_program export function render(ctx). Pose at t=0. "
            "Use ctx.width, height, root, ctx2d, libs {d3, rough}, assets[id] URL or assetMeta[id].image. "
            "For HTML styling, prefer offline Tailwind CSS v4 utilities + @theme tokens (bg-bg, bg-surface, text-ink, text-muted, text-accent, border-line, font-display, font-sans; e.g. class=\"relative w-full h-full bg-bg text-ink font-sans p-16 flex flex-col justify-between\") paired with the style field. "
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
    style: CompositionStyle | None = Field(
        default=None,
        exclude_if=lambda v: v is None,
        description=(
            "Optional theme/palette for @theme tokens (bg-bg, bg-surface, text-ink, text-muted, text-accent, border-line) "
            "when posing a light/warm/branded HTML or SVG style frame (e.g. {theme: 'light', canvas_bg: '#F7F1E3', accent_color: '#C84B31'}). "
            "Omit to inherit the current composition style or dark default."
        ),
    )

    @model_validator(mode="after")
    def check_assets(self):
        if len(set(self.asset_ids)) != len(self.asset_ids) or any(
            str(s) not in self.source for s in self.asset_ids
        ):
            raise ValueError("Use each listed image by its exact ID in the drawing.")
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
            "Self-contained insert_program export function render(ctx). Pose at t=0. "
            "Keep each style frame crisp and concise. "
            "Use ctx.width, height, root, ctx2d, libs {d3, rough, THREE, RoomEnvironment}, "
            "ctx.getThreeRenderer(), ctx.createStudioEnv(renderer), assets[id] URL or assetMeta[id].image. "
            "For HTML styling, prefer offline Tailwind CSS v4 utilities + @theme tokens (bg-bg, bg-surface, text-ink, text-muted, text-accent, border-line, font-display, font-sans). "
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
    style: CompositionStyle | None = Field(
        default=None,
        exclude_if=lambda v: v is None,
        description="Optional per-frame theme/palette override; omit to inherit the batch style.",
    )

    @model_validator(mode="after")
    def check_assets(self):
        if len(set(self.asset_ids)) != len(self.asset_ids) or any(
            str(s) not in self.source for s in self.asset_ids
        ):
            raise ValueError("Use each listed image by its exact ID in the drawing.")
        return self


class RenderStyleFramesArgs(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    width: int = Field(ge=320, le=1920)
    height: int = Field(ge=320, le=1920)
    style: CompositionStyle | None = Field(
        default=None,
        exclude_if=lambda v: v is None,
        description=(
            "Shared theme/palette for @theme tokens (bg-bg, bg-surface, text-ink, text-muted, text-accent, border-line) "
            "(e.g. {theme: 'light', canvas_bg: '#F7F1E3', accent_color: '#C84B31'}). "
            "Omit to inherit the current composition style or dark default."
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


async def render_png(args, images, work_id, opening_id, *, style=None):
    audit = await audited_program(
        ProgramArgs(source=args.source, asset_ids=args.asset_ids)
    )
    effective_style = style if style is not None else args.style
    settings_kwargs = {"width": args.width, "height": args.height}
    if effective_style is not None:
        settings_kwargs["style"] = effective_style
        settings_kwargs["background"] = resolve_style_tokens(effective_style)["canvas_bg"]
    settings_for_frame = VersionSettings(**settings_kwargs)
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


async def render_cover_frame(db, project, composition, version, opening_id, cover_frame) -> dict[str, str]:
    """Render an audited single-frame editorial cover PNG at the composition's exact canvas & theme."""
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
