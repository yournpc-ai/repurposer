"""Zero-credit Studio MCP tools: skills, project brief, curated music, stickers, stock & outputs.

All tools here are strictly deterministic and read-only (or free media search):
- NEVER invoke Rookie cloud LLMs
- NEVER deduct or reserve user credits
"""

from __future__ import annotations

import base64
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select

from app.agents.tool_loop import compact_json_schema
from app.catalog.audio_search import search_audio
from app.editing.replace_source import version_ref
from app.editing.store import PermissionDenied
from app.models.tables import Asset, Composition, CompositionVersion, Music, Output, Persona, Project
from app.providers import stock_media, storage
from app.skills import SKILL_REGISTRY
from app.skills.resolution import _builtin_capabilities, _builtin_skill_ids, _builtin_visibility
from app.tools.video.stickers import search_sticker_candidates

PROJECT_INFO = "rookie_project_info"
LIST_SKILLS = "rookie_list_skills"
READ_SKILL = "rookie_read_skill"
SEARCH_MUSIC = "rookie_search_music"
SEARCH_VISUAL_LOOKS = "rookie_search_visual_looks"
SEARCH_STICKERS = "rookie_search_stickers"
SEARCH_STOCK = "rookie_search_stock_media"
LIST_OUTPUTS = "rookie_list_outputs"


class _Input(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ProjectInfoArgs(_Input):
    pass


class ListSkillsArgs(_Input):
    pass


class ReadSkillArgs(_Input):
    skill_id: str = Field(..., min_length=1, max_length=64)


class SearchMusicArgs(_Input):
    query: str = Field(default="", max_length=200)
    voice_friendly: bool | None = None
    energy: Literal["calm", "medium", "energetic", "dramatic"] | None = None
    bpm_min: int | None = Field(default=None, gt=0, le=300)
    bpm_max: int | None = Field(default=None, gt=0, le=300)
    instrumental_only: bool = True
    limit: int = Field(default=12, ge=1, le=20)


class SearchVisualLooksArgs(_Input):
    query: str = Field(default="", max_length=200)
    polarity: Literal["dark", "light", "warm", "high_contrast"] | None = None
    medium: Literal[
        "editorial_print",
        "retro_display",
        "mixed_collage",
        "cinema_film",
        "studio_3d",
        "minimal_graphic",
        "handcrafted_doodle",
    ] | None = None
    limit: int = Field(default=8, ge=1, le=20)


class SearchStickersArgs(_Input):
    query: str = Field(..., min_length=1, max_length=160)
    style: Literal["any", "illustrated", "doodle"] = "any"
    limit: int = Field(default=8, ge=1, le=8)


class SearchStockArgs(_Input):
    query: str = Field(..., min_length=1, max_length=200)
    media_type: Literal["any", "video", "image"] = "any"
    orientation: Literal["any", "landscape", "portrait", "square"] = "any"
    limit: int = Field(default=8, ge=1, le=12)


class ListOutputsArgs(_Input):
    limit: int = Field(default=10, ge=1, le=30)


INPUTS: dict[str, type[BaseModel]] = {
    PROJECT_INFO: ProjectInfoArgs,
    LIST_SKILLS: ListSkillsArgs,
    READ_SKILL: ReadSkillArgs,
    SEARCH_MUSIC: SearchMusicArgs,
    SEARCH_VISUAL_LOOKS: SearchVisualLooksArgs,
    SEARCH_STICKERS: SearchStickersArgs,
    SEARCH_STOCK: SearchStockArgs,
    LIST_OUTPUTS: ListOutputsArgs,
}

DESCRIPTIONS: dict[str, str] = {
    PROJECT_INFO: (
        "Read project metadata (title, language, persona guidelines), uploaded assets "
        "(IDs, types, durations, dimensions), and current works. Zero credits."
    ),
    LIST_SKILLS: (
        "List Rookie's built-in video directing & motion-craft skills (IDs, summaries, capabilities). "
        "Load a relevant skill with rookie_read_skill before designing a cut. Zero credits."
    ),
    READ_SKILL: (
        "Read the full craft & directing manual (SKILL.md) for one Rookie skill ID. Zero credits."
    ),
    SEARCH_MUSIC: (
        "Search Rookie's permanent pure-instrumental music catalog by acoustic query, voice_friendly, "
        "energy, or BPM range. Returns music_id, BPM, energy, voice_friendly, stem status, and audio URLs. Zero credits."
    ),
    SEARCH_VISUAL_LOOKS: (
        "Search Rookie's curated cross-spectrum visual look references (with structured hex palette, typography, "
        "color_grade/post_process optics, composition & motion invariants, and DirectorLedger style_anchor). Zero credits."
    ),
    SEARCH_STICKERS: (
        "Search Rookie's sticker library and return metadata plus a numbered visual contact sheet "
        "image so you can inspect stickers before placing them. Zero credits."
    ),
    SEARCH_STOCK: (
        "Search royalty-free stock videos and photos by query, media_type, and orientation. "
        "Returns direct preview/source URLs, dimensions, durations, and attribution. Zero credits."
    ),
    LIST_OUTPUTS: (
        "List exported MP4 outputs for this project, including status, duration, and temporary "
        "download/playback URLs. Zero credits."
    ),
}

TOOLS: list[dict[str, Any]] = [
    {
        "name": name,
        "description": DESCRIPTIONS[name],
        "inputSchema": compact_json_schema(model.model_json_schema()),
        "annotations": {"readOnlyHint": True, "destructiveHint": False},
    }
    for name, model in INPUTS.items()
]


async def project_info(db, owner: UUID, project_id: UUID) -> dict[str, Any]:
    project = await db.get(Project, project_id)
    if project is None or project.user_id != owner:
        raise PermissionDenied("Project unavailable")

    persona_data: dict[str, Any] | None = None
    if project.persona_id is not None:
        persona = await db.get(Persona, project.persona_id)
        if persona is not None and persona.user_id == owner:
            persona_data = {
                "id": str(persona.id),
                "name": persona.name,
                "guidelines": persona.guidelines,
                "brand": persona.brand,
            }

    assets = (
        await db.scalars(
            select(Asset)
            .where(Asset.project_id == project_id, Asset.user_id == owner)
            .order_by(Asset.created_at.desc())
            .limit(80)
        )
    ).all()

    works = (
        await db.scalars(
            select(Composition)
            .where(Composition.owner_id == owner, Composition.origin_project_id == project_id)
            .order_by(Composition.created_at.desc())
            .limit(20)
        )
    ).all()

    work_summaries: list[dict[str, Any]] = []
    for w in works:
        ref = None
        if w.current_version_id is not None:
            ver = await db.get(CompositionVersion, w.current_version_id)
            if ver is not None:
                ref = version_ref(ver)
        work_summaries.append(
            {
                "composition_id": str(w.id),
                "name": w.name,
                "base_ref": ref,
            }
        )

    return {
        "project": {
            "id": str(project.id),
            "title": project.title,
            "language": project.language,
            "status": project.status.value if hasattr(project.status, "value") else project.status,
            "persona": persona_data,
        },
        "assets": [
            {
                "asset_id": str(a.id),
                "title": a.title,
                "asset_type": a.type.value if hasattr(a.type, "value") else a.type,
                "status": (
                    a.processing_status.value
                    if hasattr(a.processing_status, "value")
                    else a.processing_status
                ),
                "duration_seconds": (
                    a.duration_seconds
                    if a.duration_seconds is not None
                    else (a.meta or {}).get("duration_seconds")
                ),
                "width": (a.meta or {}).get("width"),
                "height": (a.meta or {}).get("height"),
            }
            for a in assets
        ],
        "works": work_summaries,
    }


def list_skills() -> dict[str, Any]:
    items: list[dict[str, Any]] = []
    for sid in _builtin_skill_ids():
        pack = SKILL_REGISTRY.get(sid)
        if pack is None:
            continue
        vis = _builtin_visibility(sid)
        items.append(
            {
                "skill_id": pack.name,
                "visibility": vis,
                "description": pack.description[:220],
                "capabilities": list(_builtin_capabilities(sid) or ()),
            }
        )
    return {"skills": items}


def read_skill(args: ReadSkillArgs) -> dict[str, Any]:
    pack = SKILL_REGISTRY.get(args.skill_id)
    if pack is None or _builtin_visibility(args.skill_id) is None:
        raise ValueError(f"Unknown Rookie skill: {args.skill_id}")
    return {
        "skill_id": pack.name,
        "description": pack.description,
        "capabilities": list(_builtin_capabilities(pack.name) or ()),
        "body": pack.body,
    }


async def search_music_catalog(db, owner: UUID, args: SearchMusicArgs) -> dict[str, Any]:
    tracks = await search_audio(
        db,
        Music,
        owner,
        query=args.query or None,
        limit=args.limit,
        energy=args.energy,
        bpm_min=args.bpm_min,
        bpm_max=args.bpm_max,
        voice_friendly=args.voice_friendly,
        instrumental_only=args.instrumental_only,
    )
    items: list[dict[str, Any]] = []
    for track in tracks:
        meta = track.meta if isinstance(track.meta, dict) else {}
        url = storage.public_url(track.file_path) if getattr(track, "file_path", None) else None
        items.append(
            {
                "music_id": str(track.id),
                "title": track.title,
                "summary": track.summary,
                "bpm": track.bpm,
                "energy": track.energy,
                "voice_friendly": meta.get("voice_friendly"),
                "texture_family": meta.get("texture_family"),
                "has_stems": bool(isinstance(meta.get("stems"), dict) and meta["stems"]),
                "duration_seconds": track.duration_seconds,
                "instrumental": bool(track.instrumental),
                "audio_url": url,
            }
        )
    return {"tracks": items}


def search_visual_looks_catalog(args: SearchVisualLooksArgs) -> dict[str, Any]:
    from app.catalog.visual_looks import format_look_context_payload, search_visual_looks

    looks = search_visual_looks(
        query=args.query or None,
        polarity=args.polarity,
        medium=args.medium,
        limit=args.limit,
    )
    return {
        "looks": [
            {
                **format_look_context_payload(look),
                "summary": look.summary,
                "summary_zh": look.summary_zh,
                "preview_url": look.preview_url,
            }
            for look in looks
        ]
    }


async def search_stickers_tool(args: SearchStickersArgs) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    items, sheet_jpeg = await search_sticker_candidates(
        query=args.query,
        style=args.style,
        limit=args.limit,
    )
    images: list[dict[str, Any]] = []
    if sheet_jpeg:
        images.append(
            {
                "type": "image",
                "mimeType": "image/jpeg",
                "data": base64.b64encode(sheet_jpeg).decode("ascii"),
            }
        )
    return {"stickers": items, "contact_sheet_attached": bool(images)}, images


async def search_stock_tool(args: SearchStockArgs) -> dict[str, Any]:
    members, unavailable = await stock_media.search_media(
        args.query,
        args.media_type,
        orientation=args.orientation,
    )
    items = [
        {
            "provider": m.provider,
            "media_type": m.media_type,
            "title": m.title,
            "url": m.url,
            "preview_url": m.preview_url,
            "width": m.width,
            "height": m.height,
            "duration_seconds": m.duration_seconds,
            "attribution": m.attribution,
        }
        for m in members[: args.limit]
    ]
    return {"results": items, "unavailable_providers": unavailable}


async def list_outputs(db, owner: UUID, project_id: UUID, args: ListOutputsArgs) -> dict[str, Any]:
    project = await db.get(Project, project_id)
    if project is None or project.user_id != owner:
        raise PermissionDenied("Project unavailable")
    rows = (
        await db.scalars(
            select(Output)
            .where(Output.project_id == project_id)
            .order_by(Output.created_at.desc())
            .limit(args.limit)
        )
    ).all()
    items: list[dict[str, Any]] = []
    for row in rows:
        files = row.files if isinstance(row.files, dict) else {}
        payload = row.payload if isinstance(row.payload, dict) else {}
        publishing = row.publishing if isinstance(row.publishing, dict) else {}
        video_key = files.get("video") or files.get("mp4") or files.get("video_url")
        video_url = storage.public_url(video_key) if isinstance(video_key, str) and video_key else None
        render_status = row.render_status.value if hasattr(row.render_status, "value") else row.render_status
        items.append(
            {
                "output_id": str(row.id),
                "type": row.type,
                "title": publishing.get("title") or payload.get("title"),
                "status": row.status,
                "render_status": render_status,
                "duration_seconds": payload.get("duration_seconds") or payload.get("duration"),
                "width": payload.get("width"),
                "height": payload.get("height"),
                "video_url": video_url,
                "created_at": row.created_at.isoformat() if row.created_at else None,
            }
        )
    return {"outputs": items}


async def dispatch_studio_tool(
    db,
    owner: UUID,
    project_id: UUID,
    name: str,
    args: BaseModel,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    if name == PROJECT_INFO:
        return await project_info(db, owner, project_id), []
    if name == LIST_SKILLS:
        return list_skills(), []
    if name == READ_SKILL:
        assert isinstance(args, ReadSkillArgs)
        return read_skill(args), []
    if name == SEARCH_MUSIC:
        assert isinstance(args, SearchMusicArgs)
        return await search_music_catalog(db, owner, args), []
    if name == SEARCH_VISUAL_LOOKS:
        assert isinstance(args, SearchVisualLooksArgs)
        return search_visual_looks_catalog(args), []
    if name == SEARCH_STICKERS:
        assert isinstance(args, SearchStickersArgs)
        return await search_stickers_tool(args)
    if name == SEARCH_STOCK:
        assert isinstance(args, SearchStockArgs)
        return await search_stock_tool(args), []
    if name == LIST_OUTPUTS:
        assert isinstance(args, ListOutputsArgs)
        return await list_outputs(db, owner, project_id, args), []
    raise ValueError(f"Unknown studio MCP tool: {name}")
