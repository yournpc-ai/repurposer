"""WEB_PAGE asset processor: capture orchestration + meta/storage writeback.

Same family as ``extraction.py`` / ``prosody.py``: the tool
(``tools/research/capture.py``) owns the capability (fetch + extract +
screenshot + SSRF policy); this module owns the asset-shaped plumbing —
read the URL off ``meta.capture_url``, run the capture, put the screenshot
in object storage, return the ProcessResult delta.

Single-processor chain (asset_processing.PROCESSORS): the content hash
can't run at the chain head here — a web_page is born with no file and no
text, so this processor stamps ``meta.content_sha256`` from its own yield.
"""

import asyncio
import hashlib
import io
import ipaddress
from typing import Any
from urllib.parse import urlsplit, urlunsplit

import structlog
from PIL import Image

from app.config import settings
from app.models.schemas import WebPageMeta
from app.models.tables import Asset
from app.providers.storage import get_project_output_dir, save
from app.tools.research.capture import (
    WINDOW_HEIGHT,
    WINDOW_WIDTH,
    CaptureError,
    CapturePlan,
    capture_page,
    capture_plan_digest,
    capture_shots,
    css_pixel_box,
    manifest_content_hash,
)

logger = structlog.get_logger()

_UPLOAD_CONCURRENCY = 8


async def _save_concurrent(
    uploads: list[tuple[str, bytes, str]],
    *,
    concurrency: int = _UPLOAD_CONCURRENCY,
) -> dict[str, Exception | None]:
    """Upload unique storage keys with bounded concurrency; return per-key error (or None)."""
    unique_by_key: dict[str, tuple[bytes, str]] = {}
    for key, data, content_type in uploads:
        if key not in unique_by_key:
            unique_by_key[key] = (data, content_type)
    if not unique_by_key:
        return {}
    sem = asyncio.Semaphore(max(1, concurrency))

    async def _one(key: str, data: bytes, content_type: str) -> tuple[str, Exception | None]:
        async with sem:
            try:
                await save(key, data, content_type=content_type)
            except Exception as exc:
                return key, exc
            return key, None

    pairs = await asyncio.gather(
        *(_one(key, data, content_type) for key, (data, content_type) in unique_by_key.items())
    )
    return dict(pairs)


def _www_fallback_url(url: str) -> str | None:
    """Return the ``www.`` host variant for a bare public apex domain (e.g. ``https://oxvalue.ai``)."""
    try:
        parsed = urlsplit(url.strip())
    except ValueError:
        return None
    if parsed.scheme.lower() not in {"http", "https"}:
        return None
    host = (parsed.hostname or "").lower().rstrip(".")
    if not host or host.startswith("www.") or host.count(".") != 1:
        return None
    if host.endswith((".local", ".localhost", ".internal", ".lan", ".arpa")):
        return None
    try:
        ipaddress.ip_address(host)
        return None
    except ValueError:
        pass
    if "@" in parsed.netloc:
        userinfo, hostport = parsed.netloc.rsplit("@", 1)
        netloc = f"{userinfo}@www.{hostport}"
    else:
        netloc = f"www.{parsed.netloc}"
    return urlunsplit((parsed.scheme, netloc, parsed.path, parsed.query, parsed.fragment))


def _png_size(data: bytes) -> tuple[int, int]:
    with Image.open(io.BytesIO(data)) as image:
        if image.format != "PNG":
            raise ValueError("web capture did not produce a PNG")
        return image.size


async def web_capture_processor(asset: Asset, _prior: Any) -> "Any":
    """Capture the asset's URL and fold the yield into the asset row.

    A capture failure (blocked / unreachable / non-HTML) raises — the chain
    settles the asset FAILED with the honest line. A missing screenshot is
    NOT a failure: the research manifest is the substance, and the card
    shows an honest absence (screenshot_key simply absent).
    """
    from app.pipeline.asset_processing import ProcessResult  # avoid cycle at import time

    source_meta = asset.meta or {}
    url = source_meta.get("capture_url") if isinstance(source_meta, dict) else None
    if not url:
        raise ValueError("web_page asset missing meta.capture_url")

    raw_plan = source_meta.get("capture_plan")
    plan = CapturePlan.model_validate(raw_plan) if raw_plan is not None else None
    raw_viewport = source_meta.get("capture_viewport")
    requested_viewport: tuple[int, int] | None = (
        (int(raw_viewport["width"]), int(raw_viewport["height"]))
        if isinstance(raw_viewport, dict)
        and raw_viewport.get("width")
        and raw_viewport.get("height")
        else None
    )
    raw_depth = source_meta.get("capture_depth")
    discovered_from = source_meta.get("discovered_from")
    capture_depth = (
        int(raw_depth)
        if isinstance(raw_depth, int) and raw_depth >= 0
        else (1 if discovered_from else 0)
    )
    parent_asset_id = source_meta.get("parent_asset_id")
    collect_routes = capture_depth < settings.web_capture_max_depth
    if plan is not None and plan.capture_url != url:
        raise ValueError("web_page capture_url does not match its CapturePlan route")
    if plan is not None:
        outcome = await capture_shots(plan)
    else:
        async def _run_capture_page(target_url: str):
            kwargs: dict[str, Any] = {}
            if requested_viewport is not None:
                kwargs["viewport"] = requested_viewport
            if not collect_routes:
                kwargs["collect_routes"] = False
            return await capture_page(target_url, **kwargs)

        try:
            outcome = await _run_capture_page(url)
        except CaptureError as first_err:
            www_url = _www_fallback_url(url)
            if not www_url:
                raise
            logger.info(
                "web_capture_apex_fallback_to_www",
                asset_id=str(asset.id),
                original_url=url,
                fallback_url=www_url,
                reason=str(first_err),
            )
            try:
                outcome = await _run_capture_page(www_url)
                url = www_url
            except CaptureError:
                raise first_err

    meta: dict = {
        "capture_url": url,
        "capture_depth": capture_depth,
        "research": outcome.research.model_dump(),
        # The chain-head hash seat's mirror: content-addressing key stamped
        # from the capture's own text yield (期 1 前移 same law).
        "content_sha256": manifest_content_hash(outcome.text),
    }
    if parent_asset_id:
        meta["parent_asset_id"] = str(parent_asset_id)
    if collect_routes and outcome.site_routes:
        meta["site_routes"] = list(outcome.site_routes)
    if outcome.css_facts:
        meta["css_facts"] = outcome.css_facts
    if outcome.warnings:
        meta["capture_warnings"] = list(outcome.warnings)
    if plan is not None:
        meta["capture_plan"] = plan.model_dump(mode="json")
        meta["capture_plan_digest"] = capture_plan_digest(plan)
        meta["capture_issues"] = outcome.capture_issues
        meta["capture_issue_count"] = outcome.capture_issue_count
        meta["capture_issues_truncated"] = outcome.capture_issues_truncated
    if requested_viewport is not None:
        meta["capture_viewport"] = {
            "width": requested_viewport[0],
            "height": requested_viewport[1],
        }
    origin = source_meta.get("origin")
    if origin is not None:
        meta["origin"] = origin
    if discovered_from:
        meta["discovered_from"] = discovered_from
    turn_id = (asset.meta or {}).get("turn_id")
    if turn_id:
        meta["turn_id"] = turn_id

    if outcome.screenshot is not None and plan is None:
        if asset.project_id is None:
            # web_page assets are born project-bound; refuse the odd row
            # honestly rather than writing an unprefixable key.
            raise ValueError("web_page asset without project_id")
        key = f"{get_project_output_dir(asset.project_id, asset.user_id)}/web-capture-{asset.id}.png"
        await save(key, outcome.screenshot, content_type="image/png")
        meta["screenshot_key"] = key
        # The viewport's real pixels — the card's aspect truth (same law as
        # the chain-head probe's meta.width/height).
        meta["width"], meta["height"] = _png_size(outcome.screenshot)

    if outcome.page is not None:
        if asset.project_id is None:
            raise ValueError("web_page asset without project_id")
        page = outcome.page
        page_key = (
            f"{get_project_output_dir(asset.project_id, asset.user_id)}"
            f"/web-capture-{asset.id}-page.png"
        )
        await save(page_key, page.png, content_type="image/png")
        width, height = _png_size(page.png)
        meta["page"] = {
            "key": page_key,
            "width": width,
            "height": height,
            "css_width": page.css_width,
            "css_height": page.css_height,
            "device_scale_factor": page.device_scale_factor,
        }

    stored_bytes = 0
    if outcome.shots:
        if asset.project_id is None:
            raise ValueError("web_page asset without project_id")
        out_dir = get_project_output_dir(asset.project_id, asset.user_id)
        shots_meta: list[dict] = []
        issue_count = outcome.capture_issue_count

        def record_issue(shot: Any, error: Any) -> None:
            nonlocal issue_count
            issue_count += 1
            if len(outcome.capture_issues) < 64:
                outcome.capture_issues.append({
                    key: value
                    for key, value in {
                        "state_id": shot.state_id,
                        "output_id": shot.output_id or shot.view_id,
                        "target_id": shot.target_id,
                        "member_id": shot.member_id,
                        "error": str(error)[:300],
                    }.items()
                    if value is not None
                })
            else:
                outcome.capture_issues_truncated = True

        # Phase 1: deterministic budget acceptance & key planning in original order.
        planned_bytes = stored_bytes
        planned_shots: list[dict[str, Any]] = []
        pending_uploads: list[tuple[str, bytes, str]] = []
        for i, shot in enumerate(outcome.shots):
            if planned_bytes + len(shot.png) > settings.web_capture_max_bytes:
                planned_shots.append({"shot": shot, "status": "budget_exceeded"})
                continue
            try:
                if plan is not None:
                    shot_hash = hashlib.sha256(shot.png).hexdigest()[:12]
                    shot_key = (
                        f"{out_dir}/web-capture-{asset.id}-{shot_hash}.png"
                        if i == 0
                        else f"{out_dir}/web-capture-{asset.id}-{shot_hash}-s{i}.png"
                    )
                elif i == 0:
                    shot_key = meta["screenshot_key"]
                else:
                    shot_key = f"{out_dir}/web-capture-{asset.id}-s{i}.png"
            except Exception as exc:
                planned_shots.append({"shot": shot, "status": "plan_error", "error": exc})
                continue

            needs_shot_upload = plan is not None or i > 0
            if needs_shot_upload:
                pending_uploads.append((shot_key, shot.png, "image/png"))
            planned_bytes += len(shot.png)

            planned_elements: list[dict[str, Any]] = []
            for raw_element in shot.elements:
                image = outcome.element_images.get(str(raw_element.get("id")))
                if image is None:
                    planned_elements.append({"raw_element": raw_element, "image": None})
                elif planned_bytes + len(image) > settings.web_capture_max_bytes:
                    planned_elements.append({
                        "raw_element": raw_element,
                        "image": image,
                        "status": "budget_exceeded",
                    })
                else:
                    try:
                        if plan is not None:
                            img_hash = hashlib.sha256(image).hexdigest()[:12]
                            image_key = f"{out_dir}/web-capture-{asset.id}-{raw_element['id']}-{img_hash}.png"
                        else:
                            image_key = f"{out_dir}/web-capture-{asset.id}-{raw_element['id']}.png"
                    except Exception as exc:
                        planned_elements.append({
                            "raw_element": raw_element,
                            "image": image,
                            "status": "plan_error",
                            "error": exc,
                        })
                    else:
                        pending_uploads.append((image_key, image, "image/png"))
                        planned_bytes += len(image)
                        planned_elements.append({
                            "raw_element": raw_element,
                            "image": image,
                            "status": "upload",
                            "image_key": image_key,
                        })

            planned_shots.append({
                "shot": shot,
                "status": "ok",
                "shot_key": shot_key,
                "needs_shot_upload": needs_shot_upload,
                "planned_elements": planned_elements,
            })

        # Phase 2: bounded concurrent upload of all accepted shot & element PNGs.
        upload_errors = await _save_concurrent(pending_uploads)

        # Phase 3: deterministic assembly & issue recording in exact original order.
        for item in planned_shots:
            shot = item["shot"]
            status = item["status"]
            if status == "budget_exceeded":
                record_issue(shot, "captured image storage budget exceeded")
                continue
            if status == "plan_error":
                record_issue(shot, f"captured view storage failed: {item['error']}")
                continue

            shot_key = item["shot_key"]
            if item["needs_shot_upload"]:
                shot_err = upload_errors.get(shot_key)
                if shot_err is not None:
                    record_issue(shot, f"captured view storage failed: {shot_err}")
                    continue

            try:
                stored_bytes += len(shot.png)
                elements: list[dict] = []
                for elem_item in item["planned_elements"]:
                    element = dict(elem_item["raw_element"])
                    css_box = element.get("css_box")
                    if isinstance(css_box, dict):
                        element["device_scale_factor"] = shot.device_scale_factor
                        element["pixel_box"] = css_pixel_box(css_box, shot.device_scale_factor)
                    image = elem_item["image"]
                    if image is not None:
                        elem_status = elem_item["status"]
                        if elem_status == "budget_exceeded":
                            record_issue(shot, "element image storage budget exceeded")
                        elif elem_status == "plan_error":
                            record_issue(shot, f"element image storage failed: {elem_item['error']}")
                        else:
                            image_key = elem_item["image_key"]
                            elem_err = upload_errors.get(image_key)
                            if elem_err is not None:
                                record_issue(shot, f"element image storage failed: {elem_err}")
                            else:
                                try:
                                    element["image_width"], element["image_height"] = _png_size(image)
                                    element["image_key"] = image_key
                                    stored_bytes += len(image)
                                except Exception as exc:
                                    record_issue(shot, f"element image storage failed: {exc}")
                    elements.append(element)
                shot_meta = {
                    "key": shot_key,
                    "y": shot.y,
                    "heading": shot.heading,
                    "elements": elements,
                    "css_width": (
                        plan.viewport.width
                        if plan is not None
                        else requested_viewport[0]
                        if requested_viewport is not None
                        else WINDOW_WIDTH
                    ),
                    "css_height": (
                        plan.viewport.height
                        if plan is not None
                        else requested_viewport[1]
                        if requested_viewport is not None
                        else WINDOW_HEIGHT
                    ),
                    "device_scale_factor": shot.device_scale_factor,
                }
                for field_name in (
                    "view_id", "state_id", "output_id", "artifact_role", "paired_view_id",
                    "target_id", "target_ids", "target_element_id", "member_id", "transparent",
                    "route", "actions", "page_height", "region_text",
                    "region_text_truncated", "region_visually_truncated",
                ):
                    value = getattr(shot, field_name)
                    if value is not None:
                        shot_meta[field_name] = value
                shots_meta.append(shot_meta)
                if plan is not None and "screenshot_key" not in meta and shot.artifact_role in {"view", "hero"}:
                    meta["screenshot_key"] = shot_key
                    meta["width"], meta["height"] = _png_size(shot.png)
            except Exception as exc:
                record_issue(shot, f"captured view storage failed: {exc}")
        if plan is not None and not shots_meta:
            raise CaptureError("final webpage capture could not store any usable views")
        meta["shots"] = shots_meta
        if plan is not None:
            meta["capture_issue_count"] = issue_count
            meta["capture_issues_truncated"] = (
                outcome.capture_issues_truncated or issue_count > len(outcome.capture_issues)
            )

    if outcome.page is not None:
        stored_bytes += len(outcome.page.png)
    if outcome.recordings:
        directory = get_project_output_dir(asset.project_id, asset.user_id)
        meta["recordings"] = []
        planned_bytes = stored_bytes
        planned_recordings: list[tuple[str, bytes, str, str]] = []
        for clip_id, data in outcome.recordings.items():
            if plan is None and planned_bytes + len(data) > settings.web_capture_max_bytes:
                continue
            planned_bytes += len(data)
            digest = hashlib.sha256(data).hexdigest()
            key = f"{directory}/web-recordings/{digest}.mp4"
            planned_recordings.append((clip_id, data, digest, key))
        rec_errors = await _save_concurrent(
            [(key, data, "video/mp4") for _, data, _, key in planned_recordings]
        )
        for clip_id, data, digest, key in planned_recordings:
            err = rec_errors.get(key)
            if err is not None:
                if plan is not None:
                    raise err
                logger.warning("web_native_storage_failed", clip_id=clip_id, error=str(err))
                continue
            stored_bytes += len(data)
            meta["recordings"].append({"clip_id": clip_id, "key": key, "digest": digest})

    if outcome.native_media:
        directory = get_project_output_dir(asset.project_id, asset.user_id)
        meta["native_media"] = []
        planned_bytes = stored_bytes
        planned_media: list[tuple[Any, str, str]] = []
        for media in outcome.native_media:
            if planned_bytes + len(media.png) > settings.web_capture_max_bytes:
                continue
            planned_bytes += len(media.png)
            digest = hashlib.sha256(media.png).hexdigest()
            key = f"{directory}/web-native/{digest}.png"
            planned_media.append((media, digest, key))
        media_errors = await _save_concurrent(
            [(key, media.png, "image/png") for media, _, key in planned_media]
        )
        for media, digest, key in planned_media:
            err = media_errors.get(key)
            if err is not None:
                logger.warning("web_native_storage_failed", media_id=media.media_id, error=str(err))
                continue
            stored_bytes += len(media.png)
            meta["native_media"].append({
                "media_id": media.media_id, "role": media.role, "title": media.title,
                "width": media.width, "height": media.height, "has_alpha": media.has_alpha,
                "source_url": media.source_url, "key": key, "digest": digest,
            })

    # Contract check on our own writeback (the meta schema's seat):
    WebPageMeta.model_validate(meta)

    logger.info(
        "web_capture_processed",
        asset_id=str(asset.id),
        url=url,
        chars=len(outcome.text),
        screenshot=bool(outcome.screenshot),
        capture_depth=capture_depth,
        site_routes=len(outcome.site_routes),
        discovered=len(outcome.discovered),
        warnings=outcome.warnings,
    )
    return ProcessResult(
        extracted_text=outcome.text,
        meta=meta,
        # Auto-spawning is opt-in (web_capture_auto_discover=False by default);
        # normally the model picks routes explicitly from meta["site_routes"].
        discovered_urls=(
            outcome.discovered
            if (settings.web_capture_auto_discover and not discovered_from and collect_routes)
            else []
        ),
    )
