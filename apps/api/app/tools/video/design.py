"""Shared fixed-source scene expansion and website material preparation."""

from __future__ import annotations

import asyncio
import hashlib
import io
import json
import math
import re
import time
from copy import deepcopy
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import urlparse
from uuid import UUID, uuid5

import structlog
from PIL import Image
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.errors import AgentOutputError, AgentStopError
from app.models.database import AsyncSessionLocal
from app.models.schemas import (
    AssetStatus,
    AssetType,
)
from app.models.tables import Asset, Output, Project, SourceSnapshot
from app.tools.research.capture import (
    CapturePlan,
    CaptureRequest,
    capture_plan_digest,
    compile_capture_request,
    css_pixel_box,
)
from app.tools.video.preparation import (
    snapshot_audio_asset,
    snapshot_image_asset,
    snapshot_music_track,
    snapshot_video_asset,
    snapshot_video_output,
    snapshot_web_asset,
    snapshot_web_image_resources,
    snapshot_web_native_media,
    snapshot_web_recordings,
    store_source_bytes,
)

logger = structlog.get_logger()

# The capture settle wait (the film chain's same law): the design drafts
# from the captured world, so a freshly-declared URL's capture completes
# inside the design beat — bounded, honestly refused past the ceiling.
_CAPTURE_SETTLE_WAIT_S = 1800.0
_CAPTURE_SETTLE_POLL_S = 2.0


class DesignError(ValueError):
    """A design refusal whose text is model-facing (capture gap, grounding
    failure, write-door rejection)."""


_EXPLICIT_CONSTRAINT_FIELDS = ("scene_count", "target_seconds", "fps", "aspect", "background")


def _affirmative_constraint(text: str, start: int) -> bool:
    prefix = text[max(0, start - 12):start]
    return not re.search(r"(?:不要|不用|不|别|避免|not|without)\s*$", prefix, re.IGNORECASE)


def _constraint_text_values(text: str) -> dict[str, Any]:
    if not isinstance(text, str) or not text.strip():
        return {}
    values: dict[str, Any] = {}
    fps = re.search(r"(?<![\d.])(24|25|30|60)\s*(?:fps|帧\s*(?:每秒|/秒))", text, re.IGNORECASE)
    if fps and _affirmative_constraint(text, fps.start()):
        values["fps"] = int(fps.group(1))
    aspect = re.search(
        r"(?:画幅(?:比例)?|画布比例|画面比例|aspect(?:\s+ratio)?|frame(?:\s+format)?)"
        r"\s*(?:固定\s*)?(?:为|是|用|使用|设为|设置为|改成|改为|到|=|:|to|is)?\s*[\"']?"
        r"(16\s*:\s*9|9\s*:\s*16|1\s*:\s*1)(?!\d)",
        text, re.IGNORECASE,
    )
    if aspect is None:
        aspect = re.search(
            r"(?<![\d:])(16\s*:\s*9|9\s*:\s*16|1\s*:\s*1)(?![\d:])",
            text, re.IGNORECASE,
        )
    if aspect and _affirmative_constraint(text, aspect.start()):
        values["aspect"] = re.sub(r"\s", "", aspect.group(1))
    scene_patterns = (
        r"\bexactly\s+(\d+)\s+(?:scenes|shots)\b",
        r"\b(\d+)\s+(?:scenes|shots)\s+exactly\b",
        r"(?:恰好|刚好|固定为|固定成|只做|做|分成|分为|总共|共)\s*(\d+|[一二两三四五六七八九十])\s*(?:个)?\s*(?:幕|场景|镜头)",
        r"(?<![\d一二两三四五六七八九十])([一二两三四五六七八九十])\s*幕",
    )
    for pattern in scene_patterns:
        match = re.search(pattern, text, re.IGNORECASE)
        if match and _affirmative_constraint(text, match.start()):
            raw_count = match.group(1)
            values["scene_count"] = (
                int(raw_count) if raw_count.isdigit() else {
                    "一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5,
                    "六": 6, "七": 7, "八": 8, "九": 9, "十": 10,
                }[raw_count]
            )
            break
    duration_patterns = (
        r"^(?:改成|改为|缩短至|延长至)\s*(\d+(?:\.\d+)?)\s*秒",
        r"(?:制作|生成|剪辑|剪|做)(?:一[条个支部段])?\s*(\d+(?:\.\d+)?)\s*秒(?=[、，,的])",
        r"\bexactly\s+\d+\s+(?:scenes|shots)\s+and\s+(\d+(?:\.\d+)?)\s*(?:seconds|s)\b",
        r"\b(\d+(?:\.\d+)?)-second\s+(?:[a-z-]+\s+)*(?:storyboard|video|promo|film)\b",
        r"(?:总时长|总长度|成片时长|视频时长|total\s+duration|duration|length)"
        r"\s*(?:固定\s*)?(?:为|是|用|设为|设置为|改成|改为|到|=|:|to|is)?\s*"
        r"(\d+(?:\.\d+)?)\s*(?:秒|seconds?|s)\b",
        r"\bexactly\s+(\d+(?:\.\d+)?)\s*(?:seconds|s)\b",
    )
    for pattern in duration_patterns:
        match = re.search(pattern, text, re.IGNORECASE)
        if match and _affirmative_constraint(text, match.start()):
            values["target_seconds"] = float(match.group(1))
            break
    background = re.search(
        r"(?:背景(?:颜色|色)?|background(?:\s+colou?r)?)"
        r"\s*(?:固定\s*)?(?:为|是|用|使用|设为|设置为|改成|改为|=|:|to|is)?\s*[\"']?"
        r"(#[0-9a-fA-F]{6})\b",
        text, re.IGNORECASE,
    )
    if background and _affirmative_constraint(text, background.start()):
        values["background"] = background.group(1).upper()
    return values


def explicit_design_constraints(
    user_text: str = "",
    *,
    constraints=(),
    statements=(),
    brief=None,
    draft: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Resolve only user-fixed values, never the model's own creative choices."""
    resolved: dict[str, Any] = {}
    design = (draft or {}).get("design") or {}
    stored = design.get("user_constraints") or {}
    if isinstance(stored, dict):
        for field in _EXPLICIT_CONSTRAINT_FIELDS:
            if stored.get(field) is not None:
                resolved[field] = deepcopy(stored[field])
    if brief is not None:
        from app.models.schemas import Brief, BriefSlotSource

        raw_brief = brief.get("brief") if isinstance(brief, dict) and isinstance(brief.get("brief"), dict) else brief
        parsed = raw_brief if isinstance(raw_brief, Brief) else Brief.model_validate(raw_brief or {})
        if parsed.target_seconds.source == BriefSlotSource.USER_STATED and parsed.target_seconds.value is not None:
            resolved["target_seconds"] = float(parsed.target_seconds.value)
        if parsed.aspect.source == BriefSlotSource.USER_STATED and parsed.aspect.value is not None:
            resolved["aspect"] = parsed.aspect.value
        for item in parsed.constraints:
            if item.value and item.source == BriefSlotSource.USER_STATED:
                resolved.update(_constraint_text_values(item.value))
    for value in constraints or ():
        if isinstance(value, str):
            resolved.update(_constraint_text_values(value))
    for words in statements or [user_text]:
        resolved.update(_constraint_text_values(words))
    return resolved


class CaptureUnavailable(DesignError):
    """A completed/failed capture produced no usable media, not an ownership failure."""


class CaptureSettleTimeout(DesignError, AgentStopError):
    """Pages still in flight past the ceiling — the draft refuses a
    half-captured world."""


async def _await_captures_settled(
    db: AsyncSession, project_id: UUID, *, urls: set[str] | None = None, asset_ids: set[UUID] | None = None
) -> None:
    """Wait until the project's WEB_PAGE captures leave PENDING/PROCESSING
    (bounded). Reads re-fresh (populate_existing) so the worker's commits
    show through."""
    deadline = time.monotonic() + _CAPTURE_SETTLE_WAIT_S
    await asyncio.sleep(_CAPTURE_SETTLE_POLL_S)
    while True:
        rows = list(
            (
                await db.execute(
                    select(Asset)
                    .where(
                        Asset.project_id == project_id,
                        Asset.type == AssetType.WEB_PAGE,
                    )
                    .execution_options(populate_existing=True)
                )
            )
            .scalars()
            .all()
        )
        in_flight = [
            a for a in rows
            if a.processing_status in (AssetStatus.PENDING, AssetStatus.PROCESSING)
            and (asset_ids is None or a.id in asset_ids)
            and (urls is None or (a.meta or {}).get("capture_url") in urls)
        ]
        if not in_flight:
            return
        if time.monotonic() >= deadline:
            raise CaptureSettleTimeout(
                f"the page capture is still running after "
                f"{_CAPTURE_SETTLE_WAIT_S:.0f}s — the design refused to "
                "draft from a half-captured world; try again in a moment"
            )
        await asyncio.sleep(_CAPTURE_SETTLE_POLL_S)


async def request_asset_processing(owner_id: UUID, asset_ids: set[UUID]) -> None:
    from sqlalchemy import update

    from app.models.tables import now_utc

    async with AsyncSessionLocal() as session:
        await session.execute(update(Asset).where(
            Asset.id.in_(asset_ids),
            Asset.user_id == owner_id,
            Asset.processing_status.in_((AssetStatus.PENDING, AssetStatus.PROCESSING)),
            Asset.processing_requested_at.is_(None),
        ).values(processing_requested_at=now_utc()))
        await session.commit()


async def _await_media_settled(db: AsyncSession, owner_id: UUID, asset_ids: set[UUID]) -> None:
    deadline = time.monotonic() + _CAPTURE_SETTLE_WAIT_S
    await asyncio.sleep(_CAPTURE_SETTLE_POLL_S)
    while True:
        rows = list(
            (
                await db.execute(
                    select(Asset)
                    .where(Asset.id.in_(asset_ids), Asset.user_id == owner_id)
                    .execution_options(populate_existing=True)
                )
            ).scalars().all()
        )
        if any(asset.processing_status == AssetStatus.FAILED for asset in rows):
            raise DesignError("a selected source asset failed during media processing")
        if rows and all(asset.processing_status == AssetStatus.COMPLETED for asset in rows):
            return
        if time.monotonic() >= deadline:
            raise CaptureSettleTimeout("selected media processing did not settle in time")
        await asyncio.sleep(_CAPTURE_SETTLE_POLL_S)


async def _ready_web_pages(db, *, project_id, owner_id, asset_ids=None, urls=None, viewport=None):
    """Prepare existing material in code, not by asking Chat to probe readiness."""
    from sqlalchemy import update

    from app.models.tables import now_utc
    from app.tools.research.capture import WINDOW_HEIGHT, WINDOW_WIDTH
    query = select(Asset).where(Asset.user_id == owner_id, Asset.type == AssetType.WEB_PAGE)
    query = query.where(Asset.id.in_(asset_ids)) if asset_ids else query.where(Asset.project_id == project_id)
    rows = list((await db.scalars(query.execution_options(populate_existing=True))).all())
    from app.chat.readiness import canonical_url

    url_keys = {canonical_url(u) for u in urls} if urls is not None else None
    target_vp = (
        (int(viewport["width"]), int(viewport["height"]))
        if isinstance(viewport, dict) and viewport.get("width") and viewport.get("height")
        else None
    )

    def _meta_vp(meta: dict | None) -> tuple[int, int]:
        raw = (meta or {}).get("capture_viewport")
        if isinstance(raw, dict) and raw.get("width") and raw.get("height"):
            return (int(raw["width"]), int(raw["height"]))
        return (WINDOW_WIDTH, WINDOW_HEIGHT)

    parent_ids = {
        a.id for a in rows
        if (url_keys is None or canonical_url(str((a.meta or {}).get("capture_url") or "")) in url_keys)
        and (target_vp is None or _meta_vp(a.meta) == target_vp)
    }
    def selected(asset):
        return (
            (
                (url_keys is None
                 or canonical_url(str((asset.meta or {}).get("capture_url") or "")) in url_keys)
                and (target_vp is None or _meta_vp(asset.meta) == target_vp)
            )
            or (asset.meta or {}).get("discovered_from") in {str(parent_id) for parent_id in parent_ids}
        ) and (asset_ids or not (asset.meta or {}).get("capture_plan"))
    rows = [a for a in rows if selected(a)]
    pending = [a for a in rows if a.processing_status in (AssetStatus.PENDING, AssetStatus.PROCESSING)]
    if pending:
        # Same worker claim flag as URL birth/understanding, in its own short
        # transaction so the worker can see it while design remains open.
        async with AsyncSessionLocal() as session:
            await session.execute(update(Asset).where(
                Asset.id.in_([a.id for a in pending]), Asset.user_id == owner_id,
                Asset.processing_status == AssetStatus.PENDING,
                Asset.processing_requested_at.is_(None),
            ).values(processing_requested_at=now_utc()))
            await session.commit()
        for origin in dict.fromkeys(a.project_id for a in pending):
            await _await_captures_settled(db, origin,
                asset_ids={a.id for a in pending if a.project_id == origin})
        rows = list((await db.scalars(query.execution_options(populate_existing=True))).all())
        rows = [a for a in rows if selected(a)]
    ready = [a for a in rows if a.processing_status == AssetStatus.COMPLETED and (a.meta or {}).get("shots")]
    if (asset_ids and len(ready) != len(set(asset_ids))) or (rows and not ready):
        failed = [a for a in rows if a not in ready]
        def _fail_reason(asset: Asset) -> str:
            if asset.processing_error:
                return f" ({asset.processing_error})"
            warns = (asset.meta or {}).get("capture_warnings") or []
            if "screenshot_timeout" in warns:
                return " (heavy page visual capture timed out — not necessarily anti-bot)"
            if "screenshot_failed" in warns:
                return " (headless visual capture returned no screenshots)"
            return ""

        details = ", ".join(
            f"{(a.meta or {}).get('capture_url') or a.title or a.id}{_fail_reason(a)}"
            for a in failed[:4]
        )
        detail_suffix = f" ({details})" if details else ""
        raise AgentOutputError(
            f"Webpage capture failed or has no usable frozen views{detail_suffix}. "
            "Do not retry prepare_video_materials on the same domain/URL; continue with already-ready views or inspect visually via read_web_page(visual=true)."
        )
    return ready


@dataclass(frozen=True)
class ViewFact:
    snapshot_id: UUID
    snapshot_digest: str
    view_id: str
    width: int
    height: int
    elements: list[dict[str, Any]]
    heading: str
    page: int
    state_id: str | None = None
    artifact_role: str | None = None
    paired_view_id: str | None = None
    target_id: str | None = None
    target_element_id: str | None = None
    route: str | None = None
    actions: list[dict[str, Any]] = field(default_factory=list)
    source_y: int = 0
    css_width: int | None = None
    css_height: int | None = None
    device_scale_factor: float = 1.0
    region_text: str | None = None
    region_text_truncated: bool | None = None
    region_visually_truncated: bool | None = None
    source_url: str | None = None


def recapturable_web_elements(meta: dict[str, Any]) -> frozenset[str]:
    """DOM relocation capability, distinct from frozen-image visibility."""
    if meta.get("capture_plan"):
        return frozenset()
    selectors: dict[str, set[str]] = {}
    for view in meta.get("views") or []:
        for element in view.get("elements") or []:
            selector = element.get("selector")
            if isinstance(selector, str) and selector and element.get("id"):
                selectors.setdefault(str(element["id"]), set()).add(selector)
    return frozenset(key for key, values in selectors.items() if len(values) == 1)


def _view_facts(snapshots: list[SourceSnapshot]) -> list[ViewFact]:
    """Every captured view, in preference order (fold first per page, bind
    order across pages); a view with unreadable facts is skipped, never
    invented."""
    views: list[ViewFact] = []
    for page, snapshot in enumerate(snapshots):
        recapturable = recapturable_web_elements(snapshot.meta or {})
        for view in (snapshot.meta or {}).get("views") or []:
            if not view.get("storage_key") or not view.get("width") or not view.get("height"):
                continue
            views.append(
                ViewFact(
                    snapshot_id=snapshot.id,
                    snapshot_digest=snapshot.digest,
                    view_id=str(view["view_id"]),
                    width=int(view["width"]),
                    height=int(view["height"]),
                    elements=[{**element, "can_recapture": element.get("id") in recapturable}
                              for element in view.get("elements") or []],
                    heading=str(view.get("heading") or ""),
                    page=page,
                    state_id=view.get("state_id"),
                    artifact_role=view.get("artifact_role"),
                    paired_view_id=view.get("paired_view_id"),
                    target_id=view.get("target_id"),
                    target_element_id=view.get("target_element_id"),
                    route=view.get("route"),
                    actions=list(view.get("actions") or []),
                    source_y=int(view.get("source_y") or 0),
                    css_width=view.get("css_width"),
                    css_height=view.get("css_height"),
                    device_scale_factor=float(view.get("device_scale_factor") or 1.0),
                    region_text=view.get("region_text"),
                    region_text_truncated=view.get("region_text_truncated"),
                    region_visually_truncated=view.get("region_visually_truncated"),
                    source_url=str((snapshot.meta or {}).get("canonical_url") or "") or None,
                )
            )
    return views


def _label_web_view_resources(resources: list[dict[str, Any]], views: list[ViewFact]) -> None:
    by_page_and_view = {(str(view.snapshot_id), view.view_id): view for view in views}
    for resource in resources:
        view = by_page_and_view.get((resource.get("web_snapshot_id"), resource.get("view_id")))
        if view is not None:
            resource.update(heading=view.heading, source_url=view.source_url)


async def _view_media_inputs(
    snapshots: list[SourceSnapshot],
    views: list[ViewFact],
    *,
    omitted: list[dict[str, str]] | None = None,
    targets: list[Any] | None = None,
) -> list[Any]:
    """Attach one representative view per page, or explicitly selected targets."""
    from app.pipeline.step_context import media_input_for_image  # deferred: execution layer

    items: list[Any] = []
    keys_by_view: dict[tuple[UUID, str], str] = {}
    for snapshot in snapshots:
        for view in (snapshot.meta or {}).get("views") or []:
            keys_by_view[(snapshot.id, str(view.get("view_id")))] = str(view.get("storage_key") or "")

    def omit(view: ViewFact, part: str, reason: str) -> None:
        if omitted is not None:
            omitted.append({
                "snapshot_id": str(view.snapshot_id),
                "view_id": view.view_id,
                "part": part,
                "reason": reason,
            })

    selected: list[ViewFact] = []
    if targets is None:
        seen_pages: set[UUID] = set()
        for view in views:
            if view.snapshot_id not in seen_pages:
                selected.append(view)
                seen_pages.add(view.snapshot_id)
    else:
        for target in targets:
            match = next(
                (
                    view
                    for view in views
                    if view.snapshot_id == target.snapshot_id
                    and (target.view_id is None or view.view_id == target.view_id)
                ),
                None,
            )
            if match is not None and match not in selected:
                selected.append(match)
    selected_ids = {(view.snapshot_id, view.view_id) for view in selected}
    for view in views:
        if (view.snapshot_id, view.view_id) not in selected_ids:
            omit(view, "view", "not attached; select it with material_targets")

    for i, view in enumerate(selected, start=1):
        key = keys_by_view.get((view.snapshot_id, view.view_id))
        if not key:
            omit(view, "view", "frozen image key unavailable")
            continue
        item = await media_input_for_image(
            key,
            caption=(
                f"V{i} — page {view.page}, view {view.view_id} ({view.heading or 'captured view'}), "
                f"web snapshot {view.snapshot_id}"
            ),
            max_px=1280,
        )
        if item is None:
            omit(view, "view", "frozen image could not be read")
        else:
            items.append(item)
        target = next(
            (
                candidate
                for candidate in targets or []
                if candidate.snapshot_id == view.snapshot_id
                and (candidate.view_id is None or candidate.view_id == view.view_id)
                and candidate.element_id is not None
            ),
            None,
        )
        element = (
            next(
                (candidate for candidate in view.elements if candidate.get("id") == target.element_id),
                None,
            )
            if target is not None
            else None
        )
        if target is not None and element is None:
            omit(view, f"element:{target.element_id}", "selected element is absent")
        if element is not None and element.get("storage_key"):
            crop = await media_input_for_image(
                str(element["storage_key"]),
                caption=(
                    f"V{i} element {element.get('id')} — the captured target crop; "
                    "its exact geometry is in selected_target.view"
                ),
                max_px=1280,
            )
            if crop is None:
                omit(view, f"element:{element.get('id')}", "element crop could not be read")
            else:
                items.append(crop)
        elif element is not None:
            omit(view, f"element:{element.get('id')}", "element has no frozen crop")
    return items


async def _fixed_media_inputs(
    snapshots: list[SourceSnapshot],
    *,
    omitted: list[dict[str, str]],
    continuous_video: bool = False,
    observed_videos: set[UUID] | None = None,
    evidence: dict[str, Any],
    max_items: int = 4,
) -> list[Any]:
    """Attach bounded model evidence without changing the fixed builder source."""
    import base64

    import av

    from app.editing.timing import SOURCE_TIMEBASE
    from app.models.schemas import MediaInput, MediaInputType
    from app.pipeline.step_context import (
        download_to_temp,
        media_input_for_image,
        media_input_for_video_source,
    )
    from app.tools.video.review import ReviewError, representative_source_frames

    items: list[Any] = []
    fixed = [snapshot for snapshot in snapshots if snapshot.kind in {"image", "video"}]
    for snapshot in fixed:
        short_video = snapshot.kind == "video" and 0 < (snapshot.duration_ticks or 0) <= 60 * SOURCE_TIMEBASE
        if short_video and observed_videos is not None and snapshot.id in observed_videos:
            evidence[str(snapshot.id)] = {"mode": "already_observed", "scope": "full_source"}
            continue
        if len(items) >= max_items and not short_video:
            omitted.append({
                "snapshot_id": str(snapshot.id), "view_id": "", "part": snapshot.kind,
                "reason": "media attachment budget",
            })
            continue
        if snapshot.kind == "image":
            item = await media_input_for_image(
                snapshot.storage_key,
                caption=f"Prepared image {snapshot.id} ({snapshot.digest})",
                max_px=1280,
                include_dimensions=True,
            )
            if item is not None:
                items.append(item)
                continue
        elif continuous_video and not short_video:
            item = await media_input_for_video_source(
                snapshot.storage_key,
                duration_seconds=(snapshot.duration_ticks or 0) / SOURCE_TIMEBASE,
                caption=f"Prepared continuous video {snapshot.id} ({snapshot.digest})",
            )
            if item is not None:
                items.append(item)
                if evidence is not None:
                    evidence[str(snapshot.id)] = {
                        "mode": "continuous", "continuous_review": True,
                    }
                continue
        else:
            path = await download_to_temp(snapshot.storage_key)
            if path is not None:
                try:
                    frames = await asyncio.to_thread(
                        representative_source_frames,
                        path,
                        max_frames=min(9, max(3, math.ceil(snapshot.duration_ticks / SOURCE_TIMEBASE / 3))) if short_video else 3,
                        duration_seconds=(snapshot.duration_ticks or 0) / SOURCE_TIMEBASE,
                    )
                except (ReviewError, OSError, ValueError, av.FFmpegError):
                    frames = []
                finally:
                    path.unlink(missing_ok=True)
                if short_video:
                    from app.tools.video.contact_sheet import build_contact_sheets

                    if not frames:
                        raise DesignError("The selected short video could not be sampled.")
                    media = (snapshot.meta or {}).get("media") or snapshot.meta
                    sheets = await asyncio.to_thread(build_contact_sheets, frames, width=media["width"], height=media["height"])
                    times = [round(frame.time_seconds, 4) for frame in frames]
                    for sheet in sheets:
                        items.append(MediaInput(type=MediaInputType.IMAGE, mime="image/jpeg",
                            data_url="data:image/jpeg;base64," + base64.b64encode(sheet.jpeg).decode("ascii"),
                            caption=f"Source {snapshot.id}, chronological samples at {times} source seconds."))
                    evidence[str(snapshot.id)] = {"mode": "contact_sheet", "scope": "full_source",
                        "sampled_seconds": times, "continuous_review": False}
                    if continuous_video:
                        playback = await media_input_for_video_source(
                            snapshot.storage_key,
                            duration_seconds=snapshot.duration_ticks / SOURCE_TIMEBASE,
                            caption=f"Continuous playback of source {snapshot.id}",
                        )
                        if playback is None:
                            raise DesignError("Continuous playback of this source is unavailable.")
                        items.append(playback)
                        evidence[str(snapshot.id)]["continuous_review"] = True
                    continue
                attached = frames[:max(0, 4 - len(items))]
                for frame in attached:
                    items.append(MediaInput(
                        type=MediaInputType.IMAGE,
                        mime="image/jpeg",
                        data_url="data:image/jpeg;base64," + base64.b64encode(frame.jpeg).decode("ascii"),
                        caption=(
                            f"Prepared video {snapshot.id} ({snapshot.digest}), representative frame "
                            f"{frame.frame_id} at actual source time {frame.time_seconds:.3f}s. "
                            "Still frames only; this is not continuous playback or a complete-video review."
                        ),
                    ))
                if attached:
                    if evidence is not None:
                        evidence[str(snapshot.id)] = {
                            "mode": "representative_frames",
                            "continuous_review": False,
                            "frames": [
                                {
                                    "frame_id": frame.frame_id,
                                    "actual_time_seconds": frame.time_seconds,
                                    "digest": frame.digest,
                                }
                                for frame in attached
                            ],
                        }
                    if len(attached) < len(frames):
                        omitted.append({
                            "snapshot_id": str(snapshot.id), "view_id": "", "part": "video_frames",
                            "reason": "media attachment budget",
                        })
                    continue
        omitted.append({
            "snapshot_id": str(snapshot.id), "view_id": "", "part": snapshot.kind,
            "reason": "media unreadable or outside the direct-observation limit",
        })
    return items


async def _try_local_crop_capture_plan(
    db: AsyncSession, *, owner_id: UUID, project_id: UUID, source: SourceSnapshot,
    request: CaptureRequest, plan: CapturePlan,
) -> SourceSnapshot | None:
    """Derive static outputs from a single frozen full-page PNG, or defer the whole plan."""
    from app.editing.sources import register_snapshot
    from app.providers import storage

    meta = source.meta or {}
    page = meta.get("page")
    if (request.record_clips or not request.outputs or any(state.actions for state in request.states)
            or not isinstance(page, dict) or not isinstance(page.get("storage_key"), str)
            or not page["storage_key"].strip()
            or (request.route or "/") != (urlparse(meta.get("canonical_url") or "").path or "/")):
        return None

    dpr = page.get("device_scale_factor")
    if not isinstance(dpr, (float, int)) or not math.isfinite(dpr) or dpr <= 0:
        return None
    targets = {t.target_id: t for t in plan.targets}
    artifacts = {a.output_id: a for a in plan.artifacts if a.output_id}
    views = []
    boxes = []
    for output in request.outputs:
        if (output.kind != "elements" or output.transparent or output.scale > dpr
                or len(output.target_ids) != 1):
            return None
        target = targets[output.target_ids[0]]
        if target.all or not target.element_id:
            return None
        matches = [e for v in meta.get("views") or [] for e in v.get("elements") or []
                   if e.get("id") == target.element_id]
        if len(matches) != 1:
            return None
        element = matches[0]
        css = element.get("css_box")
        if not isinstance(css, dict) or not all(
            type(css.get(k)) in (int, float) and math.isfinite(css[k] * dpr)
            for k in ("x", "y", "width", "height")
        ):
            return None
        pixels = css_pixel_box(css, dpr)
        x, y = pixels["x"], pixels["y"]
        left, top = round(x), round(y)
        right, bottom = round(x + pixels["width"]), round(y + pixels["height"])
        if css["x"] < 0 or css["y"] < 0 or left >= right or top >= bottom:
            return None
        boxes.append((left, top, right, bottom))
        views.append({
            "view_id": output.output_id, "output_id": output.output_id, "state_id": output.state_id,
            "artifact_role": "cutout", "paired_view_id": artifacts[output.output_id].paired_view_id,
            "target_id": target.target_id, "target_ids": output.target_ids, "target_element_id": target.element_id,
            "transparent": False, "width": right - left, "height": bottom - top,
            "device_scale_factor": dpr, "route": plan.route, "actions": [],
            "region_text": element.get("text") or "", "region_text_truncated": len(element.get("text") or "") >= 90,
            "elements": [{**element, "pixel_box": pixels, "target_id": target.target_id}],
        })

    def crop(data: bytes) -> list[bytes]:
        if page.get("digest") and hashlib.sha256(data).hexdigest() != page["digest"]:
            raise ValueError("frozen page digest mismatch")
        crops = []
        with Image.open(io.BytesIO(data), formats=("PNG",)) as image:
            for view, box in zip(views, boxes):
                if box[2] > image.width or box[3] > image.height:
                    raise ValueError("crop extends beyond frozen page")
                buf = io.BytesIO()
                image.crop(box).save(buf, format="PNG")
                crops.append(buf.getvalue())
                view["page_height"] = round(image.height / dpr)
        return crops

    directory = storage.snapshot_dir(owner_id, project_id)
    try:
        pngs = await asyncio.to_thread(crop, await storage.read(page["storage_key"]))
        for view, data in zip(views, pngs):
            view["storage_key"], view["digest"] = await store_source_bytes(
                data, ".png", "image/png", directory=directory,
            )
        manifest = {
            "schema_version": 1, "canonical_url": meta["canonical_url"], "views": views,
            "lines": meta.get("lines") or [], "capture_plan": plan.model_dump(mode="json"),
            "capture_plan_digest": capture_plan_digest(plan),
        }
        key, digest = await store_source_bytes(
            json.dumps(manifest, sort_keys=True, separators=(",", ":")).encode(),
            ".json", "application/json", directory=directory,
        )
    except Exception as exc:
        logger.warning("web_local_crop_unavailable", error=str(exc))
        return None
    return await register_snapshot(
        db, owner_id=owner_id, asset=None, origin_project_id=project_id,
        identity=uuid5(source.id, str(project_id)), kind="web", captured_at=source.captured_at,
        storage_key=key, digest=digest, duration_ticks=None, meta=manifest,
    )


async def _execute_capture_plan(
    db: AsyncSession,
    *,
    owner_id: UUID,
    project_id: UUID,
    plan: CapturePlan,
) -> tuple[Asset, SourceSnapshot]:
    """Create only the final Asset here; the existing worker owns all I/O."""
    from app.pipeline.assets import create_capture_plan_asset_committed

    for target in plan.targets:
        if not target.selector:
            raise DesignError(
                f"target {target.target_id!r} element {target.element_id!r} is captured "
                "but lacks a DOM selector for recapture"
            )
    asset_id = await create_capture_plan_asset_committed(project_id, owner_id, plan)
    deadline = time.monotonic() + _CAPTURE_SETTLE_WAIT_S
    while True:
        asset = await db.get(Asset, asset_id, populate_existing=True)
        if asset is None or asset.user_id != owner_id or asset.project_id != project_id:
            raise DesignError("the final capture asset is inaccessible")
        if asset.processing_status == AssetStatus.COMPLETED:
            if not (asset.meta or {}).get("shots"):
                raise CaptureUnavailable("the final webpage capture completed without any usable views")
            snapshot = await snapshot_web_asset(db, asset, owner_id=owner_id)
            await db.flush()
            return asset, snapshot
        if asset.processing_status == AssetStatus.FAILED:
            raise CaptureUnavailable(
                "the final webpage capture failed: "
                + str(asset.processing_error or "no usable view was obtained")
            )
        if time.monotonic() >= deadline:
            raise CaptureSettleTimeout("the final webpage capture is still running; no storyboard version was written")
        await asyncio.sleep(_CAPTURE_SETTLE_POLL_S)


async def _ensure_pdf_page_snapshots(
    db: AsyncSession,
    *,
    asset: Asset,
    owner_id: UUID,
    project_id: UUID,
    max_pages: int = 2,
) -> list[dict[str, Any]]:
    """Persist immutable image SourceSnapshots for pages 1..2 of a PDF asset (cached by PDF digest).

    Strictly non-fatal: if rendering or storage fails in a minimal environment, logs a warning and returns [].
    """
    import tempfile
    from pathlib import Path

    from app.editing.sources import register_snapshot, snapshot_accessible_in_project
    from app.pipeline.extraction import render_pdf_pages
    from app.providers import storage
    from app.tools.video.preparation import _captured_at, asset_snapshot_dir

    file_url = str(asset.file_url or "")
    name = str(asset.display_name or "")
    content_type = str((asset.meta or {}).get("content_type") or "")
    is_pdf = (
        asset.type == AssetType.SLIDES
        or file_url.lower().endswith(".pdf")
        or name.lower().endswith(".pdf")
        or content_type == "application/pdf"
    )
    if not is_pdf:
        return []

    try:
        pdf_digest = str((asset.meta or {}).get("content_sha256") or "")
        slide_pages = [k for k in (asset.slide_pages or []) if isinstance(k, str) and k]
        # Reuse existing cached page snapshots for the same asset/digest before touching storage.
        existing_rows = list((await db.scalars(
            select(SourceSnapshot).where(
                SourceSnapshot.owner_id == owner_id,
                SourceSnapshot.asset_id == asset.id,
                SourceSnapshot.kind == "image",
            )
        )).all())
        cached_by_page: dict[int, SourceSnapshot] = {}
        for snap in existing_rows:
            meta = snap.meta or {}
            if meta.get("origin") != "pdf_page":
                continue
            if pdf_digest and meta.get("pdf_digest") != pdf_digest:
                continue
            if not snapshot_accessible_in_project(snap, owner_id=owner_id, project_id=project_id):
                continue
            page_num = meta.get("pdf_page")
            if isinstance(page_num, int) and 1 <= page_num <= max_pages:
                cached_by_page[page_num] = snap

        directory = asset_snapshot_dir(asset)
        captured_at = _captured_at(asset.created_at)
        rendered_bytes: dict[int, bytes] = {}
        # Fast path: reuse already-rendered slide_pages PNG keys when present.
        if slide_pages:
            for page_num in range(1, min(max_pages, len(slide_pages)) + 1):
                if page_num in cached_by_page:
                    continue
                rendered_bytes[page_num] = await storage.read(slide_pages[page_num - 1])
        elif file_url.lower().endswith(".pdf") and any(p not in cached_by_page for p in range(1, max_pages + 1)):
            with tempfile.TemporaryDirectory() as tmpdir:
                paths = await render_pdf_pages(file_url, Path(tmpdir), max_pages=max_pages, target_width=1280)
                for page_num, page_path in enumerate(paths, start=1):
                    if page_num not in cached_by_page:
                        rendered_bytes[page_num] = page_path.read_bytes()

        target_pages = sorted(set(cached_by_page.keys()) | set(rendered_bytes.keys()))[:max_pages]
        results: list[dict[str, Any]] = []
        for page_num in target_pages:
            if page_num in cached_by_page:
                snap = cached_by_page[page_num]
            else:
                png_bytes = rendered_bytes[page_num]
                with Image.open(io.BytesIO(png_bytes)) as img:
                    width, height = img.size
                storage_key, png_digest = await store_source_bytes(
                    png_bytes, ".png", "image/png", directory=directory,
                )
                identity = uuid5(
                    UUID(int=0),
                    f"pdf-page:{asset.id}:{pdf_digest or 'unknown'}:p{page_num}",
                )
                snap = await register_snapshot(
                    db,
                    owner_id=owner_id,
                    asset=asset,
                    origin_project_id=project_id if asset.project_id is not None else None,
                    identity=identity,
                    kind="image",
                    storage_key=storage_key,
                    digest=png_digest,
                    duration_ticks=None,
                    meta={
                        "origin": "pdf_page",
                        "pdf_page": page_num,
                        "pdf_digest": pdf_digest,
                        "content_type": "image/png",
                        "width": width,
                        "height": height,
                        "title": f"{asset.display_name or 'PDF'} — page {page_num}",
                    },
                    captured_at=captured_at,
                )
            results.append({"page": page_num, "snapshot_id": str(snap.id)})
        return results
    except Exception as exc:
        logger.warning("pdf_page_snapshot_failed", asset_id=str(asset.id), error=str(exc))
        return []


async def prepare_video_materials(
    *,
    owner_id: UUID,
    project_id: UUID,
    args: Any,
    turn_id: UUID | None = None,
    observed_videos: set[UUID] | None = None,
) -> tuple[dict[str, Any], list[Any]]:
    """Commit immutable source preparation independently of any later design."""
    from app.agents.tool_progress import report_progress
    from app.editing.timing import SOURCE_TIMEBASE
    from app.pipeline.assets import create_web_page_assets_committed_from_urls
    from app.tools.material_evidence import DOCUMENTS, accessible_asset, asset_record, snapshot_evidence, word_window
    from app.tools.video.preparation import canonical_resource, read_material_evidence

    async with AsyncSessionLocal() as db:
        if getattr(args, "material_reads", None) or getattr(args, "asset_offset", None) is not None:
            return await read_material_evidence(db, owner_id=owner_id, project_id=project_id, args=args)
        snapshots: list[SourceSnapshot] = []
        referenced_assets: list[Asset] = []
        if args.material_asset_ids:
            referenced_assets = list((await db.scalars(select(Asset).where(
                Asset.id.in_(args.material_asset_ids),
                accessible_asset(owner_id, project_id, library_ids=args.material_asset_ids),
            ))).all())
            if len(referenced_assets) != len(set(args.material_asset_ids)):
                raise DesignError("every selected material asset must be accessible to this user")
            referenced_assets.sort(key=lambda item: args.material_asset_ids.index(item.id))
        media_supported = {AssetType.WEB_PAGE, AssetType.IMAGE, AssetType.VIDEO, AssetType.AUDIO}
        supported = media_supported | DOCUMENTS
        if any(asset.type not in supported for asset in referenced_assets):
            raise DesignError("video authoring accepts captured webpages, images, videos, audio, and reference documents")
        pending = [
            asset for asset in referenced_assets
            if asset.type != AssetType.WEB_PAGE
            and asset.processing_status in (AssetStatus.PENDING, AssetStatus.PROCESSING)
        ]
        if pending:
            await request_asset_processing(owner_id, {asset.id for asset in pending})
            await _await_media_settled(db, owner_id, {asset.id for asset in pending})
            referenced_assets = list((await db.scalars(select(Asset).where(
                Asset.id.in_(args.material_asset_ids),
                accessible_asset(owner_id, project_id, library_ids=args.material_asset_ids),
            ))).all())
            if len(referenced_assets) != len(set(args.material_asset_ids)):
                raise DesignError("every selected material asset must remain accessible to this user")
            referenced_assets.sort(key=lambda item: args.material_asset_ids.index(item.id))
        if any(
            asset.type != AssetType.WEB_PAGE and asset.processing_status != AssetStatus.COMPLETED
            for asset in referenced_assets
        ):
            raise DesignError("every selected source asset must be processed and readable")

        if args.material_urls or any(asset.type == AssetType.WEB_PAGE for asset in referenced_assets):
            await report_progress("view_webpage")
        requested_viewport = (
            {"width": args.viewport.width, "height": args.viewport.height}
            if getattr(args, "viewport", None) is not None
            else None
        )
        budget_skipped_urls: list[dict[str, str]] = []
        if args.material_urls:
            await create_web_page_assets_committed_from_urls(
                project_id,
                owner_id,
                args.material_urls,
                turn_id=turn_id,
                viewport=requested_viewport,
                skipped_out=budget_skipped_urls,
            )
        from app.chat.readiness import canonical_origin, canonical_url
        skipped_canon = {canonical_url(item["url"]) for item in budget_skipped_urls}
        active_urls = (
            {url.strip() for url in args.material_urls if url.strip() and canonical_url(url) not in skipped_canon}
            if args.material_urls
            else None
        )
        web_ids = {asset.id for asset in referenced_assets if asset.type == AssetType.WEB_PAGE}
        web_assets = await _ready_web_pages(
            db,
            project_id=project_id,
            owner_id=owner_id,
            asset_ids=web_ids or None,
            urls=active_urls,
            viewport=requested_viewport,
        ) if (web_ids or active_urls) else []
        failed_web_urls: list[dict[str, str]] = []
        if args.material_urls:
            requested = list(dict.fromkeys(
                url.strip() for url in args.material_urls
                if url.strip() and canonical_url(url) not in skipped_canon
            ))
            ready_canons = {
                canonical_url(str((asset.meta or {}).get("capture_url") or ""))
                for asset in web_assets
            }
            missing_urls = [url for url in requested if canonical_url(url) not in ready_canons]
            if missing_urls:
                web_rows = list((await db.scalars(
                    select(Asset).where(
                        Asset.project_id == project_id,
                        Asset.user_id == owner_id,
                        Asset.type == AssetType.WEB_PAGE,
                    ).execution_options(populate_existing=True)
                )).all())
                by_canon = {
                    canonical_url(str((row.meta or {}).get("capture_url") or "")): row
                    for row in web_rows
                    if (row.meta or {}).get("capture_url")
                }
                for url in missing_urls:
                    row = by_canon.get(canonical_url(url))
                    failed_web_urls.append({
                        "url": url,
                        "error": (
                            row.processing_error
                            if row and row.processing_error
                            else "capture failed or produced no usable views"
                        ),
                    })
                if not web_assets and not budget_skipped_urls:
                    details = ", ".join(
                        f"{item['url']} ({item['error']})" for item in failed_web_urls[:4]
                    )
                    raise DesignError(
                        f"the requested website has no usable completed capture ({details})"
                    )
        if any(not (asset.meta or {}).get("shots") for asset in web_assets):
            raise DesignError("every webpage must have real captured views")
        for asset in web_assets:
            web_snapshot = await snapshot_web_asset(db, asset, owner_id=owner_id)
            snapshots.append(web_snapshot)
            snapshots.extend(await snapshot_web_image_resources(
                db, owner_id=owner_id, web_snapshot=web_snapshot,
            ))
            if (asset.meta or {}).get("recordings"):
                snapshots.extend(await snapshot_web_recordings(db, asset, web_snapshot, owner_id=owner_id))
            if (asset.meta or {}).get("native_media"):
                snapshots.extend(await snapshot_web_native_media(db, asset, web_snapshot, owner_id=owner_id))
        reference_documents: list[dict[str, Any]] = []
        document_count = sum(a.type in DOCUMENTS for a in referenced_assets)
        for asset in referenced_assets:
            if asset.type == AssetType.WEB_PAGE:
                continue
            if asset.type in DOCUMENTS:
                row = asset_record(asset, limit=12000 // document_count)
                # Keep the document's existing top-level text contract.
                evidence = row.pop("evidence")
                doc_entry: dict[str, Any] = {
                    **row, "role": "read_only_reference_document",
                    "text": evidence.pop("text", ""), "truncated": evidence.get("truncated", False),
                    "evidence": evidence,
                }
                page_snaps = await _ensure_pdf_page_snapshots(
                    db, asset=asset, owner_id=owner_id, project_id=project_id,
                )
                if page_snaps:
                    doc_entry["page_snapshots"] = page_snaps
                reference_documents.append(doc_entry)
                continue
            await report_progress("prepare_media")
            snapshots.append(await (
                snapshot_image_asset(db, asset, owner_id=owner_id)
                if asset.type == AssetType.IMAGE
                else snapshot_video_asset(db, asset, owner_id=owner_id)
                if asset.type == AssetType.VIDEO
                else snapshot_audio_asset(db, asset, owner_id=owner_id)
            ))
        if args.material_output_ids:
            await report_progress("prepare_media")
            outputs = list((await db.scalars(
                select(Output).join(Project, Output.project_id == Project.id).where(
                    Output.id.in_(args.material_output_ids), Project.user_id == owner_id,
                )
            )).all())
            if len(outputs) != len(set(args.material_output_ids)):
                raise DesignError("every selected Output must be accessible to this user")
            outputs.sort(key=lambda item: args.material_output_ids.index(item.id))
            snapshots.extend([
                await snapshot_video_output(db, output, owner_id=owner_id)
                for output in outputs
            ])
        music_ids = getattr(args, "material_music_ids", None)
        if music_ids:
            await report_progress("import_music")
            from app.models.tables import Music
            tracks = list((await db.scalars(select(Music).where(
                Music.id.in_(music_ids),
                (Music.is_public.is_(True)) | (Music.generated_by_user_id == owner_id),
            ))).all())
            if len(tracks) != len(set(music_ids)):
                raise DesignError("every selected Music id must name a public or user-owned library piece; Music ids are distinct from Asset ids")
            tracks.sort(key=lambda track: music_ids.index(track.id))
            for track in tracks:
                snapshot = await snapshot_music_track(db, track, owner_id=owner_id)
                snapshots.append(snapshot)
        targets = list(getattr(args, "material_targets", None) or [])
        if targets:
            await report_progress("prepare_media")
            selected = list((await db.scalars(select(SourceSnapshot).where(
                SourceSnapshot.id.in_({target.snapshot_id for target in targets}),
                SourceSnapshot.owner_id == owner_id,
            ))).all())
            from app.editing.sources import snapshot_accessible_in_project
            if len(selected) != len({target.snapshot_id for target in targets}) or any(
                not snapshot_accessible_in_project(source, owner_id=owner_id, project_id=project_id)
                for source in selected
            ):
                raise DesignError("every selected source target must be accessible in this project")
            for target in targets:
                source = next(item for item in selected if item.id == target.snapshot_id)
                if source.kind != "web" and (target.view_id or target.element_id):
                    raise DesignError("view_id/element_id targets apply only to web snapshots")
            for source in selected:
                if source in snapshots:
                    continue
                snapshots.append(source)
                view_ids = {
                    target.view_id for target in targets
                    if target.snapshot_id == source.id and target.view_id
                }
                if view_ids:
                    snapshots.extend(await snapshot_web_image_resources(
                        db, owner_id=owner_id, web_snapshot=source, view_ids=view_ids,
                    ))
        snapshots = list({snapshot.id: snapshot for snapshot in snapshots}.values())
        await db.commit()
        omitted: list[dict[str, str]] = []
        evidence: dict[str, Any] = {}
        pages = [snapshot for snapshot in snapshots if snapshot.kind == "web"]
        views = _view_facts(pages)
        images = await _view_media_inputs(
            pages, views,
            omitted=omitted,
            targets=targets or None,
        )
        # Automatically discovered media & web_view images belong in the catalog
        # until explicitly requested via material_targets.
        selected_ids = {target.snapshot_id for target in targets}
        fixed_candidates = [
            snapshot for snapshot in snapshots
            if snapshot.id in selected_ids
            or (snapshot.meta or {}).get("origin") not in ("web_view", "web_native_media", "web_recording")
        ]
        fixed_max_items = max(4, min(8, len(selected_ids)))
        fixed_kwargs: dict[str, Any] = {
            "omitted": omitted,
            "continuous_video": getattr(args, "video_observation", "representative_frames") == "continuous",
            "evidence": evidence,
            "observed_videos": observed_videos,
        }
        if fixed_max_items > 4:
            fixed_kwargs["max_items"] = fixed_max_items
        images.extend(await _fixed_media_inputs(fixed_candidates, **fixed_kwargs))
        names = {a.id: a.display_name for a in referenced_assets}
        excerpt_limit = min(1200, 12000 // max(1, sum(s.kind in {"audio", "video"} for s in snapshots)))
        resources = []
        for snapshot in snapshots:
            resource = canonical_resource(
                snapshot,
                target=next(
                    (target for target in targets if target.snapshot_id == snapshot.id),
                    None,
                ),
            )
            if str(snapshot.id) in evidence:
                resource["model_evidence"] = evidence[str(snapshot.id)]
            if snapshot.kind in {"audio", "video"}:
                meta = snapshot.meta or {}
                resource.update(
                    evidence=snapshot_evidence(snapshot, limit=excerpt_limit),
                    name=meta.get("title") or names.get(snapshot.asset_id),
                    word_count=len(meta.get("words") or []),
                    media=meta.get("media"),
                )
                resource["audio_available_to_model"] = False
                if (resource.get("model_evidence", {}).get("continuous_review")
                        and (meta.get("media") or {}).get("has_audio")):
                    from app.providers.llm import get_llm_client

                    resource["audio_available_to_model"] = bool(
                        getattr(get_llm_client().capabilities, "understands_video_audio", False)
                    )
                if snapshot.duration_ticks:
                    resource["duration_seconds"] = snapshot.duration_ticks / SOURCE_TIMEBASE
                    if snapshot.kind == "video" and snapshot.duration_ticks <= 60 * SOURCE_TIMEBASE:
                        resource["asr"] = word_window(snapshot)
            if snapshot.kind in {"audio", "video"} and "audio_profile" in (snapshot.meta or {}):
                from app.tools.music.beats import audio_profile_summary
                resource["audio_profile"] = audio_profile_summary(snapshot.meta["audio_profile"], limit=64)
            resources.append(resource)
        _label_web_view_resources(resources, views)
        if pages:
            from app.config import settings as app_settings

            all_web_rows = list((await db.scalars(
                select(Asset).where(
                    Asset.project_id == project_id,
                    Asset.user_id == owner_id,
                    Asset.type == AssetType.WEB_PAGE,
                )
            )).all())
            subpages_by_origin: dict[str, set[str]] = {}
            for row in all_web_rows:
                row_meta = row.meta or {}
                if row_meta.get("capture_plan") or row.processing_status == AssetStatus.FAILED:
                    continue
                row_url = row_meta.get("capture_url")
                if not row_url:
                    continue
                raw_depth = row_meta.get("capture_depth")
                row_depth = (
                    int(raw_depth)
                    if isinstance(raw_depth, int) and raw_depth >= 0
                    else (1 if row_meta.get("discovered_from") else 0)
                )
                if row_depth >= 1:
                    orig = canonical_origin(row_url)
                    if orig:
                        subpages_by_origin.setdefault(orig, set()).add(canonical_url(row_url))
            max_sub = app_settings.web_capture_max_subpages_per_origin
            for resource in resources:
                if resource.get("kind") != "web" or not isinstance(resource.get("route_budget"), dict):
                    continue
                orig = canonical_origin(str(resource.get("canonical_url") or ""))
                used = len(subpages_by_origin.get(orig, set())) if orig else 0
                remaining = max(0, max_sub - used)
                resource["route_budget"] = {
                    **resource["route_budget"],
                    "subpages_captured": used,
                    "subpages_remaining": remaining,
                    "can_explore_subpages": bool(resource["route_budget"].get("can_explore_subpages")) and remaining > 0,
                }
        brand_palette_facts = extract_css_brand_palette_facts(pages)
        return {
            "resources": resources,
            **({"brand_palette_facts": brand_palette_facts} if brand_palette_facts else {}),
            **({"reference_documents": reference_documents} if reference_documents else {}),
            **({"failed_web_urls": failed_web_urls} if failed_web_urls else {}),
            **({"skipped_web_urls": budget_skipped_urls} if budget_skipped_urls else {}),
            **(
                {
                    "note": (
                        "Some requested subpages exceeded the configured capture depth or per-site "
                        "subpage budget and were skipped. Use already-captured pages or call "
                        "read_web_page for lightweight read-only inspection."
                    )
                }
                if budget_skipped_urls
                else {}
            ),
            "context_keys": [f"snapshot:{snapshot.id}:{snapshot.digest}" for snapshot in snapshots],
            "media_files": len(images),
            "media_omitted": omitted,
        }, images


def extract_css_brand_palette_facts(pages: list[SourceSnapshot]) -> dict[str, Any] | None:
    """Extract deterministic Playwright computed CSS colors & typography from frozen web snapshots."""
    import re

    for snapshot in pages:
        raw = (snapshot.meta or {}).get("css_facts") or (snapshot.meta or {}).get("computed_styles")
        if not isinstance(raw, dict) or not raw.get("canvas_bg"):
            continue
        typo = raw.get("typography") if isinstance(raw.get("typography"), dict) else {}
        accents = [
            c.strip().upper()
            for c in (raw.get("accent_colors") or [])
            if isinstance(c, str) and re.fullmatch(r"#[0-9A-Fa-f]{6}", c.strip())
        ]
        polarity = "dark" if raw.get("theme_polarity") == "dark" else "light"
        return {
            "theme_polarity": polarity,
            "website_bg": str(raw["canvas_bg"]).strip().upper(),
            "surface_bg": raw.get("surface_bg"),
            "primary_ink": raw.get("primary_ink"),
            "accent_color": accents[0] if accents else None,
            "accent_colors": accents[:4],
            "heading_font": (typo.get("heading") or {}).get("font_family") if isinstance(typo.get("heading"), dict) else None,
            "body_font": (typo.get("body") or {}).get("font_family") if isinstance(typo.get("body"), dict) else None,
        }
    return None


async def capture_video_web(
    *,
    owner_id: UUID,
    project_id: UUID,
    request: CaptureRequest,
) -> tuple[dict[str, Any], list[Any]]:
    """Bind and mechanically compile a generic CaptureRequest, then return partials."""
    from app.tools.video.preparation import canonical_resource

    async with AsyncSessionLocal() as db:
        source = await db.get(SourceSnapshot, request.source_snapshot_id)
        if source is None or source.owner_id != owner_id or source.kind != "web" or source.origin_project_id not in (None, project_id):
            raise DesignError("CaptureRequest source snapshot is not an accessible frozen webpage")
        bound = compile_capture_request(
            request,
            snapshots=[{
                "id": source.id,
                "kind": source.kind,
                "digest": source.digest,
                "meta": source.meta or {},
            }],
        )
        snapshot = await _try_local_crop_capture_plan(
            db, owner_id=owner_id, project_id=project_id, source=source, request=request, plan=bound,
        )
        capture_asset = None
        if snapshot is None:
            capture_asset, snapshot = await _execute_capture_plan(
                db, owner_id=owner_id, project_id=project_id, plan=bound,
            )
        derivation_issues: list[dict[str, str]] = []
        snapshots = [snapshot]
        snapshots.extend(await snapshot_web_image_resources(
            db, owner_id=owner_id, web_snapshot=snapshot, issues=derivation_issues,
        ))
        if capture_asset is not None and bound.record_clips:
            snapshots.extend(await snapshot_web_recordings(db, capture_asset, snapshot, owner_id=owner_id))
        await db.commit()
        omitted: list[dict[str, str]] = []
        views = _view_facts([snapshot])
        images = await _view_media_inputs([snapshot], views, omitted=omitted)
        snapshot_meta = snapshot.meta or {}
        snapshot_issues = list(snapshot_meta.get("capture_issues") or [])
        all_issues = snapshot_issues + derivation_issues
        issues = all_issues[:64]
        source_issue_count = int(
            snapshot_meta.get("capture_issue_count") or len(snapshot_issues)
        )
        issue_count = source_issue_count + len(derivation_issues)
        resources: list[dict[str, Any]] = []
        for item in snapshots:
            resource = canonical_resource(item)
            resource.pop("artifact_role", None)
            resource.pop("paired_view_id", None)
            role = str((item.meta or {}).get("artifact_role") or "view")
            resource["capture_kind"] = {
                "cutout": "elements", "blank_plate": "blank_plate",
            }.get(role, "page")
            if item.kind == "video":
                resource["capture_kind"] = "recording"
            if item.kind == "web":
                resource.pop("lines", None)
                for view in resource.get("views") or []:
                    view.pop("artifact_role", None)
                    view.pop("paired_view_id", None)
                    view_role = str(next(
                        candidate.get("artifact_role") or "view"
                        for candidate in (item.meta or {}).get("views") or []
                        if candidate.get("view_id") == view.get("view_id")
                    ))
                    view["capture_kind"] = {
                        "cutout": "elements", "blank_plate": "blank_plate",
                    }.get(view_role, "page")
                    view["elements"] = [
                        element for element in view.get("elements") or []
                        if element.get("target_id") is not None or element.get("member_id") is not None
                    ]
            resources.append(resource)
        _label_web_view_resources(resources, views)
        return {
            "resources": resources,
            "context_keys": [f"snapshot:{item.id}:{item.digest}" for item in snapshots],
            "capture_request_digest": capture_plan_digest(bound),
            "source_snapshot_id": str(source.id),
            "snapshot_id": str(snapshot.id),
            "snapshot_digest": snapshot.digest,
            "refreshed": capture_asset is not None,
            "partial": bool(all_issues),
            "issues": issues,
            "issue_count": issue_count,
            "issues_truncated": bool(snapshot_meta.get("capture_issues_truncated")) or issue_count > len(issues),
            "media_files": len(images),
            "media_omitted": omitted,
        }, images
