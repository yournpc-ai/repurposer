"""Owner-scoped Skill slot-preview & pinned static font routes (/api/v1/skills)."""

from __future__ import annotations

import re
from typing import Any, Literal
from uuid import UUID

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from pydantic import BaseModel, ConfigDict

from app.config import settings
from app.dependencies import DBDep, get_current_user_required
from app.editing.styles import StylePresetId
from app.models.tables import User, UserSkill
from app.skills.slot_preview import SlotManifestItem, format_slot_checklist
from app.skills.store import SkillNotFoundError, get_published_template_version, get_skill_version
from app.skills.templatize import (
    COMPOSITION_TEMPLATE_CAPABILITY, load_composition_template, resolve_template_media, run_templatize,
)

skills_router = APIRouter()

class SlotPreviewResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    skill_version_id: UUID
    name: str
    duration_s: float
    style_preset: StylePresetId | None
    locale: Literal["zh", "en"]
    video_spec: dict[str, Any]
    slots: list[SlotManifestItem]
    copyable_checklist: str


class SlotPreviewExportRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    locale: Literal["zh", "en"] = "zh"


async def _load_template(
    db: DBDep, *, owner_id: UUID, skill_version_id: UUID, allow_showcase: bool = False
) -> tuple[str, tuple[dict, dict]]:
    try:
        try:
            version = await get_skill_version(db, owner_id=owner_id, skill_version_id=skill_version_id)
        except SkillNotFoundError:
            if not allow_showcase:
                raise
            version = await get_published_template_version(db, skill_version_id)
    except SkillNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Skill version not found.",
        ) from exc

    supported = (version.capability_report or {}).get("supported") or []
    skill = await db.get(UserSkill, version.skill_id)
    try:
        if COMPOSITION_TEMPLATE_CAPABILITY in supported:
            return skill.name, load_composition_template(version)
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="This Skill version cannot generate a slot preview.")


@skills_router.get(
    "/{skill_version_id}/slot-preview",
    response_model=SlotPreviewResponse,
)
async def get_slot_preview(
    skill_version_id: UUID,
    locale: Literal["zh", "en"] = Query(default="zh"),
    db: DBDep = None,
    current_user: User = Depends(get_current_user_required),
) -> SlotPreviewResponse:
    """Deterministically compile a numbered [01]..[N] slot preview VideoSpec."""
    name, (package, demo) = await _load_template(
        db, owner_id=current_user.id, skill_version_id=skill_version_id, allow_showcase=True
    )
    spec = resolve_template_media(demo, package["assets"])
    duration_s = spec["duration_frames"] * spec["fps"]["den"] / spec["fps"]["num"]
    preset = spec["style"]["preset_id"] if "style" in spec else None
    objects = {c["clip_id"]: c["object"] for t in spec["tracks"] for c in t["clips"]}
    objects.update({p["scene_id"] + ":program": {"kind": "image"} for p in spec.get("scene_programs") or []})
    for cid, obj in tuple(objects.items()):
        if ":cue:" in cid:
            objects.setdefault(cid.rsplit(":cue:", 1)[0], obj)
    scenes = {scene["scene_id"]: index for index, scene in enumerate(package["edit_timing"]["scenes"])}
    slots = []
    for item in package["slots"]:
        obj = objects[item["clip_id"]]
        group = item["scene_id"] or item["clip_id"]
        slots.append(SlotManifestItem(
            **{k: item[k] for k in ("slot_number", "code", "kind", "label_zh", "label_en", "aspect_ratio", "example_value")},
            act_index=scenes.setdefault(group, len(scenes)), act_id=group,
            block_id="image" if obj["kind"] == "program" else obj["kind"], slot_key=item["slot_path"],
        ))
    checklist = format_slot_checklist(slots, locale=locale, template_name=name)
    return SlotPreviewResponse(
        skill_version_id=skill_version_id,
        name=name,
        duration_s=duration_s,
        style_preset=preset,
        locale=locale,
        video_spec=spec,
        slots=slots,
        copyable_checklist=checklist,
    )


@skills_router.post("/{skill_version_id}/slot-preview/export")
async def export_slot_preview_mp4(
    skill_version_id: UUID,
    body: SlotPreviewExportRequest,
    db: DBDep = None,
    current_user: User = Depends(get_current_user_required),
) -> Response:
    """Render and return a 1080p MP4 numbered slot promo via the render service."""
    name, (package, demo) = await _load_template(
        db, owner_id=current_user.id, skill_version_id=skill_version_id
    )
    return await _render_slot_preview(name, package, demo, body.locale)


@skills_router.get("/{skill_version_id}/slot-preview/media")
async def slot_preview_media(
    skill_version_id: UUID, db: DBDep, current_user: User = Depends(get_current_user_required),
) -> Response:
    name, (package, demo) = await _load_template(
        db, owner_id=current_user.id, skill_version_id=skill_version_id, allow_showcase=True
    )
    return await _render_slot_preview(name, package, demo, "en")


async def _render_slot_preview(name: str, package: dict, demo: dict, locale: str) -> Response:
    render_root = settings.render_url.removesuffix("/render").rstrip("/")

    spec = resolve_template_media(demo, package["assets"])

    endpoint = f"{render_root}/render-mp4"
    try:
        async with httpx.AsyncClient(
            timeout=max(120.0, float(settings.render_timeout_seconds)),
            trust_env=False,
        ) as client:
            resp = await client.post(endpoint, json={"spec": spec})
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f"Video render service is currently unavailable: {type(exc).__name__}",
        ) from exc

    if resp.status_code != 200:
        detail = "Video render service failed to export slot preview."
        try:
            err_body = resp.json()
            if isinstance(err_body, dict) and err_body.get("error"):
                detail = str(err_body["error"])
        except Exception:  # noqa: BLE001
            pass
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=detail,
        )

    safe_slug = re.sub(r"[^a-zA-Z0-9_-]+", "-", name).strip("-") or "template"
    filename = f"{safe_slug}-composition-{locale}-slot-promo.mp4"
    return Response(
        content=resp.content,
        media_type="video/mp4",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "no-store",
        },
    )


class TemplatizeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    composition_version_id: UUID
    publish_ready_check: bool = True
    save: bool = False


@skills_router.post("/templatize")
async def templatize_version(body: TemplatizeRequest, db: DBDep,
                             current_user: User = Depends(get_current_user_required)):
    result, _ = await run_templatize(db, owner_id=current_user.id, **body.model_dump())
    return result
