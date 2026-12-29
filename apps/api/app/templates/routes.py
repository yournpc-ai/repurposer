"""First-class CompositionTemplate HTTP routes (/api/v1/templates)."""

from __future__ import annotations

from typing import Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from pydantic import BaseModel, ConfigDict, Field

from app.dependencies import DBDep, get_current_user_required
from app.models.tables import CompositionTemplate, User
from app.providers import storage
from app.skills.routes import _render_slot_preview
from app.skills.slot_preview import SlotManifestItem, format_slot_checklist
from app.skills.templatize import resolve_template_media
from app.templates.conversation_package import (
    build_conversation_slot_bindings,
    extract_conversation_showcase_context,
    package_conversation_with_template,
    recommend_showcase_template,
)
from app.templates.service import (
    create_template_from_version,
    get_accessible_template,
    list_accessible_templates,
    resolve_template_host_links,
    template_context_for_chat,
)

templates_router = APIRouter()


class CreateTemplateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    composition_version_id: UUID
    template_id: UUID | None = Field(
        default=None,
        description="Optional existing owned CompositionTemplate ID to overwrite in place.",
    )
    name: str | None = Field(default=None, max_length=160)
    name_zh: str | None = Field(default=None, max_length=160)
    description: str | None = Field(default=None, max_length=2000)
    category: str | None = Field(default=None, max_length=64)
    slug: str | None = Field(default=None, max_length=128)
    poster_url: str | None = Field(default=None, max_length=512)
    preview_video_url: str | None = Field(default=None, max_length=512)
    visibility: Literal["private", "public"] | None = None
    include_public_sample_copy: bool | None = None
    duration_sync_slot: str | None = Field(
        default=None,
        max_length=80,
        description="Optional VideoObject slot (clip_id, slot code, or source_group) whose bound user video duration automatically stretches/shrinks wrapper shell clips on instantiation. Pass '' to clear on overwrite; omit to preserve existing setting.",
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
    include_public_sample_copy: bool = False
    poster_url: str | None = None
    preview_video_url: str | None = None
    visibility: str
    use_count: int
    slot_count: int = 0
    unique_media_groups: int
    text_slot_count: int
    page_count: int
    video_slots: list[str] = Field(default_factory=list)
    owned: bool
    source_composition_id: UUID | None = None
    source_composition_version_id: UUID | None = None
    source_project_id: UUID | None = None
    source_conversation_id: UUID | None = None
    created_at: str | None = None
    updated_at: str | None = None


class TemplateSlotPreviewResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    template_id: UUID
    name: str
    duration_s: float
    locale: Literal["zh", "en"]
    video_spec: dict[str, Any]
    slots: list[SlotManifestItem]
    pages: list[dict[str, Any]]
    copyable_checklist: str


def _summary_of(
    row: CompositionTemplate,
    owner_id: UUID,
    host_link: tuple[UUID | None, UUID | None] | None = None,
) -> TemplateSummary:
    bp = row.blueprint or {}
    slots = bp.get("slots") or []
    media_groups = {s["source_group"] for s in slots if s.get("source_group")}
    text_count = sum(1 for s in slots if s.get("kind") == "text")
    video_slots = list(dict.fromkeys(
        str(s["clip_id"])
        for s in slots
        if s.get("kind") == "video" and s.get("slot_path") == "source" and s.get("clip_id")
    ))
    has_sample_copy = any(isinstance(s, dict) and bool(s.get("sample_text")) for s in slots)
    owned = row.owner_id == owner_id
    src_project_id, src_conv_id = host_link if (owned and host_link) else (None, None)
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
        include_public_sample_copy=has_sample_copy,
        poster_url=storage.resolve_stored_url(row.poster_url) if row.poster_url else None,
        preview_video_url=storage.resolve_stored_url(row.preview_video_url) if row.preview_video_url else None,
        visibility=row.visibility,
        use_count=int(row.use_count or 0),
        slot_count=len(slots),
        unique_media_groups=len(media_groups),
        text_slot_count=text_count,
        page_count=len(bp.get("pages") or []),
        video_slots=video_slots,
        owned=owned,
        source_composition_id=row.source_composition_id if owned else None,
        source_composition_version_id=row.source_composition_version_id if owned else None,
        source_project_id=src_project_id,
        source_conversation_id=src_conv_id,
        created_at=row.created_at.isoformat() if row.created_at else None,
        updated_at=row.updated_at.isoformat() if row.updated_at else None,
    )


@templates_router.get("", response_model=list[TemplateSummary])
async def list_templates(
    include_public: bool = Query(default=True),
    db: DBDep = None,
    current_user: User = Depends(get_current_user_required),
) -> list[TemplateSummary]:
    rows = await list_accessible_templates(db, owner_id=current_user.id, include_public=include_public)
    links = await resolve_template_host_links(db, rows, owner_id=current_user.id)
    return [_summary_of(r, current_user.id, links.get(r.id)) for r in rows]


@templates_router.post("", response_model=TemplateSummary, status_code=status.HTTP_201_CREATED)
async def create_template(
    body: CreateTemplateRequest,
    db: DBDep = None,
    current_user: User = Depends(get_current_user_required),
) -> TemplateSummary:
    row = await create_template_from_version(db, owner_id=current_user.id, **body.model_dump())
    links = await resolve_template_host_links(db, [row], owner_id=current_user.id)
    return _summary_of(row, current_user.id, links.get(row.id))


class PackageFromConversationRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    template_id: UUID | None = None
    template_slug: str | None = Field(default=None, max_length=128)
    output_id: UUID | None = None
    target_project_id: UUID | None = None
    workspace_source_id: UUID | None = None
    workspace_asset_id: UUID | None = None
    text_overrides: dict[str, str] | None = None
    slot_overrides: list[dict[str, Any]] | None = None
    composition_name: str | None = Field(default=None, max_length=160)


@templates_router.get("/from-conversation/{conversation_id}/preview")
async def preview_conversation_showcase_package(
    conversation_id: UUID,
    output_id: UUID | None = Query(default=None),
    template_id: UUID | None = Query(default=None),
    template_slug: str | None = Query(default=None),
    has_workspace_recording: bool = Query(default=False),
    db: DBDep = None,
    current_user: User = Depends(get_current_user_required),
) -> dict[str, Any]:
    """Dry-run extraction from a conversation: opening prompt, raw inputs, final video, and recommended template."""
    ctx = await extract_conversation_showcase_context(
        db,
        owner_id=current_user.id,
        conversation_id=conversation_id,
        output_id=output_id,
    )
    rec = recommend_showcase_template(ctx, has_workspace_recording=has_workspace_recording)
    resolved_tpl: CompositionTemplate | None = None
    if template_id is not None:
        resolved_tpl = await get_accessible_template(db, owner_id=current_user.id, template_id=template_id)
    else:
        rows = await list_accessible_templates(db, owner_id=current_user.id, include_public=True)
        target_slug = (template_slug or rec.recommended_slug).strip()
        resolved_tpl = next((r for r in rows if r.slug == target_slug), None)

    auto_bindings: list[dict[str, Any]] = []
    if resolved_tpl is not None:
        slots = list((resolved_tpl.blueprint or {}).get("slots") or [])
        auto_bindings = build_conversation_slot_bindings(slots, ctx)

    return {
        "extracted": ctx.to_dict(),
        "recommendation": rec.to_dict(),
        "resolved_template_id": str(resolved_tpl.id) if resolved_tpl else None,
        "resolved_template_slug": resolved_tpl.slug if resolved_tpl else None,
        "auto_bindings": auto_bindings,
    }


@templates_router.post("/from-conversation/{conversation_id}/instantiate", status_code=status.HTTP_201_CREATED)
async def instantiate_showcase_from_conversation(
    conversation_id: UUID,
    body: PackageFromConversationRequest,
    db: DBDep = None,
    current_user: User = Depends(get_current_user_required),
) -> dict[str, Any]:
    """Package a finished conversation (prompt + original inputs + delivered video) into a showcase template."""
    return await package_conversation_with_template(
        db,
        owner_id=current_user.id,
        conversation_id=conversation_id,
        **body.model_dump(),
    )


@templates_router.get("/{template_id}")
async def get_template_detail(
    template_id: UUID,
    db: DBDep = None,
    current_user: User = Depends(get_current_user_required),
) -> dict[str, Any]:
    row = await get_accessible_template(db, owner_id=current_user.id, template_id=template_id)
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Template not found.")
    links = await resolve_template_host_links(db, [row], owner_id=current_user.id)
    return {
        **_summary_of(row, current_user.id, links.get(row.id)).model_dump(mode="json"),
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
