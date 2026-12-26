"""Execution of individual authorized native media requests."""

import asyncio
from contextlib import AsyncExitStack
from tempfile import TemporaryDirectory
import hashlib
from datetime import timedelta
from uuid import UUID, uuid4, uuid5

import structlog
from pydantic import Field
from sqlalchemy import func, select, text, update

logger = structlog.get_logger()

from app.editing.schemas import SpeechObject
from app.pipeline import job_lease
from app.models.database import AsyncSessionLocal
from app.models.schemas import PlanEstimate
from app.models.tables import MediaJob, Message, Project, VideoNarration
from app.platform.project_context import lock_project_for_job
from app.platform.billing import credits_for_cost, estimate_usd_range, hold_media, settle_media
from app.tools.video.narration import narration_billable_upper_bound, prepare_original_narration
from app.tools.video.narration_store import NarrationOutcomeUnknown
from app.tools.video.params import narration_original_policy

LEASE = timedelta(seconds=45)
MAX_ATTEMPTS = 3
MAX_SHOTS_PER_BATCH = 8
MAX_EXTRACT_SUBJECT_BATCH = 16
MAX_VIDEO_SHOTS_PER_TURN = 12
MAX_ACTIVE_MEDIA_JOBS_PER_USER = 12
MAX_ACTIVE_EXTRACT_SUBJECT_JOBS_PER_USER = 24
MAX_ACTIVE_MEDIA_JOBS_GLOBAL = 64
GPU_AUDIO_KINDS = ("generate_voice", "generate_music")
GPU_AFFINITY_MAX_STREAK = 4
VISUAL_KINDS = ("generate_image", "generate_video")
KINDS = ("generate_voice", "generate_music", "extract_subject", *VISUAL_KINDS)


def is_self_hosted_gpu_job(kind: str, request: dict | None) -> bool:
    """Return True when a MediaJob targets our single self-hosted RTX 4090 (Qwen3-TTS or ACE-Step)."""
    req = request if isinstance(request, dict) else {}
    if kind == "generate_music":
        return _resolve_music_backend(req) == "ace_step"
    if kind == "generate_voice":
        from app.providers.voice import QWEN_TTS_MODEL
        from app.providers.voice_gen import qwen_tts_configured

        return qwen_tts_configured() and req.get("tts_model") == QWEN_TTS_MODEL
    return False


def format_audio_queue_status(
    *,
    kind: str,
    ahead: int,
    eta_seconds: int,
    zh: bool,
    gpu: bool,
) -> str:
    if ahead <= 0:
        if kind == "generate_voice":
            return "正在排队生成旁白。" if zh else "Narration generation queued."
        return "正在排队生成配乐。" if zh else "Music generation queued."
    scope = "GPU 队列" if gpu else "队列"
    label = "旁白" if kind == "generate_voice" else "配乐"
    if zh:
        return f"正在{scope}等待生成{label}（前方 {ahead} 个任务，预计约 {eta_seconds} 秒）。"
    en_label = "narration" if kind == "generate_voice" else "music"
    en_scope = "GPU queue" if gpu else "queue"
    return f"Waiting in {en_scope} for {en_label} ({ahead} ahead, ~{eta_seconds}s)."


async def compute_gpu_queue_progress(
    db,
    *,
    job_id: UUID | None,
    kind: str,
    request: dict | None,
    created_at=None,
) -> dict[str, int | bool]:
    """Compute live queue position and rough ETA for self-hosted 4090 audio jobs (zero extra tables)."""
    gpu = is_self_hosted_gpu_job(kind, request)
    kinds = GPU_AUDIO_KINDS if gpu else (kind,)
    rows = (
        await db.execute(
            select(MediaJob.id, MediaJob.kind, MediaJob.status, MediaJob.request, MediaJob.created_at)
            .where(
                MediaJob.kind.in_(kinds),
                (MediaJob.status == "queued")
                | ((MediaJob.status == "running") & (MediaJob.lease_until > func.now())),
            )
            .order_by(MediaJob.created_at, MediaJob.id)
        )
    ).all()
    ahead = 0
    eta_s = 0
    for row in rows:
        if job_id is not None and row.id == job_id:
            continue
        if gpu and not is_self_hosted_gpu_job(row.kind, row.request):
            continue
        if not gpu and is_self_hosted_gpu_job(row.kind, row.request):
            continue
        if row.status == "running":
            ahead += 1
            eta_s += 10
        elif created_at is None or (row.created_at is not None and (row.created_at, row.id) < (created_at, job_id or row.id)):
            ahead += 1
            eta_s += 14 if row.kind == "generate_voice" else 12
    return {
        "gpu": gpu,
        "queue_ahead": ahead,
        "queue_position": ahead + 1,
        "estimated_wait_seconds": eta_s,
    }


def _uses_minimax_music(params: dict) -> bool:
    from app.config import settings

    provider = params.get("provider", "auto")
    if provider in {"programmatic", "ace_step"}:
        return False
    if params.get("mode") == "minimal_bed":
        return False
    if params.get("music_model") == "minimal-underscore-v3":
        return False
    if params.get("music_model") == "ace-step-1.5":
        return False
    if provider == "minimax":
        return bool(settings.minimax_generation_api_key)
    return bool(
        settings.music_generation_provider == "minimax"
        and params.get("prompt")
        and settings.minimax_generation_api_key
    )


def _resolve_music_backend(params: dict) -> str:
    """Resolve effective music generation engine: 'ace_step' | 'minimax' | 'programmatic'."""
    from app.config import settings
    from app.providers.music_gen import ACE_STEP_MODEL_ID, ace_step_configured

    if params.get("mode") == "minimal_bed" or params.get("provider") == "programmatic":
        return "programmatic"
    selected_model = params.get("music_model")
    if selected_model == "minimal-underscore-v3":
        return "programmatic"
    if params.get("provider") == "ace_step" or selected_model == ACE_STEP_MODEL_ID:
        return "ace_step" if ace_step_configured() else "programmatic"
    if _uses_minimax_music(params):
        return "minimax"
    if settings.music_generation_provider in {"auto", "ace_step"} and ace_step_configured():
        return "ace_step"
    return "programmatic"


def _effective_voice_tts_model(
    *,
    requested_tts: str | None,
    matched_row,
    emotion: str | None,
) -> str:
    """Single source of truth for effective TTS model shared by media_quote and _voice execution."""
    from app.providers.voice import QWEN_TTS_MODEL, tts_model

    chosen_tts = tts_model(requested_tts)
    is_rookie_voice = matched_row is not None and matched_row.provider == "rookie"
    wants_expressive_emotion = bool(
        emotion and str(emotion).strip().lower() not in {"", "neutral"}
    )
    has_own_reference = bool(
        matched_row is not None and (matched_row.reference_audio_key or matched_row.preview_audio_key)
    )
    if is_rookie_voice:
        return QWEN_TTS_MODEL
    if chosen_tts == QWEN_TTS_MODEL and (not has_own_reference or wants_expressive_emotion):
        return "speech-2.8-hd" if wants_expressive_emotion else "speech-2.8-turbo"
    return chosen_tts


class VoiceEstimate(PlanEstimate):
    # A rounded credit price does not say whether this is a cache-only quote.
    tts_characters: int = Field(ge=0, exclude=True)


async def media_quote(db, kind, params, *, project):
    if kind == "extract_subject":
        if "items" in params:
            items = params["items"]
            if not 1 <= len(items) <= MAX_EXTRACT_SUBJECT_BATCH:
                raise ValueError(f"Select one to {MAX_EXTRACT_SUBJECT_BATCH} extraction items.")
            return PlanEstimate(total=[0, 0], per_task=[[0, 0] for _ in items])
        return PlanEstimate(total=[0, 0], per_task=[[0, 0]])
    if kind in VISUAL_KINDS and "shots" in params:
        shots = params["shots"]
        if not 1 <= len(shots) <= MAX_SHOTS_PER_BATCH:
            raise ValueError(f"Select one to {MAX_SHOTS_PER_BATCH} shots.")
        prices = [(await media_quote(db, kind, shot, project=project)).total for shot in shots]
        return PlanEstimate(total=[sum(pair[i] for pair in prices) for i in (0, 1)], per_task=prices)
    units = {}
    if kind == "generate_voice":
        from app.pipeline.voices import resolve_voice_id
        from app.providers.llm.base import bind_media_models
        from app.providers.voice import QWEN_TTS_MODEL
        from app.tools.video.narration import (
            narration_original_request_key,
            narration_original_quote_characters,
        )

        resolved_voice, matched_row = await resolve_voice_id(
            db,
            voice_ref=str(params.get("voice_id") or "presenter_male"),
            owner_id=project.user_id,
            increment_use=False,
        )
        chosen_tts = _effective_voice_tts_model(
            requested_tts=params.get("tts_model"),
            matched_row=matched_row,
            emotion=params.get("emotion"),
        )
        is_qwen = chosen_tts == QWEN_TTS_MODEL
        unit_key = (
            "qwen_tts_pieces"
            if is_qwen
            else ("tts_chars_turbo" if chosen_tts == "speech-2.8-turbo" else "tts_chars_hd")
        )
        voice_params = {
            "text": params["text"], "language": params["language"], "voice_id": resolved_voice,
            "speed": params.get("speed", 1.0), "emotion": params.get("emotion"),
        }
        with bind_media_models({"voice": chosen_tts}):
            aligning = await db.scalar(
                select(VideoNarration.id).where(
                    VideoNarration.user_id == project.user_id,
                    VideoNarration.content_hash == narration_original_request_key(**voice_params),
                    VideoNarration.status == "aligning",
                    VideoNarration.audio_digest.is_not(None),
                    VideoNarration.storage_key.is_not(None),
                )
            )
            if aligning is None:
                quote_chars = await narration_original_quote_characters(
                    user_id=project.user_id, **voice_params
                )
                if is_qwen:
                    units[unit_key] = 1 if quote_chars > 0 else 0
                    units["_qwen_quote_chars"] = quote_chars
                else:
                    units[unit_key] = quote_chars
    elif kind == "generate_video":
        from app.providers.media_registry import video_quote_usd_range

        low_usd, high_usd = video_quote_usd_range(params["model"], int(params["duration"]))
        low_c = await credits_for_cost(db, low_usd)
        high_c = await credits_for_cost(db, high_usd)
        return PlanEstimate(total=[low_c, high_c], per_task=[[low_c, high_c]])
    elif kind == "generate_image":
        from app.providers.bai import is_bai_image_model
        from app.providers.media_registry import image_quote_usd_range
        from app.tools.video.visual_assets import cached_visual_asset

        spec = _image_spec(params, project)
        cached = await cached_visual_asset(
            owner_id=project.user_id, project_id=project.id, spec=spec
        )
        if cached is None:
            if spec.source.kind == "minimax_image" and (
                spec.source.provider == "bai" or is_bai_image_model(spec.source.model)
            ):
                low_usd, high_usd = image_quote_usd_range(spec.source.model)
                review_low, review_high = estimate_usd_range(
                    {"prompt_tokens": [0, 8192], "completion_tokens": [0, 2048], "units": {}}
                )
                prices = [
                    await credits_for_cost(db, low_usd + review_low),
                    await credits_for_cost(db, high_usd + review_high),
                ]
                return PlanEstimate(total=prices, per_task=[prices])
            units = {"images": 1} if spec.source.kind == "minimax_image" else {}
            bounds = estimate_usd_range(
                {"prompt_tokens": [0, 8192], "completion_tokens": [0, 2048], "units": units}
            )
            prices = [await credits_for_cost(db, usd) for usd in bounds]
            return PlanEstimate(total=prices, per_task=[prices])
    elif kind == "generate_music":
        backend = _resolve_music_backend(params)
        if backend == "ace_step":
            units = {"ace_step_music_pieces": 1}
        elif backend == "minimax":
            units = {"music_pieces": 1}
    else:
        raise ValueError("Unsupported media request")
    qwen_quote_chars = int(units.pop("_qwen_quote_chars", 0))
    credits = await _unit_credits(db, units)
    if kind == "generate_voice":
        quoted_chars = int(
            units.get("tts_chars_turbo")
            or units.get("tts_chars_hd")
            or units.get("tts_chars")
            or qwen_quote_chars
            or 0
        )
        return VoiceEstimate(total=[credits, credits], per_task=[[credits, credits]],
                             tts_characters=quoted_chars)
    return PlanEstimate(total=[credits, credits], per_task=[[credits, credits]])


async def _unit_credits(db, units):
    usd = estimate_usd_range(
        {"prompt_tokens": [0, 0], "completion_tokens": [0, 0], "units": units}
    )[1]
    return await credits_for_cost(db, usd)


async def enqueue_media(db, project, receipt, params, credits):
    await lock_project_for_job(db, project)
    kind = receipt.intent["tool"]
    if kind == "extract_subject" and credits != 0:
        raise ValueError("Local portrait extraction costs zero credits.")
    await db.execute(text("select pg_advisory_xact_lock(66063001)"))
    if kind == "generate_video":
        count = await db.scalar(select(func.count()).select_from(MediaJob).join(Message, MediaJob.receipt_id == Message.id)
                                .where(MediaJob.kind == kind, Message.turn_id == receipt.turn_id))
        if count >= MAX_VIDEO_SHOTS_PER_TURN:
            raise ValueError("This turn already reached its video shot limit.")
    active = select(MediaJob.id).where(
        MediaJob.status.in_(("queued", "running")), MediaJob.kind == kind
    )
    owned = select(Project.id).where(Project.user_id == project.user_id)
    per_user_limit = (
        MAX_ACTIVE_EXTRACT_SUBJECT_JOBS_PER_USER
        if kind == "extract_subject"
        else MAX_ACTIVE_MEDIA_JOBS_PER_USER
    )
    if (
        await db.scalar(select(func.count()).select_from(active.subquery())) >= MAX_ACTIVE_MEDIA_JOBS_GLOBAL
        or await db.scalar(
            select(func.count()).select_from(
                active.where(MediaJob.project_id.in_(owned)).subquery()
            )
        )
        >= per_user_limit
    ):
        raise ValueError("The media queue is full.")
    job_id = UUID(receipt.intent["editor_media"])
    await hold_media(db, user_id=project.user_id, job_id=job_id, credits=credits)
    queue_meta: dict[str, int | bool] | None = None
    if kind in GPU_AUDIO_KINDS:
        queue_meta = await compute_gpu_queue_progress(db, job_id=job_id, kind=kind, request=params)
    db.add(
        MediaJob(
            id=job_id,
            receipt_id=receipt.id,
            project_id=project.id,
            kind=kind,
            authorized_credits=credits,
            request=params,
            status="queued",
            attempt=0,
        )
    )
    zh = (project.language or "").startswith("zh")
    if kind in GPU_AUDIO_KINDS and queue_meta is not None:
        receipt.intent = {
            **receipt.intent,
            "media_job": str(job_id),
            "media_status": "queued",
            "queue_ahead": int(queue_meta["queue_ahead"]),
            "queue_position": int(queue_meta["queue_position"]),
            "estimated_wait_seconds": int(queue_meta["estimated_wait_seconds"]),
        }
        receipt.content = format_audio_queue_status(
            kind=kind,
            ahead=int(queue_meta["queue_ahead"]),
            eta_seconds=int(queue_meta["estimated_wait_seconds"]),
            zh=zh,
            gpu=bool(queue_meta["gpu"]),
        )
    else:
        receipt.intent = {
            **receipt.intent,
            "media_job": str(job_id),
            **({"media_status": "queued"} if kind in VISUAL_KINDS else {}),
        }
        receipt.content = (
            "素材生成已排队。"
            if zh
            else "Media generation queued."
        )


def _authority(job_id, token):
    return job_lease.authority(MediaJob, job_id, token)


async def _fixed_voice_digest(db, job, project):
    return await db.scalar(
        select(VideoNarration.audio_digest).where(
            VideoNarration.synthesis_execution_id == str(job.id),
            VideoNarration.user_id == project.user_id,
            VideoNarration.status.in_(("done", "aligning")),
            VideoNarration.audio_digest.is_not(None),
        )
    )


async def _terminal(db, job, receipt, project, status, charged=0, error=None, *, fixed_digest=None):
    if status == "unknown" and job.kind == "generate_voice":
        fixed_digest = await _fixed_voice_digest(db, job, project)
        if fixed_digest:
            status = "failed"
            error = "The original recording is fixed. Media recovery and settlement are pending."
    keep_hold = (status == "unknown" or fixed_digest is not None) and receipt.intent.get(
        "provider_started", False
    )
    if not keep_hold:
        await settle_media(
            db,
            user_id=project.user_id,
            job_id=job.id,
            reserved=job.authorized_credits,
            charged=charged,
        )
    facts = (receipt.intent or {}).get("media_result", {})
    if error:
        receipt.content = error
        facts = {"status": "provider_unknown" if status == "unknown" else status, "error": error}
        if fixed_digest:
            facts.update(status="fixed_audio_pending_recovery", digest=fixed_digest)
    receipt.intent = {
        **receipt.intent,
        "media_result": {
            **facts,
            "charged_credits": None if keep_hold else charged,
            "reserved_credits": job.authorized_credits if keep_hold else 0,
        },
    }
    job.status, job.claim_token, job.lease_until = status, None, None


async def cancel_media(db, project, job_id):
    job = await db.scalar(
        select(MediaJob)
        .where(MediaJob.id == job_id, MediaJob.project_id == project.id)
        .with_for_update().execution_options(populate_existing=True)
    )
    if job and job.status in ("running", "queued"):
        receipt = await db.get(Message, job.receipt_id, with_for_update=True, populate_existing=True)
        uncertain = receipt.intent.get("provider_started")
        await _terminal(
            db,
            job,
            receipt,
            project,
            "unknown" if uncertain and job.kind not in VISUAL_KINDS else "cancelled",
            error="Stopped. Provider settlement pending."
            if uncertain and job.kind not in VISUAL_KINDS
            else "Media generation stopped.",
        )


async def _recent_gpu_affinity_kind(db) -> str | None:
    """Statelessly infer which GPU engine is warm (and still within its max streak) from Postgres."""
    recent = (
        await db.execute(
            select(MediaJob.kind, MediaJob.request)
            .where(
                MediaJob.kind.in_(GPU_AUDIO_KINDS),
                MediaJob.status == "succeeded",
            )
            .order_by(MediaJob.created_at.desc(), MediaJob.id.desc())
            .limit(GPU_AFFINITY_MAX_STREAK + 2)
        )
    ).all()
    gpu_kinds = [row.kind for row in recent if is_self_hosted_gpu_job(row.kind, row.request)]
    if not gpu_kinds:
        return None
    hot = gpu_kinds[0]
    streak = 0
    for k in gpu_kinds:
        if k == hot:
            streak += 1
        else:
            break
    return hot if streak < GPU_AFFINITY_MAX_STREAK else None


async def claim_media(db, kind):
    if not await db.scalar(text("select pg_try_advisory_xact_lock(66063001)")):
        return None
    active = (
        select(Project.user_id)
        .join(MediaJob, MediaJob.project_id == Project.id)
        .where(
            MediaJob.kind == kind, MediaJob.status == "running", MediaJob.lease_until > func.now()
        )
    )
    capacity = 4 if kind in VISUAL_KINDS else 2
    if await db.scalar(select(func.count()).select_from(active.subquery())) >= capacity:
        return None

    gpu_busy = False
    preferred_gpu_kind: str | None = None
    if kind in GPU_AUDIO_KINDS:
        running_audio = (
            await db.execute(
                select(MediaJob.kind, MediaJob.request).where(
                    MediaJob.kind.in_(GPU_AUDIO_KINDS),
                    MediaJob.status == "running",
                    MediaJob.lease_until > func.now(),
                )
            )
        ).all()
        gpu_busy = any(is_self_hosted_gpu_job(r.kind, r.request) for r in running_audio)
        if not gpu_busy:
            preferred_gpu_kind = await _recent_gpu_affinity_kind(db)
            if preferred_gpu_kind and preferred_gpu_kind != kind:
                # Only defer to the warm peer kind if it actually has a queued self-hosted GPU job waiting.
                peer_queued = (
                    await db.execute(
                        select(MediaJob.kind, MediaJob.request)
                        .where(
                            MediaJob.kind == preferred_gpu_kind,
                            (MediaJob.status == "queued")
                            | ((MediaJob.status == "running") & (MediaJob.lease_until <= func.now())),
                        )
                        .limit(8)
                    )
                ).all()
                if not any(is_self_hosted_gpu_job(r.kind, r.request) for r in peer_queued):
                    preferred_gpu_kind = None

    candidates = (
        await db.scalars(
            select(MediaJob)
            .join(Project)
            .where(
                MediaJob.kind == kind,
                *(() if kind in VISUAL_KINDS else (Project.user_id.not_in(active),)),
                (MediaJob.status == "queued")
                | ((MediaJob.status == "running") & (MediaJob.lease_until <= func.now())),
            )
            .order_by(MediaJob.created_at, MediaJob.id)
            .with_for_update(of=MediaJob, skip_locked=True)
            .limit(8 if kind in GPU_AUDIO_KINDS else 1)
        )
    ).all()
    job = None
    for cand in candidates:
        cand_is_gpu = kind in GPU_AUDIO_KINDS and is_self_hosted_gpu_job(cand.kind, cand.request)
        if cand_is_gpu and (gpu_busy or (preferred_gpu_kind and preferred_gpu_kind != kind)):
            continue
        job = cand
        break
    if job is None:
        return None
    receipt = await db.get(Message, job.receipt_id, with_for_update=True)
    project = await db.get(Project, job.project_id)
    if job.attempt >= MAX_ATTEMPTS:
        await _terminal(
            db,
            job,
            receipt,
            project,
            "unknown" if receipt.intent.get("provider_started") else "failed",
            error="Media generation reached the recovery limit.",
        )
        await db.commit()
        return None
    token = uuid4()
    job.status, job.claim_token, job.lease_until = "running", token, func.now() + LEASE
    job.attempt += 1
    zh = (project.language or "").startswith("zh")
    is_gpu = kind in GPU_AUDIO_KINDS and is_self_hosted_gpu_job(kind, job.request)
    if kind == "generate_voice":
        receipt.content = (
            ("正在生成旁白（Qwen3-TTS 1.7B）。" if is_gpu else "正在生成旁白。")
            if zh
            else ("Generating narration (Qwen3-TTS 1.7B)." if is_gpu else "Generating narration.")
        )
    elif kind == "generate_music":
        receipt.content = (
            ("正在生成配乐（ACE-Step 1.5）。" if is_gpu else "正在生成音乐。")
            if zh
            else ("Generating music (ACE-Step 1.5)." if is_gpu else "Generating music.")
        )
    if kind in VISUAL_KINDS or kind in GPU_AUDIO_KINDS:
        receipt.intent = {
            **receipt.intent,
            "media_status": "running",
            **({"queue_ahead": 0, "queue_position": 0, "estimated_wait_seconds": 0} if kind in GPU_AUDIO_KINDS else {}),
        }
    if kind == "extract_subject":
        receipt.content = "正在提取人物前景。" if zh else "Extracting portrait foreground."
    if kind == "generate_video":
        receipt.content = "正在生成视频。" if zh else "Generating video."
    if kind == "generate_image":
        receipt.content = "正在生成图片。" if zh else "Generating image."
    await db.commit()
    return job.id, token


async def _heartbeat(job_id, token):
    await job_lease.heartbeat(AsyncSessionLocal, MediaJob, job_id, token, LEASE)


async def _start_provider(job_id, token):
    async with AsyncSessionLocal() as db:
        owner = await db.scalar(
            select(MediaJob).where(*_authority(job_id, token)).with_for_update()
        )
        if not owner:
            raise ValueError("The media request has stopped.")
        receipt = await db.get(Message, owner.receipt_id, with_for_update=True)
        if receipt.intent.get("provider_started"):
            if owner.kind == "generate_image":
                return False  # A recovered image lease may read fixed bytes only.
            raise NarrationOutcomeUnknown("A provider request was already submitted.")
        if owner.kind == "generate_voice":
            changed = await db.execute(
                update(VideoNarration)
                .where(
                    VideoNarration.owner_token == f"{job_id}:original",
                    VideoNarration.status == "reserved",
                    VideoNarration.user_id
                    == select(Project.user_id)
                    .where(Project.id == owner.project_id)
                    .scalar_subquery(),
                    VideoNarration.synthesis_execution_id == str(job_id),
                )
                .values(status="synthesizing")
            )
            if changed.rowcount != 1:
                raise ValueError("The original recording reservation is unavailable.")
        receipt.intent = {**receipt.intent, "provider_started": True}
        await db.commit()
        return True


def _image_spec(params, project):
    from app.tools.video.visual_assets import SceneAssetSpec

    spec = SceneAssetSpec.model_validate(params["scene"])
    spec._generation_scope = (project.user_id, project.id)
    spec._review_basis = params["review_basis"]
    spec._shot_direction = params.get("direction")
    return spec


async def _image(job, project, token):
    from app.metering import collect_execution_cost
    from app.platform.billing import cost_usd
    from app.tools.video.visual_assets import cached_visual_asset, prepare_visual_asset

    spec = _image_spec(job.request, project)
    async with AsyncSessionLocal() as lock:
        await lock.execute(
            select(
                func.pg_advisory_xact_lock(
                    int.from_bytes(bytes.fromhex(spec.request_digest())[:8], "big", signed=True)
                )
            )
        )
        cached = await cached_visual_asset(
            owner_id=project.user_id, project_id=project.id, spec=spec
        )
        if cached:
            if (cached.get("execution") or {}).get("media_job_id") == str(job.id):
                cost = cached["execution"].get("metered_cost")
                if cost is None:
                    raise NarrationOutcomeUnknown("Image fixed before its usage receipt was saved.")
                return cached, await credits_for_cost(lock, cost_usd(cost))
            return cached, 0
        if not job.authorized_credits:
            raise ValueError("The quoted image cache is unavailable.")
        first_submission = await _start_provider(job.id, token)
        with collect_execution_cost() as usage:
            image = await prepare_visual_asset(
                owner_id=project.user_id,
                project_id=project.id,
                spec=spec,
                execution_id=str(job.id),
                job_attempt=job.attempt,
                claim_token=token,
                require_fixed_image=not first_submission,
                media_usage=usage.accrued,
            )
        return image, await credits_for_cost(lock, cost_usd(usage.accrued))


async def _video(job, project, token):
    from app.editing.sources import snapshot_accessible_in_project
    from app.models.tables import SourceSnapshot
    from app.providers import bai, storage
    from app.providers.llm.base import LLMError
    from app.providers.llm.minimax import MediaGenerationRejected, minimax_client

    shot = job.request
    use_bai = bai.is_bai_video_model(shot.get("model"))
    async with AsyncSessionLocal() as db:
        receipt = await db.get(Message, job.receipt_id)
        task_id = receipt.intent.get("provider_task_id")
        if not task_id:
            frames = []
            for ref in shot["references"]:
                frame = await db.get(SourceSnapshot, UUID(ref["snapshot_id"]))
                if (not snapshot_accessible_in_project(frame, owner_id=project.user_id, project_id=project.id, kind="image")
                        or frame.digest != ref["digest"]):
                    raise ValueError("The authorized reference frame is unavailable.")
                url = await storage.presign_download(frame.storage_key, ttl=3600)
                frames.append({"type": "image_url", "role": ref["role"], "image_url": {"url": url}})
            await _start_provider(job.id, token)
            if use_bai:
                task_id = await bai.submit_video(shot, frames)
            else:
                task_id = await minimax_client.submit_video(shot, frames)
            owner = await db.scalar(select(MediaJob).where(*_authority(job.id, token)).with_for_update())
            if owner is None:
                raise ValueError("The media request has stopped.")
            await db.refresh(receipt, with_for_update=True)
            receipt.intent = {**receipt.intent, "provider_task_id": task_id}
            await db.commit()

    previous_status = None
    while True:
        async with AsyncSessionLocal() as db:
            if not await db.scalar(select(MediaJob.id).where(*_authority(job.id, token))):
                raise ValueError("The video request has stopped.")
        if use_bai:
            try:
                task = await bai.query_video(
                    task_id,
                    duration=int(shot["duration"]),
                    model=shot["model"],
                )
            except LLMError as exc:
                raise MediaGenerationRejected(f"b.ai could not generate this shot: {exc}") from exc
            status = task["status"]
            if status in {"queued", "in_progress"} and status != previous_status:
                async with AsyncSessionLocal() as db:
                    owner = await db.scalar(select(MediaJob).where(*_authority(job.id, token)).with_for_update())
                    if owner is None:
                        raise ValueError("The video request has stopped.")
                    receipt = await db.get(Message, job.receipt_id, with_for_update=True)
                    receipt.intent = {
                        **receipt.intent,
                        "media_status": "running" if status == "in_progress" else status,
                    }
                    await db.commit()
                previous_status = status
            if status == "completed" and task.get("ready"):
                async with AsyncSessionLocal() as db:
                    owner = await db.scalar(select(MediaJob).where(*_authority(job.id, token)).with_for_update())
                    if owner is None:
                        raise ValueError("The video request has stopped.")
                    receipt = await db.get(Message, job.receipt_id, with_for_update=True)
                    receipt.intent = {
                        **receipt.intent,
                        "provider_completed": True,
                        "provider_cost_usd": float(task["cost_usd"]),
                        "provider_usage": task.get("usage") or {},
                    }
                    await db.commit()
                return await bai.download_video(task_id)
            if status not in {"queued", "in_progress", "completed"}:
                raise ValueError(f"Unknown b.ai video task state: {status!r}.")
            await asyncio.sleep(3)
            continue
        task = await minimax_client.query_video(task_id)
        status = task["status"]
        if status in {"queued", "running"} and status != previous_status:
            async with AsyncSessionLocal() as db:
                owner = await db.scalar(select(MediaJob).where(*_authority(job.id, token)).with_for_update())
                if owner is None:
                    raise ValueError("The video request has stopped.")
                receipt = await db.get(Message, job.receipt_id, with_for_update=True)
                receipt.intent = {**receipt.intent, "media_status": status}
                await db.commit()
            previous_status = status
        if status in {"failed", "cancelled"}:
            raise MediaGenerationRejected("MiniMax could not generate this shot.")
        if status == "succeeded":
            async with AsyncSessionLocal() as db:
                owner = await db.scalar(select(MediaJob).where(*_authority(job.id, token)).with_for_update())
                if owner is None:
                    raise ValueError("The video request has stopped.")
                receipt = await db.get(Message, job.receipt_id, with_for_update=True)
                receipt.intent = {**receipt.intent, "provider_completed": True}
                await db.commit()
            if (task["model"] != shot["model"] or task["resolution"] != "768P"
                    or task["usage"]["output_seconds"] != shot["duration"]):
                raise ValueError("The generated video differs from its authorized specification.")
            return await minimax_client.download_video(task["content"]["url"])
        if status not in {"queued", "running"}:
            raise ValueError("Unknown MiniMax video task state.")
        await asyncio.sleep(3)


async def _record_video(db, job, project, receipt, data):
    from app.editing.timing import SOURCE_TIMEBASE
    from app.models.schemas import AssetStatus, AssetType
    from app.models.tables import Asset
    from app.providers import bai, storage
    from app.tools.video.preparation import snapshot_video_asset
    from app.tools.video.stock_media import _media_format
    from app.metering import collect_execution_cost, record_media_cost_usd, record_media_usage

    shot = job.request
    use_bai = bai.is_bai_video_model(shot.get("model"))
    suffix, mime = await asyncio.to_thread(_media_format, data, "video")
    if suffix != ".mp4":
        raise ValueError("Provider returned a different video format.")
    digest = hashlib.sha256(data).hexdigest()
    asset_id = uuid5(job.id, "video")
    key = f"{storage.library_dir(project.user_id, asset_id)}/{digest}{suffix}"
    await storage.save(key, data, content_type=mime)
    asset = Asset(id=asset_id, user_id=project.user_id, type=AssetType.VIDEO,
                  file_url=key, title=shot["direction"]["subject"][:255], processing_status=AssetStatus.COMPLETED,
                  meta={**shot, "reference_asset_ids": [ref["asset_id"] for ref in shot["references"] if ref["asset_id"]],
                        "camera": shot["direction"]["camera"], "content_type": mime, "content_sha256": digest,
                        "size_bytes": len(data),
                        "origin": {"kind": "bai_video" if use_bai else "minimax_video", "model": shot["model"]}})
    db.add(asset)
    await db.flush()
    snapshot = await snapshot_video_asset(db, asset, owner_id=project.user_id)
    if snapshot.digest != digest or not snapshot.duration_ticks:
        raise ValueError("The stored video does not match the provider result.")
    duration = snapshot.duration_ticks / SOURCE_TIMEBASE
    if abs(duration - shot["duration"]) > 1.5:
        raise ValueError("The stored clip has a different duration from the approved shot.")
    if shot["generate_audio"] and not snapshot.meta["media"]["has_audio"]:
        raise ValueError("The stored clip is missing the requested audio track.")
    asset.duration_seconds = round(duration)
    with collect_execution_cost() as usage:
        if use_bai:
            actual_usd = float(
                (receipt.intent or {}).get("provider_cost_usd")
                if (receipt.intent or {}).get("provider_cost_usd") is not None
                else bai.price_video_response(
                    {"usage": (receipt.intent or {}).get("provider_usage") or {}},
                    duration=int(shot["duration"]),
                    model=shot["model"],
                )
            )
            await record_media_cost_usd(actual_usd, units={shot["model"]: float(shot["duration"])})
        else:
            await record_media_usage({shot["model"]: shot["duration"]})
    facts = {"status": "available", "role": "video", "metered_cost": usage.accrued, "asset_id": str(asset.id), "snapshot_id": str(snapshot.id),
             "digest": digest, "duration_seconds": duration, "title": asset.title, "added_to_composition": False}
    if receipt.intent.get("silent_chat_receipt"):
        receipt.intent = {**receipt.intent, "media_result": {**facts, "delivered_to_chat": False}}
        receipt.content = ""
        receipt.blocks = []
        return
    receipt.intent = {**receipt.intent, "media_result": facts}
    receipt.blocks = [{"kind": "video_preview", "snapshot_id": str(snapshot.id), "project_id": str(project.id),
                       "digest": digest, "description": asset.title}]
    receipt.content = ("视频已存入素材库，可在其他会话中 @ 引用。" if (project.language or "").startswith("zh")
                       else "Video saved to your library for reuse with @ in another chat.")


async def _voice(job, project, token):
    from app.pipeline.voices import resolve_voice_id
    from app.providers.llm.base import bind_media_models
    from app.providers.voice import DEFAULT_TTS_MODEL, QWEN_TTS_MODEL
    from app.tools.video.alignment_store import freeze_provider_alignment, request_alignment
    from app.tools.video.preparation import snapshot_narration_original

    req = dict(job.request)
    async with AsyncSessionLocal() as voice_db:
        receipt = await voice_db.get(Message, job.receipt_id)
        authorized = (receipt.intent or {}).get("tts_characters")
        resolved_voice, matched_row = await resolve_voice_id(
            voice_db,
            voice_ref=str(req.get("voice_id") or "presenter_male"),
            owner_id=project.user_id,
            increment_use=True,
        )
        if matched_row is not None:
            await voice_db.commit()
    chosen_tts = _effective_voice_tts_model(
        requested_tts=req.get("tts_model"),
        matched_row=matched_row,
        emotion=req.get("emotion"),
    )
    is_qwen = chosen_tts == QWEN_TTS_MODEL
    unit_key = (
        "qwen_tts_pieces"
        if is_qwen
        else ("tts_chars_turbo" if chosen_tts == "speech-2.8-turbo" else "tts_chars_hd")
    )
    speech = SpeechObject(
        kind="speech", object_id="obj_prepare_narration", text=req["text"], language=req["language"],
        voice_id=resolved_voice, speed=req.get("speed", 1.0), emotion=req.get("emotion"),
    )
    limit = narration_billable_upper_bound(" ".join(speech.text.split()))
    # Old zero-credit jobs have no evidence of fresh synthesis permission.
    if authorized is None:
        authorized = limit if job.authorized_credits else 0
    with bind_media_models({"voice": chosen_tts}):
        original, _ = await prepare_original_narration(
            speech,
            user_id=project.user_id,
            execution_id=str(job.id),
            policy=narration_original_policy(min(limit, authorized)),
            before_submit=lambda: _start_provider(job.id, token),
        )
    async with AsyncSessionLocal() as db:
        _, snapshot = await snapshot_narration_original(
            db, project, text=speech.text, original=original
        )
        await db.commit()
    from app.editing.caption_timing import strip_pause_tags
    clean_align_text = strip_pause_tags(speech.text) or speech.text
    is_qwen_trace = (original.get("trace_id") or "").startswith("qwen:")
    alignment = None
    if is_qwen_trace and original.get("cues"):
        try:
            alignment = await freeze_provider_alignment(
                owner_id=project.user_id,
                audio_snapshot_id=snapshot.id,
                text=clean_align_text,
                cues=original["cues"],
            )
        except Exception as exc:
            logger.warning("qwen_forced_alignment_fallback_to_whisper", error=str(exc))
            alignment = None
    if alignment is None:
        alignment = await request_alignment(
            owner_id=project.user_id, audio_snapshot_id=snapshot.id, text=clean_align_text
        )
    generated = original.get("synthesis_execution_id") == str(job.id)
    if is_qwen_trace:
        settled_units = {"qwen_tts_pieces": 1 if generated else 0}
    else:
        eff_minimax = (
            ("speech-2.8-hd" if speech.emotion else DEFAULT_TTS_MODEL)
            if chosen_tts == QWEN_TTS_MODEL
            else chosen_tts
        )
        eff_unit_key = "tts_chars_turbo" if eff_minimax == "speech-2.8-turbo" else "tts_chars_hd"
        settled_units = {eff_unit_key: original["usage_characters"] if generated else 0}
    return {
        "audio_snapshot_id": str(snapshot.id),
        "audio_digest": snapshot.digest,
        "alignment_id": alignment["alignment_id"],
        "cache_hit": not generated,
    }, settled_units


async def execute_media(job_id, token):
    from app.pipeline.errors import user_error_line
    from app.providers.voice import VoiceError
    from app.chat.editor_media import _record_audio, _record_image
    from app.tools.music.score import GenerateMusicArgs
    from app.tools.video.music_preparation import (
        prepare_ace_step_music,
        prepare_minimal_underscore_music,
        prepare_minimax_music,
    )

    beat = asyncio.create_task(_heartbeat(job_id, token))
    try:
        async with AsyncSessionLocal() as db:
            job = await db.scalar(select(MediaJob).where(*_authority(job_id, token)))
            if job is None:
                return
            project = await db.get(Project, job.project_id)
        try:
            async with asyncio.timeout(1800), AsyncExitStack() as resources:
                if job.kind == "generate_voice":
                    result, units = await _voice(job, project, token)
                elif job.kind == "extract_subject":
                    from app.pipeline.subject_matting import prepare_foreground, record_foreground

                    directory = resources.enter_context(TemporaryDirectory(prefix="portrait-"))
                    result = await prepare_foreground(job, project, directory, beat.done)
                elif job.kind == "generate_video":
                    result = await _video(job, project, token)
                elif job.kind == "generate_image":
                    result, image_credits = await _image(job, project, token)
                else:
                    args = GenerateMusicArgs.model_validate(
                        {k: v for k, v in job.request.items() if k != "music_model"}
                    )
                    backend = _resolve_music_backend(job.request)
                    if backend == "ace_step":
                        await _start_provider(job.id, token)
                        result = await prepare_ace_step_music(
                            project=project,
                            args=args,
                            execution_id=str(job.id),
                        )
                        units = {"ace_step_music_pieces": 1}
                    elif backend == "minimax":
                        await _start_provider(job.id, token)
                        result = await prepare_minimax_music(
                            project=project,
                            args=args,
                            execution_id=str(job.id),
                        )
                        units = {"music_pieces": 1}
                    else:
                        result = await prepare_minimal_underscore_music(
                            project=project,
                            args=args,
                            execution_id=str(job.id),
                        )
                        units = {}
                async with AsyncSessionLocal() as db:
                    job = await db.scalar(
                        select(MediaJob).where(*_authority(job_id, token)).with_for_update()
                    )
                    if job:
                        receipt = await db.get(Message, job.receipt_id, with_for_update=True)
                        if job.kind == "extract_subject":
                            await record_foreground(db, job, project, receipt, result)
                            charged = 0
                        elif job.kind == "generate_video":
                            await _record_video(db, job, project, receipt, result)
                            from app.providers.bai import is_bai_video_model

                            if is_bai_video_model(job.request.get("model")):
                                metered = ((receipt.intent.get("media_result") or {}).get("metered_cost") or {})
                                actual_usd = float(metered.get("fixed_cost") or 0.0)
                                charged = min(job.authorized_credits, await credits_for_cost(db, actual_usd))
                            else:
                                charged = job.authorized_credits
                        elif job.kind == "generate_image":
                            await _record_image(db, project, receipt, result)
                            charged = min(job.authorized_credits, image_credits)
                        else:
                            await _record_audio(db, project, receipt, result, job.request)
                            charged = min(job.authorized_credits, await _unit_credits(db, units))
                        await _terminal(db, job, receipt, project, "succeeded", charged)
                        await db.commit()
        except Exception as exc:
            logger.exception("media_job_failed", job_id=str(job_id), kind=job.kind)
            async with AsyncSessionLocal() as db:
                job = await db.scalar(
                    select(MediaJob).where(*_authority(job_id, token)).with_for_update()
                )
                if job:
                    receipt = await db.get(Message, job.receipt_id, with_for_update=True)
                    fixed = None
                    if job.kind == "generate_voice" and receipt.intent.get("provider_started"):
                        fixed = await _fixed_voice_digest(db, job, project)
                        alignment_error = isinstance(exc, VoiceError) and exc.user_key == "voice_alignment"
                        if fixed and not alignment_error and job.attempt < MAX_ATTEMPTS:
                            job.status, job.claim_token, job.lease_until = "queued", None, None
                            await db.commit()
                            return
                    from app.providers.llm.minimax import MediaGenerationRejected
                    import httpx

                    if (job.kind == "generate_video" and receipt.intent.get("provider_task_id")
                            and isinstance(exc, (httpx.TransportError, TimeoutError)) and job.attempt < MAX_ATTEMPTS):
                        job.status, job.claim_token, job.lease_until = "queued", None, None
                        await db.commit()
                        return
                    from app.tools.video.visual_assets import VisualAssetOutcomeUnknownError

                    voice_error = exc if isinstance(exc, VoiceError) else None
                    uncertain = isinstance(exc, NarrationOutcomeUnknown) or receipt.intent.get("provider_started")
                    if job.kind == "generate_image":
                        uncertain = isinstance(exc, (NarrationOutcomeUnknown, VisualAssetOutcomeUnknownError))
                    if (isinstance(exc, MediaGenerationRejected) or receipt.intent.get("provider_completed")
                            or (voice_error and voice_error.request_rejected)):
                        uncertain = False
                    await _terminal(
                        db,
                        job,
                        receipt,
                        project,
                        "unknown" if uncertain and not fixed else "failed",
                        error=user_error_line(exc, project.language) if job.kind == "extract_subject"
                        else str(exc) if isinstance(exc, MediaGenerationRejected) else user_error_line(voice_error, project.language) if voice_error else (
                            "The original recording is fixed. Media recovery and settlement are pending."
                            if fixed
                            else "The provider result needs reconciliation."
                            if uncertain
                            else "Media preparation failed."
                        ),
                        fixed_digest=fixed,
                    )
                    await db.commit()
    finally:
        beat.cancel()
        await asyncio.gather(beat, return_exceptions=True)
