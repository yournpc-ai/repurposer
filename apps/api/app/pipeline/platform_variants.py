"""Fast multi-platform variant export from any completed master Output MP4.

Lets creators take ONE finished Rookie video and rapidly export global platform-adapted
variants in seconds:
- ``exact``: bit-exact stream-copy remux with clean platform faststart metadata (~1s)
- ``subtle_dedup``: imperceptible per-platform micro-zoom, color calibration, micro-trim,
  and fresh H.264/AAC fingerprint so domestic + global platforms each get a distinct file
- ``reframe_pad``: 16:9 <-> 9:16 <-> 3:4 conversion with a blurred ambient studio backdrop
- ``reframe_crop``: 16:9 <-> 9:16 <-> 3:4 full-bleed center crop
"""

from __future__ import annotations

import asyncio
import copy
import hashlib
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Literal
from uuid import UUID, uuid4

import structlog

from app.models.schemas import RenderStatus
from app.models.tables import Output
from app.pipeline.output_posters import extract_poster
from app.providers import storage
from app.providers.storage import matches_export_location, resolve_stored_url

logger = structlog.get_logger()

_VARIANT_EXPORT_SEMAPHORE = asyncio.Semaphore(2)

VariantAdaptMode = Literal["exact", "subtle_dedup", "reframe_pad", "reframe_crop"]
VariantPlatformId = Literal[
    "douyin",
    "xiaohongshu",
    "channels",
    "bilibili",
    "youtube_shorts",
    "youtube",
    "instagram_reels",
    "tiktok",
    "x",
]


@dataclass(frozen=True)
class PlatformVariantPreset:
    id: VariantPlatformId
    label: str
    region: Literal["cn", "global"]
    default_aspect: Literal["9:16", "16:9", "3:4", "source"]
    target_width: int
    target_height: int
    zoom: float
    contrast: float
    saturation: float
    trim_head_s: float
    default_mode: VariantAdaptMode


PLATFORM_VARIANT_PRESETS: dict[VariantPlatformId, PlatformVariantPreset] = {
    "douyin": PlatformVariantPreset(
        id="douyin",
        label="抖音",
        region="cn",
        default_aspect="9:16",
        target_width=1080,
        target_height=1920,
        zoom=1.018,
        contrast=1.012,
        saturation=1.020,
        trim_head_s=0.04,
        default_mode="subtle_dedup",
    ),
    "xiaohongshu": PlatformVariantPreset(
        id="xiaohongshu",
        label="小红书",
        region="cn",
        default_aspect="9:16",
        target_width=1080,
        target_height=1920,
        zoom=1.022,
        contrast=1.015,
        saturation=1.028,
        trim_head_s=0.06,
        default_mode="subtle_dedup",
    ),
    "channels": PlatformVariantPreset(
        id="channels",
        label="视频号",
        region="cn",
        default_aspect="9:16",
        target_width=1080,
        target_height=1920,
        zoom=1.014,
        contrast=1.010,
        saturation=1.015,
        trim_head_s=0.03,
        default_mode="subtle_dedup",
    ),
    "bilibili": PlatformVariantPreset(
        id="bilibili",
        label="B站",
        region="cn",
        default_aspect="16:9",
        target_width=1920,
        target_height=1080,
        zoom=1.012,
        contrast=1.010,
        saturation=1.012,
        trim_head_s=0.02,
        default_mode="exact",
    ),
    "youtube_shorts": PlatformVariantPreset(
        id="youtube_shorts",
        label="YouTube Shorts",
        region="global",
        default_aspect="9:16",
        target_width=1080,
        target_height=1920,
        zoom=1.016,
        contrast=1.012,
        saturation=1.016,
        trim_head_s=0.05,
        default_mode="subtle_dedup",
    ),
    "youtube": PlatformVariantPreset(
        id="youtube",
        label="YouTube 横屏",
        region="global",
        default_aspect="16:9",
        target_width=1920,
        target_height=1080,
        zoom=1.010,
        contrast=1.008,
        saturation=1.010,
        trim_head_s=0.02,
        default_mode="exact",
    ),
    "instagram_reels": PlatformVariantPreset(
        id="instagram_reels",
        label="Instagram Reels",
        region="global",
        default_aspect="9:16",
        target_width=1080,
        target_height=1920,
        zoom=1.020,
        contrast=1.015,
        saturation=1.025,
        trim_head_s=0.05,
        default_mode="subtle_dedup",
    ),
    "tiktok": PlatformVariantPreset(
        id="tiktok",
        label="TikTok",
        region="global",
        default_aspect="9:16",
        target_width=1080,
        target_height=1920,
        zoom=1.024,
        contrast=1.018,
        saturation=1.020,
        trim_head_s=0.07,
        default_mode="subtle_dedup",
    ),
    "x": PlatformVariantPreset(
        id="x",
        label="X",
        region="global",
        default_aspect="source",
        target_width=1080,
        target_height=1920,
        zoom=1.012,
        contrast=1.010,
        saturation=1.010,
        trim_head_s=0.03,
        default_mode="exact",
    ),
}

_ASPECT_DIMS: dict[str, tuple[int, int]] = {
    "9:16": (1080, 1920),
    "16:9": (1920, 1080),
    "3:4": (1080, 1440),
    "1:1": (1080, 1080),
}


@dataclass
class VariantTargetRequest:
    platform: VariantPlatformId
    mode: VariantAdaptMode | None = None
    target_aspect: Literal["source", "9:16", "16:9", "3:4", "1:1"] | None = None
    copy_title: str | None = None
    copy_body: str | None = None
    copy_tags: list[str] | None = None


@dataclass
class ExportedVariantItem:
    output_id: UUID
    platform: VariantPlatformId
    platform_label: str
    mode: VariantAdaptMode
    aspect: str
    width: int
    height: int
    duration_seconds: float | None
    title: str
    video_url: str | None
    poster_url: str | None
    sha256: str


def _get_ffmpeg_exe() -> str:
    try:
        import imageio_ffmpeg

        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception as exc:
        raise RuntimeError(f"ffmpeg unavailable: {exc}") from exc


def _probe_video_sync(path: Path) -> tuple[int, int, float, bool]:
    import av

    container = av.open(str(path))
    v_stream = next((s for s in container.streams if s.type == "video"), None)
    has_audio = any(s.type == "audio" for s in container.streams)
    width = int(v_stream.width) if v_stream and v_stream.width else 1080
    height = int(v_stream.height) if v_stream and v_stream.height else 1920
    duration = float(container.duration / av.time_base) if container.duration else 0.0
    container.close()
    return width, height, duration, has_audio


def _even(n: int) -> int:
    return max(2, n - (n % 2))


def resolve_target_dimensions(
    src_w: int,
    src_h: int,
    preset: PlatformVariantPreset,
    mode: VariantAdaptMode,
    target_aspect: str | None,
) -> tuple[int, int, str]:
    if mode in ("exact", "subtle_dedup") and (not target_aspect or target_aspect == "source"):
        w, h = _even(src_w), _even(src_h)
        if w < h:
            asp = "3:4" if abs((w / h) - 0.75) < 0.08 else "9:16"
        elif w > h:
            asp = "16:9"
        else:
            asp = "1:1"
        return w, h, asp

    chosen = target_aspect if target_aspect in _ASPECT_DIMS else preset.default_aspect
    if chosen in _ASPECT_DIMS:
        tw, th = _ASPECT_DIMS[chosen]
        return tw, th, chosen
    return _even(src_w), _even(src_h), "9:16" if src_w < src_h else "16:9"


def build_variant_ffmpeg_command(
    *,
    ffmpeg_exe: str,
    src_path: Path,
    out_path: Path,
    src_w: int,
    src_h: int,
    src_duration_s: float,
    has_audio: bool,
    preset: PlatformVariantPreset,
    mode: VariantAdaptMode,
    target_aspect: str | None = None,
    variant_tag: str = "",
) -> tuple[list[str], int, int, str]:
    """Construct deterministic, fast ffmpeg args for exact / subtle_dedup / reframe variants."""
    out_w, out_h, out_aspect = resolve_target_dimensions(src_w, src_h, preset, mode, target_aspect)
    comment = f"rookie:{preset.id}:{mode}:{variant_tag or uuid4().hex[:8]}"

    if mode == "exact":
        cmd = [
            ffmpeg_exe,
            "-y",
            "-i",
            str(src_path),
            "-c",
            "copy",
            "-movflags",
            "+faststart",
            "-metadata",
            f"comment={comment}",
            str(out_path),
        ]
        return cmd, src_w, src_h, out_aspect

    trim_args: list[str] = []
    if src_duration_s > 3.5 and preset.trim_head_s > 0:
        trim_args = ["-ss", f"{preset.trim_head_s:.3f}"]

    if mode == "reframe_pad":
        # Clamp boxblur radius to chroma-plane safe limit (min(w,h)/8) so tiny videos never fail ffmpeg.
        blur_r = max(1, min(24, min(out_w, out_h) // 8))
        # Blurred studio backdrop + full crisp foreground centered (zero content lost!)
        vf = (
            f"[0:v]split=2[bg][fg];"
            f"[bg]scale={out_w}:{out_h}:force_original_aspect_ratio=increase,"
            f"crop={out_w}:{out_h},boxblur={blur_r}:4,eq=brightness=-0.08:saturation=0.85[bg_b];"
            f"[fg]scale={out_w}:{out_h}:force_original_aspect_ratio=decrease,"
            f"eq=contrast={preset.contrast:.3f}:saturation={preset.saturation:.3f}[fg_s];"
            f"[bg_b][fg_s]overlay=(W-w)/2:(H-h)/2,format=yuv420p[outv]"
        )
        cmd = [
            ffmpeg_exe,
            "-y",
            *trim_args,
            "-i",
            str(src_path),
            "-filter_complex",
            vf,
            "-map",
            "[outv]",
            *(["-map", "0:a?"] if has_audio else []),
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "19",
            "-pix_fmt",
            "yuv420p",
            *(["-c:a", "aac", "-b:a", "128k"] if has_audio else ["-an"]),
            "-movflags",
            "+faststart",
            "-metadata",
            f"comment={comment}",
            str(out_path),
        ]
        return cmd, out_w, out_h, out_aspect

    if mode == "reframe_crop":
        vf = (
            f"scale={out_w}:{out_h}:force_original_aspect_ratio=increase:flags=lanczos,"
            f"crop={out_w}:{out_h},"
            f"eq=contrast={preset.contrast:.3f}:saturation={preset.saturation:.3f},"
            f"format=yuv420p"
        )
    else:
        # subtle_dedup: imperceptible micro-zoom + micro color calibration + fresh H.264 encode
        zw = _even(int(round(out_w * preset.zoom)))
        zh = _even(int(round(out_h * preset.zoom)))
        vf = (
            f"scale={zw}:{zh}:force_original_aspect_ratio=increase:flags=lanczos,"
            f"crop={out_w}:{out_h},"
            f"eq=contrast={preset.contrast:.3f}:saturation={preset.saturation:.3f},"
            f"format=yuv420p"
        )

    cmd = [
        ffmpeg_exe,
        "-y",
        *trim_args,
        "-i",
        str(src_path),
        "-vf",
        vf,
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "19",
        "-pix_fmt",
        "yuv420p",
        *(["-c:a", "aac", "-b:a", "128k"] if has_audio else ["-an"]),
        "-movflags",
        "+faststart",
        "-metadata",
        f"comment={comment}",
        str(out_path),
    ]
    return cmd, out_w, out_h, out_aspect


def _run_ffmpeg_sync(cmd: list[str]) -> None:
    proc = subprocess.run(cmd, capture_output=True, timeout=180, check=False)
    if proc.returncode != 0:
        stderr = (proc.stderr or b"").decode("utf-8", errors="replace")[-320:]
        raise RuntimeError(f"ffmpeg 导出失败：{stderr}")


def dedupe_variant_targets(targets: list[VariantTargetRequest]) -> list[VariantTargetRequest]:
    """Deduplicate repeated (platform, effective_mode, target_aspect) entries while preserving order."""
    seen: set[tuple[str, str, str | None]] = set()
    out: list[VariantTargetRequest] = []
    for req in targets:
        preset = PLATFORM_VARIANT_PRESETS[req.platform]
        eff_mode = req.mode or preset.default_mode
        key = (req.platform, eff_mode, req.target_aspect)
        if key in seen:
            continue
        seen.add(key)
        out.append(req)
        if len(out) >= 9:
            break
    return out


async def export_platform_variants_for_output(
    db,
    *,
    owner_id: UUID,
    source_output: Output,
    targets: list[VariantTargetRequest],
) -> list[ExportedVariantItem]:
    """Generate 1..N platform-adapted Output rows rapidly from an existing completed Output MP4."""
    if source_output.archived_at is not None:
        raise ValueError("源视频已归档，无法导出变体。")
    render_status = getattr(source_output.render_status, "value", source_output.render_status)
    if render_status != RenderStatus.COMPLETED.value:
        raise ValueError("源视频尚未完成渲染导出。")

    video_key = (source_output.files or {}).get("video")
    if not isinstance(video_key, str) or not matches_export_location(
        video_key, owner_id, source_output.project_id, source_output.id
    ):
        raise ValueError("源视频导出文件不存在或无权访问。")

    deduped_targets = dedupe_variant_targets(targets)
    if not deduped_targets:
        raise ValueError("请至少选择一个目标发布平台。")

    raw_bytes = await storage.read(video_key)
    if not raw_bytes:
        raise ValueError("无法从存储读取源成片 MP4。")

    ffmpeg_exe = _get_ffmpeg_exe()
    base_payload = dict(source_output.payload or {})
    base_title = str(
        base_payload.get("title")
        or base_payload.get("name")
        or (source_output.publishing or {}).get("title")
        or "Rookie Video"
    ).strip()

    prepared_rows: list[tuple[Output, ExportedVariantItem]] = []
    uploaded_keys: list[str] = []
    source_pub = dict(source_output.publishing or {})
    merged_source_copies: dict[str, dict[str, object]] = (
        dict(source_pub.get("platform_copies") or {})
        if isinstance(source_pub.get("platform_copies"), dict)
        else {}
    )
    copies_updated = False

    try:
        async with _VARIANT_EXPORT_SEMAPHORE:
            with tempfile.TemporaryDirectory(prefix="rookie-variants-") as tmp:
                tmp_dir = Path(tmp)
                src_path = tmp_dir / "master.mp4"
                src_path.write_bytes(raw_bytes)
                src_w, src_h, src_dur, has_audio = await asyncio.to_thread(_probe_video_sync, src_path)

                for req in deduped_targets:
                    preset = PLATFORM_VARIANT_PRESETS[req.platform]
                    mode: VariantAdaptMode = req.mode or preset.default_mode
                    variant_id = uuid4()
                    out_path = tmp_dir / f"{preset.id}-{variant_id.hex[:8]}.mp4"

                    cmd, out_w, out_h, out_aspect = build_variant_ffmpeg_command(
                        ffmpeg_exe=ffmpeg_exe,
                        src_path=src_path,
                        out_path=out_path,
                        src_w=src_w,
                        src_h=src_h,
                        src_duration_s=src_dur,
                        has_audio=has_audio,
                        preset=preset,
                        mode=mode,
                        target_aspect=req.target_aspect,
                        variant_tag=variant_id.hex[:8],
                    )
                    await asyncio.to_thread(_run_ffmpeg_sync, cmd)
                    out_bytes = out_path.read_bytes()
                    digest = hashlib.sha256(out_bytes).hexdigest()
                    _, _, out_dur, _ = await asyncio.to_thread(_probe_video_sync, out_path)

                    storage_key = f"exports/{owner_id}/{source_output.project_id}/{variant_id}.mp4"
                    await storage.save(storage_key, out_bytes, content_type="video/mp4")
                    uploaded_keys.append(storage_key)

                    poster_key: str | None = None
                    try:
                        poster_bytes = await asyncio.to_thread(extract_poster, out_bytes)
                        media_digest = hashlib.sha256(storage_key.encode("utf-8")).hexdigest()[:16]
                        poster_key = (
                            f"{storage.get_project_output_dir(source_output.project_id, owner_id)}"
                            f"/{variant_id}-{media_digest}.jpg"
                        )
                        await storage.save(poster_key, poster_bytes, content_type="image/jpeg")
                        uploaded_keys.append(poster_key)
                    except Exception as exc:
                        poster_key = None
                        logger.warning("platform_variant_poster_failed", error=str(exc))

                    mode_label = {
                        "exact": "原画极速版",
                        "subtle_dedup": "去重微调版",
                        "reframe_pad": f"{out_aspect} 留白适配",
                        "reframe_crop": f"{out_aspect} 满屏适配",
                    }[mode]
                    variant_title = f"{base_title} · {preset.label}({mode_label})"

                    new_payload = copy.deepcopy(base_payload)
                    new_payload["title"] = variant_title
                    new_payload["name"] = variant_title
                    new_payload["width"] = out_w
                    new_payload["height"] = out_h
                    new_payload["duration_seconds"] = round(out_dur or src_dur, 2)
                    new_payload["parent_output_id"] = str(source_output.id)
                    new_payload["target_platform"] = preset.id
                    new_payload["adaptation_mode"] = mode

                    new_spec = copy.deepcopy(source_output.render_spec or {})
                    new_spec["width"] = out_w
                    new_spec["height"] = out_h
                    new_spec["aspect"] = out_aspect
                    if isinstance(new_spec.get("canvas"), dict):
                        new_spec["canvas"]["width"] = out_w
                        new_spec["canvas"]["height"] = out_h
                    # Keep family + provenance intact so is_delivered_output(new_output) == True!
                    if source_output.composition_id and source_output.composition_version_id and new_payload.get("composition_digest"):
                        new_spec["family"] = "video"
                        new_spec["provenance"] = {
                            "composition_id": str(source_output.composition_id),
                            "composition_version_id": str(source_output.composition_version_id),
                            "content_digest": new_payload["composition_digest"],
                        }

                    files_dict: dict[str, Any] = {
                        "video": storage_key,
                        "video_sha256": digest,
                    }
                    if poster_key:
                        files_dict["poster"] = poster_key

                    variant_pub: dict[str, object] = {
                        "title": variant_title,
                        "target_platform": preset.id,
                        "adaptation_mode": mode,
                    }
                    if req.copy_title or req.copy_body or req.copy_tags:
                        copy_entry = {
                            "title": (req.copy_title or "").strip()[:300],
                            "body": (req.copy_body or "").strip()[:6000],
                            "tags": [
                                str(t).strip().lstrip("#")[:40]
                                for t in (req.copy_tags or [])
                                if isinstance(t, str) and str(t).strip().lstrip("#")
                            ][:20],
                            "ai_labeled": False,
                        }
                        variant_pub["platform_copies"] = {preset.id: copy_entry}
                        merged_source_copies[preset.id] = copy_entry
                        copies_updated = True
                    elif preset.id in merged_source_copies:
                        variant_pub["platform_copies"] = {preset.id: merged_source_copies[preset.id]}

                    new_output = Output(
                        id=variant_id,
                        project_id=source_output.project_id,
                        type="video",
                        language="en" if preset.region == "global" else (source_output.language or "zh"),
                        status="generated",
                        provenance=source_output.provenance or "real",
                        payload=new_payload,
                        files=files_dict,
                        source_ref=copy.deepcopy(source_output.source_ref),
                        render_spec=new_spec,
                        render_status=RenderStatus.COMPLETED,
                        publishing=variant_pub,
                        work_id=source_output.work_id,
                        composition_id=source_output.composition_id,
                        composition_version_id=source_output.composition_version_id,
                    )
                    prepared_rows.append(
                        (
                            new_output,
                            ExportedVariantItem(
                                output_id=variant_id,
                                platform=preset.id,
                                platform_label=preset.label,
                                mode=mode,
                                aspect=out_aspect,
                                width=out_w,
                                height=out_h,
                                duration_seconds=round(out_dur or src_dur, 2),
                                title=variant_title,
                                video_url=resolve_stored_url(storage_key),
                                poster_url=resolve_stored_url(poster_key) if poster_key else None,
                                sha256=digest,
                            ),
                        )
                    )

        # Single short DB write transaction after all transcodes and uploads succeed.
        if copies_updated:
            source_pub["platform_copies"] = merged_source_copies
            source_output.publishing = source_pub
        for row, _ in prepared_rows:
            db.add(row)
        await db.commit()
        return [item for _, item in prepared_rows]
    except Exception:
        # Clean up any uploaded storage blobs if encoding or DB commit fails so no orphans leak.
        for orphan_key in uploaded_keys:
            try:
                await storage.delete(orphan_key)
            except Exception:
                pass
        raise
