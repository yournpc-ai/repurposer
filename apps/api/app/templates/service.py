"""First-class CompositionTemplate service: compile, audit, page-group, and instantiate."""

from __future__ import annotations

import asyncio
import hashlib
import mimetypes
from copy import deepcopy
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from uuid import UUID, uuid5

from fastapi import HTTPException
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.editing.scenes import derive_scenes
from app.editing.schemas import CompositionContent
from app.editing.sources import register_snapshot
from app.editing.store import CompositionNotFound, PermissionDenied, apply_composition_edits, content_of, get_video_version
from app.editing.timing import DEFAULT_TIMEBASE
from app.models.schemas import canonical_json_hash
from app.models.tables import Composition, CompositionTemplate, Conversation, Project, ShowcaseDemo, SourceSnapshot
from app.providers import storage
from app.skills.templatize import (
    COMPOSITION_TEMPLATE_CAPABILITY,
    _catalog_evidence,
    _collect_template_files,
    _fixed_template_input,
    _issue,
    _media_refs,
    _owned_facts,
    _resolve_user_visual_snapshot,
    apply_template_slot_bindings,
    audit_template,
    build_template,
    build_template_composition,
    edit_timing,
    resolve_duration_sync_slot_id,
    resolve_slot_bindings,
    sync_template_duration,
)


def _aspect_label(width: int, height: int) -> str:
    if width <= 0 or height <= 0:
        return "16:9"
    ratio = width / height
    candidates = (("16:9", 16 / 9), ("9:16", 9 / 16), ("1:1", 1.0), ("4:5", 4 / 5))
    return min(candidates, key=lambda item: abs(ratio - item[1]))[0]


def _enrich_slot_semantics_and_pages(
    raw_content: dict[str, Any],
    spec: dict[str, Any],
    slots: list[dict[str, Any]],
    *,
    include_public_sample_copy: bool = False,
) -> list[dict[str, Any]]:
    """Refine per-slot visual roles (background vs hero card vs circle inset vs filmstrip) and group into visual pages."""
    timebase = int((raw_content.get("settings") or {}).get("timebase") or DEFAULT_TIMEBASE)
    width = max(1, int(spec.get("width") or 1920))
    height = max(1, int(spec.get("height") or 1080))
    canvas_area = float(width * height)
    duration_s = round(spec["duration_frames"] * spec["fps"]["den"] / spec["fps"]["num"], 2)

    clip_meta: dict[str, dict[str, Any]] = {}
    for track in raw_content["timeline"]["tracks"]:
        order = int(track.get("order") or 0)
        t_role = track.get("role") or ""
        for clip in track["clips"]:
            cid = clip["clip_id"]
            rng = clip["range"]
            start_s = round(int(rng["start"]) / timebase, 2)
            end_s = round(int(rng["end"]) / timebase, 2)
            obj = clip["object"]
            lay = obj.get("layout") or {}
            w = float(lay.get("width") or 0)
            h = float(lay.get("height") or 0)
            area_ratio = (w * h) / canvas_area
            mask_shape = (obj.get("mask") or {}).get("shape")
            clip_meta[cid] = {
                "start_s": start_s,
                "end_s": end_s,
                "order": order,
                "track_role": t_role,
                "area_ratio": area_ratio,
                "mask_shape": mask_shape,
                "obj": obj,
            }

    # Refine slot role_hint and optional public sample_text
    for slot in slots:
        cid = slot["clip_id"]
        cm = clip_meta.get(cid)
        if not cm:
            continue
        slot["time_seconds"] = [cm["start_s"], cm["end_s"]]
        obj = cm["obj"]
        if slot["kind"] == "text":
            if slot["slot_path"].startswith("object.template_vars."):
                var_key = slot.get("var_name") or slot["slot_path"].removeprefix("object.template_vars.")
                if include_public_sample_copy:
                    raw_txt = str((obj.get("template_vars") or {}).get(var_key) or "").strip()
                    if raw_txt:
                        slot["sample_text"] = raw_txt[:160]
            else:
                if include_public_sample_copy:
                    raw_txt = (obj.get("text") or "").strip()
                    if raw_txt:
                        slot["sample_text"] = raw_txt[:160]
                # Refine text role_hint by timing & font size
                font_size = float((obj.get("style") or {}).get("font_size") or 36)
                if cm["start_s"] < 2.2:
                    slot["role_hint"] = "cover_title" if font_size >= 60 else "cover_subtitle"
                elif cm["end_s"] >= duration_s - 0.5 and cm["start_s"] >= duration_s - 4.0:
                    slot["role_hint"] = "finale_headline" if font_size >= 56 else ("finale_signature" if font_size <= 32 else "finale_dedication")
                else:
                    slot["role_hint"] = "chapter_tag" if font_size <= 26 else "memory_caption"
        elif slot["slot_path"].startswith("object.video_slots."):
            slot["role_hint"] = slot.get("role_hint") or "program_video_slot"
        elif not slot["slot_path"].startswith("program_assets."):
            if slot.get("role_hint") == "cutout_accent":
                continue
            if cm["area_ratio"] >= 0.78 and cm["order"] <= 2:
                slot["role_hint"] = "page_background"
            elif cm["mask_shape"] in {"circle", "ellipse"} and cm["area_ratio"] < 0.30:
                slot["role_hint"] = "circle_inset"
            elif cm["area_ratio"] < 0.05:
                slot["role_hint"] = "filmstrip_thumb"
            elif cm["area_ratio"] >= 0.22:
                slot["role_hint"] = "hero_card"
            else:
                slot["role_hint"] = "collage_photo"

    # Build clean visual pages by clustering non-program spread intervals without transitive chaining
    timed_slots = [s for s in slots if s.get("time_seconds") and not s["slot_path"].startswith("program_assets.")]
    if not timed_slots:
        return []

    anchors: list[tuple[float, float]] = []
    anchor_candidates = [
        s for s in timed_slots
        if s.get("role_hint") in {"page_background", "hero_card", "cover_title", "chapter_tag", "finale_headline"}
        or (s["time_seconds"][1] - s["time_seconds"][0]) >= 1.0
    ] or timed_slots
    for s in sorted(anchor_candidates, key=lambda x: (x["time_seconds"][0], -(x["time_seconds"][1] - x["time_seconds"][0]))):
        st, en = s["time_seconds"]
        if en - st < 0.6:
            continue
        if any(abs(st - a_st) <= 0.65 and abs(en - a_en) <= 0.85 for a_st, a_en in anchors):
            continue
        if any(st >= a_st - 0.15 and en <= a_en + 0.15 for a_st, a_en in anchors):
            continue
        anchors.append((st, en))
    anchors.sort()

    pages: list[dict[str, Any]] = []
    for page_idx, (p_st, p_en) in enumerate(anchors, start=1):
        bg_groups: list[str] = []
        fg_items: list[dict[str, Any]] = []
        txt_items: list[dict[str, Any]] = []
        for s in timed_slots:
            st, en = s["time_seconds"]
            mid = (st + en) / 2.0
            if not (p_st - 0.05 <= mid <= p_en + 0.05):
                continue
            if s.get("page") is not None:
                continue
            s["page"] = page_idx
            if s["kind"] == "text":
                entry = {
                    "code": s["code"],
                    "role": s.get("role_hint") or "text",
                    "char_count": s.get("char_count"),
                }
                if s.get("var_name"):
                    entry["var_name"] = s["var_name"]
                if s.get("sample_text"):
                    entry["sample_text"] = s["sample_text"]
                txt_items.append(entry)
            else:
                grp = s.get("source_group") or s["code"]
                role = s.get("role_hint") or "collage_photo"
                if role == "page_background":
                    if grp not in bg_groups:
                        bg_groups.append(grp)
                else:
                    fg_items.append({"code": s["code"], "group": grp, "role": role, "aspect_ratio": s["aspect_ratio"]})
        pages.append({
            "page": page_idx,
            "time_seconds": [round(p_st, 2), round(p_en, 2)],
            "background_groups": bg_groups,
            "foreground_media": fg_items,
            "text_slots": txt_items,
        })

    # Attach spanning ProgramObject image tiles (often ordered per spread background!)
    program_tiles = [
        {"code": s["code"], "group": s.get("source_group") or s["code"], "aspect_ratio": s["aspect_ratio"], "role": "program_background_or_tile"}
        for s in slots
        if s["slot_path"].startswith("program_assets.")
    ]
    if program_tiles and pages:
        # If there are N interior spread pages (excluding cover & finale) matching len(program_tiles),
        # pair each ordered program tile directly onto its corresponding spread page's background_groups!
        interior = [p for p in pages[1:-1] if not p["background_groups"]] if len(pages) >= 3 else []
        if len(interior) == len(program_tiles):
            for spread_page, ptile in zip(interior, program_tiles, strict=True):
                spread_page["background_groups"].append(ptile["group"])
        else:
            pages[0]["program_tiles"] = program_tiles
    return pages


def _template_content_hash(blueprint: dict, demo_video_spec: dict, template_composition: dict) -> str:
    return canonical_json_hash({
        "blueprint": blueprint,
        "demo_video_spec": demo_video_spec,
        "template_composition": template_composition,
    })


async def create_template_from_version(
    db: AsyncSession,
    *,
    owner_id: UUID,
    composition_version_id: UUID,
    template_id: UUID | None = None,
    name: str | None = None,
    name_zh: str | None = None,
    description: str | None = None,
    category: str | None = None,
    slug: str | None = None,
    poster_url: str | None = None,
    preview_video_url: str | None = None,
    visibility: str | None = None,
    include_public_sample_copy: bool | None = None,
    duration_sync_slot: str | None = None,
) -> CompositionTemplate:
    """Compile, audit, sanitize, and persist a first-class CompositionTemplate from a reviewed CompositionVersion."""
    clean_slug = slug.strip() if isinstance(slug, str) else None
    if clean_slug == "":
        clean_slug = None

    existing: CompositionTemplate | None = None
    if template_id is not None:
        existing = await db.get(CompositionTemplate, template_id)
        if existing is None or existing.owner_id != owner_id:
            raise HTTPException(404, "Template not found.")
        if clean_slug and clean_slug != existing.slug:
            conflict = await db.scalar(
                select(CompositionTemplate.id).where(
                    CompositionTemplate.slug == clean_slug,
                    CompositionTemplate.id != existing.id,
                )
            )
            if conflict is not None:
                raise HTTPException(409, f"Template slug '{clean_slug}' is already in use.")
    elif clean_slug:
        existing = await db.scalar(select(CompositionTemplate).where(CompositionTemplate.slug == clean_slug))
        if existing is not None and existing.owner_id != owner_id:
            raise HTTPException(409, f"Template slug '{clean_slug}' is already in use.")

    effective_visibility = visibility if visibility is not None else (existing.visibility if existing is not None else "private")
    if effective_visibility not in {"private", "public"}:
        raise HTTPException(422, "visibility must be 'private' or 'public'.")

    prev_blueprint = (existing.blueprint or {}) if existing is not None else {}
    prev_had_sample_copy = any(
        isinstance(s, dict) and bool(s.get("sample_text"))
        for s in (prev_blueprint.get("slots") or [])
    )
    effective_sample_copy = (
        include_public_sample_copy
        if include_public_sample_copy is not None
        else (prev_had_sample_copy if existing is not None else False)
    )

    try:
        composition, version = await get_video_version(db, owner_id=owner_id, version_id=composition_version_id)
    except (PermissionDenied, CompositionNotFound) as exc:
        raise HTTPException(404, "Composition version not found.") from exc

    facts = await _owned_facts(db, owner_id, version)
    try:
        content, source_spec = await _fixed_template_input(db, owner_id, composition, version, facts)
        demo, slots, files = await asyncio.to_thread(
            build_template, content, source_spec, facts, source_digest=version.content_digest
        )
    except ValueError as exc:
        raise HTTPException(422, {"public_eligible": False, "blocking_issues": [
            _issue("@composition", "invalid_fixed_version", str(exc))]}) from exc

    retained = {(ref["url"], ref.get("digest")) for _, ref in _media_refs(demo)}
    for fact in facts.values():
        if (fact["storage_key"], fact["digest"]) in retained:
            await _catalog_evidence(db, fact)

    issues, credits = audit_template(demo, slots, files, facts)
    retained_paths = await _collect_template_files(demo, files, facts, issues)
    if issues:
        raise HTTPException(422, {"public_eligible": False, "blocking_issues": issues})

    editable_source = content_of(version, project_scenes=True)
    editable_dict = editable_source.model_dump(mode="json")
    template_comp, template_sources = await asyncio.to_thread(
        build_template_composition, editable_source, slots, files, facts, retained_paths
    )
    pages = _enrich_slot_semantics_and_pages(
        editable_dict,
        demo,
        slots,
        include_public_sample_copy=(effective_sample_copy and effective_visibility == "public"),
    )

    assets = [
        {
            "path": p,
            "sha256": hashlib.sha256(data).hexdigest(),
            "byte_size": len(data),
            "mime_type": mimetypes.guess_type(p)[0] or "application/octet-stream",
            "storage_key": f"template-media/{Path(p).name}",
        }
        for p, data in sorted(files.items())
    ]
    resolved_sync_slot: str | None = None
    if duration_sync_slot is not None:
        if duration_sync_slot.strip():
            try:
                resolved_sync_slot = resolve_duration_sync_slot_id(slots, duration_sync_slot)
            except ValueError as exc:
                raise HTTPException(422, str(exc)) from exc
        else:
            resolved_sync_slot = None
    elif existing is not None and prev_blueprint.get("duration_sync_slot"):
        try:
            resolved_sync_slot = resolve_duration_sync_slot_id(slots, str(prev_blueprint["duration_sync_slot"]))
        except ValueError:
            resolved_sync_slot = None

    blueprint = {
        "format": COMPOSITION_TEMPLATE_CAPABILITY,
        "demo_video_spec": "demo_video_spec.json",
        "template_composition": "template_composition.json",
        "template_sources": template_sources,
        "edit_timing": edit_timing(version),
        "pages": pages,
        "slots": slots,
        "assets": assets,
        "attributions": credits,
        "public_eligible": True,
        **({"duration_sync_slot": resolved_sync_slot} if resolved_sync_slot else {}),
    }

    # Upload content-addressed template assets concurrently
    if assets:
        await asyncio.gather(*(
            storage.save(item["storage_key"], files[item["path"]], content_type=item["mime_type"])
            for item in assets
        ))

    duration_s = round(demo["duration_frames"] * demo["fps"]["den"] / demo["fps"]["num"], 2)
    aspect = _aspect_label(int(demo.get("width") or 1920), int(demo.get("height") or 1080))
    content_hash = _template_content_hash(blueprint, demo, template_comp)

    if existing is not None:
        if clean_slug is not None:
            existing.slug = clean_slug
        existing.source_composition_id = composition.id
        existing.source_composition_version_id = version.id
        existing.name = name or existing.name
        existing.name_zh = name_zh if name_zh is not None else existing.name_zh
        existing.description = description if description is not None else existing.description
        existing.category = category if category is not None else existing.category
        existing.aspect = aspect
        existing.duration_seconds = duration_s
        existing.poster_url = poster_url if poster_url is not None else existing.poster_url
        existing.preview_video_url = preview_video_url if preview_video_url is not None else existing.preview_video_url
        existing.visibility = effective_visibility
        existing.blueprint = blueprint
        existing.demo_video_spec = demo
        existing.template_composition = template_comp
        existing.content_hash = content_hash
        row = existing
    else:
        row = CompositionTemplate(
            slug=clean_slug,
            owner_id=owner_id,
            source_composition_id=composition.id,
            source_composition_version_id=version.id,
            name=name or composition.name or "Untitled Template",
            name_zh=name_zh,
            description=description,
            category=category,
            aspect=aspect,
            duration_seconds=duration_s,
            poster_url=poster_url,
            preview_video_url=preview_video_url,
            visibility=effective_visibility,
            blueprint=blueprint,
            demo_video_spec=demo,
            template_composition=template_comp,
            content_hash=content_hash,
        )
        db.add(row)
    await db.commit()
    await db.refresh(row)
    return row


async def resolve_template_host_links(
    db: AsyncSession,
    rows: list[CompositionTemplate],
    *,
    owner_id: UUID,
) -> dict[UUID, tuple[UUID | None, UUID | None]]:
    """Resolve (source_project_id, source_conversation_id) for owned templates in 2 batched queries."""
    owned_comp_ids = list({
        r.source_composition_id
        for r in rows
        if r.owner_id == owner_id and r.source_composition_id is not None
    })
    if not owned_comp_ids:
        return {}
    comp_rows = (
        await db.execute(
            select(Composition.id, Composition.origin_project_id).where(
                Composition.id.in_(owned_comp_ids),
                Composition.owner_id == owner_id,
            )
        )
    ).all()
    project_by_comp = {cid: pid for cid, pid in comp_rows if pid is not None}
    project_ids = list(set(project_by_comp.values()))
    conv_by_project: dict[UUID, UUID] = {}
    if project_ids:
        conv_rows = (
            await db.execute(
                select(Conversation.project_id, Conversation.id)
                .where(
                    Conversation.project_id.in_(project_ids),
                    Conversation.user_id == owner_id,
                )
                .order_by(Conversation.updated_at.desc(), Conversation.created_at.desc())
            )
        ).all()
        for pid, conv_id in conv_rows:
            conv_by_project.setdefault(pid, conv_id)

    result: dict[UUID, tuple[UUID | None, UUID | None]] = {}
    for r in rows:
        if r.owner_id != owner_id or r.source_composition_id is None:
            continue
        pid = project_by_comp.get(r.source_composition_id)
        if pid is not None:
            result[r.id] = (pid, conv_by_project.get(pid))
    return result


async def get_accessible_template(
    db: AsyncSession,
    *,
    owner_id: UUID,
    template_id: UUID,
    allow_public: bool = True,
) -> CompositionTemplate | None:
    row = await db.get(CompositionTemplate, template_id)
    if row is None:
        return None
    if row.owner_id == owner_id:
        return row
    if allow_public and row.visibility == "public":
        return row
    if allow_public:
        linked = await db.scalar(
            select(ShowcaseDemo.id).where(
                ShowcaseDemo.published.is_(True),
                ShowcaseDemo.template_id == template_id,
            ).limit(1)
        )
        if linked is not None:
            return row
    return None


async def list_accessible_templates(
    db: AsyncSession,
    *,
    owner_id: UUID,
    include_public: bool = True,
) -> list[CompositionTemplate]:
    cond = (
        or_(CompositionTemplate.owner_id == owner_id, CompositionTemplate.visibility == "public")
        if include_public
        else (CompositionTemplate.owner_id == owner_id)
    )
    rows = (
        await db.scalars(
            select(CompositionTemplate).where(cond).order_by(CompositionTemplate.created_at.desc())
        )
    ).all()
    return list(rows)


def template_context_for_chat(template: CompositionTemplate) -> dict[str, Any]:
    """Build the clean, page-grouped opening context for Chat without exposing storage URLs."""
    blueprint = template.blueprint or {}
    spec = template.demo_video_spec or {}
    timing = blueprint.get("edit_timing") or {}
    timebase = int(timing.get("timebase") or DEFAULT_TIMEBASE)
    slots_raw = blueprint.get("slots") or []
    scenes = {s["scene_id"]: i for i, s in enumerate(timing.get("scenes") or [], 1)}
    clips = {c["clip_id"]: (t["role"], c) for t in (timing.get("tracks") or []) for c in t["clips"]}

    slots = []
    media_groups: set[str] = set()
    text_count = 0
    for slot in slots_raw:
        role, clip = clips.get(slot["clip_id"], ("overlay", {"range": {"start": 0, "end": 0}}))
        scene_number = scenes.get(slot["scene_id"]) if slot.get("scene_id") is not None else None
        rng = clip["range"]
        entry: dict[str, Any] = {
            "code": slot["code"],
            "clip_id": slot["clip_id"],
            "kind": slot["kind"],
            "role": role,
            "scene": scene_number,
            "range": rng,
            "time_seconds": slot.get("time_seconds") or [round(rng["start"] / timebase, 2), round(rng["end"] / timebase, 2)],
            "aspect_ratio": slot["aspect_ratio"],
            "label": slot["label_en"],
        }
        for opt_key in (
            "page", "role_hint", "source_group", "cutout_of_group",
            "char_count", "sample_text", "var_name", "video_slot_name", "audio_carrier",
        ):
            if slot.get(opt_key) is not None:
                entry[opt_key] = slot[opt_key]
        if slot["kind"] == "text":
            text_count += 1
        elif slot.get("source_group"):
            media_groups.add(slot["source_group"])
        slots.append(entry)

    retained_stickers = sum(1 for a in (blueprint.get("attributions") or []) if a.get("category") == "sticker")
    return {
        "template_id": str(template.id),
        "name": template.name,
        "name_zh": template.name_zh,
        "aspect": template.aspect,
        "timebase": timebase,
        "fps": spec.get("fps") or {"num": 30, "den": 1},
        "width": spec.get("width") or 1920,
        "height": spec.get("height") or 1080,
        "duration_seconds": template.duration_seconds,
        **({"duration_sync_slot": blueprint["duration_sync_slot"]} if blueprint.get("duration_sync_slot") else {}),
        "has_editable_composition": bool(template.template_composition),
        "unique_media_groups": len(media_groups),
        "text_slot_count": text_count,
        "retained_stickers": retained_stickers,
        "pages": blueprint.get("pages") or [],
        "scenes": [s["range"] for s in (timing.get("scenes") or [])],
        "slots": slots,
    }


async def instantiate_template_record(
    db: AsyncSession,
    *,
    owner_id: UUID,
    project: Project,
    template: CompositionTemplate,
    composition_id: UUID | None = None,
    base_version_id: UUID | None = None,
    name: str | None = None,
    slot_bindings: list[dict[str, Any]] | None = None,
    propagate_shared: bool = True,
    sync_duration_to: str | None = None,
    creative_state=None,
    request_id: str | None = None,
) -> dict[str, Any]:
    """Instantiate a first-class CompositionTemplate into a real editable CompositionVersion in one atomic commit."""
    blueprint = template.blueprint or {}
    spec = template.demo_video_spec or {}
    template_comp = template.template_composition
    if not template_comp:
        raise ValueError("Template is missing an editable composition snapshot.")
    expected_hash = _template_content_hash(blueprint, spec, template_comp)
    if expected_hash != template.content_hash:
        raise ValueError("Template integrity check failed (content_hash mismatch).")

    hydrated = deepcopy(template_comp)
    slots: list[dict[str, Any]] = blueprint["slots"]
    assets_by_path = {a["path"]: a for a in blueprint["assets"]}
    tsources_by_sid = {item["snapshot_id"]: item for item in (blueprint.get("template_sources") or [])}
    slots_by_code = {s["code"]: s for s in slots}
    ops_by_code = resolve_slot_bindings(slots, slot_bindings, propagate_shared=propagate_shared)

    resolved_user_snaps: dict[tuple[str | None, str | None], SourceSnapshot] = {}
    for code, item in ops_by_code.items():
        slot = slots_by_code[code]
        if item.get("remove") or slot["kind"] == "text":
            continue
        key = (str(item["source_id"]) if item.get("source_id") else None,
               str(item["asset_id"]) if item.get("asset_id") else None)
        if key not in resolved_user_snaps:
            resolved_user_snaps[key] = await _resolve_user_visual_snapshot(
                db, owner_id=owner_id, project_id=project.id, source_id=key[0], asset_id=key[1]
            )

    _, filled_codes, program_sid_remap = apply_template_slot_bindings(
        hydrated, slots, ops_by_code, resolved_user_snaps
    )
    duration_sync_info = sync_template_duration(
        hydrated,
        slots,
        ops_by_code,
        resolved_user_snaps,
        tsources_by_sid,
        sync_duration_to=sync_duration_to,
        default_sync_slot=blueprint.get("duration_sync_slot"),
    )

    def remap_program(asset_ids: list[str] | None, source_code: str | None):
        if not asset_ids or not program_sid_remap:
            return asset_ids, source_code, None
        new_ids: list[str] = []
        new_src = source_code
        changed = False
        for sid in asset_ids:
            if sid in program_sid_remap:
                user_sid = str(program_sid_remap[sid].id)
                changed = True
                if user_sid not in new_ids:
                    new_ids.append(user_sid)
                if isinstance(new_src, str) and sid in new_src:
                    new_src = new_src.replace(sid, user_sid)
            else:
                if sid not in new_ids:
                    new_ids.append(sid)
        if not changed:
            return asset_ids, source_code, None
        new_sha = hashlib.sha256(new_src.encode()).hexdigest() if isinstance(new_src, str) else None
        return new_ids, new_src, new_sha

    for track in hydrated["timeline"]["tracks"]:
        for clip in track["clips"]:
            obj = clip["object"]
            if obj["kind"] == "program" and obj.get("asset_ids"):
                new_ids, new_src, new_sha = remap_program(obj.get("asset_ids"), obj.get("source"))
                if new_sha is not None:
                    obj["asset_ids"] = new_ids
                    obj["source"] = new_src
                    obj["sha256"] = new_sha
    needed_sids: set[str] = set()
    for track in hydrated["timeline"]["tracks"]:
        for clip in track["clips"]:
            if src := clip.get("source"):
                needed_sids.add(str(src["snapshot_id"]))
            if ao := clip.get("audio_override"):
                needed_sids.add(str(ao["snapshot_id"]))
            if clip["object"]["kind"] == "program":
                for sid in clip["object"].get("asset_ids") or []:
                    needed_sids.add(str(sid))
                for vslot in clip["object"].get("video_slots") or []:
                    needed_sids.add(str(vslot["source_id"]))
    now = datetime.now(timezone.utc)
    template_sid_to_real: dict[str, SourceSnapshot] = {}
    tpl_items = [(tpl_sid, tsources_by_sid[tpl_sid]) for tpl_sid in sorted(needed_sids) if tpl_sid in tsources_by_sid]
    unique_keys = list(dict.fromkeys(assets_by_path[item["path"]]["storage_key"] for _, item in tpl_items))
    fetched_bytes = dict(zip(unique_keys, await asyncio.gather(*(storage.read(k) for k in unique_keys)), strict=True)) if unique_keys else {}
    for tpl_sid, item in tpl_items:
        asset_entry = assets_by_path[item["path"]]
        data = fetched_bytes[asset_entry["storage_key"]]
        if hashlib.sha256(data).hexdigest() != asset_entry["sha256"]:
            raise ValueError(f"Template asset digest mismatch for {item['path']}")
        snap = await register_snapshot(
            db,
            owner_id=owner_id,
            asset=None,
            kind=item["kind"],
            storage_key=asset_entry["storage_key"],
            digest=asset_entry["sha256"],
            duration_ticks=item.get("duration_ticks"),
            meta=deepcopy(item.get("meta") or {}),
            captured_at=now,
            identity=uuid5(owner_id, f"template:{template.id}:{project.id}:{item['path']}"),
            origin_project_id=project.id,
        )
        template_sid_to_real[tpl_sid] = snap

    def swap_tpl_sid(sid: str) -> tuple[str, str | None]:
        if sid in template_sid_to_real:
            snap = template_sid_to_real[sid]
            return str(snap.id), snap.digest
        return sid, None

    final_bindings: dict[str, str] = {}
    user_snap_by_id = {str(s.id): s for s in resolved_user_snaps.values()}
    for track in hydrated["timeline"]["tracks"]:
        for clip in track["clips"]:
            if src := clip.get("source"):
                sid, dig = swap_tpl_sid(str(src["snapshot_id"]))
                src["snapshot_id"] = sid
                if dig is not None:
                    src["snapshot_digest"] = dig
                final_bindings[sid] = src["snapshot_digest"]
            if clip["object"]["kind"] == "program" and clip["object"].get("asset_ids"):
                obj = clip["object"]
                new_ids = []
                new_src = obj.get("source")
                for sid in obj["asset_ids"]:
                    real_sid, dig = swap_tpl_sid(str(sid))
                    if real_sid not in new_ids:
                        new_ids.append(real_sid)
                    if isinstance(new_src, str) and sid != real_sid and sid in new_src:
                        new_src = new_src.replace(sid, real_sid)
                    if dig is not None:
                        final_bindings[real_sid] = dig
                    elif real_sid in user_snap_by_id:
                        final_bindings[real_sid] = user_snap_by_id[real_sid].digest
                obj["asset_ids"] = new_ids
                if isinstance(new_src, str):
                    obj["source"] = new_src
                    obj["sha256"] = hashlib.sha256(new_src.encode()).hexdigest()
            if clip["object"]["kind"] == "program" and clip["object"].get("video_slots"):
                for vslot in clip["object"]["video_slots"]:
                    real_sid, dig = swap_tpl_sid(str(vslot["source_id"]))
                    vslot["source_id"] = real_sid
                    if dig is not None:
                        final_bindings[real_sid] = dig
                    elif real_sid in user_snap_by_id:
                        final_bindings[real_sid] = user_snap_by_id[real_sid].digest

    hydrated["sources"] = [{"snapshot_id": sid, "snapshot_digest": final_bindings[sid]} for sid in sorted(final_bindings)]
    content_model = CompositionContent.model_validate(hydrated)
    if duration_sync_info is not None:
        derive_scenes(content_model)
    resolved_base_version_id = base_version_id
    if composition_id is not None and resolved_base_version_id is None:
        existing_comp = await db.get(Composition, composition_id)
        if existing_comp is not None:
            resolved_base_version_id = existing_comp.current_version_id

    composition, version, _ = await apply_composition_edits(
        db,
        owner_id=owner_id,
        origin_project_id=project.id,
        composition_id=composition_id,
        base_version_id=resolved_base_version_id,
        content=content_model,
        creative_state=creative_state,
        request_id=request_id,
        name=name or template.name or project.title or "Template Edit",
    )
    template.use_count = int(template.use_count or 0) + 1

    filled_slots = []
    unfilled_slots = []
    for slot in slots:
        info = {
            "code": slot["code"],
            "clip_id": slot["clip_id"],
            "kind": slot["kind"],
            **({
                k: slot[k]
                for k in ("page", "source_group", "role_hint", "aspect_ratio", "var_name", "video_slot_name")
                if slot.get(k) is not None
            }),
        }
        if slot["code"] in filled_codes:
            filled_slots.append(info)
        else:
            unfilled_slots.append(info)

    clip_count = sum(len(t.clips) for t in content_model.timeline.tracks)
    max_end = max(
        (c.range.end for t in content_model.timeline.tracks for c in t.clips),
        default=0,
    )
    computed_duration_s = round(max_end / max(1, content_model.settings.timebase), 2) if max_end else template.duration_seconds
    return {
        "template_id": str(template.id),
        "composition_id": str(composition.id),
        "version_id": str(version.id),
        "content_digest": version.content_digest,
        "version": version.version,
        "duration_seconds": computed_duration_s,
        **({
            "duration_synced_to": duration_sync_info["hero_clip_id"],
            "duration_delta_seconds": duration_sync_info["delta_seconds"],
        } if duration_sync_info is not None else {}),
        "clip_count": clip_count,
        "scene_count": len(content_model.scenes),
        "filled_slot_count": len(filled_slots),
        "unfilled_slot_count": len(unfilled_slots),
        "filled_slots": filled_slots,
        "unfilled_slots": unfilled_slots,
        "retained_template_assets": len(template_sid_to_real),
    }
