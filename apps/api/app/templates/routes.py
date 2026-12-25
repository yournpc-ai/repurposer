"""First-class CompositionTemplate HTTP routes (/api/v1/templates)."""

from __future__ import annotations

from typing import Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from pydantic import BaseModel, ConfigDict, Field

from app.dependencies import DBDep, get_current_user_required
from app.editing.styles import StylePresetId
from app.models.tables import CompositionTemplate, User
from app.skills.routes import _render_slot_preview
from app.skills.slot_preview import SlotManifestItem, format_slot_checklist
from app.skills.templatize import resolve_template_media
from app.templates.service import (
    create_template_from_version,
    get_accessible_template,
    list_accessible_templates,
    template_context_for_chat,
)

templates_router = APIRouter()


class CreateTemplateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    composition_version_id: UUID
    name: str | None = Field(default=None, max_length=160)
    name_zh: str | None = Field(default=None, max_length=160)
    description: str | None = Field(default=None, max_length=2000)
    category: str | None = Field(default=None, max_length=64)
    slug: str | None = Field(default=None, max_length=128)
    poster_url: str | None = Field(default=None, max_length=512)
    preview_video_url: str | None = Field(default=None, max_length=512)
    visibility: Literal["private", "public"] = "private"
    include_public_sample_copy: bool = False
    duration_sync_slot: str | None = Field(
        default=None,
        max_length=80,
        description="Optional VideoObject slot (clip_id, slot code, or source_group) whose bound user video duration automatically stretches/shrinks wrapper shell clips on instantiation.",
    )


class TemplateSummary(BaseModel):
    id: UUID
    slug: str | None = None
    name: str
    name_zh: str | None = None
    description: str | None = None
    category: str | None = None
    aspect: str
    duration_seconds: float
    duration_sync_slot: str | None = None
    poster_url: str | None = None
    preview_video_url: str | None = None
    visibility: str
    use_count: int
    unique_media_groups: int
    text_slot_count: int
    page_count: int
    owned: bool


class TemplateSlotPreviewResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    template_id: UUID
    name: str
    duration_s: float
    style_preset: StylePresetId | None
    locale: Literal["zh", "en"]
    video_spec: dict[str, Any]
    slots: list[SlotManifestItem]
    pages: list[dict[str, Any]]
    copyable_checklist: str


def _summary_of(row: CompositionTemplate, owner_id: UUID) -> TemplateSummary:
    bp = row.blueprint or {}
    slots = bp.get("slots") or []
    media_groups = {s["source_group"] for s in slots if s.get("source_group")}
    text_count = sum(1 for s in slots if s.get("kind") == "text")
    return TemplateSummary(
        id=row.id,
        slug=row.slug,
        name=row.name,
        name_zh=row.name_zh,
        description=row.description,
        category=row.category,
        aspect=row.aspect,
        duration_seconds=row.duration_seconds,
        duration_sync_slot=bp.get("duration_sync_slot"),
        poster_url=row.poster_url,
        preview_video_url=row.preview_video_url,
        visibility=row.visibility,
        use_count=int(row.use_count or 0),
        unique_media_groups=len(media_groups),
        text_slot_count=text_count,
        page_count=len(bp.get("pages") or []),
        owned=row.owner_id == owner_id,
    )


@templates_router.get("", response_model=list[TemplateSummary])
async def list_templates(
    include_public: bool = Query(default=True),
    db: DBDep = None,
    current_user: User = Depends(get_current_user_required),
) -> list[TemplateSummary]:
    rows = await list_accessible_templates(db, owner_id=current_user.id, include_public=include_public)
    return [_summary_of(r, current_user.id) for r in rows]


@templates_router.post("", response_model=TemplateSummary, status_code=status.HTTP_201_CREATED)
async def create_template(
    body: CreateTemplateRequest,
    db: DBDep = None,
    current_user: User = Depends(get_current_user_required),
) -> TemplateSummary:
    row = await create_template_from_version(db, owner_id=current_user.id, **body.model_dump())
    return _summary_of(row, current_user.id)


@templates_router.get("/{template_id}")
async def get_template_detail(
    template_id: UUID,
    db: DBDep = None,
    current_user: User = Depends(get_current_user_required),
) -> dict[str, Any]:
    row = await get_accessible_template(db, owner_id=current_user.id, template_id=template_id)
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Template not found.")
    return {
        **_summary_of(row, current_user.id).model_dump(mode="json"),
        "context": template_context_for_chat(row),
    }


@templates_router.get("/{template_id}/slot-preview", response_model=TemplateSlotPreviewResponse)
async def get_template_slot_preview(
    template_id: UUID,
    locale: Literal["zh", "en"] = Query(default="zh"),
    db: DBDep = None,
    current_user: User = Depends(get_current_user_required),
) -> TemplateSlotPreviewResponse:
    row = await get_accessible_template(db, owner_id=current_user.id, template_id=template_id)
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Template not found.")
    package = row.blueprint or {}
    demo = row.demo_video_spec or {}
    spec = resolve_template_media(demo, package["assets"])
    duration_s = spec["duration_frames"] * spec["fps"]["den"] / spec["fps"]["num"]
    preset = spec["style"]["preset_id"] if "style" in spec else None
    objects = {c["clip_id"]: c["object"] for t in spec["tracks"] for c in t["clips"]}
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
            act_index=scenes.setdefault(group, len(scenes)),
            act_id=group,
            block_id="image" if obj["kind"] == "program" else obj["kind"],
            slot_key=item["slot_path"],
        ))
    display_name = (row.name_zh or row.name) if locale == "zh" else row.name
    checklist = format_slot_checklist(slots, locale=locale, template_name=display_name)
    return TemplateSlotPreviewResponse(
        template_id=row.id,
        name=display_name,
        duration_s=duration_s,
        style_preset=preset,
        locale=locale,
        video_spec=spec,
        slots=slots,
        pages=package.get("pages") or [],
        copyable_checklist=checklist,
    )


@templates_router.get("/{template_id}/slot-preview/media")
async def get_template_slot_preview_media(
    template_id: UUID,
    db: DBDep = None,
    current_user: User = Depends(get_current_user_required),
) -> Response:
    row = await get_accessible_template(db, owner_id=current_user.id, template_id=template_id)
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Template not found.")
    return await _render_slot_preview(row.name, row.blueprint, row.demo_video_spec, "en")
