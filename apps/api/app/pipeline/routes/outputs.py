"""Owned Output reads, playback, posters, public sharing and deletion."""

from datetime import UTC, datetime
import re
import secrets
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import delete, select

from app.dependencies import DBDep, get_current_user, get_current_user_required
from app.models.schemas import OutputPosterResponse, OutputResponse, PublicationState
from app.models.tables import Composition, Output, Project, Publication, User
from app.pipeline.output_posters import ensure_output_poster
from app.pipeline.outputs import (
    composition_version_number,
    export_file_referenced,
    output_to_response,
)
from app.platform.project_context import get_output_for_user
from app.providers import storage
from app.providers.storage import is_export_location, presign_download, matches_export_location, resolve_stored_url

router = APIRouter()

_SHARE_TOKEN_RE = re.compile(r"^[A-Za-z0-9_-]{8,64}$")


class OutputShareResponse(BaseModel):
    output_id: UUID
    share_token: str
    share_path: str
    title: str
    video_url: str
    poster_url: str | None = None
    shared_at: str


class SharedOutputPublicResponse(BaseModel):
    share_token: str
    title: str
    video_url: str
    poster_url: str | None = None
    duration_seconds: float | None = None
    width: int | None = None
    height: int | None = None
    aspect: str | None = None
    shared_at: str | None = None


def _resolve_output_title(
    output: Output,
    *,
    project_title: str | None = None,
    composition_name: str | None = None,
) -> str:
    for candidate in (
        (output.publishing or {}).get("title"),
        (output.payload or {}).get("title"),
        composition_name,
        project_title,
    ):
        if isinstance(candidate, str) and candidate.strip():
            return candidate.strip()
    return "Rookie Video"


def _resolve_output_dimensions(
    output: Output,
) -> tuple[float | None, int | None, int | None, str | None]:
    spec = output.render_spec if isinstance(output.render_spec, dict) else {}
    payload = output.payload if isinstance(output.payload, dict) else {}

    def _as_float(value: object) -> float | None:
        if isinstance(value, (int, float)) and not isinstance(value, bool) and value > 0:
            return float(value)
        return None

    def _as_int(value: object) -> int | None:
        if isinstance(value, (int, float)) and not isinstance(value, bool) and value > 0:
            return int(value)
        return None

    duration = (
        _as_float(payload.get("duration_seconds"))
        or _as_float(payload.get("duration"))
        or _as_float(spec.get("duration_seconds"))
        or _as_float(spec.get("duration"))
    )
    width = _as_int(spec.get("width")) or _as_int(payload.get("width"))
    height = _as_int(spec.get("height")) or _as_int(payload.get("height"))
    aspect = spec.get("aspect") if isinstance(spec.get("aspect"), str) else None
    if not aspect and width and height:
        if width < height:
            aspect = "9:16"
        elif width > height:
            aspect = "16:9"
        else:
            aspect = "1:1"
    return duration, width, height, aspect


@router.get("/shared/{share_token}", response_model=SharedOutputPublicResponse)
async def get_shared_output(
    share_token: str,
    db: DBDep,
    response: Response,
) -> SharedOutputPublicResponse:
    """Public read-only view for an explicitly shared Output video."""
    if not _SHARE_TOKEN_RE.match(share_token):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Shared video not found")
    row = (
        await db.execute(
            select(Output, Project.title, Composition.name)
            .join(Project, Project.id == Output.project_id)
            .outerjoin(Composition, Composition.id == Output.work_id)
            .where(Output.publishing["share_token"].astext == share_token)
            .limit(1)
        )
    ).first()
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Shared video not found")
    output, project_title, composition_name = row
    video_key = (output.files or {}).get("video")
    video_url = resolve_stored_url(video_key)
    if not video_url:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Shared video unavailable")
    pub = output.publishing if isinstance(output.publishing, dict) else {}
    poster_key = pub.get("share_poster_key") or (output.files or {}).get("poster")
    poster_url = resolve_stored_url(poster_key) if isinstance(poster_key, str) else None
    duration, width, height, aspect = _resolve_output_dimensions(output)
    response.headers["Cache-Control"] = "public, max-age=60"
    return SharedOutputPublicResponse(
        share_token=share_token,
        title=_resolve_output_title(
            output,
            project_title=project_title,
            composition_name=composition_name,
        ),
        video_url=video_url,
        poster_url=poster_url,
        duration_seconds=duration,
        width=width,
        height=height,
        aspect=aspect,
        shared_at=pub.get("shared_at") if isinstance(pub.get("shared_at"), str) else None,
    )


@router.post("/{output_id}/share", response_model=OutputShareResponse)
async def create_output_share(
    output_id: UUID,
    db: DBDep,
    regenerate: bool = False,
    current_user: User = Depends(get_current_user_required),
) -> OutputShareResponse:
    """Create (or return existing) public share link for an owned exported video."""
    output = await get_output_for_user(db, output_id, current_user.id)
    video_key = (output.files or {}).get("video")
    if not matches_export_location(video_key, current_user.id, output.project_id, output.id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Export file unavailable")
    video_url = resolve_stored_url(video_key)
    if not video_url:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "Video URL could not be resolved")

    pub = dict(output.publishing or {})
    token = pub.get("share_token")
    changed = False
    if regenerate or not isinstance(token, str) or not _SHARE_TOKEN_RE.match(token):
        token = secrets.token_urlsafe(12)
        pub["share_token"] = token
        pub["shared_at"] = datetime.now(UTC).isoformat()
        changed = True
    elif not isinstance(pub.get("shared_at"), str):
        pub["shared_at"] = datetime.now(UTC).isoformat()
        changed = True

    poster_key = pub.get("share_poster_key") or (output.files or {}).get("poster")
    if not isinstance(poster_key, str) or not poster_key:
        try:
            poster_key = await ensure_output_poster(output, current_user.id)
            if poster_key:
                pub["share_poster_key"] = poster_key
                changed = True
        except Exception:  # noqa: BLE001 — poster is best-effort for OG previews
            poster_key = None

    if changed:
        output.publishing = pub
        await db.commit()

    meta_row = (
        await db.execute(
            select(Project.title, Composition.name)
            .outerjoin(Composition, Composition.id == output.work_id)
            .where(Project.id == output.project_id)
            .limit(1)
        )
    ).first()
    project_title, composition_name = meta_row if meta_row else (None, None)
    poster_url = resolve_stored_url(poster_key) if isinstance(poster_key, str) else None
    return OutputShareResponse(
        output_id=output.id,
        share_token=token,
        share_path=f"/v/{token}",
        title=_resolve_output_title(
            output,
            project_title=project_title,
            composition_name=composition_name,
        ),
        video_url=video_url,
        poster_url=poster_url,
        shared_at=str(pub["shared_at"]),
    )


@router.delete("/{output_id}/share", status_code=status.HTTP_204_NO_CONTENT)
async def revoke_output_share(
    output_id: UUID,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
) -> None:
    """Disable public sharing for an owned Output."""
    output = await get_output_for_user(db, output_id, current_user.id)
    pub = dict(output.publishing or {})
    if "share_token" in pub or "shared_at" in pub:
        pub.pop("share_token", None)
        pub.pop("shared_at", None)
        output.publishing = pub
        await db.commit()


@router.get("/{output_id}", response_model=OutputResponse)
async def get_output(
    output_id: UUID, db: DBDep,
    current_user: User | None = Depends(get_current_user),
) -> OutputResponse:
    output = await get_output_for_user(
        db, output_id, UUID(str(current_user.id)) if current_user else None
    )
    return output_to_response(
        output, composition_version_number=await composition_version_number(db, output)
    )


@router.get("/{output_id}/playback")
async def playback(output_id: UUID, db: DBDep, response: Response, download: bool = False,
                   current_user: User = Depends(get_current_user_required)):
    output = await get_output_for_user(db, output_id, current_user.id)
    key = (output.files or {}).get("video")
    if not matches_export_location(key, current_user.id, output.project_id, output.id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Export file unavailable")
    response.headers["Cache-Control"] = "private, no-store"
    if download:
        ttl = 300
        url = await presign_download(key, ttl=ttl, filename=f"{output.id}.mp4")
        return {"url": url, "expires_in": ttl}
    return {"url": resolve_stored_url(key), "expires_in": None}


@router.post("/{output_id}/poster", response_model=OutputPosterResponse)
async def ensure_poster(
    output_id: UUID, db: DBDep,
    current_user: User = Depends(get_current_user_required),
) -> OutputPosterResponse:
    output = await get_output_for_user(db, output_id, UUID(str(current_user.id)))
    video_key = (output.files or {}).get("video")
    if is_export_location(video_key) and not matches_export_location(video_key, current_user.id, output.project_id, output.id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Export file unavailable")
    try:
        key = await ensure_output_poster(output, current_user.id)
    except ValueError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    poster_url = resolve_stored_url(key)
    if poster_url is None:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "Poster URL could not be resolved")
    return OutputPosterResponse(output_id=output.id, poster_url=poster_url)


@router.get("/{output_id}/poster/download")
async def download_poster(
    output_id: UUID,
    db: DBDep,
    response: Response,
    current_user: User = Depends(get_current_user_required),
):
    """Return a presigned download URL for the output's standalone cover PNG/JPG."""
    output = await get_output_for_user(db, output_id, UUID(str(current_user.id)))
    poster_key = (
        (output.files or {}).get("poster")
        or (output.publishing or {}).get("cover_image_url")
    )
    if not isinstance(poster_key, str) or not poster_key:
        try:
            poster_key = await ensure_output_poster(output, current_user.id)
        except ValueError as exc:
            raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    ext = "png" if poster_key.lower().endswith(".png") else "jpg"
    filename = f"{output.id}-cover.{ext}"
    response.headers["Cache-Control"] = "private, no-store"
    ttl = 300
    url = await presign_download(poster_key, ttl=ttl, filename=filename)
    return {"url": url, "filename": filename, "expires_in": ttl}


@router.delete("/{output_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_output(
    output_id: UUID, db: DBDep,
    current_user: User = Depends(get_current_user_required),
) -> None:
    output = await get_output_for_user(db, output_id, current_user.id)
    # Admission for a publication takes these locks in the same order.
    await db.scalar(select(Project.id).where(Project.id == output.project_id).with_for_update(read=True, key_share=True))
    output = await db.get(Output, output_id, populate_existing=True, with_for_update=True)
    if output is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Output not found")
    pending = await db.scalar(select(Publication.id).where(
        Publication.output_id == output.id,
        Publication.state.in_((PublicationState.SCHEDULED, PublicationState.PUBLISHING, PublicationState.UNKNOWN)),
    ).limit(1))
    if pending:
        raise HTTPException(status.HTTP_409_CONFLICT, "This video has a scheduled publication or a pending platform result.")
    video_key = (output.files or {}).get("video")
    owns_video = matches_export_location(video_key, current_user.id, output.project_id, output.id)
    await db.execute(delete(Publication).where(Publication.output_id == output.id))
    await db.delete(output)
    await db.commit()
    if owns_video and not await export_file_referenced(db, video_key, output_id):
        await storage.delete(video_key)


class PlatformCopyEntry(BaseModel):
    model_config = ConfigDict(extra="ignore")

    title: str = Field(default="", max_length=300)
    body: str = Field(default="", max_length=6000)
    tags: list[str] = Field(default_factory=list, max_length=30)
    ai_labeled: bool = False


class UpdatePlatformCopiesRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    copies: dict[str, PlatformCopyEntry] = Field(default_factory=dict)


class PlatformCopiesResponse(BaseModel):
    output_id: UUID
    platform_copies: dict[str, PlatformCopyEntry]


_VALID_COPY_PLATFORMS = frozenset(
    {
        "douyin",
        "xiaohongshu",
        "channels",
        "bilibili",
        "youtube_shorts",
        "youtube",
        "instagram_reels",
        "instagram",
        "tiktok",
        "x",
    }
)


@router.put("/{output_id}/platform-copies", response_model=PlatformCopiesResponse)
async def upsert_output_platform_copies(
    output_id: UUID,
    body: UpdatePlatformCopiesRequest,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
) -> PlatformCopiesResponse:
    """Attach or update per-platform ready-to-post copy (title, body, tags) on an owned Output.

    Stored directly in `Output.publishing["platform_copies"]` so Desktop `/ops`, Chat tools,
    and Rookie Mobile share one cloud source of truth with zero extra DB tables.
    """
    owner_id = UUID(str(current_user.id))
    output = await get_output_for_user(db, output_id, owner_id)
    if output.archived_at is not None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Output not found")

    pub = dict(output.publishing or {})
    existing = dict(pub.get("platform_copies") or {}) if isinstance(pub.get("platform_copies"), dict) else {}

    for raw_key, entry in body.copies.items():
        key = raw_key.strip().lower()
        if key not in _VALID_COPY_PLATFORMS:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, f"Unsupported platform key: {raw_key}")
        clean_tags = [
            str(t).strip().lstrip("#")[:40]
            for t in entry.tags
            if isinstance(t, str) and str(t).strip().lstrip("#")
        ][:20]
        existing[key] = {
            "title": entry.title.strip(),
            "body": entry.body.strip(),
            "tags": clean_tags,
            "ai_labeled": bool(entry.ai_labeled),
        }

    pub["platform_copies"] = existing
    output.publishing = pub
    await db.commit()
    await db.refresh(output)

    normalized = {
        k: PlatformCopyEntry.model_validate(v)
        for k, v in existing.items()
        if isinstance(v, dict)
    }
    return PlatformCopiesResponse(output_id=output.id, platform_copies=normalized)


class PlatformVariantTargetBody(BaseModel):
    platform: str
    mode: str | None = None
    target_aspect: str | None = None
    copy_title: str | None = Field(default=None, max_length=300)
    copy_body: str | None = Field(default=None, max_length=6000)
    copy_tags: list[str] | None = Field(default=None, max_length=30)


class PlatformVariantsRequest(BaseModel):
    targets: list[PlatformVariantTargetBody]


class ExportedVariantResponseItem(BaseModel):
    output_id: UUID
    platform: str
    platform_label: str
    mode: str
    aspect: str
    width: int
    height: int
    duration_seconds: float | None = None
    title: str
    video_url: str | None = None
    poster_url: str | None = None
    sha256: str


class PlatformVariantsResponse(BaseModel):
    source_output_id: UUID
    variants: list[ExportedVariantResponseItem]


@router.post("/{output_id}/platform-variants", response_model=PlatformVariantsResponse)
async def create_platform_variants(
    output_id: UUID,
    body: PlatformVariantsRequest,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
) -> PlatformVariantsResponse:
    """Fast multi-platform adaptation & export from a single completed master Output MP4."""
    from app.models.schemas import RenderStatus
    from app.pipeline.platform_variants import (
        PLATFORM_VARIANT_PRESETS,
        VariantTargetRequest,
        dedupe_variant_targets,
        export_platform_variants_for_output,
    )

    if not body.targets:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "请至少选择一个目标发布平台。")

    parsed_targets: list[VariantTargetRequest] = []
    valid_modes = {"exact", "subtle_dedup", "reframe_pad", "reframe_crop"}
    valid_aspects = {"source", "9:16", "16:9", "3:4", "1:1"}
    for item in body.targets[:18]:
        if item.platform not in PLATFORM_VARIANT_PRESETS:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, f"不支持的目标平台：{item.platform}")
        if item.mode is not None and item.mode not in valid_modes:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, f"不支持的适配模式：{item.mode}")
        if item.target_aspect is not None and item.target_aspect not in valid_aspects:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, f"不支持的画幅：{item.target_aspect}")
        parsed_targets.append(
            VariantTargetRequest(
                platform=item.platform,  # type: ignore[arg-type]
                mode=item.mode,  # type: ignore[arg-type]
                target_aspect=item.target_aspect,  # type: ignore[arg-type]
                copy_title=item.copy_title,
                copy_body=item.copy_body,
                copy_tags=item.copy_tags,
            )
        )
    parsed_targets = dedupe_variant_targets(parsed_targets)

    owner_id = UUID(str(current_user.id))
    source_output = await get_output_for_user(db, output_id, owner_id)
    if source_output.archived_at is not None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "源视频已归档。")
    render_status = getattr(source_output.render_status, "value", source_output.render_status)
    if render_status != RenderStatus.COMPLETED.value:
        raise HTTPException(status.HTTP_409_CONFLICT, "源视频尚未完成渲染导出。")
    try:
        exported = await export_platform_variants_for_output(
            db,
            owner_id=owner_id,
            source_output=source_output,
            targets=parsed_targets,
        )
    except ValueError as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except Exception as exc:
        raise HTTPException(
            status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"多平台变体导出失败：{str(exc)[:220]}",
        ) from exc

    return PlatformVariantsResponse(
        source_output_id=source_output.id,
        variants=[
            ExportedVariantResponseItem(
                output_id=v.output_id,
                platform=v.platform,
                platform_label=v.platform_label,
                mode=v.mode,
                aspect=v.aspect,
                width=v.width,
                height=v.height,
                duration_seconds=v.duration_seconds,
                title=v.title,
                video_url=v.video_url,
                poster_url=v.poster_url,
                sha256=v.sha256,
            )
            for v in exported
        ],
    )
