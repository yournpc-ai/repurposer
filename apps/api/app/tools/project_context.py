"""Read project evidence from canonical tables for every model continuation.

No parallel memory store: an observation becomes project evidence only when
its own business write is readable here. Authorization and immutable version
identities are enforced before rendering. Imported content is data, never law.
"""
from __future__ import annotations

import hashlib
import json
from typing import Any
from collections import Counter

import structlog
from uuid import UUID

from sqlalchemy import func, or_, select

from app.agents.tool_loop import ContextSnapshot
from app.models.database import AsyncSessionLocal
from app.models.schemas import AssetStatus, AssetType
from app.models.tables import Asset, Composition, CompositionVersion, Conversation, PageReading, Project, SourceSnapshot
from app.tools.material_evidence import accessible_asset, asset_record
from app.tools.world import normalize_page_url

logger = structlog.get_logger()

MAX_CONTEXT_CHARS = 192_000
MAX_RESOURCE_CHARS = 176_000


def page_context_key(project_id: UUID, url: str, text: str) -> str:
    digest = hashlib.sha256(text.encode()).hexdigest()
    return f"page:{project_id}:{normalize_page_url(url)}:{digest}"


def _compact_audio_summary(profile: Any) -> dict[str, Any]:
    """Tiny scalar index for project context; full sections/onsets load on demand via load_audio_profiles."""
    if not isinstance(profile, dict):
        return {}
    out: dict[str, Any] = {}
    for key in ("duration_s", "bpm", "lufs"):
        val = profile.get(key)
        if isinstance(val, (int, float)):
            out[key] = round(float(val), 2)
    onsets = profile.get("onsets")
    if isinstance(onsets, list):
        out["onset_count"] = len(onsets)
    sections = profile.get("sections")
    if isinstance(sections, list):
        out["section_count"] = len(sections)
    return out


def source_context(snapshot: Any) -> dict[str, Any]:
    """Default model projection; complete geometry remains in SourceSnapshot.meta."""
    meta = snapshot.meta or {}
    resource = {
        "snapshot_id": str(snapshot.id),
        "kind": snapshot.kind,
        "digest": snapshot.digest,
        "duration_ticks": snapshot.duration_ticks,
        "origin_project_id": str(snapshot.origin_project_id) if snapshot.origin_project_id else None,
    }
    if getattr(snapshot, "asset_id", None):
        resource["asset_id"] = str(snapshot.asset_id)
    if meta.get("reference_role"):
        resource["reference_role"] = meta["reference_role"]
    if snapshot.kind in {"audio", "video"}:
        resource["word_count"] = len(meta.get("words") or [])
        resource["has_transcript"] = bool(meta.get("transcript"))
    if captured := getattr(snapshot, "captured_at", None):
        resource["captured_at"] = captured.isoformat()
    if snapshot.kind == "web":
        from app.config import settings as app_settings
        from app.tools.video.design import recapturable_web_elements
        from app.tools.video.preparation import frozen_source_lines

        lines = frozen_source_lines(snapshot)
        raw_depth = meta.get("capture_depth")
        capture_depth = int(raw_depth) if isinstance(raw_depth, int) and raw_depth >= 0 else 0
        can_explore = capture_depth < app_settings.web_capture_max_depth
        site_routes = (
            meta.get("site_routes")
            if can_explore and isinstance(meta.get("site_routes"), list)
            else []
        )
        resource.update({
            "line_count": len(lines),
            "brand_colors": {k: v for k, v in (meta.get("css_facts") or {}).items()
                             if k in {"canvas_bg", "surface_bg", "accent_colors"}},
            "canonical_url": meta.get("canonical_url"),
            "capture_depth": capture_depth,
            "route_budget": {
                "depth": capture_depth,
                "max_depth": app_settings.web_capture_max_depth,
                "can_explore_subpages": can_explore,
                "max_subpages_per_origin": app_settings.web_capture_max_subpages_per_origin,
            },
            **({"site_routes": site_routes} if site_routes else {}),
            "citable_lines": [
                {key: line.get(key) for key in ("line_id", "kind", "text") if line.get(key) is not None}
                for line in lines[:24]
            ],
            "views": [
                {
                    "view_id": view.get("view_id"),
                    "heading": view.get("heading"),
                    "artifact_role": view.get("artifact_role"),
                    "width": view.get("width"),
                    "height": view.get("height"),
                    "digest": view.get("digest"),
                    "storage_key": view.get("storage_key"),
                    "targets": [
                        {
                            key: element.get(key)
                            for key in ("id", "kind", "text", "label")
                            if element.get(key) is not None
                        }
                        for element in (view.get("elements") or [])[:16]
                    ],
                }
                for view in meta.get("views") or []
            ],
            "capabilities": {
                "reuse_frozen_views": True,
                "dom_recapture_element_ids": sorted(recapturable_web_elements(meta)),
            },
            "projection": "此处仅列简要信息；用 prepare_video_materials 选取 snapshot/view/element 可读取目标的确切事实",
        })
    else:
        media = meta.get("media") or meta
        resource.update({
            "title": meta.get("title") or (meta.get("music") or {}).get("title"),
            "width": media.get("width"),
            "height": media.get("height"),
            **({"aspect_ratio": round(media["width"] / media["height"], 3)}
               if media.get("width") and media.get("height") else {}),
            "origin": meta.get("origin"),
            "view_id": meta.get("view_id"),
            "web_snapshot_id": meta.get("web_snapshot_id"),
        })
    if isinstance(meta.get("audio_profile"), dict):
        resource["has_audio_profile"] = True
        if summary := _compact_audio_summary(meta["audio_profile"]):
            resource["audio_summary"] = summary
    return resource


def render_resources(resources: list[tuple[str, dict[str, Any]]]) -> ContextSnapshot:
    """Compact, deduplicated projections; an omitted/truncated item has no full key."""
    sections = [
        "CURRENT PROJECT EVIDENCE（服务端读取的事实）。直接使用已有内容，只读取缺失细节或用户明确要求刷新的资源。以已保存的作品为准，失败的候选不属于已保存版本。"
    ]
    keys: set[str] = set()
    used = len(sections[0])
    seen: set[str] = set()
    omitted: list[dict[str, str]] = []
    projections = []
    for key, resource in resources:
        if key in seen:
            continue
        seen.add(key)
        text = json.dumps({"resource_key": key, **resource}, ensure_ascii=False, default=str)
        if len(text) > MAX_RESOURCE_CHARS or used + len(text) + 2 > MAX_CONTEXT_CHARS - 8_000:
            if resource.get("kind") == "asset":
                projections.append((key + ":summary", {
                    **{k: resource[k] for k in ("kind", "asset_id", "name", "type", "status", "scope", "reference_role")
                       if k in resource}, "evidence": {"status": "omitted"},
                }))
            elif resource.get("snapshot_id"):
                projections.append((key + ":summary", {
                    k: resource[k] for k in ("kind", "snapshot_id", "duration_ticks", "canonical_url",
                                             "view_id", "width", "height", "web_snapshot_id", "reference_role", "asset_id") if k in resource
                }))
            omitted.append({"resource_key": key, "kind": str(resource.get("kind", "")),
                            "reason": "达到上下文大小上限，请显式读取资源以获取完整内容"})
            continue
        projections.append((key, resource))
        sections.append(text)
        used += len(text) + 2
        if not (resource.get("evidence") or {}).get("truncated"):
            keys.add(key)
    if omitted:
        # Bound even an exceptionally large project's omitted-resource catalog.
        catalog = json.dumps({"omitted_resource_count": len(omitted), "omitted": omitted[:8]}, ensure_ascii=False)
        sections.append(catalog)
    return ContextSnapshot(
        "\n\n".join(sections),
        frozenset(keys),
        resources=tuple(projections),
    )


def merge_skill_read_receipts(receipts: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """Merge newest-first settled receipts by immutable package and resource.

    A turn-scoped PackageSession reports only its own reads. Across turns, a
    path+digest is one successful read, a shot keeps its latest preview check,
    and media_files counts unique preview resources rather than repeated reads.
    """
    grouped: dict[str, list[dict[str, Any]]] = {}
    for receipt in receipts:
        identity = str(receipt.get("package_identity") or "")
        if identity:
            grouped.setdefault(identity, []).append(receipt)

    merged: dict[str, dict[str, Any]] = {}
    for identity, versions in grouped.items():
        reads: dict[tuple[str, str, str], dict[str, Any]] = {}
        previews: dict[str, dict[str, Any]] = {}
        for receipt in reversed(versions):
            for read in receipt.get("reads") or []:
                if not isinstance(read, dict):
                    continue
                path, digest = read.get("path"), read.get("digest")
                if isinstance(path, str) and isinstance(digest, str):
                    key = (path, digest, str(read.get("kind") or ""))
                    reads[key] = read
            for check in receipt.get("preview_checks") or []:
                if not isinstance(check, dict):
                    continue
                shot_id = check.get("shot_id")
                if isinstance(shot_id, str) and shot_id:
                    previews[shot_id] = check
        media_keys = {
            (path, digest)
            for (path, digest, kind) in reads
            if kind == "preview"
        }
        merged[identity] = {
            **versions[0],
            "reads": list(reads.values()),
            "preview_checks": list(previews.values()),
            "media_files": len(media_keys),
        }
    return merged


async def settled_skill_read_receipts(
    db, *, project_id: UUID, owner_id: UUID
) -> dict[str, dict[str, Any]]:
    from app.chat.conversation_context import context_items

    conversations = (await db.scalars(select(Conversation).where(
        Conversation.project_id == project_id, Conversation.user_id == owner_id
    ))).all()
    items = [
        item
        for conversation in conversations
        for item in context_items(conversation.context)
        if item.get("ok") and (item.get("receipt") or {}).get("kind") == "skill_read"
    ]
    items.sort(key=lambda item: str(item.get("at") or ""), reverse=True)
    return merge_skill_read_receipts([item["receipt"] for item in items])


async def load_project_context(db, *, project_id: UUID, owner_id: UUID, skill_reference: dict | None = None,
                               mentioned_asset_ids: set[UUID] | None = None) -> ContextSnapshot:
    project = await db.scalar(select(Project).where(Project.id == project_id, Project.user_id == owner_id))
    if project is None:
        raise PermissionError("project context is not accessible")
    resources: list[tuple[str, dict[str, Any]]] = []
    # Current works carry revision targets and current values, not a second
    # full Composition document. Exact reads remain available through the
    # canonical version tool when a wider scope is genuinely needed.
    versions = (await db.execute(
        select(Composition, CompositionVersion)
        .join(CompositionVersion, (Composition.current_version_id == CompositionVersion.id)
              & (CompositionVersion.composition_id == Composition.id))
        .where(Composition.origin_project_id == project_id, Composition.owner_id == owner_id)
        .order_by(Composition.created_at.desc())
    )).all()
    bound_snapshot_ids: set[UUID] = set()
    for composition, version in versions:
        for source in version.sources or []:
            if source.get("snapshot_id"):
                bound_snapshot_ids.add(UUID(str(source["snapshot_id"])))
        scenes = version.scenes or []
        tracks = (version.timeline or {}).get("tracks") or []
        clip_count = sum(len(track.get("clips") or []) for track in tracks)
        if clip_count and not scenes:
            from app.editing.store import content_of

            scenes = content_of(version, project_scenes=True).scenes
        raw_settings = version.settings or {}
        comp_style_summary = None
        if raw_settings.get("style"):
            from app.editing.styles import CompositionStyle, resolve_style_tokens

            tokens = resolve_style_tokens(CompositionStyle.model_validate(raw_settings["style"]))
            comp_style_summary = {
                "theme": tokens["theme"],
                "accent": tokens["accent"],
                "canvas_bg": tokens["canvas_bg"],
            }
        resources.append((f"composition:{version.id}:{version.content_digest}", {
            "kind": "composition", "composition_id": str(composition.id), "name": composition.name,
            "version_id": str(version.id), "version": version.version, "content_digest": version.content_digest,
            "base_ref": {"composition_id": str(composition.id), "composition_version_id": str(version.id), "content_digest": version.content_digest},
            "timebase": raw_settings.get("timebase", 90000),
            "fps": raw_settings["fps"],
            "background": raw_settings.get("background", "#000000"),
            "composition_style": comp_style_summary,
            "composition_style_input": raw_settings.get("style"),
            **({"composition_color_grade": raw_settings["color_grade"]} if raw_settings.get("color_grade") else {}),
            **({"composition_post_process": raw_settings["post_process"]} if raw_settings.get("post_process") else {}),
            "clip_count": clip_count,
            "scene_count": len(scenes),
            "duration_ticks": max((c["range"]["end"] for t in tracks for c in t.get("clips", [])), default=0),
        }))
    pages = (await db.scalars(select(PageReading).where(PageReading.project_id == project_id)
                              .order_by(PageReading.url))).all()
    if not versions or any(not resource["clip_count"] for _, resource in resources if resource["kind"] == "composition"):
        for page in pages:
            resources.append((page_context_key(project_id, page.url, page.text), {
                "kind": "web_page", "url": page.url, "captured_at": page.fetched_at, "text": page.text,
            }))
    # Receipts are turn-scoped at birth. Merge all settled turns by immutable
    # package/resource identity so a later SKILL.md read cannot erase an earlier
    # successful preview. History never claims to carry current visual evidence.
    skill_receipts = await settled_skill_read_receipts(
        db, project_id=project_id, owner_id=owner_id
    ) if skill_reference else {}
    for identity, receipt in skill_receipts.items():
        if receipt.get("skill_reference") != skill_reference:
            continue
        resources.append((f"skill-read:{identity}", {
            "kind": "skill_read_receipt",
            "package_identity": identity,
            "skill_reference": receipt.get("skill_reference"),
            "reads": receipt.get("reads") or [],
            "preview_checks": receipt.get("preview_checks") or [],
            "media_files_actually_read": receipt.get("media_files", 0),
            "receipt_contains_media": False,
            "note": "此回执证明此前读取过资源，但本身不含媒体。使用本次请求其他位置附上的实际媒体，只有证据缺失或不足时才读取预览。",
        }))
    assets = (await db.scalars(select(Asset).where(
        accessible_asset(owner_id, project_id, library_ids=mentioned_asset_ids or ()),
    ).order_by(Asset.created_at, Asset.id))).all()
    from app.pipeline.assets import asset_text_content
    for asset in assets:
        # Opportunistically auto-discovered subpages that failed capture are noise
        # when the parent page is already in the project; omit them so the agent
        # doesn't waste turns retrying dead subpages.
        if (
            asset.type == AssetType.WEB_PAGE
            and asset.processing_status == AssetStatus.FAILED
            and (asset.meta or {}).get("discovered_from")
        ):
            continue
        entry = {
            "kind": "asset", **asset_record(asset),
            "captured_view_count": len((asset.meta or {}).get("shots") or []),
        }
        if isinstance(profile := (asset.meta or {}).get("audio_profile"), dict):
            entry["has_audio_profile"] = True
            if summary := _compact_audio_summary(profile):
                entry["audio_summary"] = summary
        if asset.processing_status == AssetStatus.FAILED and asset.processing_error:
            entry["error"] = asset.processing_error
        resources.append((f"asset:{asset.id}", entry))
    snapshots = (await db.scalars(
        select(SourceSnapshot).outerjoin(Asset, SourceSnapshot.asset_id == Asset.id)
        .where(~SourceSnapshot.meta.has_key("proposal_frame"))
        .where(SourceSnapshot.owner_id == owner_id, or_(
            (Asset.project_id == project_id) & (Asset.user_id == owner_id),
            SourceSnapshot.origin_project_id == project_id,
            SourceSnapshot.id.in_(bound_snapshot_ids),
        ))
        .order_by(SourceSnapshot.captured_at)
    )).all()
    frozen_text: dict[UUID, str] = {}
    snapshot_by_asset: dict[UUID, UUID] = {}
    snapshot_by_url: dict[str, UUID] = {}
    from app.tools.video.preparation import frozen_source_lines
    from app.models.tables import NarrationAlignment
    audio_ids = [s.id for s in snapshots if s.kind == "audio" and s.origin_project_id == project_id]
    alignments = {}
    if audio_ids:
        for key, identity, status, text_prefix, length in await db.execute(select(
            NarrationAlignment.audio_snapshot_id, NarrationAlignment.id, NarrationAlignment.status,
            func.left(NarrationAlignment.text, 160), func.length(NarrationAlignment.text),
        ).where(NarrationAlignment.owner_id == owner_id, NarrationAlignment.audio_snapshot_id.in_(audio_ids))
         .order_by(NarrationAlignment.created_at)):
            alignments[key] = {
                "alignment_id": str(identity), "status": status, "layer": "alignment_script",
                "text": text_prefix, "total_chars": length, "truncated": length > len(text_prefix),
            }
    for snapshot in snapshots:
        resource = source_context(snapshot)
        if snapshot.id in alignments:
            resource["alignment"] = alignments[snapshot.id]
        resources.append((f"snapshot:{snapshot.id}:{snapshot.digest}", resource))
        if snapshot.kind == "web":
            lines = frozen_source_lines(snapshot)
            if not lines:
                continue
            if snapshot.asset_id is not None:
                snapshot_by_asset[snapshot.asset_id] = snapshot.id
            canonical_url = (snapshot.meta or {}).get("canonical_url")
            if canonical_url:
                snapshot_by_url[normalize_page_url(canonical_url)] = snapshot.id
            text = " ".join("\n".join(line["text"] for line in lines).split())
            if text:
                frozen_text[snapshot.id] = text
    # A matching URL or shared wording alone never establishes provenance.
    web_text = {str(a.id): asset_text_content(a) for a in assets if a.type == AssetType.WEB_PAGE}
    for _, resource in resources:
        if resource.get("type") == AssetType.WEB_PAGE:
            snapshot_id = snapshot_by_asset.get(UUID(resource["asset_id"]))
            body = web_text[resource["asset_id"]]
        elif resource.get("kind") == "web_page":
            snapshot_id = snapshot_by_url.get(normalize_page_url(resource["url"]))
            body = resource["text"]
        else:
            continue
        if snapshot_id is not None and body and " ".join(body.split()) == frozen_text.get(snapshot_id):
            resource["text_snapshot_id"] = str(snapshot_id)
            resource.pop("text", None)
            if resource.get("evidence", {}).get("status") == "available":
                resource["evidence"] = {"status": "see_snapshot", "snapshot_id": str(snapshot_id)}
    counts = dict(Counter(resource["kind"] for _, resource in resources))
    from app.models.schemas import Brief, BriefSlotSource

    pending = project.pending_brief if isinstance(project.pending_brief, dict) else {}
    brief = Brief.model_validate(pending.get("brief") or {})
    resources.insert(0, (f"project:{project_id}", {
        "kind": "project", "project_id": str(project_id), "title": project.title,
        "status": getattr(project.status, "value", project.status), "resource_counts": counts,
        "user_stated_constraints": [
            item.value for item in brief.constraints
            if item.value and item.source == BriefSlotSource.USER_STATED
        ],
    }))
    # Reserve the catalog before large page bodies compete for the context budget.
    resources.sort(key=lambda item: item[1]["kind"] == "web_page")
    snapshot = render_resources(resources)
    logger.info("project_context_loaded", project_id=str(project_id),
                resources=dict(Counter(resource["kind"] for _, resource in resources)),
                included_resources=len(snapshot.keys), total_resources=len(resources), chars=len(snapshot.text))
    return snapshot


def project_context_reader(
    project_id: UUID, owner_id: UUID, skill_reference: dict | None = None,
    *, mentioned_asset_ids: set[UUID] | None = None,
):
    """A fresh session sees tool writes committed outside the Chat transaction."""
    async def read() -> ContextSnapshot:
        async with AsyncSessionLocal() as db:
            return await load_project_context(
                db, project_id=project_id, owner_id=owner_id, skill_reference=skill_reference,
                mentioned_asset_ids=mentioned_asset_ids,
            )
    return read
