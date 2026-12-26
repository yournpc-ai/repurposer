"""Application IO for pinned media and fonts; no Composition content writes.

Existing capture/storage owns bytes. Editing owns snapshot registration,
version bindings, validation and pure font descriptors.
"""
from __future__ import annotations

import asyncio
import hashlib
import io
import json
import re
from collections.abc import Iterable
from datetime import UTC, datetime
from fractions import Fraction
from pathlib import Path
from uuid import UUID, uuid5
from typing import Any

import av
import structlog
from PIL import Image
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.editing.fonts import DISPLAY_FONTS, FONT_FILES, font_storage_key
from app.editing.schemas import captured_element_box
from app.editing.sources import register_snapshot
from app.editing.timing import SOURCE_TIMEBASE
from app.models.schemas import AssetStatus, AssetType, canonical_json_hash
from app.models.tables import Asset, Output, Project, SourceSnapshot, now_utc
from app.pipeline.music import AUDIO_EXT, music_file_path
from app.providers import storage
from app.tools.music.beats import analyze_audio_profile, audio_profile_summary

_FONT_ROOT = Path(__file__).resolve().parents[3] / "assets" / "fonts"

_SUFFIX = re.compile(r"^\.[a-z0-9]{1,8}$", re.IGNORECASE)

# The citation manifest's field order (title first — the page's own lead;
# links last — navigation chrome is the weakest citation).
_RESEARCH_FIELDS = ("title", "description", "h1", "h2", "h3", "paragraphs", "body", "buttons", "links")


def _research_lines(research: Any) -> list[dict[str, Any]]:
    """Freeze the capture's research manifest into citable lines (kind/text).
    Read-tolerant: a capture without research freezes an empty list (the
    design's grounding then fails honestly on having nothing to cite)."""
    if not isinstance(research, dict):
        return []
    kind_of = {
        "title": "title",
        "description": "description",
        "h1": "h1",
        "h2": "h2",
        "h3": "h3",
        "paragraphs": "paragraph",
        "body": "text",
        "buttons": "button",
        "links": "link",
    }
    lines: list[dict[str, Any]] = []
    for field_name in _RESEARCH_FIELDS:
        value = research.get(field_name)
        items = value if isinstance(value, list) else ([value] if value else [])
        for item in items:
            text = str(item or "").strip()
            if text:
                lines.append({"kind": kind_of[field_name], "text": text})
    return lines


def _round_half_up(value: Fraction) -> int:
    return (2 * value.numerator + value.denominator) // (2 * value.denominator)


def _captured_at(value: datetime | None) -> datetime:
    if value is None:
        return datetime.now(UTC)
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value


def asset_snapshot_dir(asset: Asset) -> str:
    if asset.project_id is not None:
        return storage.snapshot_dir(asset.user_id, asset.project_id)
    if asset.persona_id is not None:
        return f"{storage.get_persona_upload_dir(asset.persona_id, asset.user_id)}/snapshots"
    return storage.library_dir(asset.user_id, asset.id)


async def store_source_bytes(data: bytes, suffix: str, content_type: str, *, directory: str) -> tuple[str, str]:
    """Store bytes under their digest and verify a pre-existing object.

    This helper does not create an Asset or SourceSnapshot; fixture/asset
    preparation and the snapshot writers share the same immutable-key law.
    """
    if not _SUFFIX.fullmatch(suffix):
        raise ValueError(f"unsafe source suffix {suffix!r}")
    digest = hashlib.sha256(data).hexdigest()
    key = f"{directory}/{digest}{suffix.lower()}"
    if await storage.exists(key):
        existing = await storage.read(key)
        if hashlib.sha256(existing).hexdigest() != digest:
            raise ValueError(f"immutable source object {key} does not match its digest")
    else:
        await storage.save(key, data, content_type=content_type)
    return key, digest


async def _freeze_png(source_key: str, directory: str) -> dict[str, Any]:
    """Copy one captured PNG to its immutable source identity and retain
    the actual pixel dimensions used by CSS-to-image mappings."""
    data = await storage.read(source_key)
    key, digest = await store_source_bytes(data, ".png", "image/png", directory=directory)
    with Image.open(io.BytesIO(data)) as image:
        if image.format != "PNG":
            raise ValueError(f"web capture {source_key} is not a PNG")
        width, height = image.size
    return {"storage_key": key, "digest": digest, "width": width, "height": height}


async def _freeze_pngs_concurrent(
    source_keys: Iterable[str],
    directory: str,
    *,
    concurrency: int = 8,
) -> dict[str, dict[str, Any]]:
    """Freeze unique captured PNG keys concurrently while preserving key order."""
    unique_keys = list(dict.fromkeys(source_keys))
    if not unique_keys:
        return {}
    sem = asyncio.Semaphore(max(1, concurrency))

    async def _one(key: str) -> tuple[str, dict[str, Any]]:
        async with sem:
            return key, await _freeze_png(key, directory)

    pairs = await asyncio.gather(*(_one(key) for key in unique_keys))
    return dict(pairs)


def align_cutout_png(data: bytes, paired_view: dict[str, Any], target_id: str) -> bytes:
    """Place real transparent target pixels in their frozen viewport, without scaling."""
    width, height = int(paired_view["width"]), int(paired_view["height"])
    target = next((e for e in paired_view.get("elements", []) if e.get("id") == target_id), None)
    if target is None:
        raise ValueError("cutout target is absent from its paired view")
    left = round((target["x"] - target["w"] / 2) * width)
    top = round((target["y"] - target["h"] / 2) * height)
    with Image.open(io.BytesIO(data)) as image:
        if image.format != "PNG" or "A" not in image.getbands():
            raise ValueError("cutout needs a real transparent PNG; recapture the target")
        expected = (round(target["w"] * width), round(target["h"] * height))
        if any(abs(a - b) > 2 for a, b in zip(image.size, expected)):
            raise ValueError("cutout pixels do not match the paired target dimensions")
        if left < 0 or top < 0 or left + image.width > width or top + image.height > height:
            raise ValueError("cutout target extends outside its frozen viewport")
        canvas = Image.new("RGBA", (width, height), (0, 0, 0, 0))
        canvas.paste(image.convert("RGBA"), (left, top))
    output = io.BytesIO()
    canvas.save(output, format="PNG")
    return output.getvalue()


async def snapshot_web_cutout_canvas(db, *, owner_id, web_snapshot, view_id):
    """Align a transparent cutout to its captured viewport for native image layers."""
    from app.editing.sources import register_web_view_snapshot
    raw = await register_web_view_snapshot(
        db, owner_id=owner_id, web_snapshot=web_snapshot, view_id=view_id,
    )
    if raw.meta.get("artifact_role") != "cutout":
        return raw
    paired = next((v for v in web_snapshot.meta.get("views", [])
                   if v.get("view_id") == raw.meta.get("paired_view_id")), None)
    if paired is None or not paired.get("state_id") or paired.get("state_id") != next(
        v.get("state_id") for v in web_snapshot.meta["views"] if v.get("view_id") == view_id
    ):
        raise ValueError("cutout and populated view must share a frozen state")
    data = await storage.read(raw.storage_key)
    if hashlib.sha256(data).hexdigest() != raw.digest:
        raise ValueError("cutout PNG differs from its frozen digest")
    canvas = align_cutout_png(data, paired, raw.meta["target_element_id"])
    key, digest = await store_source_bytes(canvas, ".png", "image/png", directory=raw.storage_key.rsplit("/", 1)[0])
    return await register_snapshot(
        db, owner_id=owner_id, asset=None, origin_project_id=raw.origin_project_id,
        kind="image", storage_key=key,
        digest=digest, duration_ticks=None, captured_at=web_snapshot.captured_at,
        identity=uuid5(raw.id, "full-canvas-v1:" + str(paired["view_id"])),
        meta={**raw.meta, "width": paired["width"], "height": paired["height"],
              "full_canvas": True, "cutout_snapshot_id": str(raw.id),
              "cutout_digest": raw.digest, "paired_view_digest": paired["digest"]},
    )


async def snapshot_web_image_resources(
    db, *, owner_id, web_snapshot, issues=None, view_ids: set[str] | None = None,
):
    """Expose usable image resources for the selected views, or the whole capture."""
    from app.editing.sources import register_web_view_snapshot

    resources = []
    for view in (web_snapshot.meta or {}).get("views") or []:
        if view_ids is not None and view.get("view_id") not in view_ids:
            continue
        role = view.get("artifact_role") or "view"
        if role == "hero":
            continue
        try:
            snapshot = await register_web_view_snapshot(
                db, owner_id=owner_id, web_snapshot=web_snapshot, view_id=view["view_id"],
            )
            if canonical_resource(snapshot)["consumption"] == "image_resource":
                resources.append(snapshot)
        except Exception as exc:
            if issues is None:
                raise
            if len(issues) < 64:
                issues.append({
                    key: value
                    for key, value in {
                        "state_id": view.get("state_id"), "output_id": view.get("output_id"),
                        "target_id": view.get("target_id"), "member_id": view.get("member_id"),
                        "error": f"fixed resource derivation failed: {str(exc)[:240]}",
                    }.items()
                    if value is not None
                })
    return resources


def frozen_source_lines(snapshot: SourceSnapshot) -> list[dict[str, Any]]:
    """Stable line identities for current and read-tolerant historical snapshots."""
    lines: list[dict[str, Any]] = []
    for index, raw in enumerate((snapshot.meta or {}).get("lines") or []):
        text = str(raw.get("text") or "")
        if not text:
            continue
        lines.append({
            **raw,
            "line_id": str(raw.get("line_id") or f"line_{index:04d}"),
            "text": text,
        })
    return lines


def resolve_frozen_line(snapshot: SourceSnapshot, line_id: str) -> dict[str, Any]:
    """Resolve exact source text, including leading zeroes, units and currency."""
    matches = [line for line in frozen_source_lines(snapshot) if line["line_id"] == line_id]
    if len(matches) != 1:
        raise ValueError(f"snapshot {snapshot.id} has no unique frozen line {line_id!r}")
    return matches[0]


def canonical_resource(snapshot: SourceSnapshot, *, target: Any = None) -> dict[str, Any]:
    """Compact default resource; a selected web target alone carries exact geometry."""
    meta = snapshot.meta or {}
    resource: dict[str, Any] = {
        "snapshot_id": str(snapshot.id),
        "kind": snapshot.kind,
        "digest": snapshot.digest,
        "duration_ticks": snapshot.duration_ticks,
        "captured_at": snapshot.captured_at.isoformat() if snapshot.captured_at else None,
        "state": "frozen",
    }
    if snapshot.asset_id is not None:
        resource["asset_id"] = str(snapshot.asset_id)
    if snapshot.kind == "web":
        def web_target(element: dict) -> dict:
            target = {key: element[key] for key in ("id", "kind", "text", "label") if element.get(key) is not None}
            box = captured_element_box(element)
            if box is not None:
                target["box"] = box
            if not element.get("selector"):
                target["recapturable"] = False
            return target

        from app.config import settings

        raw_depth = meta.get("capture_depth")
        capture_depth = int(raw_depth) if isinstance(raw_depth, int) and raw_depth >= 0 else 0
        can_explore = capture_depth < settings.web_capture_max_depth
        site_routes = meta.get("site_routes") if can_explore and isinstance(meta.get("site_routes"), list) else []

        resource.update({
            "consumption": "web_object",
            "canonical_url": meta.get("canonical_url"),
            "capture_depth": capture_depth,
            "route_budget": {
                "depth": capture_depth,
                "max_depth": settings.web_capture_max_depth,
                "can_explore_subpages": can_explore,
                "max_subpages_per_origin": settings.web_capture_max_subpages_per_origin,
            },
            **({"site_routes": site_routes} if site_routes else {}),
            "capture_plan_digest": meta.get("capture_plan_digest"),
            **(
                {"css_facts": meta["css_facts"]}
                if isinstance(meta.get("css_facts"), dict) and meta["css_facts"]
                else {}
            ),
            "citable_lines": [
                {key: line.get(key) for key in ("line_id", "kind", "text") if line.get(key) is not None}
                for line in frozen_source_lines(snapshot)
            ],
            "views": [
                {
                    key: value
                    for key, value in {
                        "view_id": view.get("view_id"),
                        "heading": view.get("heading"),
                        "digest": view.get("digest"),
                        "storage_key": view.get("storage_key"),
                        "width": view.get("width"),
                        "height": view.get("height"),
                        "state_id": view.get("state_id"),
                        "output_id": view.get("output_id"),
                        "artifact_role": view.get("artifact_role") or "view",
                        "paired_view_id": view.get("paired_view_id"),
                        "target_id": view.get("target_id"),
                        "target_ids": view.get("target_ids"),
                        "target_element_id": view.get("target_element_id"),
                        "member_id": view.get("member_id"),
                        "transparent": view.get("transparent"),
                        "targets": [web_target(element) for element in view.get("elements") or []],
                    }.items() if value is not None
                }
                for view in meta.get("views") or []
            ],
        })
        if target is not None:
            view_id = getattr(target, "view_id", None)
            element_id = getattr(target, "element_id", None)
            view = next(
                (
                    item
                    for item in meta.get("views") or []
                    if view_id is None or str(item.get("view_id")) == view_id
                ),
                None,
            )
            if view is None:
                raise ValueError(f"snapshot {snapshot.id} has no view {view_id!r}")
            if element_id is not None and not any(
                str(element.get("id")) == element_id for element in view.get("elements") or []
            ):
                raise ValueError(f"view {view.get('view_id')!r} has no element {element_id!r}")
            resource["selected_target"] = {
                "view_id": view.get("view_id"),
                "element_id": element_id,
                "view": view,
            }
        return resource
    width = meta.get("width") or (meta.get("media") or {}).get("width")
    height = meta.get("height") or (meta.get("media") or {}).get("height")
    resource.update({
        "width": width,
        "height": height,
        **({"aspect_ratio": round(float(width) / float(height), 3)} if width and height else {}),
        "origin": meta.get("origin"),
    })
    if meta.get("reference_role"):
        resource["reference_role"] = meta["reference_role"]
    if snapshot.kind == "video" and meta.get("origin") == "web_recording":
        resource["web_snapshot_id"] = meta["web_snapshot_id"]
    if snapshot.kind == "image" and meta.get("origin") == "web_view":
        role = str(meta.get("artifact_role") or "view")
        full_canvas = bool(meta.get("full_canvas"))
        raw_cutout = role == "hero" and not full_canvas and meta.get("transparent") is not False
        resource.update({
            "consumption": "lineage_only" if raw_cutout else "image_resource",
            "coordinate_space": (
                "raw_cutout_pixels" if raw_cutout
                else "full_canvas_pixels" if full_canvas
                else "cutout_pixels" if role == "cutout"
                else "captured_view_pixels"
            ),
            "state_id": meta.get("state_id"),
            "output_id": meta.get("output_id"),
            "artifact_role": meta.get("artifact_role"),
            "web_snapshot_id": meta.get("web_snapshot_id"),
            "view_id": meta.get("view_id"),
            "paired_view_id": meta.get("paired_view_id"),
            "target_id": meta.get("target_id"),
            "target_ids": meta.get("target_ids"),
            "target_element_id": meta.get("target_element_id"),
            "member_id": meta.get("member_id"),
            "transparent": meta.get("transparent"),
            "cutout_snapshot_id": meta.get("cutout_snapshot_id"),
            "cutout_digest": meta.get("cutout_digest"),
            "paired_view_digest": meta.get("paired_view_digest"),
        })
    elif snapshot.kind == "image" and meta.get("origin") == "web_native_media":
        resource.update({key: meta[key] for key in ("title", "role", "has_alpha", "web_snapshot_id")})
        resource["consumption"] = "image_resource"
    else:
        resource["consumption"] = f"{snapshot.kind}_object"
    if resource["consumption"] == "image_resource":
        resource["fixed_resource"] = {
            "path": snapshot.storage_key,
            "snapshot_id": str(snapshot.id),
            "snapshot_digest": snapshot.digest,
            "content_type": meta.get("content_type") or "image/png",
        }
    if "audio_profile" in meta:
        profile = meta["audio_profile"]
        duration_s = float(profile.get("duration_s") or 0.0)
        window_end = min(duration_s, 45.0) if duration_s > 45.0 else None
        summary = audio_profile_summary(profile, 0.0, window_end, limit=24)
        if window_end is not None:
            sections = profile.get("sections") or []
            summary["sections"] = sections[:24]
            summary["sections_count"] = len(sections)
            summary["onset_window_seconds"] = [0.0, round(window_end, 3)]
        resource["audio_profile"] = summary
    if snapshot.kind in {"audio", "video"} and snapshot.duration_ticks:
        # The source range uses the fixed media clock.
        resource["clip_source"] = {
            "snapshot_id": str(snapshot.id),
            "snapshot_digest": snapshot.digest,
            "source_range": {"start": 0, "end": snapshot.duration_ticks},
        }
    return resource


async def read_material_evidence(db, *, owner_id: UUID, project_id: UUID, args):
    """Read existing evidence without fetching media again or creating new snapshots."""
    from app.editing.sources import snapshot_accessible_in_project
    from app.pipeline.step_context import media_input_for_image
    from app.tools.material_evidence import (
        CATALOG_SIZE, DOCUMENTS, MEDIA, accessible_asset, asset_record, catalog, snapshot_evidence, word_window,
    )

    result: dict[str, Any] = {"resources": [], "context_keys": [], "media_files": 0, "media_omitted": []}
    if args.asset_offset is not None:
        rows = (await db.scalars(select(Asset).where(
            Asset.user_id == owner_id, Asset.project_id == project_id,
        ).order_by(Asset.created_at, Asset.id).offset(args.asset_offset).limit(CATALOG_SIZE + 1))).all()
        result["assets"] = catalog([asset_record(a) for a in rows[:CATALOG_SIZE]])
        if len(rows) > CATALOG_SIZE:
            result["next_asset_offset"] = args.asset_offset + CATALOG_SIZE
        return result, []

    reads = args.material_reads
    asset_ids = {r.asset_id for r in reads if r.asset_id}
    snapshot_ids = {r.snapshot_id for r in reads if r.snapshot_id}
    assets = {a.id: a for a in await db.scalars(select(Asset).where(
        Asset.id.in_(asset_ids), accessible_asset(owner_id, project_id, library_ids=asset_ids),
    ))} if asset_ids else {}
    snapshots = {s.id: s for s in await db.scalars(select(SourceSnapshot).where(
        SourceSnapshot.id.in_(snapshot_ids), SourceSnapshot.owner_id == owner_id,
    ))} if snapshot_ids else {}
    if (assets.keys() != asset_ids or snapshots.keys() != snapshot_ids
            or any(a.type not in DOCUMENTS | MEDIA | {AssetType.WEB_PAGE} for a in assets.values())
            or any(not snapshot_accessible_in_project(s, owner_id=owner_id, project_id=project_id)
                   for s in snapshots.values())):
        raise ValueError("every requested source must be readable in this project")

    images = []
    results = []
    for read in reads:
        if read.snapshot_id:
            snapshot = snapshots[read.snapshot_id]
            row = {"snapshot_id": str(snapshot.id), "kind": snapshot.kind, "digest": snapshot.digest}
            if snapshot.asset_id:
                row["asset_id"] = str(snapshot.asset_id)
            for key in ("title", "reference_role", "canonical_url"):
                if value := (snapshot.meta or {}).get(key):
                    row[key] = value
            if snapshot.kind in MEDIA:
                row["audio_available_to_model"] = False
            if read.layer == "words":
                row["asr"] = word_window(snapshot, read.offset)
            elif snapshot.kind == "image" and (snapshot.meta or {}).get("origin") == "web_native_media":
                row = canonical_resource(snapshot)
                image = await media_input_for_image(
                    snapshot.storage_key, max_px=1280, include_dimensions=True,
                    caption=f"Web image {snapshot.id} ({row['title']})",
                )
                if image is not None:
                    images.append(image)
                else:
                    result["media_omitted"].append({"snapshot_id": str(snapshot.id), "reason": "image unreadable"})
            else:
                row["evidence"] = snapshot_evidence(snapshot, limit=3000, offset=read.offset)
        else:
            asset = assets[read.asset_id]
            if read.layer == "page":
                row = asset_record(asset)
                pages = asset.slide_pages or []
                if (asset.type != AssetType.SLIDES or asset.processing_status != AssetStatus.COMPLETED
                        or read.offset >= len(pages) or not isinstance(pages[read.offset], str)):
                    raise ValueError("no rendered PDF page at this offset")
                image = await media_input_for_image(
                    pages[read.offset], max_px=1280, include_dimensions=True,
                    caption=f"Document asset {asset.id}, page {read.offset + 1} of {len(pages)}",
                )
                row["page"] = {"offset": read.offset, "status": "sampled" if image else "unavailable"}
                if read.offset + 1 < len(pages):
                    row["page"]["next_offset"] = read.offset + 1
                if image is not None:
                    images.append(image)
                else:
                    result["media_omitted"].append({"asset_id": str(asset.id), "offset": read.offset,
                                                    "reason": "page unreadable"})
            else:
                row = asset_record(asset, limit=3000, offset=read.offset, edited=read.layer == "edited")
        if read.text_sha256 and read.text_sha256 != row.get("evidence", {}).get("text_sha256"):
            raise ValueError("source text changed or unavailable; restart this read at offset 0")
        results.append(row)
    return {**result, "material_reads": results, "media_files": len(images)}, images


async def snapshot_web_asset(db: AsyncSession, asset: Asset, *, owner_id: UUID) -> SourceSnapshot:
    """Freeze every captured view and the page manifest of a WEB_PAGE Asset.

    The manifest also freezes the capture's citable text lines (from
    ``meta.research``) — the design chain's grounding reads the SNAPSHOT,
    never a live page read (§9: the bound manifest is the design's world).
    """
    if asset.user_id != owner_id:
        raise PermissionError("web snapshot source belongs to another user")
    if asset.type != AssetType.WEB_PAGE:
        raise ValueError("web snapshots require a WEB_PAGE asset")
    directory = asset_snapshot_dir(asset)
    source_meta = asset.meta or {}
    canonical_url = source_meta.get("capture_url")
    shots = source_meta.get("shots") or []
    if not isinstance(canonical_url, str) or not canonical_url or not shots:
        raise ValueError("web snapshot requires a canonical URL and captured views")

    captured_at = _captured_at(asset.created_at)
    seen_ids: set[str] = set()
    validated_shots: list[tuple[str, str, dict[str, Any]]] = []
    png_keys: list[str] = []
    for index, shot in enumerate(shots):
        view_id = str(shot.get("view_id") or f"view-{index}")
        if not view_id or len(view_id) > 64 or view_id in seen_ids:
            raise ValueError(f"invalid or duplicate web view id {view_id!r}")
        seen_ids.add(view_id)
        source_key = shot.get("key")
        if not isinstance(source_key, str) or not source_key:
            raise ValueError(f"web view {view_id} has no captured image")
        validated_shots.append((view_id, source_key, shot))
        png_keys.append(source_key)
        for raw_element in shot.get("elements") or []:
            element_image_key = raw_element.get("image_key")
            if isinstance(element_image_key, str) and element_image_key:
                png_keys.append(element_image_key)

    source_page = source_meta.get("page")
    page_source_key = (
        source_page["key"]
        if isinstance(source_page, dict) and isinstance(source_page.get("key"), str)
        else None
    )
    if page_source_key is not None:
        png_keys.append(page_source_key)

    frozen_by_key = await _freeze_pngs_concurrent(png_keys, directory)

    views: list[dict[str, Any]] = []
    for view_id, source_key, shot in validated_shots:
        frozen = frozen_by_key[source_key]
        elements: list[dict[str, Any]] = []
        for raw_element in shot.get("elements") or []:
            element = dict(raw_element)
            element.pop("image_width", None)
            element.pop("image_height", None)
            element_image_key = element.pop("image_key", None)
            if isinstance(element_image_key, str) and element_image_key:
                element_image = frozen_by_key[element_image_key]
                element["storage_key"] = element_image["storage_key"]
                element["digest"] = element_image["digest"]
                element["image_width"] = element_image["width"]
                element["image_height"] = element_image["height"]
            elements.append(element)
        view = {
            "view_id": view_id,
            "storage_key": frozen["storage_key"],
            "digest": frozen["digest"],
            "width": frozen["width"],
            "height": frozen["height"],
            "source_y": int(shot.get("y") or 0),
            "heading": str(shot.get("heading") or ""),
            "elements": elements,
            "device_scale_factor": float(shot.get("device_scale_factor") or 1.0),
        }
        for field_name in ("css_width", "css_height"):
            if shot.get(field_name) is not None:
                view[field_name] = int(shot[field_name])
        for field_name in (
            "state_id", "output_id", "artifact_role", "paired_view_id", "target_id",
            "target_ids", "target_element_id", "member_id", "transparent",
            "route", "actions", "page_height", "region_text",
            "region_text_truncated", "region_visually_truncated",
        ):
            if shot.get(field_name) is not None:
                view[field_name] = shot[field_name]
        views.append(view)

    research = source_meta.get("research")
    lines = _research_lines(research)
    seen_regions = {(line["kind"], line["text"]) for line in lines}
    for view in views:
        region_text = str(view.get("region_text") or "").strip()
        if view.get("artifact_role") != "view" or not region_text:
            continue
        key = ("selected_region", region_text)
        if key in seen_regions:
            continue
        seen_regions.add(key)
        lines.append({
            "kind": "selected_region",
            "text": region_text,
            "view_id": view["view_id"],
            "state_id": view.get("state_id"),
            "truncated": bool(view.get("region_text_truncated") or view.get("region_visually_truncated")),
        })
    for index, line in enumerate(lines):
        # Stable within this immutable manifest; source text is resolved by id
        # at authoring time instead of being transcribed by the model.
        line["line_id"] = f"line_{index:04d}"
    raw_depth = source_meta.get("capture_depth")
    capture_depth = (
        int(raw_depth)
        if isinstance(raw_depth, int) and raw_depth >= 0
        else (1 if source_meta.get("discovered_from") else 0)
    )
    manifest: dict[str, Any] = {
        "schema_version": 1,
        "canonical_url": canonical_url,
        "capture_depth": capture_depth,
        "captured_at": captured_at.isoformat(),
        "views": views,
        "lines": lines,
    }
    if source_meta.get("parent_asset_id"):
        manifest["parent_asset_id"] = str(source_meta["parent_asset_id"])
    from app.config import settings
    if (
        capture_depth < settings.web_capture_max_depth
        and isinstance(source_meta.get("site_routes"), list)
        and source_meta["site_routes"]
    ):
        manifest["site_routes"] = source_meta["site_routes"]
    # Capture completeness is metadata, never a citable product line. Older
    # snapshots legitimately have no fact here; absence must stay unknown.
    if isinstance(research, dict) and isinstance(research.get("body_truncated"), bool):
        manifest["body_truncated"] = research["body_truncated"]
    if page_source_key is not None:
        frozen_page = frozen_by_key[page_source_key]
        manifest["page"] = {
            key: value for key, value in source_page.items() if key != "key"
        } | frozen_page
    origin = source_meta.get("origin")
    if origin is not None:
        manifest["origin"] = origin
    if isinstance(source_meta.get("css_facts"), dict) and source_meta["css_facts"]:
        manifest["css_facts"] = source_meta["css_facts"]
    if isinstance(source_meta.get("capture_plan"), dict):
        manifest["capture_plan"] = source_meta["capture_plan"]
        manifest["capture_plan_digest"] = source_meta.get("capture_plan_digest")
        manifest["capture_warnings"] = list(source_meta.get("capture_warnings") or [])
        manifest["capture_issues"] = list(source_meta.get("capture_issues") or [])
        manifest["capture_issue_count"] = int(source_meta.get("capture_issue_count") or 0)
        manifest["capture_issues_truncated"] = bool(source_meta.get("capture_issues_truncated"))
    manifest_bytes = json.dumps(
        manifest, ensure_ascii=False, sort_keys=True, separators=(",", ":")
    ).encode("utf-8")
    manifest_key, manifest_digest = await store_source_bytes(
        manifest_bytes, ".json", "application/json", directory=directory
    )
    return await register_snapshot(
        db,
        owner_id=owner_id,
        asset=asset,
        kind="web",
        storage_key=manifest_key,
        digest=manifest_digest,
        duration_ticks=None,
        meta=manifest,
        captured_at=captured_at,
    )


async def snapshot_narration_original(
    db: AsyncSession,
    project: Project,
    *,
    text: str,
    original: dict[str, Any],
    scene_id: str | None = None,
) -> tuple[Asset, SourceSnapshot]:
    """Register one already-fixed VideoNarration original as ordinary audio."""
    media = original["media"]
    query = select(Asset).where(
        Asset.user_id == project.user_id,
        Asset.project_id == project.id,
        Asset.type == AssetType.AUDIO,
        Asset.file_url == media["storage_key"],
    )
    if scene_id is not None:
        from app.tools.video.media_analysis import AUDIO_ANALYZER_SET_VERSION

        query = query.where(
            Asset.meta["origin"]["scene_id"].as_string() == scene_id,
            Asset.meta["origin"]["analysis_version"].as_string() == AUDIO_ANALYZER_SET_VERSION,
        )
    asset = await db.scalar(query)
    if asset is None:
        asset = Asset(
            user_id=project.user_id,
            project_id=project.id,
            type=AssetType.AUDIO,
            file_url=media["storage_key"],
            transcript=text,
            processing_status=AssetStatus.COMPLETED,
            duration_seconds=max(1, round(float(original["duration_s"]))),
            meta={"origin": {
                "video_narration_hash": original["content_hash"],
                **({"scene_id": scene_id} if scene_id is not None else {}),
                **({"analysis_version": AUDIO_ANALYZER_SET_VERSION} if scene_id is not None else {}),
            }},
            processed_at=now_utc(),
        )
        db.add(asset)
        await db.flush()
    snapshot = await snapshot_audio_asset(db, asset, owner_id=project.user_id, analyze=True)
    return asset, snapshot


async def _source_audio_profile(db, row, data: bytes, digest: str) -> dict:
    if row is None:
        return await asyncio.to_thread(analyze_audio_profile, data)
    meta = row.meta or {}
    if meta.get("content_sha256") == digest and "audio_profile" in meta:
        return meta["audio_profile"]
    # Preserve pending ASR edits and merge with the processor under the same row lock.
    await db.flush([row])
    await db.refresh(row, attribute_names=["meta"], with_for_update=True)
    meta = row.meta or {}
    if meta.get("content_sha256") not in (None, digest):
        raise ValueError("source bytes differ from the stored digest")
    if meta.get("content_sha256") == digest and "audio_profile" in meta:
        return meta["audio_profile"]
    profile = await asyncio.to_thread(analyze_audio_profile, data)
    row.meta = {**meta, "content_sha256": digest, "audio_profile": profile}
    return profile


async def _snapshot_audio_bytes(
    db: AsyncSession,
    *,
    owner_id: UUID,
    data: bytes,
    directory: str,
    suffix: str,
    origin: dict[str, Any] | None,
    captured_at: datetime,
    asset: Asset | None = None,
    identity: UUID | None = None,
    analyze: bool = False,
) -> SourceSnapshot:
    content_type = {".wav": "audio/wav", ".m4a": "audio/mp4"}.get(suffix, "audio/mpeg")
    key, digest = await store_source_bytes(data, suffix, content_type, directory=directory)
    container = av.open(io.BytesIO(data), mode="r")
    try:
        stream = container.streams.audio[0]
        if stream.duration is not None and stream.time_base is not None:
            duration = Fraction(stream.duration) * Fraction(stream.time_base)
        elif container.duration is not None:
            duration = Fraction(container.duration, av.time_base)
        else:
            raise ValueError("audio source has no decodable duration")
        duration_ticks = _round_half_up(duration * SOURCE_TIMEBASE)
        media = {"sample_rate": int(stream.rate), "channels": int(stream.channels)}
    finally:
        container.close()

    from app.tools.music.loudness import measure_audio_acoustics

    acoustics = await asyncio.to_thread(measure_audio_acoustics, data)
    meta: dict[str, Any] = {
        "media": media,
        "acoustics": acoustics,
        "audio_profile": await _source_audio_profile(db, asset, data, digest),
    }
    if asset is not None:
        # Include only source evidence in the immutable identity, never user edits.
        speech = {}
        if words := (asset.meta or {}).get("words"):
            speech["words"] = words
            if provenance := asset.meta.get("word_provenance"):
                speech["word_provenance"] = provenance
        if asset.transcript:
            speech["transcript"] = asset.transcript
        if speech:
            meta.update(speech)
            identity = uuid5(asset.id, canonical_json_hash(speech))
    if origin is not None:
        meta["origin"] = origin
    anchor = identity or asset.id
    identity = uuid5(anchor, f"audio-profile-v1:analyze={analyze}")
    if analyze:
        from app.models.ids import source_snapshot_id
        from app.tools.video.media_analysis import analyze_audio_bytes, store_media_analysis

        snapshot_id = source_snapshot_id(owner_id, identity, "audio", digest)
        report = await asyncio.to_thread(
            analyze_audio_bytes,
            data,
            snapshot_id=str(snapshot_id),
            source_digest=digest,
        )
        meta["analysis_ref"] = await store_media_analysis(report, directory=directory)
        decode = report.media_facts["decode"]
        duration_ticks = _round_half_up(
            Fraction(decode["sample_count"], report.media_facts["sample_rate"]) * SOURCE_TIMEBASE
        )
        media = {
            "sample_rate": report.media_facts["sample_rate"],
            "channels": report.media_facts["channels"],
        }
        meta["media"] = media
    snapshot = await register_snapshot(
        db,
        owner_id=owner_id,
        asset=asset,
        identity=identity,
        kind="audio",
        storage_key=key,
        digest=digest,
        duration_ticks=duration_ticks,
        meta=meta,
        captured_at=captured_at,
    )
    if not (snapshot.meta or {}).get("acoustics"):
        snapshot.meta = {**(snapshot.meta or {}), "acoustics": acoustics}
    return snapshot


async def snapshot_image_asset(
    db: AsyncSession, asset: Asset, *, owner_id: UUID, data: bytes | None = None,
) -> SourceSnapshot:
    """Freeze an IMAGE Asset's real bytes and pixel dimensions."""
    if asset.user_id != owner_id:
        raise PermissionError("image snapshot source belongs to another user")
    if asset.type != AssetType.IMAGE or not asset.file_url:
        raise ValueError("image snapshots require an IMAGE asset with stored bytes")
    directory = asset_snapshot_dir(asset)
    if data is None:
        data = await storage.read(asset.file_url)
    with Image.open(io.BytesIO(data)) as image:
        image_format = image.format
        width, height = image.size
        image.verify()
    suffix_by_format = {"PNG": ".png", "JPEG": ".jpg", "WEBP": ".webp"}
    suffix = suffix_by_format.get(image_format or "")
    if suffix is None:
        raise ValueError("image snapshots support PNG, JPEG and WebP bytes")
    content_type = {"PNG": "image/png", "JPEG": "image/jpeg", "WEBP": "image/webp"}[image_format or ""]
    key, digest = await store_source_bytes(data, suffix, content_type, directory=directory)
    meta: dict[str, Any] = {
        "title": asset.display_name,
        "width": width,
        "height": height,
    }
    origin = (asset.meta or {}).get("origin")
    if origin is not None:
        meta["origin"] = origin
    return await register_snapshot(
        db,
        owner_id=owner_id,
        asset=asset,
        kind="image",
        storage_key=key,
        digest=digest,
        duration_ticks=None,
        meta=meta,
        captured_at=_captured_at(asset.created_at),
    )


async def snapshot_audio_asset(
    db: AsyncSession, asset: Asset, *, owner_id: UUID, analyze: bool = False
) -> SourceSnapshot:
    """Freeze an AUDIO Asset and probe its real source-time duration."""
    if asset.user_id != owner_id:
        raise PermissionError("audio snapshot source belongs to another user")
    if asset.type != AssetType.AUDIO or not asset.file_url:
        raise ValueError("audio snapshots require an AUDIO asset with stored bytes")
    return await _snapshot_audio_bytes(
        db,
        owner_id=owner_id,
        directory=asset_snapshot_dir(asset),
        data=await storage.read(asset.file_url),
        suffix=Path(asset.file_url).suffix.lower() or ".audio",
        origin=(asset.meta or {}).get("origin"),
        captured_at=_captured_at(asset.created_at),
        asset=asset,
        analyze=analyze,
    )


async def snapshot_fixed_audio(
    db: AsyncSession,
    *,
    owner_id: UUID,
    storage_key: str,
    digest: str,
    origin: dict[str, Any],
) -> SourceSnapshot:
    """Reuse one code-declared, license-cleared platform sound without a new Asset."""
    if origin.get("kind") != "sfx" or origin.get("license") != "CC0":
        raise ValueError("fixed audio requires a declared CC0 SFX origin")
    data = await storage.read(storage_key)
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError("fixed audio bytes do not match their declared digest")
    return await _snapshot_audio_bytes(
        db,
        owner_id=owner_id,
        data=data,
        directory=storage.library_dir(owner_id, uuid5(owner_id, f"fixed-audio:{digest}")),
        suffix=Path(storage_key).suffix.lower(),
        origin=origin,
        captured_at=now_utc(),
        identity=uuid5(UUID(int=0), f"fixed-audio:{digest}"),
    )


async def snapshot_video_asset(
    db: AsyncSession, asset: Asset, *, owner_id: UUID, allow_transcription: bool = True,
) -> SourceSnapshot:
    """Freeze real video bytes, dimensions, duration and available ASR facts."""
    if asset.user_id != owner_id:
        raise PermissionError("video snapshot source belongs to another user")
    if asset.type != AssetType.VIDEO or not asset.file_url:
        raise ValueError("video snapshots require a VIDEO asset with stored bytes")
    source_meta = asset.meta or {}
    meta: dict[str, Any] = {
        "title": asset.display_name,
        "transcript": asset.transcript,
        "words": source_meta.get("words") or [],
        "language": source_meta.get("language"),
    }
    for key in ("origin", "reference_role", "word_provenance"):
        if source_meta.get(key) is not None:
            meta[key] = source_meta[key]
    return await _snapshot_video_bytes(
        db,
        owner_id=owner_id,
        directory=asset_snapshot_dir(asset),
        storage_key=asset.file_url,
        allow_transcription=allow_transcription,
        asset=asset,
        meta=meta,
        captured_at=_captured_at(asset.created_at),
    )


async def snapshot_web_native_media(db, asset: Asset, web_snapshot: SourceSnapshot, *, owner_id: UUID):
    if (asset.user_id != owner_id or web_snapshot.owner_id != owner_id
            or web_snapshot.asset_id != asset.id or web_snapshot.kind != "web"):
        raise ValueError("Native media needs its project webpage snapshot")
    rows = (asset.meta or {}).get("native_media") or []
    if not rows:
        return []
    frozen_by_key = await _freeze_pngs_concurrent(
        (row["key"] for row in rows),
        asset_snapshot_dir(asset),
    )
    result = []
    for row in rows:
        frozen = frozen_by_key[row["key"]]
        if frozen["digest"] != row["digest"]:
            raise ValueError("Native image bytes differ from the capture")
        result.append(await register_snapshot(
            db, owner_id=owner_id, asset=asset, kind="image", duration_ticks=None,
            identity=uuid5(web_snapshot.id, row["media_id"]), captured_at=web_snapshot.captured_at,
            storage_key=frozen["storage_key"], digest=frozen["digest"],
            meta={
                "origin": "web_native_media", "web_snapshot_id": str(web_snapshot.id),
                "content_type": "image/png", "width": frozen["width"], "height": frozen["height"],
                **{key: row[key] for key in ("media_id", "title", "role", "has_alpha", "source_url")},
            },
        ))
    return result


async def snapshot_web_recordings(db, asset: Asset, web: SourceSnapshot, *, owner_id: UUID):
    if asset.user_id != owner_id or web.owner_id != owner_id or web.asset_id != asset.id or web.kind != "web":
        raise ValueError("Recording needs its project webpage snapshot")
    result = []
    for row in (asset.meta or {}).get("recordings", []):
        try:
            video = await _snapshot_video_bytes(
                db, owner_id=owner_id, asset=asset, directory=asset_snapshot_dir(asset), storage_key=row["key"],
                identity=uuid5(web.id, row["clip_id"]), captured_at=web.captured_at, allow_transcription=False,
                meta={"title": row["clip_id"], "origin": "web_recording", "web_snapshot_id": str(web.id)},
            )
        except av.FFmpegError as exc:
            if (asset.meta or {}).get("capture_plan"):
                raise
            structlog.get_logger().warning("web_native_video_unreadable", clip_id=row["clip_id"], error=str(exc))
            continue
        if video.digest != row["digest"]:
            raise ValueError("Web recording bytes differ from the capture")
        result.append(video)
    return result


async def snapshot_video_output(db: AsyncSession, output: Output, *, owner_id: UUID) -> SourceSnapshot:
    """Use a delivered Output as material without targeting its Composition.

    Editing the original work remains the separate @output revision path.
    """
    project = await db.get(Project, output.project_id)
    if project is None or project.user_id != owner_id:
        raise PermissionError("video output belongs to another user")
    storage_key = (output.files or {}).get("video")
    if not isinstance(storage_key, str) or not storage_key:
        raise ValueError("video output has no delivered video bytes")
    return await _snapshot_video_bytes(
        db,
        owner_id=owner_id,
        storage_key=storage_key,
        asset=None,
        identity=output.id,
        directory=storage.snapshot_dir(owner_id, project.id),
        meta={"title": (output.payload or {}).get("name"), "origin": {"output_id": str(output.id)}},
        captured_at=_captured_at(output.created_at),
    )


async def _snapshot_video_bytes(
    db: AsyncSession,
    *,
    owner_id: UUID,
    storage_key: str,
    directory: str,
    asset: Asset | None,
    meta: dict[str, Any],
    captured_at: datetime,
    identity: UUID | None = None,
    allow_transcription: bool = True,
) -> SourceSnapshot:
    data = await storage.read(storage_key)
    suffix = Path(storage_key).suffix.lower() or ".mp4"
    content_type = {".mov": "video/quicktime", ".webm": "video/webm"}.get(suffix, "video/mp4")
    key, digest = await store_source_bytes(data, suffix, content_type, directory=directory)

    container = av.open(io.BytesIO(data), mode="r")
    try:
        if not container.streams.video:
            raise ValueError("video source has no video stream")
        stream = container.streams.video[0]
        if stream.duration is not None and stream.time_base is not None:
            duration = Fraction(stream.duration) * Fraction(stream.time_base)
        elif container.duration is not None:
            duration = Fraction(container.duration, av.time_base)
        else:
            raise ValueError("video source has no decodable duration")
        duration_ticks = _round_half_up(duration * SOURCE_TIMEBASE)
        width = int(stream.codec_context.width or 0)
        height = int(stream.codec_context.height or 0)
        if duration_ticks <= 0 or width <= 0 or height <= 0:
            raise ValueError("video source has invalid media dimensions or duration")
        media = {
            "width": width,
            "height": height,
            "has_audio": bool(container.streams.audio),
            "fps": float(stream.average_rate) if stream.average_rate else None,
            "codec": stream.codec_context.name,
        }
    finally:
        container.close()

    if media["has_audio"]:
        # A webpage's digest belongs to its text, never to a video's audio stream.
        audio_owner = None if meta.get("origin") == "web_recording" else asset
        meta["audio_profile"] = await _source_audio_profile(db, audio_owner, data, digest)
        if audio_owner is not None:
            if allow_transcription and "words" not in (asset.meta or {}) and duration_ticks <= 300 * SOURCE_TIMEBASE:
                # Generated library clips and long talking-head uploads may not yet have ASR words cached.
                from tempfile import NamedTemporaryFile
                from app.providers.asr import transcribe

                await db.flush([asset])
                await db.refresh(asset, attribute_names=["meta", "transcript"], with_for_update=True)
                if "words" not in (asset.meta or {}):
                    with NamedTemporaryFile(suffix=suffix) as local:
                        local.write(data)
                        local.flush()
                        speech = await asyncio.to_thread(transcribe, Path(local.name))
                    asset.transcript = speech["transcript"]
                    asset.meta = {**(asset.meta or {}), "words": speech["words"], "language": speech["language"], "word_provenance": "asr"}
            if "words" in (asset.meta or {}):
                meta.update(transcript=asset.transcript, words=asset.meta["words"], language=asset.meta.get("language"))
                if provenance := asset.meta.get("word_provenance"):
                    meta["word_provenance"] = provenance
    if meta.get("origin") == "web_recording":
        media["duration_seconds"] = float(duration)
    identity = uuid5(identity or asset.id, "video-facts:" + canonical_json_hash(
        {**{key: value for key, value in meta.items() if key != "audio_profile"}, "media": media}
    ))

    return await register_snapshot(
        db,
        owner_id=owner_id,
        asset=asset,
        identity=identity,
        kind="video",
        storage_key=key,
        digest=digest,
        duration_ticks=duration_ticks,
        meta={**meta, "media": media},
        captured_at=captured_at,
    )


async def snapshot_music_track(db: AsyncSession, track: Any, *, owner_id: UUID) -> SourceSnapshot:
    """Freeze a music-library piece as an audio SourceSnapshot.

    The catalog's bytes already live in object storage under
    ``music/{id}.mp3``; the snapshot re-stores them under the immutable
    content-addressed key (idempotent) so a version pins BYTES, never a
    mutable library row. A persisted ``meta.content_sha256`` must match the
    actual bytes; the freshly computed ``SourceSnapshot.digest`` remains the
    authoritative identity. The snapshot carries no Asset anchor — the Music
    row's id is the stable identity (platform-owned source).
    """
    directory = storage.library_dir(owner_id, track.id)
    source_key = track.file_path or music_file_path(track.id)
    data = await storage.read(source_key)
    track_meta = track.meta or {}
    expected_digest = track_meta.get("content_sha256")
    actual_digest = hashlib.sha256(data).hexdigest()
    if expected_digest is not None and actual_digest != expected_digest:
        raise ValueError(f"music {track.id} bytes do not match meta.content_sha256")
    suffix = Path(source_key).suffix.lower() or f".{AUDIO_EXT}"
    content_type = {".wav": "audio/wav", ".m4a": "audio/mp4"}.get(suffix, "audio/mpeg")
    key, digest = await store_source_bytes(data, suffix, content_type, directory=directory)

    container = av.open(io.BytesIO(data), mode="r")
    try:
        stream = container.streams.audio[0]
        if stream.duration is not None and stream.time_base is not None:
            duration = Fraction(stream.duration) * Fraction(stream.time_base)
        elif container.duration is not None:
            duration = Fraction(container.duration, av.time_base)
        else:
            raise ValueError("music source has no decodable duration")
        duration_ticks = _round_half_up(duration * SOURCE_TIMEBASE)
        media = {"sample_rate": int(stream.rate), "channels": int(stream.channels)}
    finally:
        container.close()

    profile = await _source_audio_profile(db, track, data, digest)
    track_meta = track.meta or {}
    acoustics = track_meta.get("acoustics") if isinstance(track_meta.get("acoustics"), dict) else None
    if track.lufs is None or not acoustics or acoustics.get("lufs") is None:
        from app.tools.music.loudness import measure_audio_acoustics

        measured = await asyncio.to_thread(measure_audio_acoustics, data)
        acoustics = measured
        if track.lufs is None and measured.get("lufs") is not None:
            track.lufs = measured["lufs"]
            track.meta = {**track_meta, "acoustics": measured}
            track_meta = track.meta
    beat_grid = track_meta.get("beat_grid")
    if beat_grid is None and track_meta.get("beats"):
        beat_grid = {
            "bpm": track_meta.get("bpm") or track_meta.get("reference_bpm"),
            "beats": track_meta.get("beats"),
            "origin": "estimated",
        }
    elif isinstance(beat_grid, dict) and beat_grid.get("beats") and not beat_grid.get("origin"):
        beat_grid = {**beat_grid, "origin": "estimated"}
    meta = {
        "media": media,
        "music": {
            "music_id": str(track.id),
            "title": track.title,
            "lufs": track.lufs,
            "sections": track_meta.get("sections"),
            "texture_family": track_meta.get("texture_family"),
            "voice_friendly": track_meta.get("voice_friendly"),
        },
        "acoustics": acoustics if acoustics else {"lufs": track.lufs},
        "audio_profile": profile,
        "beat_grid": beat_grid,
    }
    for field in ("score_digest", "score_spec_ref", "analysis_ref"):
        if track_meta.get(field) is not None:
            meta[field] = track_meta[field]
    return await register_snapshot(
        db,
        owner_id=owner_id,
        asset=None,
        identity=uuid5(track.id, "music-audio-profile-v1:" + canonical_json_hash(
            {k: v for k, v in meta.items() if k not in {"audio_profile", "analysis_ref"}}
        )),
        kind="audio",
        storage_key=key,
        digest=digest,
        duration_ticks=duration_ticks,
        meta=meta,
        captured_at=_captured_at(getattr(track, "created_at", None)),
    )


_PUBLISHED_FONT_KEYS: set[tuple[int, int, str]] = set()
_INFLIGHT_FONT_PUBLISHES: dict[tuple[int, int, str], asyncio.Future[bool]] = {}


async def ensure_font_resources(digests: set[str] | None = None) -> dict[str, int]:
    """Publish the repo-pinned font bytes for local/manual production drills.

    This is storage preparation, not a Composition write. Existing objects are
    left untouched; the renderer still re-hashes them at execution time.
    Already-verified immutable keys are memoized per process (scoped to the
    active storage callables so test monkeypatches stay isolated) and in-flight
    checks for the same key are deduplicated across concurrent frame renders.
    """
    files = [item for item in (*FONT_FILES, *DISPLAY_FONTS.values())
             if digests is None or item["digest"] in digests]
    if digests is not None and digests != {item["digest"] for item in files}:
        raise ValueError("Preview references an unregistered font digest.")

    storage_scope = (id(storage.exists), id(storage.save))

    async def publish(item):
        key = font_storage_key(str(item["filename"]), str(item["digest"]))
        cache_token = (*storage_scope, key)
        if cache_token in _PUBLISHED_FONT_KEYS:
            return True
        pending = _INFLIGHT_FONT_PUBLISHES.get(cache_token)
        if pending is not None:
            return await pending

        loop = asyncio.get_running_loop()
        future: asyncio.Future[bool] = loop.create_future()
        _INFLIGHT_FONT_PUBLISHES[cache_token] = future
        try:
            data = (_FONT_ROOT / str(item["filename"])).read_bytes()
            digest = hashlib.sha256(data).hexdigest()
            if digest != item["digest"]:
                raise ValueError(f"pinned font {item['filename']} has unexpected digest {digest}")
            if await storage.exists(key):
                reused = True
            else:
                await storage.save(
                    key,
                    data,
                    content_type="font/ttf" if item["format"] == "truetype" else "font/otf",
                )
                reused = False
            _PUBLISHED_FONT_KEYS.add(cache_token)
            if not future.done():
                future.set_result(reused)
            return reused
        except BaseException as exc:
            if not future.done():
                future.set_exception(exc)
                # Retrieve once to suppress "Future exception was never retrieved" when unawaited.
                future.exception()
            raise
        finally:
            if _INFLIGHT_FONT_PUBLISHES.get(cache_token) is future:
                _INFLIGHT_FONT_PUBLISHES.pop(cache_token, None)

    reused_count = 0
    for start in range(0, len(files), 4):
        reused_count += sum(await asyncio.gather(*(publish(item) for item in files[start:start + 4])))
    return {"item_count": len(files), "reused_count": reused_count}
