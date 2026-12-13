"""Project media uploads. No dispatch to the asset analysis queue."""

import asyncio
import hashlib
import io
from typing import Literal
from uuid import UUID, uuid5

from PIL import Image
from pydantic import BaseModel, Field
from sqlalchemy import func, select

from app.editing.store import EditingError, PermissionDenied, RequestMismatch
from app.models.schemas import AssetStatus, AssetType
from app.models.tables import Asset, SourceSnapshot
from app.providers import storage
from app.tools.video.preparation import (
    snapshot_audio_asset,
    snapshot_image_asset,
    snapshot_video_asset,
)

KEY_PREFIX = "rookie_dft_u_"
PRESIGN = "rookie_create_image_upload"
REGISTER = "rookie_register_draft_image"
MAX_BYTES = 12 * 1024 * 1024
MAX_PIXELS = 24_000_000
MIME = {"png": "image/png", "jpeg": "image/jpeg", "webp": "image/webp"}


class Upload(BaseModel, extra="forbid"):
    request_id: UUID
    format: Literal["png", "jpeg", "webp"]


class Register(Upload):
    title: str = Field(min_length=1, max_length=180)
    sha256: str = Field(pattern="^[0-9a-f]{64}$")


INPUTS = {PRESIGN: Upload, REGISTER: Register}
TOOLS = [
    {
        "name": name,
        "inputSchema": INPUTS[name].model_json_schema(),
        "description": description,
        "annotations": {"destructiveHint": False, "idempotentHint": True},
    }
    for name, description in (
        (
            PRESIGN,
            "For a user-selected screenshot only (12 MiB, 24 MP maximum). "
            "Use a new UUID per image. PUT bytes with returned headers only, no bearer. "
            "Keep signed URL private. Then register with same UUID and format.",
        ),
        (
            REGISTER,
            "Freeze a previously uploaded screenshot with its lowercase SHA-256. "
            "Return image_id for draft tools. Identical retries reuse it. "
            "No background understanding, model or credit usage.",
        ),
    )
]


MEDIA_PRESIGN = "rookie_create_media_upload"
MEDIA_REGISTER = "rookie_register_media"
MEDIA_MIME = {
    **MIME,
    "jpg": "image/jpeg",
    "mp4": "video/mp4",
    "mov": "video/quicktime",
    "webm": "video/webm",
    "m4v": "video/mp4",
    "wav": "audio/wav",
    "m4a": "audio/mp4",
    "mp3": "audio/mpeg",
    "flac": "audio/flac",
    "aac": "audio/aac",
    "ogg": "audio/ogg",
}


class MediaUpload(Upload):
    format: Literal[*MEDIA_MIME]


class MediaRegister(Register):
    format: Literal[*MEDIA_MIME]


MEDIA_INPUTS = {MEDIA_PRESIGN: MediaUpload, MEDIA_REGISTER: MediaRegister}
MEDIA_TOOLS = [
    dict(
        name=name,
        description=description,
        inputSchema=MEDIA_INPUTS[name].model_json_schema(),
        annotations={"destructiveHint": False, "idempotentHint": True},
    )
    for name, description in (
        (
            MEDIA_PRESIGN,
            (
                "Request a direct image, audio or video upload. New UUID per file. PUT original "
                "bytes using returned headers only, no bearer. Then call rookie_register_media."
            ),
        ),
        (
            MEDIA_REGISTER,
            (
                "Freeze the uploaded file using the same UUID, format and original SHA-256. "
                "Returns source_id. No transcription, model, background processing or credits."
            ),
        ),
    )
]


async def freeze(db, asset, owner):
    if asset.type == AssetType.VIDEO:
        return await snapshot_video_asset(db, asset, owner_id=owner, allow_transcription=False)
    if asset.type == AssetType.AUDIO:
        return await snapshot_audio_asset(db, asset, owner_id=owner)
    if asset.type == AssetType.IMAGE:
        return await snapshot_image_asset(db, asset, owner_id=owner)
    raise EditingError("Unsupported media type")


def _check_image(data, fmt, digest):
    if len(data) > MAX_BYTES or hashlib.sha256(data).hexdigest() != digest:
        raise EditingError("Check image size and SHA-256")
    try:
        with Image.open(io.BytesIO(data), formats=[fmt.upper()]) as image:
            if image.width * image.height > MAX_PIXELS or getattr(image, "is_animated", False):
                raise EditingError("Expected a still image up to 24 MP")
            image.load()
    except EditingError:
        raise
    except (OSError, Image.DecompressionBombError, SyntaxError, ValueError) as exc:
        raise EditingError("Invalid screenshot for requested format") from exc


async def upload(db, owner, project, key_id, args):
    native = isinstance(args, (MediaUpload, MediaRegister))
    namespace = f"media:{project}:" if native else "image:"
    asset_id = uuid5(key_id, namespace + str(args.request_id))
    prefix = storage.get_project_upload_dir(project, owner)
    path = f"{prefix}/draft-{asset_id}.{args.format}"
    mime = MEDIA_MIME[args.format]
    kind = AssetType(mime.split("/")[0])
    if not isinstance(args, Register):
        url = await storage.presign_upload(path, content_type=mime, create_only=True)
        if not url:
            raise EditingError("Media upload unavailable")
        return dict(
            upload_url=url,
            headers={"Content-Type": mime, "If-None-Match": "*"},
            request_id=str(args.request_id),
            format=args.format,
        )

    await db.execute(select(func.pg_advisory_xact_lock(func.hashtextextended(str(asset_id), 0))))
    asset = await db.get(Asset, asset_id)
    if asset:
        if asset.user_id != owner or asset.project_id != project:
            raise PermissionDenied("Media unavailable")
        if (asset.file_url, asset.title, (asset.meta or {}).get("content_sha256")) != (
            path,
            args.title,
            args.sha256,
        ):
            raise RequestMismatch("Media registration changed")
        snapshot = await db.scalar(
            select(SourceSnapshot).where(
                SourceSnapshot.asset_id == asset.id,
                SourceSnapshot.kind == kind.value,
                SourceSnapshot.owner_id == owner,
                SourceSnapshot.origin_project_id == project,
                SourceSnapshot.digest == args.sha256,
            )
        )
        if snapshot is None:
            raise EditingError("Registered media unavailable")
    else:
        size = await storage.size(path)
        if not size or (not native and size > MAX_BYTES):
            raise EditingError(
                "Missing upload" if native else "Missing upload or image exceeds 12 MiB"
            )
        if not native:
            data = await storage.read(path)
            await asyncio.to_thread(_check_image, data, args.format, args.sha256)
        asset = Asset(
            id=asset_id,
            user_id=owner,
            project_id=project,
            type=kind,
            file_url=path,
            title=args.title,
            processing_status=AssetStatus.COMPLETED,
            meta={"content_sha256": args.sha256, "skip_background_understanding": True},
        )
        db.add(asset)
        await db.flush()
        try:
            snapshot = (
                await freeze(db, asset, owner)
                if native
                else await snapshot_image_asset(db, asset, owner_id=owner, data=data)
            )
        except (IndexError, OSError, ValueError) as exc:
            raise EditingError("Invalid uploaded media") from exc
        if snapshot.digest != args.sha256:
            raise EditingError("Upload digest mismatch")
        if kind == AssetType.IMAGE:
            asset.meta = {
                **asset.meta,
                "width": snapshot.meta["width"],
                "height": snapshot.meta["height"],
            }
    result = dict(
        **(
            {"source_id": str(snapshot.id), "kind": kind.value}
            if native
            else {"image_id": str(snapshot.id)}
        ),
        asset_id=str(asset_id),
        sha256=snapshot.digest,
        background_understanding=False,
    )
    await db.commit()
    return result
