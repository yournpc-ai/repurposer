"""Owner-scoped global media & asset library routes (/api/v1/assets).

Library uploads and an owner-scoped index over persistent TOS-backed entities:
- User-library and project assets (``Asset`` with stored ``file_url``)
- Delivered video exports (``Output`` passing ``is_delivered_output``)
- User-generated BGM tracks (``Music`` where ``generated_by_user_id == owner``)
- User-designed custom voices (``Voice`` where ``owner_id == owner`` and ``scope == "user"``)
- User-saved reusable skills (``UserSkill`` + latest ``SkillVersion``)

Never lists object-storage prefixes directly; every record comes from PostgreSQL
with strict owner-scoped authorization.
"""

from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
import re
from typing import Annotated, Literal
from uuid import UUID, uuid4, uuid5

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Response, UploadFile, status
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import func, select
from sqlalchemy.orm import load_only

from app.dependencies import DBDep, get_current_user_required
from app.models.schemas import AssetResponse, AssetStatus, AssetType, LibraryMentionItem, RenderStatus
from app.providers import storage
from app.models.tables import (
    Asset,
    CompositionVersion,
    Music,
    Output,
    Project,
    SkillVersion,
    SourceSnapshot,
    User,
    UserSkill,
    Voice,
)
from app.pipeline.outputs import is_delivered_output, visible_outputs_stmt
from app.providers.storage import (
    is_export_location,
    matches_export_location,
    presign_download,
    resolve_stored_url,
    public_url,
)

from app.skills.templatize import COMPOSITION_TEMPLATE_CAPABILITY, load_composition_template

router = APIRouter()

_MAX_LIBRARY_ITEMS = 1000
_MAX_MENTION_ITEMS = 60
_INTERNAL_ORIGINS = ("extract_subject", "extract_frame", "proposal_frame")

LibraryCategory = Literal["all", "exports", "uploads", "audio", "skills"]


class LibraryProjectFolder(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID
    title: str
    upload_count: int
    export_count: int
    total_count: int
    latest_at: datetime | None = None


class LibraryUploadItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID
    title: str
    type: str
    project_id: UUID | None = None
    project_title: str | None = None
    stream_url: str | None = None
    thumbnail_url: str | None = None
    duration_seconds: int | None = None
    size_bytes: int | None = None
    width: int | None = None
    height: int | None = None
    processing_status: str
    created_at: datetime | None = None


class LibraryExportItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID
    title: str
    project_id: UUID
    project_title: str | None = None
    composition_id: UUID | None = None
    composition_version_id: UUID | None = None
    composition_version_number: int | None = None
    video_url: str | None = None
    poster_url: str | None = None
    duration_seconds: float | None = None
    width: int | None = None
    height: int | None = None
    parent_output_id: UUID | None = None
    target_platform: str | None = None
    adaptation_mode: str | None = None
    platform_copies: dict[str, dict[str, object]] = Field(default_factory=dict)
    created_at: datetime | None = None


class LibraryAudioItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID
    kind: Literal["music", "voice"]
    title: str
    subtitle: str | None = None
    stream_url: str | None = None
    duration_seconds: float | None = None
    size_bytes: int | None = None
    tags: list[str] = []
    use_count: int = 0
    created_at: datetime | None = None


class LibrarySkillItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    skill_id: UUID
    skill_version_id: UUID
    name: str
    description: str
    version_number: int
    act_count: int | None = None
    slot_count: int | None = None
    duration_s: float | None = None
    created_at: datetime | None = None


class LibraryGalleryItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    category: Literal["uploads", "exports", "audio", "skills"]
    id: UUID
    title: str
    media_kind: str
    created_at: datetime | None = None
    project_id: UUID | None = None
    project_title: str | None = None
    preview_url: str | None = None
    poster_url: str | None = None
    duration_seconds: float | None = None
    description: str | None = None
    audio_kind: Literal["music", "voice"] | None = None
    tags: list[str] = []


class AssetLibraryResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    projects: list[LibraryProjectFolder]
    uploads: list[LibraryUploadItem]
    exports: list[LibraryExportItem]
    audio: list[LibraryAudioItem]
    skills: list[LibrarySkillItem]
    items: list[LibraryGalleryItem] = []
    total: int = 0
    page: int = 1
    page_size: int = 24
    has_any: bool = False


class AssetDownloadUrlResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    url: str
    expires_in: int


LibraryDocKind = Literal["note", "playbook", "intel", "topics"]


class LibraryDocResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID
    title: str
    content: str
    tags: list[str] = []
    doc_kind: LibraryDocKind = "note"
    source_url: str | None = None
    created_at: datetime | None = None
    updated_at: datetime | None = None


class CreateLibraryDocRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str = Field(min_length=1, max_length=200)
    content: str = Field(default="", max_length=200_000)
    tags: list[str] = Field(default_factory=list, max_length=24)
    doc_kind: LibraryDocKind = "note"
    source_url: str | None = Field(default=None, max_length=1000)

    @field_validator("source_url")
    @classmethod
    def _validate_source_url(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        if not cleaned:
            return None
        if not re.match(r"^https?://", cleaned, re.IGNORECASE):
            raise ValueError("source_url must start with http:// or https://")
        return cleaned


class UpdateLibraryDocRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str | None = Field(default=None, min_length=1, max_length=200)
    content: str | None = Field(default=None, max_length=200_000)
    tags: list[str] | None = Field(default=None, max_length=24)
    doc_kind: LibraryDocKind | None = None
    mode: Literal["replace", "append"] = "replace"


def _doc_filename(title: str) -> str:
    cleaned = re.sub(r"[^\w\u4e00-\u9fff.-]+", "-", title.strip()).strip("-.")
    stem = (cleaned or "document")[:80]
    return stem if stem.lower().endswith(".md") else f"{stem}.md"


def _normalize_doc_tags(raw: list[str] | None) -> list[str]:
    seen: set[str] = set()
    out: list[str] = []
    for item in raw or []:
        t = str(item or "").strip().lstrip("#")[:40]
        if not t:
            continue
        key = t.lower()
        if key in seen:
            continue
        seen.add(key)
        out.append(t)
        if len(out) >= 24:
            break
    return out


def _doc_response(asset: Asset, content_override: str | None = None) -> LibraryDocResponse:
    meta = asset.meta if isinstance(asset.meta, dict) else {}
    raw_kind = meta.get("doc_kind")
    doc_kind: LibraryDocKind = raw_kind if raw_kind in ("note", "playbook", "intel", "topics") else "note"
    raw_tags = meta.get("tags") if isinstance(meta.get("tags"), list) else []
    updated_raw = meta.get("updated_at")
    updated_at: datetime | None = asset.created_at
    if isinstance(updated_raw, str) and updated_raw.strip():
        try:
            updated_at = datetime.fromisoformat(updated_raw.replace("Z", "+00:00"))
        except ValueError:
            updated_at = asset.created_at
    raw_url = meta.get("source_url")
    return LibraryDocResponse(
        id=asset.id,
        title=(asset.title or asset.display_name or "Untitled").strip(),
        content=content_override if content_override is not None else (asset.extracted_text or ""),
        tags=[str(t) for t in raw_tags if isinstance(t, str) and t.strip()],
        doc_kind=doc_kind,
        source_url=str(raw_url).strip() if isinstance(raw_url, str) and raw_url.strip() else None,
        created_at=asset.created_at,
        updated_at=updated_at,
    )


def _safe_int(val: object) -> int | None:
    if isinstance(val, bool) or val is None:
        return None
    if isinstance(val, (int, float)):
        return int(val)
    return None


def _safe_float(val: object) -> float | None:
    if isinstance(val, bool) or val is None:
        return None
    if isinstance(val, (int, float)):
        return float(val)
    return None


def output_video_key(output: Output, owner_id: UUID) -> str | None:
    """Only server-owned MP4 objects are reusable. Never copy an arbitrary URL."""
    video = (output.files or {}).get("video")
    if not isinstance(video, str) or not video.lower().endswith(".mp4"):
        return None
    if is_export_location(video):
        return video if matches_export_location(video, owner_id, output.project_id, output.id) else None
    export = f"exports/{owner_id}/{output.project_id}/{output.id}.mp4"
    if video in (export, public_url(export)):
        return export
    if video.startswith(f"{owner_id}/projects/{output.project_id}/") and ".." not in video.split("/"):
        return video
    return None


def _thumbnail(meta: dict) -> str | None:
    for key in ("thumbnail_url", "poster_url", "poster", "thumbnail", "cover", "image", "share_poster_key", "cover_image_url"):
        value = meta.get(key)
        if isinstance(value, str) and value.strip():
            return resolve_stored_url(value)
    return None


def output_title(output: Output, project_title: str | None) -> str:
    payload = output.payload if isinstance(output.payload, dict) else {}
    for key in ("name", "title", "hook"):
        raw = payload.get(key)
        if isinstance(raw, str) and raw.strip():
            return raw.strip()[:120]
    return (project_title or "Video").strip()[:120]


def _output_duration_and_dims(output: Output) -> tuple[float | None, int | None, int | None]:
    payload = output.payload if isinstance(output.payload, dict) else {}
    spec = output.render_spec if isinstance(output.render_spec, dict) else {}
    duration = _safe_float(payload.get("duration_seconds")) or _safe_float(spec.get("duration_seconds"))
    if duration is None:
        canvas = spec.get("canvas") if isinstance(spec.get("canvas"), dict) else {}
        fps = _safe_float(canvas.get("fps")) or _safe_float(spec.get("fps"))
        frames = _safe_float(spec.get("durationInFrames")) or _safe_float(spec.get("duration_frames"))
        if fps and frames and fps > 0:
            duration = round(frames / fps, 2)
    canvas = spec.get("canvas") if isinstance(spec.get("canvas"), dict) else {}
    width = _safe_int(payload.get("width")) or _safe_int(canvas.get("width")) or _safe_int(spec.get("width"))
    height = _safe_int(payload.get("height")) or _safe_int(canvas.get("height")) or _safe_int(spec.get("height"))
    return duration, width, height


@router.get("/library/materials", response_model=list[LibraryMentionItem])
async def library_materials(
    db: DBDep, response: Response, current_user: User = Depends(get_current_user_required)
) -> list[LibraryMentionItem]:
    response.headers["Cache-Control"] = "private, no-store"
    uploads, exports = await _library_media(db, current_user.id, for_picker=True)
    recent = sorted([*uploads, *exports], key=lambda r: r.created_at.timestamp() if r.created_at else 0, reverse=True)
    items = []
    for row in recent[:_MAX_MENTION_ITEMS]:
        export = isinstance(row, LibraryExportItem)
        items.append(LibraryMentionItem(
            id=row.id, title=row.title, type=AssetType.VIDEO if export else row.type,
            source_kind="output" if export else "asset",
            thumbnail_url=row.poster_url if export else row.thumbnail_url,
            preview_url=row.video_url if export else row.stream_url,
            project_id=row.project_id, project_title=row.project_title, duration_seconds=row.duration_seconds,
        ))
    return items


@router.delete("/library/materials/{asset_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_library_material(
    asset_id: UUID, db: DBDep, current_user: User = Depends(get_current_user_required),
) -> None:
    asset = await db.scalar(select(Asset).where(
        Asset.id == asset_id, Asset.user_id == current_user.id,
        Asset.project_id.is_(None), Asset.persona_id.is_(None),
    ).with_for_update())
    if asset is None:
        raise HTTPException(404, "Asset not found")
    key = asset.file_url
    if key and (not key.startswith(storage.library_dir(current_user.id, asset_id) + "/") or ".." in key.split("/")):
        raise HTTPException(404, "Asset not found")
    # Some generated originals are themselves immutable snapshot objects.
    # Preserve those bytes for works that already pin them.
    if key and not await db.scalar(select(SourceSnapshot.id).where(SourceSnapshot.storage_key == key).limit(1)):
        await storage.delete(key)
    await db.delete(asset)
    await db.commit()


@router.post("/library/materials", response_model=AssetResponse, status_code=201)
async def upload_library_material(
    db: DBDep, file: UploadFile = File(...),
    type: Literal["image", "video", "audio", "slides", "transcript"] = Form(...),
    current_user: User = Depends(get_current_user_required),
):
    asset_id = uuid4()
    name = Path(file.filename or "unnamed").name[:255]
    key = storage.library_key(current_user.id, asset_id, name)
    await storage.save(key, file.file, content_type=file.content_type, create_only=True)
    asset = Asset(id=asset_id, user_id=current_user.id, type=AssetType(type),
                  file_url=key, title=name, processing_status=AssetStatus.PENDING)
    db.add(asset)
    await db.commit()
    await db.refresh(asset)
    return asset


@router.post("/library/materials/{source_id}", response_model=AssetResponse)
async def save_project_material(source_id: UUID, db: DBDep, current_user: User = Depends(get_current_user_required)):
    source = await db.scalar(select(Asset).where(
        Asset.id == source_id, Asset.user_id == current_user.id, Asset.project_id.is_not(None)
    ).with_for_update())
    if source is None:
        raise HTTPException(404, "Asset not found")
    if not source.file_url or source.type not in {
        AssetType.VIDEO, AssetType.IMAGE, AssetType.AUDIO, AssetType.SLIDES, AssetType.TRANSCRIPT
    }:
        raise HTTPException(422, "This material has no reusable media file")
    asset_id = uuid5(current_user.id, f"library-material:{source_id}")
    existing = await db.get(Asset, asset_id)
    if existing is not None:
        if existing.user_id != current_user.id or existing.project_id is not None or existing.persona_id is not None:
            raise HTTPException(409, "Library asset identity conflict")
        return existing
    key = storage.library_key(current_user.id, asset_id, Path(source.file_url).name)
    await storage.copy_object(source.file_url, key)
    # Slide renders belong to the source project. Rebuild them from the
    # durable copy when the library material is first requested.
    complete = source.processing_status == AssetStatus.COMPLETED and not source.slide_pages
    meta = dict(source.meta or {})
    # An explicit save promotes the material out of the internal working set.
    meta.pop("reference_role", None)
    if isinstance(meta.get("origin"), dict) and meta["origin"].get("kind") in _INTERNAL_ORIGINS:
        meta.pop("origin")
    asset = Asset(id=asset_id, user_id=current_user.id, type=source.type, title=source.display_name[:255],
                  file_url=key, meta={**meta, "reference_asset_ids": [str(source.id)]},
                  transcript=source.transcript, edited_transcript=source.edited_transcript,
                  extracted_text=source.extracted_text,
                  duration_seconds=source.duration_seconds,
                  processing_status=AssetStatus.COMPLETED if complete else AssetStatus.PENDING)
    db.add(asset)
    await db.commit()
    await db.refresh(asset)
    return asset


def _distinct_materials(assets: list[Asset], outputs: list[Output], owner_id: UUID) -> list[Asset]:
    """Prefer explicit saves and originals, then the latest surviving copy. Titles are not identities."""
    permanent = {a.id for a in assets if a.project_id is None}
    seen = {f"asset:{a.id}" for a in assets} | {f"output:{o.id}" for o in outputs}
    result = []
    for asset in assets:
        if asset.project_id is not None:
            if uuid5(owner_id, f"library-material:{asset.id}") in permanent:
                continue
            source = asset.meta.get("reused_from") if isinstance(asset.meta, dict) else None
            if isinstance(source, str):
                if source in seen:
                    continue
                seen.add(source)
        result.append(asset)
    return result


async def _library_media(
    db: DBDep, owner_id: UUID, *, for_picker: bool,
) -> tuple[list[LibraryUploadItem], list[LibraryExportItem]]:
    """Gallery and @ picker share ownership, visibility, playback and title rules."""
    # 1. User-uploaded assets that carry an actual stored object key
    asset_rows = list(
        await db.scalars(
            select(Asset)
            .options(load_only(Asset.id, Asset.title, Asset.type, Asset.file_url, Asset.project_id, Asset.meta,
                               Asset.duration_seconds, Asset.processing_status, Asset.created_at))
            .where(
                Asset.user_id == owner_id, Asset.persona_id.is_(None), func.trim(Asset.file_url) != "",
                Asset.meta["reference_role"].astext.is_distinct_from("showcase_reference"),
                func.coalesce(Asset.meta["origin"]["kind"].astext, "").not_in(_INTERNAL_ORIGINS),
            )
            .order_by(Asset.created_at.desc(), Asset.id)
            .limit(_MAX_LIBRARY_ITEMS)
        )
    )

    # 2. Delivered video outputs owned by this user
    output_rows = list(
        await db.scalars(
            visible_outputs_stmt()
            .join(Project, Output.project_id == Project.id)
            .where(Project.user_id == owner_id, Output.render_status == RenderStatus.COMPLETED)
            .order_by(Output.created_at.desc(), Output.id)
            .limit(_MAX_LIBRARY_ITEMS)
        )
    )
    video_keys = {
        out.id: key for out in output_rows
        if is_delivered_output(out) and (key := output_video_key(out, owner_id))
    }
    delivered_outputs = [out for out in output_rows if out.id in video_keys]
    if for_picker:
        asset_rows = _distinct_materials(asset_rows, delivered_outputs, owner_id)

    # 3. Resolve project titles for referenced projects
    project_ids = {
        pid
        for pid in (
            *(a.project_id for a in asset_rows if a.project_id is not None),
            *(o.project_id for o in delivered_outputs if o.project_id is not None),
        )
    }
    project_titles: dict[UUID, str] = {}
    if project_ids:
        proj_rows = list(
            await db.scalars(
                select(Project).options(load_only(Project.id, Project.title)).where(
                    Project.id.in_(project_ids),
                    Project.user_id == owner_id,
                )
            )
        )
        project_titles = {p.id: p.title for p in proj_rows}

    # 4. Resolve CompositionVersion numbers for delivered outputs
    version_ids = list(
        dict.fromkeys(
            out.composition_version_id
            for out in delivered_outputs
            if out.composition_version_id is not None
        )
    )
    version_numbers: dict[UUID, int] = {}
    if not for_picker and version_ids:
        ver_rows = list(
            await db.scalars(
                select(CompositionVersion).options(load_only(CompositionVersion.id, CompositionVersion.version)).where(CompositionVersion.id.in_(version_ids))
            )
        )
        version_numbers = {v.id: v.version for v in ver_rows}

    uploads: list[LibraryUploadItem] = []
    for asset in asset_rows:
        meta = asset.meta if isinstance(asset.meta, dict) else {}
        asset_type = asset.type.value if hasattr(asset.type, "value") else str(asset.type)
        proc_status = (
            asset.processing_status.value
            if hasattr(asset.processing_status, "value")
            else str(asset.processing_status)
        )
        uploads.append(
            LibraryUploadItem(
                id=asset.id,
                title=asset.display_name or str(asset.id),
                type=asset_type,
                project_id=asset.project_id,
                project_title=project_titles.get(asset.project_id) if asset.project_id else None,
                stream_url=public_url(asset.file_url),
                thumbnail_url=public_url(asset.file_url) if asset.type == AssetType.IMAGE else _thumbnail(meta),
                duration_seconds=asset.duration_seconds,
                size_bytes=_safe_int(meta.get("size_bytes") or meta.get("file_size")),
                width=_safe_int(meta.get("width")),
                height=_safe_int(meta.get("height")),
                processing_status=proc_status,
                created_at=asset.created_at,
            )
        )

    exports: list[LibraryExportItem] = []
    for out in delivered_outputs:
        video_url = resolve_stored_url(video_keys[out.id])
        poster_url = _thumbnail(out.files) or _thumbnail(getattr(out, "publishing", None) or {})
        if not video_url:
            continue
        ver_num = (
            version_numbers.get(out.composition_version_id)
            if out.composition_version_id is not None
            else None
        )
        p_title = project_titles.get(out.project_id)
        duration_s, width, height = _output_duration_and_dims(out)
        out_payload = out.payload if isinstance(out.payload, dict) else {}
        out_pub = out.publishing if isinstance(out.publishing, dict) else {}
        raw_parent = out_payload.get("parent_output_id")
        parent_uuid: UUID | None = None
        if isinstance(raw_parent, str) and raw_parent.strip():
            try:
                parent_uuid = UUID(raw_parent.strip())
            except ValueError:
                parent_uuid = None
        raw_target_platform = out_payload.get("target_platform") or out_pub.get("target_platform")
        raw_adapt_mode = out_payload.get("adaptation_mode") or out_pub.get("adaptation_mode")
        raw_copies = out_pub.get("platform_copies")
        platform_copies: dict[str, dict[str, object]] = {}
        if isinstance(raw_copies, dict):
            for k, v in raw_copies.items():
                if isinstance(k, str) and isinstance(v, dict):
                    platform_copies[k] = dict(v)
        exports.append(
            LibraryExportItem(
                id=out.id,
                title=output_title(out, p_title),
                project_id=out.project_id,
                project_title=p_title,
                composition_id=out.composition_id,
                composition_version_id=out.composition_version_id,
                composition_version_number=ver_num,
                video_url=video_url,
                poster_url=poster_url,
                duration_seconds=duration_s,
                width=width,
                height=height,
                parent_output_id=parent_uuid,
                target_platform=str(raw_target_platform).strip() if isinstance(raw_target_platform, str) and raw_target_platform.strip() else None,
                adaptation_mode=str(raw_adapt_mode).strip() if isinstance(raw_adapt_mode, str) and raw_adapt_mode.strip() else None,
                platform_copies=platform_copies,
                created_at=out.created_at,
            )
        )
    return uploads, exports


def _media_kind_for_asset_type(asset_type: str) -> str:
    lower = (asset_type or "").lower()
    if lower in {"video", "image", "audio", "slides", "transcript"}:
        return lower
    return "document"


def _build_gallery_items(
    uploads: list[LibraryUploadItem],
    exports: list[LibraryExportItem],
    audio: list[LibraryAudioItem],
    skills: list[LibrarySkillItem],
) -> list[LibraryGalleryItem]:
    items: list[LibraryGalleryItem] = []
    for u in uploads:
        items.append(
            LibraryGalleryItem(
                category="uploads",
                id=u.id,
                title=u.title,
                media_kind=_media_kind_for_asset_type(u.type),
                created_at=u.created_at,
                project_id=u.project_id,
                project_title=u.project_title,
                preview_url=u.stream_url,
                poster_url=u.thumbnail_url if u.type == "video" else None,
                duration_seconds=float(u.duration_seconds) if u.duration_seconds is not None else None,
            )
        )
    for e in exports:
        items.append(
            LibraryGalleryItem(
                category="exports",
                id=e.id,
                title=e.title,
                media_kind="video",
                created_at=e.created_at,
                project_id=e.project_id,
                project_title=e.project_title,
                preview_url=e.video_url,
                poster_url=e.poster_url,
                duration_seconds=e.duration_seconds,
            )
        )
    for a in audio:
        items.append(
            LibraryGalleryItem(
                category="audio",
                id=a.id,
                title=a.title,
                media_kind="audio",
                created_at=a.created_at,
                preview_url=a.stream_url,
                duration_seconds=a.duration_seconds,
                description=a.subtitle,
                audio_kind=a.kind,
                tags=a.tags,
            )
        )
    for s in skills:
        items.append(
            LibraryGalleryItem(
                category="skills",
                id=s.skill_version_id,
                title=s.name,
                media_kind="document",
                created_at=s.created_at,
                duration_seconds=s.duration_s,
                description=s.description,
            )
        )
    items.sort(key=lambda item: item.created_at.timestamp() if item.created_at else 0.0, reverse=True)
    return items


def _matches_query(item: LibraryGalleryItem, needle: str) -> bool:
    for field in (item.title, item.project_title, item.description, *item.tags):
        if field and needle in field.lower():
            return True
    return False


@router.get("/library", response_model=AssetLibraryResponse)
async def get_asset_library(
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
    category: Annotated[LibraryCategory, Query()] = "all",
    q: Annotated[str | None, Query()] = None,
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int | None, Query(ge=1, le=100)] = None,
) -> AssetLibraryResponse:
    """Return an owner-scoped index of the user's TOS-backed assets, exports, audio, and saved skills.

    Supports optional server-side category filtering, search (`q`), and pagination (`page`, `page_size`).
    Omitting `page_size` preserves the full legacy response shape while also populating `items` and `total`.
    """
    owner_id = UUID(str(current_user.id))

    uploads, exports = await _library_media(db, owner_id, for_picker=False)
    folder_stats: dict[UUID, dict] = {}

    def _bump_folder(pid: UUID | None, title: str | None, field: Literal["upload_count", "export_count"], ts: datetime | None) -> None:
        if pid is None:
            return
        entry = folder_stats.get(pid)
        if entry is None:
            entry = {
                "id": pid,
                "title": title or "Untitled",
                "upload_count": 0,
                "export_count": 0,
                "latest_at": ts,
            }
            folder_stats[pid] = entry
        entry[field] += 1
        if ts is not None and (entry["latest_at"] is None or ts > entry["latest_at"]):
            entry["latest_at"] = ts

    for asset in uploads:
        _bump_folder(asset.project_id, asset.project_title, "upload_count", asset.created_at)
    for out in exports:
        _bump_folder(out.project_id, out.project_title, "export_count", out.created_at)

    # 5. User-owned generated music & designed voices
    music_rows = list(
        await db.scalars(
            select(Music)
            .where(Music.generated_by_user_id == owner_id)
            .order_by(Music.created_at.desc())
            .limit(_MAX_LIBRARY_ITEMS)
        )
    )
    voice_rows = list(
        await db.scalars(
            select(Voice)
            .where(Voice.owner_id == owner_id, Voice.scope == "user")
            .order_by(Voice.created_at.desc())
            .limit(_MAX_LIBRARY_ITEMS)
        )
    )
    audio: list[LibraryAudioItem] = []
    for track in music_rows:
        audio.append(
            LibraryAudioItem(
                id=track.id,
                kind="music",
                title=track.title or track.mood or "Generated track",
                subtitle=track.prompt or track.mood,
                stream_url=f"/api/v1/music/{track.id}/stream",
                duration_seconds=_safe_float(track.duration_seconds),
                size_bytes=_safe_int(track.size_bytes),
                tags=[str(tag) for tag in (track.tags or []) if tag],
                use_count=int(track.use_count or 0),
                created_at=track.created_at,
            )
        )
    for voice in voice_rows:
        has_preview = bool(voice.preview_audio_key or voice.reference_audio_key)
        audio.append(
            LibraryAudioItem(
                id=voice.id,
                kind="voice",
                title=voice.name,
                subtitle=voice.description or voice.design_prompt,
                stream_url=f"/api/v1/voices/{voice.id}/audio" if has_preview else None,
                duration_seconds=None,
                size_bytes=None,
                tags=[str(tag) for tag in (voice.tone_tags or []) if tag],
                use_count=int(voice.use_count or 0),
                created_at=voice.created_at,
            )
        )
    audio.sort(key=lambda item: item.created_at.timestamp() if item.created_at else 0.0, reverse=True)

    # 6. User-saved external skills (latest version per skill)
    skill_rows = list(
        await db.scalars(
            select(UserSkill)
            .where(UserSkill.owner_id == owner_id)
            .order_by(UserSkill.created_at.desc())
            .limit(_MAX_LIBRARY_ITEMS)
        )
    )
    skills: list[LibrarySkillItem] = []
    if skill_rows:
        skill_ids = [s.id for s in skill_rows]
        ver_rows_all = list(
            await db.scalars(
                select(SkillVersion)
                .where(
                    SkillVersion.owner_id == owner_id,
                    SkillVersion.skill_id.in_(skill_ids),
                )
                .order_by(SkillVersion.skill_id, SkillVersion.version.desc())
            )
        )
        latest_by_skill: dict[UUID, SkillVersion] = {}
        for sv in ver_rows_all:
            if sv.skill_id not in latest_by_skill:
                latest_by_skill[sv.skill_id] = sv
        for skill in skill_rows:
            ver = latest_by_skill.get(skill.id)
            if ver is None:
                continue
            summary = {}
            if COMPOSITION_TEMPLATE_CAPABILITY in (ver.capability_report or {}).get("supported", []):
                try:
                    template, spec = load_composition_template(ver)
                except ValueError:
                    pass  # Other owned skills remain available when one package is invalid.
                else:
                    summary = {
                        "act_count": len(template["edit_timing"]["scenes"]),
                        "slot_count": len(template["slots"]),
                        "duration_s": spec["duration_frames"] * spec["fps"]["den"] / spec["fps"]["num"],
                    }
            skills.append(
                LibrarySkillItem(
                    skill_id=skill.id,
                    skill_version_id=ver.id,
                    name=skill.name,
                    description=skill.description,
                    version_number=ver.version,
                    **summary,
                    created_at=ver.created_at or skill.created_at,
                )
            )

    projects = [
        LibraryProjectFolder(
            id=entry["id"],
            title=entry["title"],
            upload_count=entry["upload_count"],
            export_count=entry["export_count"],
            total_count=entry["upload_count"] + entry["export_count"],
            latest_at=entry["latest_at"],
        )
        for entry in sorted(
            folder_stats.values(),
            key=lambda e: e["latest_at"].timestamp() if e["latest_at"] else 0.0,
            reverse=True,
        )
    ]

    all_items = _build_gallery_items(uploads, exports, audio, skills)
    has_any = len(all_items) > 0
    filtered = all_items
    if category != "all":
        filtered = [item for item in filtered if item.category == category]
    needle = (q or "").strip().lower()
    if needle:
        filtered = [item for item in filtered if _matches_query(item, needle)]

    total = len(filtered)
    if page_size is not None:
        max_page = max(1, (total + page_size - 1) // page_size)
        effective_page = min(page, max_page)
        start = (effective_page - 1) * page_size
        page_items = filtered[start : start + page_size]
        upload_ids = {item.id for item in page_items if item.category == "uploads"}
        export_ids = {item.id for item in page_items if item.category == "exports"}
        audio_ids = {item.id for item in page_items if item.category == "audio"}
        skill_ver_ids = {item.id for item in page_items if item.category == "skills"}
        return AssetLibraryResponse(
            projects=projects,
            uploads=[u for u in uploads if u.id in upload_ids],
            exports=[e for e in exports if e.id in export_ids],
            audio=[a for a in audio if a.id in audio_ids],
            skills=[s for s in skills if s.skill_version_id in skill_ver_ids],
            items=page_items,
            total=total,
            page=effective_page,
            page_size=page_size,
            has_any=has_any,
        )

    return AssetLibraryResponse(
        projects=projects,
        uploads=uploads,
        exports=exports,
        audio=audio,
        skills=skills,
        items=filtered,
        total=total,
        page=1,
        page_size=max(total, 1),
        has_any=has_any,
    )


@router.get("/{asset_id}/download", response_model=AssetDownloadUrlResponse)
async def download_asset(
    asset_id: UUID,
    db: DBDep,
    response: Response,
    current_user: User = Depends(get_current_user_required),
) -> AssetDownloadUrlResponse:
    """Issue a short-lived presigned attachment download URL for an owned Asset."""
    owner_id = UUID(str(current_user.id))
    asset = await db.scalar(
        select(Asset).where(Asset.id == asset_id, Asset.user_id == owner_id)
    )
    if asset is None or not asset.file_url:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Asset not found",
        )
    ttl = 300
    raw_name = (asset.display_name or Path(asset.file_url).name or f"{asset.id}").strip()
    # Ensure filename keeps its extension when user-facing title omitted it.
    ext = Path(asset.file_url).suffix
    if ext and not raw_name.lower().endswith(ext.lower()):
        raw_name = f"{raw_name}{ext}"
    url = await presign_download(asset.file_url, ttl=ttl, filename=raw_name)
    response.headers["Cache-Control"] = "private, no-store"
    return AssetDownloadUrlResponse(url=url, expires_in=ttl)


def _validated_library_doc_key(owner_id: UUID, asset: Asset) -> str | None:
    key = asset.file_url
    if not isinstance(key, str) or not key.strip():
        return None
    expected_prefix = storage.library_dir(owner_id, asset.id) + "/"
    if not key.startswith(expected_prefix) or ".." in key.split("/"):
        return None
    return key


@router.get("/library/docs", response_model=list[LibraryDocResponse])
async def list_library_docs(
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
    doc_kind: Annotated[LibraryDocKind | None, Query()] = None,
    limit: Annotated[int, Query(ge=1, le=_MAX_LIBRARY_ITEMS)] = 200,
    include_content: Annotated[bool, Query()] = True,
) -> list[LibraryDocResponse]:
    """List the user's editable permanent Markdown documents stored in their personal library."""
    owner_id = UUID(str(current_user.id))
    rows = list(
        await db.scalars(
            select(Asset)
            .where(
                Asset.user_id == owner_id,
                Asset.project_id.is_(None),
                Asset.persona_id.is_(None),
                Asset.type == AssetType.PAST_MATERIAL,
            )
            .order_by(Asset.created_at.desc(), Asset.id)
            .limit(limit)
        )
    )
    docs = [_doc_response(row, content_override=None if include_content else "") for row in rows]
    if doc_kind is not None:
        docs = [d for d in docs if d.doc_kind == doc_kind]
    docs.sort(key=lambda d: (d.updated_at or d.created_at or datetime.min.replace(tzinfo=timezone.utc)).timestamp(), reverse=True)
    return docs


@router.post("/library/docs", response_model=LibraryDocResponse, status_code=status.HTTP_201_CREATED)
async def create_library_doc(
    body: CreateLibraryDocRequest,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
) -> LibraryDocResponse:
    """Create a new editable Markdown document in the user's personal asset library."""
    owner_id = UUID(str(current_user.id))
    asset_id = uuid4()
    title = body.title.strip()
    content = body.content
    tags = _normalize_doc_tags(body.tags)
    now_iso = datetime.now(timezone.utc).isoformat()
    filename = _doc_filename(title)
    key = storage.library_key(owner_id, asset_id, filename)
    raw_bytes = content.encode("utf-8")
    await storage.save(key, raw_bytes, content_type="text/markdown; charset=utf-8", create_only=True)
    meta = {
        "doc_kind": body.doc_kind,
        "tags": tags,
        "size_bytes": len(raw_bytes),
        "updated_at": now_iso,
        **({"source_url": body.source_url.strip()} if body.source_url and body.source_url.strip() else {}),
    }
    asset = Asset(
        id=asset_id,
        user_id=owner_id,
        type=AssetType.PAST_MATERIAL,
        file_url=key,
        title=title,
        extracted_text=content,
        meta=meta,
        processing_status=AssetStatus.COMPLETED,
        processed_at=datetime.now(timezone.utc),
    )
    db.add(asset)
    await db.commit()
    await db.refresh(asset)
    return _doc_response(asset)


@router.get("/library/docs/{asset_id}", response_model=LibraryDocResponse)
async def get_library_doc(
    asset_id: UUID,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
) -> LibraryDocResponse:
    """Read an editable personal library Markdown document."""
    owner_id = UUID(str(current_user.id))
    asset = await db.scalar(
        select(Asset).where(
            Asset.id == asset_id,
            Asset.user_id == owner_id,
            Asset.project_id.is_(None),
            Asset.persona_id.is_(None),
            Asset.type == AssetType.PAST_MATERIAL,
        )
    )
    if asset is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Document not found")
    content = asset.extracted_text
    valid_key = _validated_library_doc_key(owner_id, asset)
    if content is None and valid_key:
        try:
            content = (await storage.read(valid_key)).decode("utf-8", errors="replace")
        except Exception:
            content = ""
    return _doc_response(asset, content_override=content or "")


@router.put("/library/docs/{asset_id}", response_model=LibraryDocResponse)
async def update_library_doc(
    asset_id: UUID,
    body: UpdateLibraryDocRequest,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
) -> LibraryDocResponse:
    """Update (replace or append to) an editable personal library Markdown document."""
    owner_id = UUID(str(current_user.id))
    asset = await db.scalar(
        select(Asset)
        .where(
            Asset.id == asset_id,
            Asset.user_id == owner_id,
            Asset.project_id.is_(None),
            Asset.persona_id.is_(None),
            Asset.type == AssetType.PAST_MATERIAL,
        )
        .with_for_update()
    )
    if asset is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Document not found")

    if body.title is not None:
        asset.title = body.title.strip()

    valid_key = _validated_library_doc_key(owner_id, asset)
    existing_content = asset.extracted_text
    if existing_content is None and valid_key and (body.mode == "append" or body.content is None):
        try:
            existing_content = (await storage.read(valid_key)).decode("utf-8", errors="replace")
        except Exception:
            existing_content = ""
    existing_content = existing_content or ""

    if body.content is not None:
        if body.mode == "append" and existing_content.strip():
            addition = body.content.lstrip("\n")
            next_content = f"{existing_content.rstrip()}\n\n---\n\n{addition}"
        else:
            next_content = body.content
    else:
        next_content = existing_content

    if len(next_content) > 200_000:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Document exceeds 200,000 character limit")

    meta = dict(asset.meta or {})
    if body.tags is not None:
        meta["tags"] = _normalize_doc_tags(body.tags)
    if body.doc_kind is not None:
        meta["doc_kind"] = body.doc_kind

    raw_bytes = next_content.encode("utf-8")
    key = valid_key or storage.library_key(owner_id, asset.id, _doc_filename(asset.title or "document"))
    await storage.save(key, raw_bytes, content_type="text/markdown; charset=utf-8")
    asset.file_url = key
    asset.extracted_text = next_content
    meta["size_bytes"] = len(raw_bytes)
    meta["updated_at"] = datetime.now(timezone.utc).isoformat()
    asset.meta = meta
    asset.processing_status = AssetStatus.COMPLETED
    asset.processed_at = datetime.now(timezone.utc)

    await db.commit()
    await db.refresh(asset)
    return _doc_response(asset)


class WatchUrlRequest(BaseModel):
    url: str = Field(..., min_length=4, max_length=2000)
    focus_prompt: str | None = Field(default=None, max_length=1000)
    max_videos: int = Field(default=3, ge=1, le=5)
    save_to_library: bool = True


class WatchUrlResponse(BaseModel):
    mode: Literal["video", "profile"]
    platform: str
    title: str
    creator: str | None = None
    source_url: str
    watched_videos: list[dict]
    summary_markdown: str
    tags: list[str]
    warnings: list[str] = Field(default_factory=list)
    saved_doc: LibraryDocResponse | None = None


@router.post("/library/watch-url", response_model=WatchUrlResponse)
async def watch_url_and_summarize(
    body: WatchUrlRequest,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
) -> WatchUrlResponse:
    """Watch a Bilibili / Douyin / YouTube / TikTok / X video or creator profile end-to-end
    with Rookie's multimodal video model and optionally archive the breakdown into Library Docs.
    """
    from app.pipeline.video_watch import VideoWatchError, watch_and_summarize_url

    owner_id = UUID(str(current_user.id))
    try:
        analysis = await watch_and_summarize_url(
            body.url,
            focus_prompt=body.focus_prompt,
            max_videos=body.max_videos,
        )
    except VideoWatchError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"视频观看与拆解失败：{str(exc)[:220]}",
        ) from exc

    saved_doc: LibraryDocResponse | None = None
    if body.save_to_library:
        asset_id = uuid4()
        now_dt = datetime.now(timezone.utc)
        tags = _normalize_doc_tags(analysis.tags)
        bounded_md = analysis.summary_markdown[:200_000]
        raw_bytes = bounded_md.encode("utf-8")
        key = storage.library_key(owner_id, asset_id, _doc_filename(analysis.title))
        await storage.save(key, raw_bytes, content_type="text/markdown; charset=utf-8")
        asset = Asset(
            id=asset_id,
            user_id=owner_id,
            project_id=None,
            persona_id=None,
            type=AssetType.PAST_MATERIAL,
            title=analysis.title[:160],
            file_url=key,
            extracted_text=bounded_md,
            processing_status=AssetStatus.COMPLETED,
            processed_at=now_dt,
            meta={
                "doc_kind": "intel",
                "tags": tags,
                "source_url": analysis.source_url,
                "watched_mode": analysis.mode,
                "watched_platform": analysis.platform,
                "watched_count": len(analysis.watched_videos),
                "size_bytes": len(raw_bytes),
                "updated_at": now_dt.isoformat(),
            },
        )
        db.add(asset)
        await db.commit()
        await db.refresh(asset)
        saved_doc = _doc_response(asset)

    return WatchUrlResponse(
        mode="profile" if analysis.mode == "profile" else "video",
        platform=analysis.platform,
        title=analysis.title,
        creator=analysis.creator,
        source_url=analysis.source_url,
        watched_videos=analysis.watched_videos,
        summary_markdown=analysis.summary_markdown,
        tags=analysis.tags,
        warnings=analysis.warnings,
        saved_doc=saved_doc,
    )
