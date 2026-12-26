"""Music library router.

Endpoints (prefix ``/api/v1/music``):

- ``GET  ""``                  list pieces (auth; public + caller's own).
- ``POST "/generate"``         generate a custom piece from a prompt (auth).
- ``GET  "/{music_id}/stream"`` redirect to public audio or its owner's private audio.
- ``PUT  "/{music_id}"``       update metadata (auth).
- ``DELETE "/{music_id}"``     delete (auth; 409 if referenced by any clip).
- ``GET "/{ref}"``             UUID → metadata (auth-free, public only).
"""

import asyncio
import json
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, Header, HTTPException, status
from fastapi.responses import RedirectResponse, StreamingResponse
from pydantic import BaseModel, Field

from app.models.database import AsyncSessionLocal
from app.platform.billing import (
    CreditsInsufficientError,
    credits_for_cost,
    hold_media,
    settle_media,
)
from app.providers.llm.base import LLMError
from app.providers.music_gen import (
    ACE_STEP_PRICE_USD,
    MusicGenError,
    MusicGenUnavailableError,
    generate_music_local_only,
    separate_stems_local_only,
)
from app.dependencies import DBDep, get_current_user, get_current_user_required
from app.models.schemas import MusicGenerateRequest, MusicMetadataUpdate, MusicResponse
from app.models.tables import Music, User
from app.pipeline.music import (
    USER_MODEL,
    MusicInUseError,
    create_music_from_generation,
    delete_music,
    generate_music as generate_music_bytes,
    get_music,
    list_music,
    update_music_metadata,
)
from app.providers.storage import public_url

router = APIRouter()


def _to_response(music: Music) -> MusicResponse:
    """Build a MusicResponse with the stream URL (not stored on the ORM row)."""
    meta = music.meta if isinstance(music.meta, dict) else {}
    raw_sections = meta.get("sections") if isinstance(meta.get("sections"), list) else []
    raw_peaks = meta.get("waveform_peaks") if isinstance(meta.get("waveform_peaks"), list) else []
    return MusicResponse(
        id=music.id,
        mood=music.mood,
        title=music.title,
        title_zh=meta.get("title_zh") if isinstance(meta.get("title_zh"), str) else None,
        category=meta.get("category") if isinstance(meta.get("category"), str) else None,
        genre=music.genre,
        energy=music.energy or "medium",
        bpm=music.bpm,
        format_kind=meta.get("format_kind") if isinstance(meta.get("format_kind"), str) else None,
        summary=music.summary,
        use_for=list(music.use_for or []),
        avoid=list(music.avoid or []),
        sections=raw_sections,
        waveform_peaks=[float(v) for v in raw_peaks if isinstance(v, (int, float))],
        ext=music.ext,
        url=f"/api/v1/music/{music.id}/stream",
        size_bytes=music.size_bytes,
        duration_seconds=music.duration_seconds,
        prompt=music.prompt,
        model=music.model,
        license=music.license,
        source_url=music.source_url,
        attribution=music.attribution,
        is_public=music.is_public,
        scope=music.scope or "platform",
        status=music.status or "curated",
        tags=list(music.tags or []),
        compatible_styles=list(music.compatible_styles or []),
        instrumental=bool(music.instrumental),
        lufs=music.lufs,
        use_count=int(music.use_count or 0),
        is_favorite=bool(music.is_favorite),
        created_at=music.created_at,
    )


async def _get_music_for_owner(db, music_id: UUID, user_id: UUID) -> Music:
    """Fetch a piece and ensure the caller created it.

    Platform/default pieces (``generated_by_user_id`` NULL) are immutable to
    regular users; user-generated pieces can only be touched by their creator.
    """
    music = await get_music(db, music_id)
    if music is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Music not found"
        )
    if music.generated_by_user_id != user_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only the creator can modify this music piece",
        )
    return music


@router.get("", response_model=list[MusicResponse])
async def list_music_endpoint(
    db: DBDep,
    current_user: User | None = Depends(get_current_user),
) -> list[MusicResponse]:
    """List available music pieces (public + the caller's own)."""
    pieces = await list_music(db, user_id=current_user.id if current_user else None)
    return [_to_response(m) for m in pieces]


@router.post("/generate", response_model=MusicResponse, status_code=status.HTTP_201_CREATED)
async def generate_music_endpoint(
    data: MusicGenerateRequest,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
) -> MusicResponse:
    """Generate a new music piece from a prompt via MiniMax and persist it."""
    try:
        generated = await generate_music_bytes(
            data.prompt,
            model=USER_MODEL,
            is_instrumental=data.is_instrumental,
            compatible_styles=data.compatible_styles,
        )
    except LLMError as e:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Music generation failed: {e}",
        ) from e
    music = await create_music_from_generation(
        db,
        prompt=data.prompt,
        generated=generated,
        mood=data.mood,
        title=data.title,
        user_id=current_user.id,
        is_public=True,
        tags=data.tags,
        compatible_styles=data.compatible_styles,
        scope="user",
        status="ready",
        instrumental=data.is_instrumental,
    )
    return _to_response(music)


MAX_SEPARATE_AUDIO_B64_CHARS = 21_000_000  # ~15 MB decoded


class MusicRenderRequest(BaseModel):
    prompt: str = Field(min_length=3, max_length=1500)
    bpm: int = Field(default=108, ge=40, le=200)
    keyscale: str = Field(default="", max_length=32)
    duration_seconds: float = Field(default=30.0, ge=5.0, le=90.0)
    seed: int = Field(default=-1)
    instrumental: bool = True
    lyrics: str = Field(default="[Instrumental]", max_length=2000)
    separate_stems: bool = True
    audio_format: Literal["mp3", "wav", "flac"] = "mp3"
    stem_format: Literal["mp3", "wav", "flac"] = "mp3"


class MusicSeparateRequest(BaseModel):
    audio_b64: str = Field(min_length=16, max_length=MAX_SEPARATE_AUDIO_B64_CHARS)
    input_ext: Literal["wav", "mp3", "flac", "m4a", "ogg"] = "wav"
    stem_format: Literal["mp3", "wav", "flac"] = "mp3"


async def _release_music_hold(user_id: UUID, render_id: UUID, credits: int) -> None:
    async with AsyncSessionLocal() as release_db:
        await settle_media(
            release_db,
            user_id=user_id,
            job_id=render_id,
            reserved=credits,
            charged=0,
        )
        await release_db.commit()


@router.post("/render")
async def render_music_endpoint(
    data: MusicRenderRequest,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
    accept: Annotated[str, Header()] = "",
):
    """Production ACE-Step 1.5 music render endpoint with real credit billing.

    Authenticated via normal session cookie or personal ``rookie_...`` API key.
    Deducts 9 credits ($0.06 * 1.5) atomically on success and releases the hold
    on failure or client disconnect/cancellation. Supports ``Accept: application/x-ndjson``
    keepalive heartbeats so Cloudflare's 100s HTTP 524 idle timeout never aborts long renders.
    """
    render_id = uuid4()
    credits = await credits_for_cost(db, ACE_STEP_PRICE_USD)
    try:
        await hold_media(db, user_id=current_user.id, job_id=render_id, credits=credits)
        await db.commit()
    except CreditsInsufficientError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_402_PAYMENT_REQUIRED,
            detail={
                "code": "credits.insufficient",
                "balance": exc.balance,
                "required": exc.required,
            },
        ) from exc

    payload = data.model_dump(mode="json")
    wants_ndjson = isinstance(accept, str) and "application/x-ndjson" in accept.lower()
    if wants_ndjson:
        user_id = current_user.id

        async def _ndjson_stream():
            settled = False
            task = asyncio.create_task(generate_music_local_only(payload))
            try:
                yield json.dumps({"event": "started"}) + "\n"
                while not task.done():
                    done, _ = await asyncio.wait({task}, timeout=12.0)
                    if done:
                        break
                    yield json.dumps({"event": "heartbeat"}) + "\n"
                result = await task
                async with AsyncSessionLocal() as settle_db:
                    await settle_media(
                        settle_db,
                        user_id=user_id,
                        job_id=render_id,
                        reserved=credits,
                        charged=credits,
                    )
                    await settle_db.commit()
                settled = True
                yield json.dumps(
                    {
                        "event": "done",
                        "data": {**result, "render_id": str(render_id), "charged_credits": credits},
                    },
                    ensure_ascii=False,
                ) + "\n"
            except MusicGenUnavailableError as exc:
                yield json.dumps({"event": "error", "status": 503, "detail": str(exc)}) + "\n"
            except MusicGenError as exc:
                yield json.dumps({"event": "error", "status": 502, "detail": str(exc)}) + "\n"
            except Exception as exc:
                yield json.dumps({"event": "error", "status": 500, "detail": f"Music render failed: {exc}"}) + "\n"
            finally:
                if not task.done():
                    task.cancel()
                if not settled:
                    await asyncio.shield(_release_music_hold(user_id, render_id, credits))

        return StreamingResponse(
            _ndjson_stream(),
            media_type="application/x-ndjson",
            headers={"X-Accel-Buffering": "no", "Cache-Control": "no-cache"},
        )

    settled = False
    try:
        result = await generate_music_local_only(payload)
        await settle_media(db, user_id=current_user.id, job_id=render_id, reserved=credits, charged=credits)
        await db.commit()
        settled = True
        return {**result, "render_id": str(render_id), "charged_credits": credits}
    except MusicGenUnavailableError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        ) from exc
    except MusicGenError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=str(exc),
        ) from exc
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Music render failed: {exc}",
        ) from exc
    finally:
        if not settled:
            await asyncio.shield(_release_music_hold(current_user.id, render_id, credits))


@router.post("/separate")
async def separate_music_endpoint(
    data: MusicSeparateRequest,
    current_user: User = Depends(get_current_user_required),
):
    """Production 4-stem HDemucs separation endpoint (0 credits; 0.35s on RTX 4090)."""
    del current_user
    try:
        return await separate_stems_local_only(data.model_dump(mode="json"))
    except MusicGenUnavailableError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        ) from exc
    except MusicGenError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=str(exc),
        ) from exc


@router.get("/{music_id}/stream")
async def stream_music_by_id(
    music_id: UUID,
    db: DBDep,
    current_user: User | None = Depends(get_current_user),
):
    """Redirect to public audio, or to the caller's own private Music."""
    music = await get_music(db, music_id)
    if music is None or (
        not music.is_public
        and (current_user is None or music.generated_by_user_id != current_user.id)
    ):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Music not found"
        )
    url = public_url(music.file_path)
    if url is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Music file not found"
        )
    return RedirectResponse(url=url, status_code=status.HTTP_307_TEMPORARY_REDIRECT)


@router.put("/{music_id}", response_model=MusicResponse)
async def update_music_endpoint(
    music_id: UUID,
    data: MusicMetadataUpdate,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
) -> MusicResponse:
    """Update a music piece's editable metadata (creator only)."""
    await _get_music_for_owner(db, music_id, current_user.id)
    music = await update_music_metadata(
        db,
        music_id,
        title=data.title,
        license=data.license,
        source_url=data.source_url,
        attribution=data.attribution,
        is_public=data.is_public,
    )
    if music is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Music not found"
        )
    return _to_response(music)


@router.delete("/{music_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_music_endpoint(
    music_id: UUID,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
) -> None:
    """Delete a music piece (creator only); 409 if any clip references it."""
    await _get_music_for_owner(db, music_id, current_user.id)
    try:
        music = await delete_music(db, music_id)
    except MusicInUseError as e:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Music is referenced by {e.count} clip(s); remove it from "
            "those clips before deleting.",
        ) from e
    if music is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Music not found"
        )


@router.get("/{ref}")
async def get_or_stream_music(ref: str, db: DBDep):
    """Return metadata for a public music piece by UUID."""
    try:
        music_id = UUID(ref)
    except ValueError:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Music not found",
        )

    music = await get_music(db, music_id)
    if music is None or not music.is_public:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Music not found"
        )
    return _to_response(music)
