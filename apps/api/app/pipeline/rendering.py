"""Resolve fixed video-spec sources and verify rendered bytes."""

import asyncio
import hashlib
from pathlib import Path
from typing import Any
from uuid import UUID

import av
import structlog

from app.config import settings
from app.pipeline.render_probe import (
    PROBE_OUTPUT_MISSING,
    ProbeViolation,
    probe_expectation_for,
    probe_rendered_video,
)
from app.providers.storage import (
    download_to_temp,
    public_url,
)

logger = structlog.get_logger()


def _resolve_url(value: str) -> str:
    """One relative value → absolute (the storage seam's two relative forms)."""
    if value.startswith(("http://", "https://")):
        return value
    if value.startswith("/api/"):
        return f"{settings.api_public_url.rstrip('/')}{value}"
    return public_url(value) or value


def absolutize_video(spec: dict[str, Any]) -> dict[str, Any]:
    """Absolutize every video source/font key; digests stay unchanged."""
    for asset in (spec.get("program_assets") or {}).values():
        asset["url"] = _resolve_url(asset["url"])
    for font in spec.get("fonts") or []:
        if isinstance(font.get("url"), str):
            font["url"] = _resolve_url(font["url"])
    for track in spec.get("tracks") or []:
        for clip in track.get("clips") or []:
            for source in (clip.get("source"), clip.get("audio_override")):
                if isinstance(source, dict) and isinstance(source.get("url"), str):
                    source["url"] = _resolve_url(source["url"])
            obj = clip.get("object")
            if isinstance(obj, dict):
                for slot in obj.get("video_slots") or []:
                    if isinstance(slot, dict) and isinstance(slot.get("url"), str):
                        slot["url"] = _resolve_url(slot["url"])
    return spec


def _absolutize(spec: dict[str, Any]) -> dict[str, Any]:
    """Make storage-relative URLs absolute so the render service can fetch them.

    Two kinds of relative values appear in persisted specs:
    - Bare object keys (``user/uploads/...``) — joined with the bucket's public
      URL base (the bucket is public-read).
    - Legacy API-relative paths (``/api/v1/...``, e.g. music stream URLs baked
      before music URLs became direct object URLs) — joined with the API's
      public base URL; those endpoints redirect to object storage.

    Any URL that is already absolute is left untouched. Dispatch reads only
    ``spec.family`` (never node type/name): video has its own walk;
    everything else uses the clip track registry.
    """
    if spec.get("family") == "video":
        return absolutize_video(spec)
    # Registry fold (ADR-044): the slots to resolve are each track's declared
    # url_fields — a newly registered track's URLs absolutize with zero changes
    # here.
    raise ValueError("Only a video-spec can be rendered")


async def _probe_artifacts(spec: dict[str, Any], video_key: str, *, owner_id: UUID, project_id: UUID, check_delivery: bool = True):
    """放行闸③ (MG D4 / 禁止事项 10 — 禁无文件校验的成功态): download the fresh
    artifacts and probe them BEFORE the row may settle COMPLETED. ONE seat for
    both spec families; the check items dispatch on ``spec.family``
    (``probe_expectation_for``).

    Temp discipline (拍板): the downloaded copy is the probe's read-only
    working file and is deleted IMMEDIATELY on both outcomes — the artifact
    itself lives in object storage (a rejected object stays there as the
    forensic record, its key rides the failure detail), so the temp copy has
    no retention value.
    """
    from app.tools.video.contact_sheet import build_contact_sheets
    from app.tools.video.output_checks import inspect_delivery_signals
    from app.tools.video.review import _store_frame, representative_source_frames

    expect = probe_expectation_for(spec)
    video_path: Path | None = None
    try:
        try:
            video_path = await download_to_temp(video_key)
        except Exception as exc:
            violation = ProbeViolation(PROBE_OUTPUT_MISSING, f"Video object unreadable: {type(exc).__name__}.")
            return [violation], None, {"status": "blocked", "issues": [
                {"code": violation.code, "observed": violation.detail}], "contact_sheets": []}

        def inspect():
            with video_path.open("rb") as media:
                digest = hashlib.file_digest(media, "sha256").hexdigest()
            violations = probe_rendered_video(video_path, expect)
            if not check_delivery:
                return violations, digest, None, []
            issues = [{"code": item.code, "observed": item.detail} for item in violations]
            # Missing expected audio still leaves a measurable video and evidence.
            if all(item.code == "PROBE_AUDIO_MISSING" for item in violations):
                try:
                    issues = inspect_delivery_signals(video_path, spec)
                except (av.FFmpegError, OSError, IndexError, ValueError) as exc:
                    issues = [{"code": "VIDEO_DECODE_FAILED", "observed": f"Inspection failed: {type(exc).__name__}."}]
            report = {"status": "blocked" if issues else "passed", "video_sha256": digest,
                      "issues": issues, "contact_sheets": []}
            pages = []
            if issues and expect.frames and expect.fps:
                try:
                    frames = representative_source_frames(
                        video_path, duration_seconds=expect.frames / expect.fps, max_frames=3,
                    )
                    pages = build_contact_sheets(frames, width=expect.width, height=expect.height)
                except (av.FFmpegError, IndexError, OSError, ValueError) as exc:
                    report["evidence_error"] = f"Could not decode evidence: {type(exc).__name__}."
            return violations, digest, report, pages

        violations, digest, report, pages = await asyncio.to_thread(inspect)
        for page in pages:
            try:
                key, page_digest = await _store_frame(page.jpeg, owner_id, project_id)
            except ValueError as exc:
                report["evidence_error"] = str(exc)
                break
            report["contact_sheets"].append({"page_index": page.page_index, "frame_ids": page.frame_ids,
                                              "storage_key": key, "digest": page_digest})
        return violations, digest, report
    finally:
        if video_path is not None:
            video_path.unlink(missing_ok=True)
