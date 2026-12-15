"""Asset router for projects and personas."""

from pathlib import Path
from uuid import UUID, uuid5

from fastapi import APIRouter, Depends, File, Form, HTTPException, Response, UploadFile, status
import httpx
from pydantic import BaseModel, Field
from sqlalchemy import func, select

from app.catalog.showcase import published_showcase_demo, showcase_video_bytes
from app.editing.timing import SOURCE_TIMEBASE
from app.dependencies import DBDep, get_current_user, get_current_user_required
from app.models.schemas import (
    AssetCreateRequest,
    AssetResponse,
    AssetStatus,
    AssetTranscriptCue,
    AssetTranscriptPutRequest,
    AssetTranscriptResponse,
    AssetType,
    AssetUploadUrlRequest,
    AssetUploadUrlResponse,
    ExistingAssetRequest,
    PersonaAssetCreateRequest,
    PersonaAssetUpdateRequest,
    PersonaMediaCreateRequest,
)
from app.models.tables import (
    Asset, Composition, CompositionVersion, Conversation, ExportJob, Message, Output,
    Persona, Project, SourceSnapshot, User, now_utc,
)
from app.pipeline.outputs import is_delivered_output, visible_outputs_stmt
from app.pipeline.routes.library import output_title, output_video_key
from app.providers import storage
from app.providers.storage import (
    exists,
    get_project_upload_dir,
    get_persona_upload_dir,
    get_persona_upload_path,
    get_staging_upload_prefix,
    get_upload_path,
    presign_download,
    presign_upload,
    save_persona_upload,
    save_upload,
    public_url,
)

router = APIRouter()
persona_assets_router = APIRouter()


def _asset_response(asset: Asset) -> AssetResponse:
    """The read seats' serializer: validate, then stamp the meta-derived
    fields the declared schema can't read name-by-name (the width/height
    precedent) — ``processing_stage`` = the chain's live stage token
    (ADR-095 §2), present only mid-processing (终态清除 server-side)."""
    resp = AssetResponse.model_validate(asset)
    meta = asset.meta if isinstance(asset.meta, dict) else {}
    for field in ("width", "height"):
        if isinstance(meta.get(field), int):
            setattr(resp, field, meta[field])
    stage = meta.get("processing_stage")
    if isinstance(stage, str):
        resp.processing_stage = stage
    return resp


async def _get_user_project(project_id: UUID, user_id: UUID | None, db: DBDep) -> Project:
    """Fetch a project and ensure it belongs to the given user."""
    result = await db.execute(select(Project).where(Project.id == project_id))
    project = result.scalar_one_or_none()
    if not project:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Project not found",
        )
    if user_id is not None and project.user_id == user_id:
        return project
    raise HTTPException(
        status_code=status.HTTP_404_NOT_FOUND,
        detail="Project not found",
    )


async def _get_user_persona(persona_id: UUID, user_id: UUID | None, db: DBDep, *, write: bool = False) -> Persona:
    """Fetch a persona and check access. Legacy default-user (shared)
    personas stay READABLE to any caller; writes are owner-only — a shared
    row must never gain, change, or lose assets through another user's
    session."""
    from app.dependencies.auth import DEFAULT_USER_ID

    result = await db.execute(select(Persona).where(Persona.id == persona_id))
    persona = result.scalar_one_or_none()
    if not persona:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Persona not found",
        )
    if user_id is not None and persona.user_id == user_id:
        return persona
    if persona.user_id == DEFAULT_USER_ID and not write:
        return persona
    raise HTTPException(
        status_code=status.HTTP_404_NOT_FOUND,
        detail="Persona not found",
    )


# ---------------------------------------------------------------------------
# Project assets
# ---------------------------------------------------------------------------


@router.post(
    "/{project_id}/assets/upload-url",
    response_model=AssetUploadUrlResponse,
)
async def create_project_asset_upload_url(
    project_id: UUID,
    request: AssetUploadUrlRequest,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
) -> AssetUploadUrlResponse:
    """Return a presigned PUT URL so the client can upload directly to object storage."""
    await _get_user_project(project_id, current_user.id, db)

    key = str(await get_upload_path(project_id, current_user.id, request.filename))
    upload_url = await presign_upload(
        key,
        content_type=request.content_type,
    )
    if upload_url is None:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to generate upload URL",
        )
    return AssetUploadUrlResponse(key=key, upload_url=upload_url)


async def _insert_project_asset(
    db: DBDep,
    project_id: UUID,
    current_user: User,
    request: AssetCreateRequest,
    *,
    asset_id: UUID | None = None,
) -> Asset:
    """Shared asset-row birth for direct-to-storage uploads (any gated prefix).

    Caller owns prefix validation (project gate vs staging gate) and the
    object-exists check; this seat owns the row + its canvas twin.
    """
    asset = Asset(
        id=asset_id,
        user_id=current_user.id,
        project_id=project_id,
        type=request.type,
        file_url=request.key,
        title=request.title,
        processing_status=AssetStatus.PENDING,
        # The client-probed pixels (display-only aspect truth — the chain-head
        # probe backfills when absent). Born with the row so stamp_asset_node
        # below shapes the frame correctly from birth.
        meta=(
            {"width": request.width, "height": request.height}
            if request.width and request.height
            else {}
        ),
    )
    db.add(asset)
    await db.commit()
    await db.refresh(asset)
    return asset


@router.post(
    "/{project_id}/assets",
    response_model=AssetResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_asset_from_key(
    project_id: UUID,
    request: AssetCreateRequest,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
) -> Asset:
    """Create an asset record after the client uploaded the file directly to storage."""
    await _get_user_project(project_id, current_user.id, db)

    # The key must be one this server issued for this project+user, and the
    # object must actually exist — never trust a client-reported key blindly.
    expected_prefix = get_project_upload_dir(project_id, current_user.id)
    if not request.key.startswith(f"{expected_prefix}/"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid upload key",
        )
    if not await exists(request.key):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Uploaded file not found in storage; upload it first",
        )
    return await _insert_project_asset(db, project_id, current_user, request)


class ShowcaseAssetRequest(BaseModel):
    slug: str = Field(min_length=1, max_length=120, pattern=r"^[a-zA-Z0-9_-]+$")


class ShowcaseAssetResponse(AssetResponse):
    snapshot_id: UUID


@router.post("/{project_id}/assets/from-showcase", status_code=201, response_model=ShowcaseAssetResponse)
async def create_asset_from_showcase(
    project_id: UUID, request: ShowcaseAssetRequest, db: DBDep,
    current_user: User = Depends(get_current_user_required),
):
    from app.tools.video.preparation import snapshot_video_asset

    await _get_user_project(project_id, current_user.id, db)
    row = await published_showcase_demo(db, request.slug)
    if row is None:
        raise HTTPException(404, "Showcase video not found")
    try:
        data = await showcase_video_bytes(row)
    except (httpx.HTTPError, OSError, ValueError) as exc:
        raise HTTPException(502, "Showcase video unavailable") from exc

    key = await get_upload_path(project_id, current_user.id, f"{row.slug}.mp4")
    await storage.save(key, data, content_type="video/mp4")
    try:
        asset = Asset(user_id=current_user.id, project_id=project_id, type=AssetType.VIDEO,
                      title=row.title_zh or row.title, file_url=key,
                      meta={"reference_role": "showcase_reference"})
        db.add(asset)
        await db.flush()
        snapshot = await snapshot_video_asset(db, asset, owner_id=current_user.id)
        media = snapshot.meta["media"]
        asset.meta = {**asset.meta, "width": media["width"], "height": media["height"]}
        asset.duration_seconds = round(snapshot.duration_ticks / SOURCE_TIMEBASE)
        asset.processing_status = AssetStatus.COMPLETED
        asset.processed_at = now_utc()
        response = ShowcaseAssetResponse(
            **AssetResponse.model_validate(asset).model_dump(exclude={"width", "height", "stream_url"}),
            width=media["width"], height=media["height"], snapshot_id=snapshot.id,
        )
        await db.commit()
    except Exception:
        await db.rollback()
        await storage.delete(key)
        raise
    return response


@router.post(
    "/{project_id}/assets/from-staging",
    response_model=AssetResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_asset_from_staging(
    project_id: UUID,
    request: AssetCreateRequest,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
) -> Asset:
    """Attach a pre-uploaded staging object to a project (Batch A).

    Copy the caller's staged bytes into the destination project. The
    staging reaper owns the temporary object independently.
    """
    await _get_user_project(project_id, current_user.id, db)

    staging_prefix = get_staging_upload_prefix(current_user.id)
    if not request.key.startswith(f"{staging_prefix}/") or ".." in request.key.split("/"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid staging key",
        )
    # The same staged object can be retried after a lost response or a sibling failure.
    # Serialize only this project/key pair, including concurrent browser retries.
    asset_id = uuid5(project_id, request.key)
    await db.execute(select(func.pg_advisory_xact_lock(asset_id.int % (1 << 63))))
    existing = await db.get(Asset, asset_id)
    if existing:
        if existing.user_id != current_user.id or existing.project_id != project_id or existing.type != request.type:
            raise HTTPException(409, "Staged attachment conflict")
        return existing
    if not await exists(request.key):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Staged file not found in storage; it may have expired — upload it again",
        )
    key = await get_upload_path(project_id, current_user.id, request.title or request.key.rsplit("/", 1)[-1])
    await storage.copy_object(request.key, key)
    return await _insert_project_asset(db, project_id, current_user, request.model_copy(update={"key": key}),
                                       asset_id=asset_id)


async def _snapshot_existing_media(db: DBDep, asset: Asset) -> None:
    from app.tools.video.preparation import snapshot_audio_asset, snapshot_image_asset, snapshot_video_asset

    try:
        if asset.type == AssetType.VIDEO:
            # Import never starts a new transcription. Preparation can request it on demand.
            snapshot = await snapshot_video_asset(db, asset, owner_id=asset.user_id, allow_transcription=False)
        elif asset.type == AssetType.IMAGE:
            snapshot = await snapshot_image_asset(db, asset, owner_id=asset.user_id)
        elif asset.type == AssetType.AUDIO:
            snapshot = await snapshot_audio_asset(db, asset, owner_id=asset.user_id)
        else:
            return  # Documents use ordinary project processing, including rebuilding slide pages.
    except (ValueError, IndexError, OSError) as exc:
        raise HTTPException(422, "This media file could not be read") from exc
    media = snapshot.meta.get("media", snapshot.meta)
    asset.meta = {**asset.meta, "content_sha256": snapshot.digest,
                  **{key: media[key] for key in ("width", "height") if key in media}}
    if snapshot.duration_ticks:
        asset.duration_seconds = round(snapshot.duration_ticks / SOURCE_TIMEBASE)
    asset.processing_status = AssetStatus.COMPLETED
    asset.processed_at = now_utc()


@router.post("/{project_id}/assets/from-existing", response_model=AssetResponse, status_code=201)
async def create_asset_from_existing(
    project_id: UUID, request: ExistingAssetRequest, db: DBDep,
    current_user: User = Depends(get_current_user_required),
) -> AssetResponse:
    owner_id = current_user.id
    await _get_user_project(project_id, owner_id, db)
    if request.source_kind == "asset":
        source = await db.scalar(select(Asset).where(
            Asset.id == request.source_id, Asset.user_id == owner_id, Asset.persona_id.is_(None),
        ))
        if source is None or not (source.file_url or "").strip():
            raise HTTPException(404, "Asset not found")
        if source.project_id == project_id:
            return _asset_response(source)
        source_key = source.file_url
        prefixes = [f"{owner_id}/library/"]
        if source.project_id:
            prefixes.append(f"{owner_id}/projects/{source.project_id}/")
        if not source_key.startswith(tuple(prefixes)) or ".." in source_key.split("/"):
            raise HTTPException(404, "Asset not found")
        title = source.display_name[:255]
        suffix = Path(source_key).suffix
        filename = title if title.lower().endswith(suffix.lower()) else title + suffix
        meta = source.meta if isinstance(source.meta, dict) else {}
        safe_fields = ("width", "height", "size_bytes", "file_size", "content_type", "words", "language", "word_provenance")
        asset = Asset(
            type=source.type, title=title, duration_seconds=source.duration_seconds,
            transcript=source.transcript, edited_transcript=source.edited_transcript, extracted_text=source.extracted_text,
            meta={key: meta[key] for key in safe_fields if key in meta},
        )
    else:
        row = (await db.execute(
            visible_outputs_stmt().add_columns(Project.title).join(Project, Output.project_id == Project.id)
            .where(Output.id == request.source_id, Project.user_id == owner_id)
        )).one_or_none()
        if row is None or not is_delivered_output(row.Output):
            raise HTTPException(404, "Output not found")
        source_key = output_video_key(row.Output, owner_id)
        if not source_key:
            raise HTTPException(404, "Export file unavailable")
        title = output_title(row.Output, row.title)
        filename = title if title.lower().endswith(".mp4") else f"{title}.mp4"
        asset = Asset(type=AssetType.VIDEO, title=title, meta={})

    # A lost response or a failed sibling in a parallel batch must not create
    # another copy. Use a fresh asset identity after an intentional deletion.
    source_ref = f"{request.source_kind}:{request.source_id}"
    lock = uuid5(project_id, source_ref).int % (1 << 63)
    await db.execute(select(func.pg_advisory_xact_lock(lock)))
    existing = await db.scalar(select(Asset).where(
        Asset.user_id == owner_id, Asset.project_id == project_id, Asset.meta["reused_from"].astext == source_ref,
    ))
    if existing:
        return _asset_response(existing)
    if not await exists(source_key):
        raise HTTPException(404, "Source file unavailable")

    key = await get_upload_path(project_id, owner_id, filename)
    await storage.copy_object(source_key, key)
    try:
        asset.user_id, asset.project_id, asset.file_url = owner_id, project_id, key
        asset.meta = {**asset.meta, "reused_from": source_ref}
        db.add(asset)
        await db.flush()
        await _snapshot_existing_media(db, asset)
        response = _asset_response(asset)
        await db.commit()
    except Exception:
        await db.rollback()
        await storage.delete(key)
        raise
    return response


@router.post(
    "/{project_id}/assets/upload",
    response_model=AssetResponse,
    status_code=status.HTTP_201_CREATED,
)
async def upload_asset(
    project_id: UUID,
    type: AssetType = Form(...),  # noqa: A002
    file: UploadFile = File(...),
    db: DBDep = None,  # type: ignore[assignment]
    current_user: User = Depends(get_current_user_required),
) -> Asset:
    """Upload an asset through the API (local development / fallback).

    Prefer ``POST /{project_id}/assets/upload-url`` for direct-to-storage uploads.
    """
    await _get_user_project(project_id, current_user.id, db)

    filename = file.filename or "unnamed"
    relative_path = await save_upload(file.file, project_id, current_user.id, filename)

    # Processing (text extraction / ASR / OCR) runs in the worker; the asset is
    # created PENDING and the client polls until it settles.
    asset = Asset(
        user_id=current_user.id,
        project_id=project_id,
        type=type,
        file_url=relative_path,
        processing_status=AssetStatus.PENDING,
    )
    db.add(asset)
    await db.commit()
    await db.refresh(asset)
    return asset


@router.get("/{project_id}/assets/{asset_id}", response_model=AssetResponse)
async def get_asset(
    project_id: UUID,
    asset_id: UUID,
    db: DBDep,
    current_user: User | None = Depends(get_current_user),
) -> AssetResponse:
    """Get a single project asset (used to poll processing status)."""
    await _get_user_project(project_id, current_user.id if current_user else None, db)
    result = await db.execute(
        select(Asset).where(Asset.id == asset_id, Asset.project_id == project_id)
    )
    asset = result.scalar_one_or_none()
    if not asset:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Asset not found",
        )
    return _asset_response(asset)


async def _get_project_asset(
    db: DBDep, project_id: UUID, asset_id: UUID, user_id: UUID | None
) -> Asset:
    """The transcript endpoints' shared fetch (owner check + row or 404)."""
    await _get_user_project(project_id, user_id, db)
    result = await db.execute(
        select(Asset).where(Asset.id == asset_id, Asset.project_id == project_id)
    )
    asset = result.scalar_one_or_none()
    if not asset:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Asset not found",
        )
    return asset


def _transcript_response(asset: Asset) -> AssetTranscriptResponse:
    """The asset's content layer, serialized (ADR-113 §1): source text and
    the edit overlay ride as-is; the cue rows are a READ-TIME derivation of
    ``meta.words`` through the ONE grouping law (``display_cues``) — cues
    never persist."""
    from app.pipeline.assets import asset_text_content
    from app.editing.transcript import display_cues

    words = (asset.meta or {}).get("words") if isinstance(asset.meta, dict) else None
    rows, truncated = display_cues(words)
    return AssetTranscriptResponse(
        text=asset_text_content(asset),
        edited_text=asset.edited_transcript,
        cues=[AssetTranscriptCue(**r) for r in rows] if rows else None,
        truncated=truncated,
    )


@router.get(
    "/{project_id}/assets/{asset_id}/transcript",
    response_model=AssetTranscriptResponse,
)
async def get_asset_transcript(
    project_id: UUID,
    asset_id: UUID,
    db: DBDep,
    current_user: User | None = Depends(get_current_user),
) -> AssetTranscriptResponse:
    """The asset card's transcript section (ADR-113): the transcript is the
    asset's content layer — never a graph node, never a second storage seat.
    """
    asset = await _get_project_asset(
        db, project_id, asset_id, current_user.id if current_user else None
    )
    return _transcript_response(asset)


@router.put(
    "/{project_id}/assets/{asset_id}/transcript",
    response_model=AssetTranscriptResponse,
)
async def put_asset_transcript(
    project_id: UUID,
    asset_id: UUID,
    request: AssetTranscriptPutRequest,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
) -> AssetTranscriptResponse:
    """The transcript's in-place edit (ADR-113 §1 + C4 双层): writes the
    OVERLAY only (``assets.edited_transcript``) — the source layer and the
    word-level evidence stay untouched, so an edit never reverse-computes a
    timecode. ``text`` null = clear the overlay (the source layer shows
    again). No run, no credits — the edit is not executable work; the card
    face is the whole feedback."""
    asset = await _get_project_asset(db, project_id, asset_id, current_user.id)
    asset.edited_transcript = request.text
    await db.commit()
    await db.refresh(asset)
    return _transcript_response(asset)


@router.post(
    "/{project_id}/assets/{asset_id}/reprocess",
    response_model=AssetResponse,
)
async def reprocess_asset(
    project_id: UUID,
    asset_id: UUID,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
) -> Asset:
    """Re-queue a project asset for processing (e.g. after a failure).

    R1 B4a: the reset is ONE seat (``reset_asset_processing``) — status +
    error + attempt counter move together, so a capped-out FAILED row gets a
    genuinely fresh budget instead of instantly terminally failing again."""
    await _get_user_project(project_id, current_user.id, db)
    result = await db.execute(
        select(Asset).where(Asset.id == asset_id, Asset.project_id == project_id)
    )
    asset = result.scalar_one_or_none()
    if not asset:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Asset not found",
        )
    from app.pipeline.asset_processing import reset_asset_processing

    reset_asset_processing(asset)
    await db.commit()
    await db.refresh(asset)
    return asset


@router.get("/{project_id}/assets", response_model=list[AssetResponse])
async def list_assets(
    project_id: UUID,
    db: DBDep,
    current_user: User | None = Depends(get_current_user),
) -> list[AssetResponse]:
    """List assets for a project."""
    await _get_user_project(project_id, current_user.id if current_user else None, db)
    result = await db.execute(
        select(Asset).where(Asset.project_id == project_id).order_by(Asset.created_at.desc())
    )
    return [_asset_response(a) for a in result.scalars().all()]


@router.delete("/{project_id}/assets/{asset_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_asset(
    project_id: UUID,
    asset_id: UUID,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
) -> None:
    """Delete a project asset."""
    await _get_user_project(project_id, current_user.id, db)
    result = await db.execute(
        select(Asset).where(Asset.id == asset_id, Asset.project_id == project_id)
    )
    asset = result.scalar_one_or_none()
    if not asset:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Asset not found",
        )
    if asset.file_url and asset.file_url.startswith(get_project_upload_dir(project_id, current_user.id) + "/"):
        await storage.delete(asset.file_url)
    await db.delete(asset)
    await db.commit()


# ---------------------------------------------------------------------------
# Persona assets (source material for persona generation)
# ---------------------------------------------------------------------------


@persona_assets_router.post(
    "/{persona_id}/assets/upload-url",
    response_model=AssetUploadUrlResponse,
)
async def create_persona_asset_upload_url(
    persona_id: UUID,
    request: AssetUploadUrlRequest,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
) -> AssetUploadUrlResponse:
    """Return a presigned PUT URL for direct upload of a persona asset."""
    await _get_user_persona(persona_id, current_user.id, db, write=True)

    from app.providers.storage import get_persona_upload_path

    key = str(await get_persona_upload_path(persona_id, current_user.id, request.filename))
    upload_url = await presign_upload(key, content_type=request.content_type)
    if upload_url is None:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to generate upload URL",
        )
    return AssetUploadUrlResponse(key=key, upload_url=upload_url)


@persona_assets_router.post(
    "/{persona_id}/assets",
    response_model=AssetResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_persona_asset_from_key(
    persona_id: UUID,
    request: PersonaAssetCreateRequest,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
) -> Asset:
    """Create a persona asset record after direct upload to storage."""
    await _get_user_persona(persona_id, current_user.id, db, write=True)

    # Same trust rules as project assets: server-issued key + object present.
    expected_prefix = get_persona_upload_dir(persona_id, current_user.id)
    if not request.key.startswith(f"{expected_prefix}/"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid upload key",
        )
    if not await exists(request.key):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Uploaded file not found in storage; upload it first",
        )

    asset = Asset(
        user_id=current_user.id,
        persona_id=persona_id,
        type=AssetType(request.type),
        file_url=request.key,
        title=request.title,
        processing_status=AssetStatus.PENDING,
    )
    db.add(asset)
    await db.commit()
    await db.refresh(asset)
    return asset


@persona_assets_router.post(
    "/{persona_id}/assets/upload",
    response_model=AssetResponse,
    status_code=status.HTTP_201_CREATED,
)
async def upload_persona_asset(
    persona_id: UUID,
    file: UploadFile = File(...),
    db: DBDep = None,  # type: ignore[assignment]
    current_user: User = Depends(get_current_user_required),
) -> Asset:
    """Upload a past material asset through the API (local/fallback)."""
    await _get_user_persona(persona_id, current_user.id, db, write=True)

    filename = file.filename or "unnamed"
    relative_path = await save_persona_upload(file.file, persona_id, current_user.id, filename)

    asset = Asset(
        user_id=current_user.id,
        persona_id=persona_id,
        type=AssetType.PAST_MATERIAL,
        file_url=relative_path,
        title=file.filename or None,
        processing_status=AssetStatus.PENDING,
    )
    db.add(asset)
    await db.commit()
    await db.refresh(asset)
    return asset


@persona_assets_router.get("/{persona_id}/assets", response_model=list[AssetResponse])
async def list_persona_assets(
    persona_id: UUID,
    db: DBDep,
    current_user: User | None = Depends(get_current_user),
    type: AssetType = AssetType.PAST_MATERIAL,
) -> list[Asset]:
    """List a persona's assets of one kind (default: past materials).

    Voice samples live on the same row family; the voice section reads them
    with ``type=voice_sample`` while the materials tab keeps this default.
    """
    await _get_user_persona(persona_id, current_user.id if current_user else None, db)
    result = await db.execute(
        select(Asset)
        .where(Asset.persona_id == persona_id, Asset.type == type)
        .order_by(Asset.created_at.desc())
    )
    return list(result.scalars().all())


@persona_assets_router.post(
    "/{persona_id}/media/upload-url",
    response_model=AssetUploadUrlResponse,
)
async def create_persona_media_upload_url(
    persona_id: UUID,
    request: AssetUploadUrlRequest,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
) -> AssetUploadUrlResponse:
    """Return a presigned PUT URL for skin intro/outro media (image/video)."""
    await _get_user_persona(persona_id, current_user.id, db, write=True)

    key = str(await get_persona_upload_path(persona_id, current_user.id, request.filename))
    upload_url = await presign_upload(key, content_type=request.content_type)
    if upload_url is None:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to generate upload URL",
        )
    return AssetUploadUrlResponse(key=key, upload_url=upload_url)


@persona_assets_router.post("/{persona_id}/media", status_code=status.HTTP_201_CREATED)
async def create_persona_media_from_key(
    persona_id: UUID,
    request: PersonaMediaCreateRequest,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
) -> dict[str, str | None]:
    """Confirm a directly-uploaded skin media file and return its stream URL."""
    await _get_user_persona(persona_id, current_user.id, db, write=True)

    # Same trust rules as persona assets: server-issued key + object present.
    expected_prefix = get_persona_upload_dir(persona_id, current_user.id)
    if not request.key.startswith(f"{expected_prefix}/"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid upload key",
        )
    if not await exists(request.key):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Uploaded file not found in storage; upload it first",
        )
    return {"url": public_url(request.key)}


@persona_assets_router.put("/{persona_id}/assets/{asset_id}", response_model=AssetResponse)
async def update_persona_asset(
    persona_id: UUID,
    asset_id: UUID,
    request: PersonaAssetUpdateRequest,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
) -> Asset:
    """Rename a persona asset (the storage key is untouched)."""
    await _get_user_persona(persona_id, current_user.id, db, write=True)
    result = await db.execute(
        select(Asset).where(Asset.id == asset_id, Asset.persona_id == persona_id)
    )
    asset = result.scalar_one_or_none()
    if not asset:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Asset not found",
        )
    asset.title = request.title
    await db.commit()
    await db.refresh(asset)
    return asset


@persona_assets_router.delete(
    "/{persona_id}/assets/{asset_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def delete_persona_asset(
    persona_id: UUID,
    asset_id: UUID,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
) -> None:
    """Delete a persona asset."""
    await _get_user_persona(persona_id, current_user.id, db, write=True)
    result = await db.execute(
        select(Asset).where(Asset.id == asset_id, Asset.persona_id == persona_id)
    )
    asset = result.scalar_one_or_none()
    if not asset:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Asset not found",
        )
    if asset.file_url and asset.file_url.startswith(get_persona_upload_dir(persona_id, current_user.id) + "/"):
        await storage.delete(asset.file_url)
    await db.delete(asset)
    await db.commit()


@router.get("/{project_id}/image/{receipt_id}.{page_index}/preview")
async def get_delivery_evidence_preview(
    project_id: UUID, receipt_id: UUID, page_index: int, db: DBDep, response: Response,
    current_user: User = Depends(get_current_user_required),
):
    """The existing image preview surface can read a page pinned to a failed export receipt."""
    from app.tools.video.review import ReviewError, delivery_evidence_image

    gate = await db.scalar(
        select(Message.intent["media_result"]["pre_delivery"]).select_from(Message)
        .join(ExportJob, ExportJob.receipt_id == Message.id)
        .join(Conversation, Conversation.id == Message.conversation_id)
        .join(Project, Project.id == Conversation.project_id)
        .where(Message.id == receipt_id, ExportJob.status == "failed", ExportJob.project_id == project_id,
               Project.id == project_id, Project.user_id == current_user.id, Conversation.user_id == current_user.id,
               Message.intent["media_result"]["status"].astext == "quality_blocked")
    )
    pages = gate["contact_sheets"] if gate and gate.get("status") == "blocked" else []
    page = next((p for p in pages if p["page_index"] == page_index), None)
    if page is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Media not found")
    try:
        image = await delivery_evidence_image(page, current_user.id, project_id)
    except ReviewError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    response.headers["Cache-Control"] = "private, no-store"
    return {"snapshot_id": f"{receipt_id}.{page_index}", "digest": page["digest"], "url": image.data_url}


@router.get("/{project_id}/image/{snapshot_id}/preview")
async def get_image_preview(project_id: UUID, snapshot_id: UUID, db: DBDep,
                            current_user: User = Depends(get_current_user_required)):
    return await _snapshot_playback(db, project_id, current_user.id, snapshot_id, "image")


@router.get("/{project_id}/video/{snapshot_id}/preview")
async def get_video_asset_preview(project_id: UUID, snapshot_id: UUID, db: DBDep,
                                  current_user: User = Depends(get_current_user_required)):
    return await _snapshot_playback(db, project_id, current_user.id, snapshot_id, "video")


@router.get("/{project_id}/audio/{snapshot_id}/playback")
async def get_audio_playback(
    project_id: UUID,
    snapshot_id: UUID,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
):
    """Issue a short-lived read URL for an owned, fixed project audio Snapshot."""
    return await _snapshot_playback(db, project_id, current_user.id, snapshot_id, "audio")


async def _snapshot_playback(db, project_id, owner_id, snapshot_id, kind):
    from app.editing.sources import snapshot_accessible_in_project

    await _get_user_project(project_id, owner_id, db)
    snapshot = await db.get(SourceSnapshot, snapshot_id)
    if snapshot is None or snapshot.owner_id != owner_id or snapshot.kind != kind:
        raise HTTPException(status_code=404, detail="Media not found")
    if not snapshot_accessible_in_project(snapshot, owner_id=owner_id, project_id=project_id):
        bound = await db.scalar(select(CompositionVersion.id).join(
            Composition, CompositionVersion.composition_id == Composition.id
        ).where(
            Composition.owner_id == owner_id, Composition.origin_project_id == project_id,
            CompositionVersion.sources.contains([{"snapshot_id": str(snapshot.id)}]),
        ).limit(1))
        if bound is None:
            raise HTTPException(status_code=404, detail="Media not found")
    return {
        "url": await presign_download(snapshot.storage_key),
        "snapshot_id": str(snapshot.id),
        "digest": snapshot.digest,
        "expires_in": 300,
    }
