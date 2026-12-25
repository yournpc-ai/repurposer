"""Permanent voiceprint library router.

Endpoints (prefix ``/api/v1/voices``):
- ``GET  ""``                  list/search visible permanent voices (platform curated + owner's own).
- ``POST "/design"``           design & persist a new voiceprint via MiniMax ``/voice_design`` (auth).
- ``POST "/clone"``            upload/record 3–25s audio and save a private Qwen x-vector voiceprint (auth).
- ``POST "/render"``           synthesize speech via GPU Qwen3-TTS 1.7B + ForcedAligner (auth, 2 credits).
- ``POST "/transcribe"``       zero-credit voice dictation via self-hosted faster-whisper (auth).
- ``DELETE "/{voice_id}"``     delete an owner-scoped private voiceprint (auth).
- ``GET  "/{voice_id}/audio"`` stream preview audio with auth + scope visibility check.
"""

import asyncio
import tempfile
from pathlib import Path
from typing import Any, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Response, UploadFile, status
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, Field

from app.dependencies import DBDep, get_current_user, get_current_user_required
from app.models.schemas import VoiceDesignRequest, VoiceResponse
from app.models.tables import User, Voice
from app.pipeline.errors import user_error_line
from app.pipeline.voices import (
    create_qwen_cloned_voice,
    design_and_save_voice,
    get_visible_voice,
    search_voices,
)
from app.platform.billing import (
    CreditsInsufficientError,
    credits_for_cost,
    hold_media,
    settle_media,
)
from app.providers import storage
from app.providers.voice import VoiceError
from app.providers.voice_gen import (
    QWEN_TTS_PRICE_USD,
    VoiceGenError,
    VoiceGenUnavailableError,
    synthesize_voice_local_only,
)

router = APIRouter()


def _preview_url(voice: Voice) -> str | None:
    key = voice.preview_audio_key or voice.reference_audio_key
    if not key:
        return None
    return storage.public_url(key) or f"/api/v1/voices/{voice.id}/audio"


def _to_response(voice: Voice) -> VoiceResponse:
    return VoiceResponse(
        id=voice.id,
        owner_id=voice.owner_id,
        scope=voice.scope,
        status=voice.status,
        source_kind=voice.source_kind,
        name=voice.name,
        description=voice.description,
        design_prompt=voice.design_prompt,
        languages=list(voice.languages or []),
        gender=voice.gender,
        age_band=voice.age_band,
        tone_tags=list(voice.tone_tags or []),
        compatible_styles=list(voice.compatible_styles or []),
        provider=voice.provider,
        provider_voice_id=voice.provider_voice_id,
        preview_url=_preview_url(voice),
        use_count=int(voice.use_count or 0),
        is_favorite=bool(voice.is_favorite),
        created_at=voice.created_at,
        updated_at=voice.updated_at,
    )


@router.get("", response_model=list[VoiceResponse])
async def list_voices_endpoint(
    db: DBDep,
    language: str | None = Query(default=None),
    style_preset: str | None = Query(default=None),
    tone: str | None = Query(default=None),
    query: str | None = Query(default=None),
    limit: int = Query(default=20, ge=1, le=100),
    current_user: User | None = Depends(get_current_user),
) -> list[VoiceResponse]:
    """List/search permanent voices visible to the caller."""
    rows = await search_voices(
        db,
        owner_id=current_user.id if current_user else None,
        language=language,
        style_preset=style_preset,
        tone=tone,
        query=query,
        limit=limit,
    )
    return [_to_response(row) for row in rows]


@router.post("/design", response_model=VoiceResponse, status_code=status.HTTP_201_CREATED)
async def design_voice_endpoint(
    data: VoiceDesignRequest,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
) -> VoiceResponse:
    """Design a custom MiniMax voiceprint and persist it in the user's permanent library."""
    try:
        row = await design_and_save_voice(
            db,
            owner_id=current_user.id,
            name=data.name,
            prompt=data.prompt,
            preview_text=data.preview_text,
            languages=data.languages,
            tone_tags=data.tone_tags,
            compatible_styles=data.compatible_styles,
            gender=data.gender,
            age_band=data.age_band,
            scope="user",
            status="ready",
            description=data.description,
        )
    except VoiceError as exc:
        raise HTTPException(
            status_code=400 if exc.user_key == "voice_input" else 502,
            detail=user_error_line(exc, (current_user.settings or {}).get("ui_language", "en")),
        ) from exc
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc
    return _to_response(row)


class VoiceRenderRequest(BaseModel):
    text: str = Field(min_length=1, max_length=6000)
    language: str = Field(default="zh", max_length=32)
    ref_audio_b64: str = Field(min_length=16)
    ref_ext: Literal["wav", "mp3", "m4a", "webm", "ogg", "flac"] = "wav"
    speed: float = Field(default=1.0, ge=0.5, le=2.0)
    seed: int = Field(default=42)
    auto_qa_retries: int = Field(default=3, ge=1, le=4)
    temperature: float = Field(default=0.72, ge=0.2, le=1.2)
    audio_format: Literal["mp3", "wav"] = "mp3"


@router.post("/render")
async def render_voice_endpoint(
    data: VoiceRenderRequest,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
) -> dict[str, Any]:
    """Render studio narration via local RTX 4090 Qwen3-TTS 1.7B + ForcedAligner (2 credits)."""
    credits = await credits_for_cost(db, QWEN_TTS_PRICE_USD)
    job_id = uuid4()
    try:
        await hold_media(db, user_id=current_user.id, job_id=job_id, credits=credits)
        await db.commit()
    except CreditsInsufficientError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_402_PAYMENT_REQUIRED,
            detail=f"Insufficient credits (balance={exc.balance}, required={exc.required}).",
        ) from exc

    try:
        result = await synthesize_voice_local_only(data.model_dump(mode="json"))
    except VoiceGenUnavailableError as exc:
        await settle_media(db, user_id=current_user.id, job_id=job_id, reserved=credits, charged=0)
        await db.commit()
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)) from exc
    except VoiceGenError as exc:
        await settle_media(db, user_id=current_user.id, job_id=job_id, reserved=credits, charged=0)
        await db.commit()
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc
    except Exception as exc:
        await settle_media(db, user_id=current_user.id, job_id=job_id, reserved=credits, charged=0)
        await db.commit()
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=f"Voice render failed: {exc}") from exc

    await settle_media(db, user_id=current_user.id, job_id=job_id, reserved=credits, charged=credits)
    await db.commit()
    return {**result, "charged_credits": credits}


@router.post("/clone", response_model=VoiceResponse, status_code=status.HTTP_201_CREATED)
async def clone_voice_endpoint(
    db: DBDep,
    file: UploadFile = File(...),
    name: str = Form(...),
    description: str | None = Form(default=None),
    current_user: User = Depends(get_current_user_required),
) -> VoiceResponse:
    """Create a private Qwen3-TTS x-vector voiceprint from a 3–25s live recording or audio upload."""
    raw_bytes = await file.read()
    if len(raw_bytes) > 25 * 1024 * 1024:
        raise HTTPException(status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail="Audio file exceeds 25 MB.")
    ext = Path(file.filename or "recording.webm").suffix.lstrip(".").lower() or "webm"
    try:
        row = await create_qwen_cloned_voice(
            db,
            owner_id=current_user.id,
            name=name,
            audio_bytes=raw_bytes,
            audio_ext=ext,
            description=description,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=f"Voice clone failed: {exc}") from exc
    return _to_response(row)


@router.post("/transcribe")
async def transcribe_voice_input_endpoint(
    file: UploadFile = File(...),
    current_user: User = Depends(get_current_user_required),
) -> dict[str, Any]:
    """Zero-credit speech-to-text dictation for the Studio Chat Composer microphone button."""
    del current_user
    from app.providers.asr import transcribe

    raw_bytes = await file.read()
    if not raw_bytes or len(raw_bytes) < 256:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Empty audio recording.")
    if len(raw_bytes) > 25 * 1024 * 1024:
        raise HTTPException(status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail="Audio file exceeds 25 MB.")
    ext = Path(file.filename or "dictation.webm").suffix.lstrip(".").lower() or "webm"
    if ext not in {"webm", "wav", "mp3", "m4a", "ogg", "mp4", "flac"}:
        ext = "webm"
    with tempfile.TemporaryDirectory(prefix="rookie-dictate-") as td:
        tmp_path = Path(td) / f"in.{ext}"
        tmp_path.write_bytes(raw_bytes)
        try:
            result = await asyncio.to_thread(transcribe, tmp_path)
        except Exception as exc:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=f"Transcription failed: {exc}") from exc
    return {
        "text": str(result.get("transcript") or "").strip(),
        "language": result.get("language"),
        "duration": round(float(result.get("duration") or 0.0), 2),
    }


@router.delete("/{voice_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_voice_endpoint(
    voice_id: UUID,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
) -> Response:
    """Archive/delete an owner-scoped private voiceprint."""
    row = await db.get(Voice, voice_id)
    if row is None or row.scope != "user" or row.owner_id != current_user.id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Voice not found")
    row.status = "archived"
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/{voice_id}/audio")
async def stream_voice_preview_audio(
    voice_id: UUID,
    db: DBDep,
    current_user: User | None = Depends(get_current_user),
) -> Response:
    """Stream preview audio for a visible voiceprint with auth + scope check."""
    row = await get_visible_voice(
        db,
        voice_id=voice_id,
        owner_id=current_user.id if current_user else None,
    )
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Voice not found")
    key = row.preview_audio_key or row.reference_audio_key
    if not key:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Voice preview audio not found")
    if not storage.is_local_storage() and (url := storage.public_url(key)):
        return RedirectResponse(url=url, status_code=status.HTTP_307_TEMPORARY_REDIRECT)
    if not await storage.exists(key):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Voice preview audio not found")
    audio_bytes = await storage.read(key)
    return Response(content=audio_bytes, media_type="audio/mpeg")
