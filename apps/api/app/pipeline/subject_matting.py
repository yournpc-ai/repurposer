"""Local MODNet photographic portrait matting (Apache-2.0, including weights).

Upstream: https://github.com/ZHKKKe/MODNet#license
ONNX: https://huggingface.co/DavG25/modnet-pretrained-models/blob/903cc06311b3b12071edfa1b42b534e4a31c718a/models/modnet_photographic_portrait_matting.onnx
Provision this file on the worker and set MODNET_MODEL_PATH to its path.
"""

import asyncio
import hashlib
from collections.abc import Callable
from fractions import Fraction
from pathlib import Path
from threading import Event
from uuid import UUID, uuid5

import av
import cv2
import numpy as np
import onnxruntime as ort
from PIL import Image, ImageOps

from app.editing.timing import SOURCE_TIMEBASE

MODEL_SHA256 = "07c308cf0fc7e6e8b2065a12ed7fc07e1de8febb7dc7839d7b7f15dd66584df9"


def file_digest(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def _foreground(session, rgb: np.ndarray) -> np.ndarray:
    height, width = rgb.shape[:2]
    scale = min(1, 256 / max(width, height))
    size = tuple(max(32, round(n * scale / 32) * 32) for n in (width, height))
    small = cv2.resize(rgb, size, interpolation=cv2.INTER_AREA)
    tensor = small.transpose(2, 0, 1)[None].astype(np.float32) / 127.5 - 1
    matte = session.run(["output"], {"input": tensor})[0][0, 0]
    if not np.isfinite(matte).all():
        raise ValueError("The portrait model returned an invalid matte.")
    alpha = cv2.resize(matte.clip(0, 1), (width, height), interpolation=cv2.INTER_LINEAR)
    # Mixed boundary pixels contain the old background. Estimate edge colour from
    # nearby solid subject pixels, keeping straight RGB for browser compositing.
    weight = np.maximum(alpha - 0.8, 0)
    support = cv2.GaussianBlur(weight, (7, 7), 0)
    nearby = cv2.GaussianBlur(rgb * weight[..., None], (7, 7), 0)
    blend = ((support > 0.005) * (1 - alpha))[..., None]
    color = rgb * (1 - blend) + nearby / np.maximum(support[..., None], 1e-6) * blend
    return np.dstack((color, alpha * 255)).round().clip(0, 255).astype(np.uint8)


def _has_subject(rgba: np.ndarray) -> bool:
    alpha = rgba[:, :, 3]
    return np.count_nonzero(alpha >= 128) >= max(1, alpha.size // 1000)


def render_foreground(source: Path, output: Path, model: Path | None, stopped: Callable[[], bool]):
    if model is None or not model.is_file():
        raise ValueError("The local portrait model is unavailable on this worker.")
    weights = model.read_bytes()
    if hashlib.sha256(weights).hexdigest() != MODEL_SHA256:
        raise ValueError("The local portrait model failed its integrity check.")
    options = ort.SessionOptions()
    options.intra_op_num_threads = 4
    session = ort.InferenceSession(weights, options, providers=["CPUExecutionProvider"])

    if output.suffix == ".png":
        with Image.open(source) as image:
            if getattr(image, "n_frames", 1) != 1:
                raise ValueError("Choose a still portrait or a video for subject extraction.")
            original = np.asarray(ImageOps.exif_transpose(image).convert("RGBA"))
        rgba = _foreground(session, original[:, :, :3])
        rgba[:, :, 3] = np.minimum(original[:, :, 3], rgba[:, :, 3])
        if not _has_subject(rgba):
            raise ValueError("No clear portrait was detected. Choose a closer view of the person.")
        Image.fromarray(rgba).save(output)
        return rgba.shape[1], rgba.shape[0], None

    with av.open(str(source)) as container, av.open(str(output), "w", format="webm") as dest:
        dest.flags |= av.container.Flags.bitexact.value
        if not container.streams.video:
            raise ValueError("The source contains no decodable video stream.")
        video = container.streams.video[0]
        if video.metadata.get("ALPHA_MODE", video.metadata.get("alpha_mode")) == "1":
            raise ValueError("This video already has an alpha channel. Place it as a visual layer.")
        rate = video.average_rate or video.guessed_rate
        if not rate or rate <= 0:
            raise ValueError("This video has no measurable frame rate.")
        stream = dest.add_stream("libvpx-vp9", rate=rate)
        stream.pix_fmt = "yuva420p"
        stream.time_base = stream.codec_context.time_base = Fraction(1, 1000)
        stream.options = {
            "deadline": "realtime",
            "cpu-used": "6",
            "crf": "20",
            "lag-in-frames": "0",
            "auto-alt-ref": "0",
        }
        stream.codec_context.bit_rate = 0
        stream.codec_context.thread_count = 4
        first = previous = None
        detected = False
        for frame in container.decode(video):
            if stopped():
                raise InterruptedError("Portrait extraction stopped.")
            if frame.pts is None:
                raise ValueError("This video has a frame without a presentation timestamp.")
            timestamp = frame.pts * frame.time_base
            first = timestamp if first is None else first
            pts = int((timestamp - first) * 1000)
            if previous is not None and pts <= previous:
                raise ValueError("The video frame clock cannot be represented in WebM.")
            rgb = frame.to_ndarray(format="rgb24")
            aspect = video.sample_aspect_ratio
            if aspect and aspect != 1:
                rgb = cv2.resize(rgb, (max(1, round(frame.width * aspect)), frame.height))
            if frame.rotation % 360:
                if frame.rotation % 90:
                    raise ValueError("This video has an unsupported display rotation.")
                rgb = np.rot90(rgb, frame.rotation // 90)
            height, width = rgb.shape[:2]
            if previous is None:
                stream.width, stream.height = width, height
            elif (width, height) != (stream.width, stream.height):
                raise ValueError("The source changes dimensions during playback.")
            rgba = _foreground(session, rgb)
            detected = detected or _has_subject(rgba)
            out = av.VideoFrame.from_ndarray(rgba, format="rgba")
            out.pts, out.time_base = pts, stream.codec_context.time_base
            duration = frame.duration * frame.time_base if frame.duration else 1 / rate
            for packet in stream.encode(out):
                end = round((timestamp - first + duration) / packet.time_base)
                packet.duration = max(1, end - packet.pts)
                dest.mux(packet)
            previous = pts
        if previous is None:
            raise ValueError("The source contains no decodable video frames.")
        if not detected:
            raise ValueError("No clear portrait was detected. Choose a closer view of the person.")
        for packet in stream.encode():
            dest.mux(packet)
    with av.open(str(output)) as result:
        ticks = round(Fraction(result.duration, av.time_base) * SOURCE_TIMEBASE)
    return width, height, ticks


async def prepare_foreground(job, project, directory, lease_ended):
    from app.config import settings
    from app.editing.sources import snapshot_accessible_in_project
    from app.models.database import AsyncSessionLocal
    from app.models.tables import SourceSnapshot
    from app.providers import storage

    async with AsyncSessionLocal() as db:
        parent = await db.get(SourceSnapshot, UUID(job.request["parent_snapshot_id"]))
        if (
            not snapshot_accessible_in_project(
                parent, owner_id=project.user_id, project_id=project.id
            )
            or parent.digest != job.request["digest"]
            or parent.kind not in {"image", "video"}
        ):
            raise ValueError("The fixed portrait source is unavailable.")
    source = await storage.download_to_cache(parent.storage_key)
    if source is None or await asyncio.to_thread(file_digest, source) != parent.digest:
        raise ValueError("The portrait source bytes failed verification.")
    output = Path(directory) / ("foreground.png" if parent.kind == "image" else "foreground.webm")
    cancelled = Event()
    render = asyncio.create_task(
        asyncio.to_thread(
            render_foreground,
            source,
            output,
            settings.modnet_model_path,
            lambda: cancelled.is_set() or lease_ended(),
        )
    )
    try:
        width, height, ticks = await asyncio.shield(render)
    finally:
        cancelled.set()
        if not render.done():
            await asyncio.gather(render, return_exceptions=True)
    return output, await asyncio.to_thread(file_digest, output), width, height, ticks, parent


async def record_foreground(db, job, project, receipt, result):
    from app.editing.sources import register_snapshot
    from app.models.schemas import AssetStatus, AssetType
    from app.models.tables import Asset
    from app.providers import storage

    output, digest, width, height, ticks, parent = result
    asset_id = uuid5(job.id, "asset")
    key = storage.library_key(project.user_id, asset_id, digest + output.suffix)
    origin = {
        "kind": "extract_subject",
        "parent_snapshot_id": str(parent.id),
        "model_sha256": MODEL_SHA256,
    }
    media = {"width": width, "height": height, "has_audio": False, "has_alpha": True}
    zh = (project.language or "").startswith("zh")
    title = (parent.meta or {}).get("title") or ("人物" if zh else "Portrait")
    title = title[:230] + (" · 透明前景" if zh else " · Foreground")
    asset = Asset(
        id=asset_id,
        user_id=project.user_id,
        type=AssetType(parent.kind),
        title=title,
        file_url=key,
        duration_seconds=round(ticks / SOURCE_TIMEBASE) if ticks else None,
        processing_status=AssetStatus.COMPLETED,
        meta={"origin": origin, "content_sha256": digest, **media},
    )
    db.add(asset)
    await db.flush()
    snapshot = await register_snapshot(
        db,
        owner_id=project.user_id,
        asset=asset,
        kind=parent.kind,
        storage_key=key,
        digest=digest,
        duration_ticks=ticks,
        origin_project_id=project.id,
        identity=uuid5(asset_id, "foreground"),
        captured_at=asset.created_at,
        meta={"title": title, "origin": origin, **({"media": media} if ticks else media)},
    )
    # Reclaimed jobs may already have uploaded these bytes before a DB rollback.
    try:
        with output.open("rb") as file:
            await storage.save(
                key, file, "image/png" if ticks is None else "video/webm", create_only=True
            )
    except FileExistsError:
        fixed = await storage.download_to_temp(key)
        try:
            if fixed is None or await asyncio.to_thread(file_digest, fixed) != digest:
                raise ValueError("The stored foreground failed verification.") from None
        finally:
            if fixed is not None:
                fixed.unlink(missing_ok=True)
    receipt.content = (
        "透明人物前景已存入资产库。" if zh else "Saved the transparent foreground to your library."
    )
    receipt.intent = {
        **receipt.intent,
        "media_result": {
            "status": "available",
            "role": "foreground",
            "kind": parent.kind,
            "asset_id": str(asset.id),
            "snapshot_id": str(snapshot.id),
            "digest": digest,
            "parent_snapshot_id": str(parent.id),
            "dimensions": [width, height],
            "duration_seconds": ticks / SOURCE_TIMEBASE if ticks is not None else None,
            "has_alpha": True,
            "has_audio": False,
            "added_to_composition": False,
        },
    }
