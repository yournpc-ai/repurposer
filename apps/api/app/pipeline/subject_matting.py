"""Local ONNX foreground matting: MODNet portrait (Apache-2.0) + IS-Net general object (Apache-2.0).

Portrait upstream: https://github.com/ZHKKKe/MODNet#license
General object upstream: https://github.com/xuebinqin/DIS (isnet-general-use.onnx, Apache-2.0)
Provision these files on the worker and set MODNET_MODEL_PATH / OBJECT_MATTING_MODEL_PATH.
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
OBJECT_MODEL_SHA256 = "60920e99c45464f2ba57bee2ad08c919a52bbf852739e96947fbb4358c0d964a"


def file_digest(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def _decontaminate_rgba(rgb: np.ndarray, alpha: np.ndarray) -> np.ndarray:
    """Estimate foreground edge color from nearby solid pixels, keeping straight RGB."""
    weight = np.maximum(alpha - 0.8, 0)
    support = cv2.GaussianBlur(weight, (7, 7), 0)
    nearby = cv2.GaussianBlur(rgb * weight[..., None], (7, 7), 0)
    blend = ((support > 0.005) * (1 - alpha))[..., None]
    color = rgb * (1 - blend) + nearby / np.maximum(support[..., None], 1e-6) * blend
    return np.dstack((color, alpha * 255)).round().clip(0, 255).astype(np.uint8)


def _foreground(session, rgb: np.ndarray, *, max_side: int = 256) -> np.ndarray:
    height, width = rgb.shape[:2]
    scale = min(1, max_side / max(width, height))
    size = tuple(max(32, round(n * scale / 32) * 32) for n in (width, height))
    small = cv2.resize(rgb, size, interpolation=cv2.INTER_AREA)
    tensor = small.transpose(2, 0, 1)[None].astype(np.float32) / 127.5 - 1
    matte = session.run(["output"], {"input": tensor})[0][0, 0]
    if not np.isfinite(matte).all():
        raise ValueError("The portrait model returned an invalid matte.")
    alpha = cv2.resize(matte.clip(0, 1), (width, height), interpolation=cv2.INTER_LINEAR)
    return _decontaminate_rgba(rgb, alpha)


def _object_foreground(session, rgb: np.ndarray, *, input_size: int = 1024) -> np.ndarray:
    """Run DIS/IS-Net general salient object segmentation (handles products, props, animals, vehicles, people)."""
    height, width = rgb.shape[:2]
    resized = cv2.resize(rgb, (input_size, input_size), interpolation=cv2.INTER_LINEAR).astype(np.float32)
    tensor = (resized / 255.0 - 0.5).transpose(2, 0, 1)[None]
    input_name = session.get_inputs()[0].name
    output_name = session.get_outputs()[0].name
    matte = session.run([output_name], {input_name: tensor})[0][0, 0]
    if not np.isfinite(matte).all():
        raise ValueError("The object matting model returned an invalid matte.")
    lo, hi = float(matte.min()), float(matte.max())
    if hi > lo + 1e-6:
        matte = (matte - lo) / (hi - lo)
    alpha = cv2.resize(matte.clip(0, 1), (width, height), interpolation=cv2.INTER_LINEAR)
    return _decontaminate_rgba(rgb, alpha)


def _load_onnx_session(model_path: Path | None, expected_sha256: str, label: str):
    if model_path is None or not model_path.is_file():
        raise ValueError(f"The local {label} model is unavailable on this worker.")
    weights = model_path.read_bytes()
    if hashlib.sha256(weights).hexdigest() != expected_sha256:
        raise ValueError(f"The local {label} model failed its integrity check.")
    options = ort.SessionOptions()
    options.intra_op_num_threads = 4
    return ort.InferenceSession(weights, options, providers=["CPUExecutionProvider"])


def _has_subject(rgba: np.ndarray) -> bool:
    alpha = rgba[:, :, 3]
    return np.count_nonzero(alpha >= 128) >= max(1, alpha.size // 1000)


def _hex_to_rgb(hex_color: str) -> tuple[int, int, int]:
    cleaned = hex_color.lstrip("#")
    return (int(cleaned[0:2], 16), int(cleaned[2:4], 16), int(cleaned[4:6], 16))


def _style_foreground(
    rgba: np.ndarray,
    *,
    output_style: str = "alpha",
    silhouette_color: str = "#FFFFFF",
    outline_px: int = 0,
) -> np.ndarray:
    """Convert matted RGBA into a crisp solid silhouette and/or add a sticker outline."""
    out = rgba.copy()
    alpha = out[:, :, 3]
    if output_style == "silhouette":
        r, g, b = _hex_to_rgb(silhouette_color)
        out[:, :, 0] = r
        out[:, :, 1] = g
        out[:, :, 2] = b
    if outline_px > 0:
        r, g, b = _hex_to_rgb(silhouette_color)
        k = max(3, int(outline_px) * 2 + 1)
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))
        dilated = cv2.dilate(alpha, kernel)
        border_alpha = np.clip(dilated.astype(np.int16) - alpha.astype(np.int16), 0, 255).astype(np.uint8)
        if output_style == "silhouette":
            out[:, :, 3] = dilated
        else:
            # Composite crisp solid border behind the original matted foreground
            fg_a = alpha.astype(np.float32) / 255.0
            bd_a = border_alpha.astype(np.float32) / 255.0
            out_a = np.clip(fg_a + bd_a * (1.0 - fg_a), 0.0, 1.0)
            safe_a = np.maximum(out_a, 1e-6)
            for ch, val in enumerate((r, g, b)):
                fg_c = out[:, :, ch].astype(np.float32)
                out[:, :, ch] = np.clip(
                    (fg_c * fg_a + float(val) * bd_a * (1.0 - fg_a)) / safe_a, 0, 255
                ).astype(np.uint8)
            out[:, :, 3] = np.round(out_a * 255.0).astype(np.uint8)
    return out


def extract_video_frame_rgb(source: Path, at_seconds: float) -> np.ndarray:
    """Decode one exact display-oriented RGB frame from a local video file."""
    target = Fraction(str(max(0.0, float(at_seconds))))
    with av.open(str(source)) as container:
        if not container.streams.video:
            raise ValueError("The source contains no decodable video stream.")
        video = container.streams.video[0]
        origin = (video.start_time or 0) * video.time_base
        if target > 0 and video.time_base:
            try:
                container.seek(int((target + origin) / video.time_base), stream=video, backward=True)
            except av.error.FFmpegError:
                pass
        chosen = None
        for frame in container.decode(video):
            if frame.pts is None:
                continue
            rel = frame.pts * frame.time_base - origin
            chosen = frame
            if rel >= target:
                break
        if chosen is None:
            raise ValueError("No decodable frame found at the requested timestamp.")
        rgb = chosen.to_ndarray(format="rgb24")
        aspect = video.sample_aspect_ratio
        if aspect and aspect != 1:
            rgb = cv2.resize(rgb, (max(1, round(chosen.width * aspect)), chosen.height))
        if chosen.rotation % 360:
            if chosen.rotation % 90:
                raise ValueError("This video has an unsupported display rotation.")
            rgb = np.rot90(rgb, chosen.rotation // 90)
        return rgb


def _alpha_bbox_norm(rgba: np.ndarray, threshold: int = 16) -> tuple[float, float, float, float] | None:
    """Return normalized [x, y, w, h] bounding box of visible alpha pixels."""
    h, w = rgba.shape[:2]
    if h <= 0 or w <= 0:
        return None
    ys, xs = np.where(rgba[:, :, 3] > threshold)
    if xs.size == 0 or ys.size == 0:
        return None
    x0, x1 = int(xs.min()), int(xs.max()) + 1
    y0, y1 = int(ys.min()), int(ys.max()) + 1
    return (
        round(x0 / w, 4),
        round(y0 / h, 4),
        round((x1 - x0) / w, 4),
        round((y1 - y0) / h, 4),
    )


def _tight_crop_rgba(rgba: np.ndarray, *, margin_px: int = 24, threshold: int = 16) -> np.ndarray:
    """Crop RGBA array tightly to its visible alpha bounding box plus clean padding."""
    h, w = rgba.shape[:2]
    ys, xs = np.where(rgba[:, :, 3] > threshold)
    if xs.size == 0 or ys.size == 0:
        return rgba
    x0 = max(0, int(xs.min()) - margin_px)
    y0 = max(0, int(ys.min()) - margin_px)
    x1 = min(w, int(xs.max()) + 1 + margin_px)
    y1 = min(h, int(ys.max()) + 1 + margin_px)
    return rgba[y0:y1, x0:x1].copy()


def render_foreground(
    source: Path,
    output: Path,
    model: Path | None,
    stopped: Callable[[], bool],
    *,
    object_model: Path | None = None,
    subject_mode: str = "auto",
    start_seconds: float | None = None,
    end_seconds: float | None = None,
    at_seconds: float | None = None,
    output_style: str = "alpha",
    silhouette_color: str = "#FFFFFF",
    outline_px: int = 0,
    tight_crop: bool = False,
    meta_out: dict | None = None,
):
    if subject_mode not in {"auto", "portrait", "object"}:
        raise ValueError("subject_mode must be 'auto', 'portrait', or 'object'.")

    portrait_available = model is not None and model.is_file()
    object_available = object_model is not None and object_model.is_file()
    portrait_session = None
    object_session = None

    def get_portrait_session():
        nonlocal portrait_session
        if portrait_session is None:
            portrait_session = _load_onnx_session(model, MODEL_SHA256, "portrait")
        return portrait_session

    def get_object_session():
        nonlocal object_session
        if object_session is None:
            object_session = _load_onnx_session(object_model, OBJECT_MODEL_SHA256, "object matting")
        return object_session

    if subject_mode == "object":
        get_object_session()
    elif subject_mode == "portrait":
        get_portrait_session()
    else:
        if portrait_available:
            get_portrait_session()
        elif object_available:
            get_object_session()
        else:
            raise ValueError("The local portrait model is unavailable on this worker.")

    if output.suffix == ".png":
        if at_seconds is not None:
            rgb = extract_video_frame_rgb(source, at_seconds)
            orig_alpha = None
        else:
            if start_seconds is not None or end_seconds is not None:
                raise ValueError("start_seconds and end_seconds apply only to video sources.")
            with Image.open(source) as image:
                if getattr(image, "n_frames", 1) != 1:
                    raise ValueError("Choose a still image or a video for subject extraction.")
                original = np.asarray(ImageOps.exif_transpose(image).convert("RGBA"))
            rgb = original[:, :, :3]
            orig_alpha = original[:, :, 3]

        used_model = "modnet-portrait"
        used_sha = MODEL_SHA256
        if subject_mode == "object" or (subject_mode == "auto" and not portrait_available):
            rgba = _object_foreground(get_object_session(), rgb)
            used_model = "isnet-general"
            used_sha = OBJECT_MODEL_SHA256
        else:
            rgba = _foreground(get_portrait_session(), rgb, max_side=384)
            if subject_mode == "auto" and not _has_subject(rgba) and object_available:
                rgba = _object_foreground(get_object_session(), rgb)
                used_model = "isnet-general"
                used_sha = OBJECT_MODEL_SHA256

        if orig_alpha is not None:
            rgba[:, :, 3] = np.minimum(orig_alpha, rgba[:, :, 3])
        if not _has_subject(rgba):
            raise ValueError(
                "No clear subject was detected. Try subject_mode='object' for non-human items or choose a closer shot."
            )
        styled = _style_foreground(
            rgba, output_style=output_style, silhouette_color=silhouette_color, outline_px=outline_px
        )
        source_bbox = _alpha_bbox_norm(styled)
        if tight_crop:
            styled = _tight_crop_rgba(styled, margin_px=max(24, outline_px + 8))
        final_bbox = _alpha_bbox_norm(styled)
        if meta_out is not None:
            meta_out["matting_model"] = used_model
            meta_out["model_sha256"] = used_sha
            if final_bbox is not None:
                meta_out["subject_bbox"] = list(final_bbox)
            if tight_crop and source_bbox is not None:
                meta_out["source_subject_bbox"] = list(source_bbox)
                meta_out["tight_cropped"] = True
        Image.fromarray(styled).save(output)
        return styled.shape[1], styled.shape[0], None

    window_start = Fraction(str(start_seconds)) if start_seconds is not None else Fraction(0)
    window_end = Fraction(str(end_seconds)) if end_seconds is not None else None
    if window_end is not None and window_end <= window_start:
        raise ValueError("end_seconds must exceed start_seconds.")
    short_window = window_end is not None and (window_end - window_start) <= Fraction(12)
    matte_max_side = 384 if short_window else 256

    def _run_video_pass(use_object_model: bool) -> tuple[int, int, int, list[float] | None]:
        sess = get_object_session() if use_object_model else get_portrait_session()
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
            origin_ts = clip_first = previous = None
            detected = False
            union_bbox: list[float] | None = None
            width = height = 0
            for frame in container.decode(video):
                if stopped():
                    raise InterruptedError("Subject extraction stopped.")
                if frame.pts is None:
                    raise ValueError("This video has a frame without a presentation timestamp.")
                timestamp = frame.pts * frame.time_base
                origin_ts = timestamp if origin_ts is None else origin_ts
                rel_ts = timestamp - origin_ts
                if rel_ts < window_start:
                    continue
                if window_end is not None and rel_ts >= window_end:
                    break
                clip_first = timestamp if clip_first is None else clip_first
                pts = int((timestamp - clip_first) * 1000)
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
                rgba = (
                    _object_foreground(sess, rgb)
                    if use_object_model
                    else _foreground(sess, rgb, max_side=matte_max_side)
                )
                detected = detected or _has_subject(rgba)
                if output_style != "alpha" or outline_px > 0:
                    rgba = _style_foreground(
                        rgba, output_style=output_style, silhouette_color=silhouette_color, outline_px=outline_px
                    )
                if meta_out is not None:
                    fb = _alpha_bbox_norm(rgba)
                    if fb is not None:
                        if union_bbox is None:
                            union_bbox = [fb[0], fb[1], fb[0] + fb[2], fb[1] + fb[3]]
                        else:
                            union_bbox[0] = min(union_bbox[0], fb[0])
                            union_bbox[1] = min(union_bbox[1], fb[1])
                            union_bbox[2] = max(union_bbox[2], fb[0] + fb[2])
                            union_bbox[3] = max(union_bbox[3], fb[1] + fb[3])
                out = av.VideoFrame.from_ndarray(rgba, format="rgba")
                out.pts, out.time_base = pts, stream.codec_context.time_base
                duration = frame.duration * frame.time_base if frame.duration else 1 / rate
                for packet in stream.encode(out):
                    end = round((timestamp - clip_first + duration) / packet.time_base)
                    packet.duration = max(1, end - packet.pts)
                    dest.mux(packet)
                previous = pts
            if previous is None:
                raise ValueError("The selected source window contains no decodable video frames.")
            if not detected:
                raise LookupError("no_subject")
            for packet in stream.encode():
                dest.mux(packet)
        with av.open(str(output)) as result:
            ticks = round(Fraction(result.duration, av.time_base) * SOURCE_TIMEBASE)
        return width, height, ticks, union_bbox

    use_obj = subject_mode == "object" or (subject_mode == "auto" and not portrait_available)
    try:
        width, height, ticks, union_bbox = _run_video_pass(use_obj)
    except LookupError:
        if subject_mode == "auto" and not use_obj and object_available:
            use_obj = True
            try:
                width, height, ticks, union_bbox = _run_video_pass(True)
            except LookupError:
                raise ValueError("No clear subject was detected in the selected video window.") from None
        else:
            raise ValueError(
                "No clear subject was detected. Try subject_mode='object' for non-human items or choose a closer view."
            ) from None

    if meta_out is not None:
        meta_out["matting_model"] = "isnet-general" if use_obj else "modnet-portrait"
        meta_out["model_sha256"] = OBJECT_MODEL_SHA256 if use_obj else MODEL_SHA256
        if union_bbox is not None:
            meta_out["subject_bbox"] = [
                round(union_bbox[0], 4),
                round(union_bbox[1], 4),
                round(max(0.0, union_bbox[2] - union_bbox[0]), 4),
                round(max(0.0, union_bbox[3] - union_bbox[1]), 4),
            ]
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
    at_seconds = job.request.get("at_seconds")
    is_still_output = parent.kind == "image" or at_seconds is not None
    output = Path(directory) / ("foreground.png" if is_still_output else "foreground.webm")
    cancelled = Event()
    start_seconds = job.request.get("start_seconds")
    end_seconds = job.request.get("end_seconds")
    meta_out: dict = {}
    render_kwargs: dict = {
        "object_model": settings.object_matting_model_path,
        "subject_mode": job.request.get("subject_mode", "auto"),
        "output_style": job.request.get("output_style", "alpha"),
        "silhouette_color": job.request.get("silhouette_color", "#FFFFFF"),
        "outline_px": int(job.request.get("outline_px", 0) or 0),
        "tight_crop": bool(job.request.get("tight_crop", False)),
        "meta_out": meta_out,
    }
    if at_seconds is not None:
        render_kwargs["at_seconds"] = at_seconds
    elif start_seconds is not None or end_seconds is not None:
        render_kwargs["start_seconds"] = start_seconds
        render_kwargs["end_seconds"] = end_seconds
    render = asyncio.create_task(
        asyncio.to_thread(
            render_foreground,
            source,
            output,
            settings.modnet_model_path,
            lambda: cancelled.is_set() or lease_ended(),
            **render_kwargs,
        )
    )
    try:
        width, height, ticks = await asyncio.shield(render)
    finally:
        cancelled.set()
        if not render.done():
            await asyncio.gather(render, return_exceptions=True)
    return output, await asyncio.to_thread(file_digest, output), width, height, ticks, parent, meta_out


async def record_foreground(db, job, project, receipt, result):
    from app.editing.sources import register_snapshot
    from app.models.schemas import AssetStatus, AssetType
    from app.models.tables import Asset
    from app.providers import storage

    if len(result) == 7:
        output, digest, width, height, ticks, parent, fg_meta = result
    else:
        output, digest, width, height, ticks, parent = result
        fg_meta = {}
    asset_id = uuid5(job.id, "asset")
    key = storage.library_key(project.user_id, asset_id, digest + output.suffix)
    start_seconds = job.request.get("start_seconds")
    end_seconds = job.request.get("end_seconds")
    at_seconds = job.request.get("at_seconds")
    output_style = job.request.get("output_style", "alpha")
    result_kind = "image" if ticks is None else "video"
    window_meta = (
        {"at_seconds": float(at_seconds)}
        if at_seconds is not None
        else (
            {"source_start_seconds": float(start_seconds or 0.0), **({"source_end_seconds": float(end_seconds)} if end_seconds is not None else {})}
            if (start_seconds is not None or end_seconds is not None)
            else {}
        )
    )
    origin = {
        "kind": "extract_subject",
        "parent_snapshot_id": str(parent.id),
        "model_sha256": fg_meta.get("model_sha256", MODEL_SHA256),
        "matting_model": fg_meta.get("matting_model", "modnet-portrait"),
        "subject_mode": job.request.get("subject_mode", "auto"),
        "output_style": output_style,
        **window_meta,
    }
    media = {
        "width": width,
        "height": height,
        "has_audio": False,
        "has_alpha": True,
        **({"subject_bbox": fg_meta["subject_bbox"]} if fg_meta.get("subject_bbox") else {}),
        **({"tight_cropped": True} if fg_meta.get("tight_cropped") else {}),
    }
    zh = (project.language or "").startswith("zh")
    title = (parent.meta or {}).get("title") or ("人物" if zh else "Portrait")
    suffix_label = (" · 剪影" if zh else " · Silhouette") if output_style == "silhouette" else (" · 透明前景" if zh else " · Foreground")
    title = title[:230] + suffix_label
    asset = Asset(
        id=asset_id,
        user_id=project.user_id,
        type=AssetType(result_kind),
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
        kind=result_kind,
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
    window_hint = (
        f"Transparent foreground video starts at its own 0.0s (source_start_seconds=0.0 in insert_visual) "
        f"covering parent source [{float(start_seconds or 0.0):g}s, {float(end_seconds):g}s]. "
        f"Align its timeline start_seconds to match the main clip's parent window, use fit='contain', and omit border_width/corner_radius."
        if (ticks is not None and (start_seconds is not None or end_seconds is not None) and end_seconds is not None)
        else (
            "Transparent foreground starts at its own 0.0s; align its timeline window with the main clip, use fit='contain', and omit border_width/corner_radius."
            if ticks is not None
            else "Transparent foreground PNG; place with fit='contain' and omit border_width/corner_radius."
        )
    )
    subject_bbox = fg_meta.get("subject_bbox")
    bbox_note = ""
    if subject_bbox and not fg_meta.get("tight_cropped"):
        bx, by, bw, bh = subject_bbox
        cx, cy = bx + bw / 2, by + bh / 2
        if bw < 0.45 or abs(cx - 0.5) > 0.12 or abs(cy - 0.5) > 0.12:
            bbox_note = (
                f" Subject sits at normalized bbox [{bx}, {by}, {bw}, {bh}] (center ~[{cx:.2f}, {cy:.2f}]). "
                f"Re-run with tight_crop=True (still PNG) or offset layout/scale accordingly if you want it hero-centered."
            )
    receipt.intent = {
        **receipt.intent,
        "media_result": {
            "status": "available",
            "role": "foreground",
            "kind": result_kind,
            "output_style": output_style,
            "asset_id": str(asset.id),
            "snapshot_id": str(snapshot.id),
            "digest": digest,
            "parent_snapshot_id": str(parent.id),
            "dimensions": [width, height],
            "duration_seconds": ticks / SOURCE_TIMEBASE if ticks is not None else None,
            "has_alpha": True,
            "has_audio": False,
            "added_to_composition": False,
            **({"subject_bbox": subject_bbox} if subject_bbox else {}),
            **({"tight_cropped": True} if fg_meta.get("tight_cropped") else {}),
            **({"insert_source_start_seconds": 0.0} if ticks is not None else {}),
            "insert_hint": window_hint + bbox_note,
            **window_meta,
        },
    }
