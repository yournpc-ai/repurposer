"""Asset processing dispatch.

A worker hands a claimed asset to :func:`process_asset`, which runs the
processor chain registered for the asset's type and writes the terminal state
(``COMPLETED`` with its outputs, or ``FAILED`` with an error). This module is
the single seam where heavier processors plug in:

- EVERY type -> content hash first (``meta.content_sha256`` — the
  content-addressing key for cross-project understanding reuse, 期 1 前移)
- VIDEO -> ASR (faster-whisper: transcript + word timestamps) -> speaker_map
  (ADR-045: form gate + mouth-energy attribution, the asset-level
  who-speaks-when fact) -> prosody (产物质量线期 1: F0/energy per-word stats,
  emphasis peaks, filler regions — the acoustic half of the beat map)
- AUDIO -> ASR -> prosody (speaker_map stays video-only: its signal is visual)
- IMAGE -> visual_anchors (期 1: deterministic faces / subject box / safe
  area — the original image itself still feeds the agents)
- SLIDES -> per-page render + OCR (future; today plain PDF text)
- WEB_PAGE -> web_capture (copy manifest + screenshot; the chain head has
  nothing to hash — no file, no text at birth — so the capture processor
  stamps content_sha256 from its own yield)

A type maps to an ORDERED chain of processors (ADR-045 D4's "第二处理器"
shape): each processor receives the asset and the accumulated prior result
and returns its own delta; deltas merge shallowly (``meta`` dicts combine,
scalar fields take the last non-None value).
"""

import asyncio
import hashlib
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import structlog
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.pipeline import job_lease
from app.pipeline.errors import user_line
from app.models.database import AsyncSessionLocal
from app.models.schemas import AssetStatus, AssetType
from app.models.tables import Asset, Project
from app.pipeline.assets import asset_text_content
from app.pipeline.extraction import extract_text, render_pdf_pages_and_upload
from app.pipeline.prosody import prosody_processor
from app.pipeline.visual_anchors import visual_anchors_processor
from app.pipeline.web_capture import web_capture_processor
from app.providers.storage import download_to_cache, get_project_output_dir, library_dir
from app.tools.world import upsert_page_reading

logger = structlog.get_logger()


@dataclass
class ProcessResult:
    """What a processor produces; applied to the asset by :func:`process_asset`.

    ``local_path`` is chain-level context, never a processor output:
    ``process_asset`` downloads the file ONCE before the chain (a VIDEO chain
    otherwise downloads the same object four times — hash / ASR / speaker_map
    / prosody — and at throttled storage speeds those round-trips dominated
    the chain's wall time). Processors read it from ``prior`` and fall back
    to their own download when absent (standalone-call compatibility);
    ``merge`` never propagates it from deltas.
    """

    extracted_text: str | None = None
    transcript: str | None = None
    duration_seconds: int | None = None
    slide_pages: list[str] | None = None  # object storage keys to rendered PDF pages
    meta: dict[str, Any] = field(default_factory=dict)
    # Sub-page discovery (ADR-121 B4): a web_page capture's same-host finds.
    # Not persisted on the asset — ``process_asset`` births them as child
    # web_page assets through the singular seat after the parent settles.
    discovered_urls: list[str] = field(default_factory=list)
    local_path: Path | None = None

    def merge(self, delta: "ProcessResult") -> "ProcessResult":
        """Fold a processor's delta into the accumulated result."""
        if delta.extracted_text is not None:
            self.extracted_text = delta.extracted_text
        if delta.transcript is not None:
            self.transcript = delta.transcript
        if delta.duration_seconds is not None:
            self.duration_seconds = delta.duration_seconds
        if delta.slide_pages is not None:
            self.slide_pages = delta.slide_pages
        if delta.discovered_urls:
            self.discovered_urls = delta.discovered_urls
        self.meta.update(delta.meta)
        return self


# A processor turns an asset into a ProcessResult delta (or an empty one for
# media types with no processor yet). ``prior`` is the accumulated result of
# the processors before it in the chain (empty for the first).
Processor = Callable[[Asset, ProcessResult], Awaitable[ProcessResult]]

# Strong refs for fire-and-forget warm tasks (the worker's node-task set is
# the same pattern — a bare create_task can be GC'd mid-flight).
_warm_tasks: set[asyncio.Task] = set()


async def has_any_text_material(db: AsyncSession, project_id: UUID) -> bool:
    """Whether the project has any text-yielding source — transcript /
    past_material / media with extracted text / ASR'd word axis (2026-08-24).

    Sibling of ``has_renderable_media``: the chat plan path's
    ``text_without_material`` reason rides this predicate (the prior
    ``requires=(TRANSCRIPT,)`` gate hard-422ed legitimate "I have nothing,
    write me a post" requests). Mirrors ``_TranscriptRequirement.missing``
    in ``graph.py`` — kept as a parallel helper so the chat layer doesn't
    re-import the graph predicate just to check it.
    """
    result = await db.execute(
        select(Asset.id)
        .where(
            Asset.project_id == project_id,
            or_(
                Asset.transcript.isnot(None),
                Asset.extracted_text.isnot(None),
                Asset.meta["words"].isnot(None),
            ),
        )
        .limit(1)
    )
    if result.scalar_one_or_none() is not None:
        return True
    # Words-in-waiting: a text-typed asset with bytes or a media-typed
    # asset with bytes will yield words at extraction / preprocess — they
    # count as material under the soft signal.
    derivable = await db.execute(
        select(Asset.id)
        .where(
            Asset.project_id == project_id,
            Asset.type.in_(
                [
                    AssetType.TRANSCRIPT,
                    AssetType.PAST_MATERIAL,
                    AssetType.VIDEO,
                    AssetType.AUDIO,
                ]
            ),
            Asset.file_url.isnot(None),
        )
        .limit(1)
    )
    return derivable.scalar_one_or_none() is not None


async def _content_hash_processor(asset: Asset, _prior: ProcessResult) -> ProcessResult:
    """Stamp ``meta.content_sha256`` — the content-addressing key the
    understanding digest (v3) builds on, so a user's second upload of the
    same bytes reuses the existing understanding with zero LLM (期 1 前移).

    File bytes when there is a file, the carried text otherwise. Hash
    failures degrade to absence (the digest falls back to per-upload
    identity) — never an asset failure.
    """
    h = hashlib.sha256()
    dims: dict[str, int] = {}
    path = _prior.local_path
    own_copy = False
    if path is None and asset.file_url:
        # 素材源缓存: shared bytes — never reaped here (own_copy stays False).
        path = await download_to_cache(asset.file_url)
    if path is not None:
        try:
            with path.open("rb") as fh:
                for chunk in iter(lambda: fh.read(1 << 20), b""):
                    h.update(chunk)
            # Probe while the bytes are still local (a chain-shared path is
            # reaped by process_asset; our own copy by the finally below).
            dims = _probe_media_dims(asset, path)
        finally:
            if own_copy:
                path.unlink(missing_ok=True)
    elif not asset.file_url:
        text = asset_text_content(asset)
        if not text.strip():
            return ProcessResult()
        h.update(text.encode("utf-8"))
    else:
        return ProcessResult()
    return ProcessResult(meta={"content_sha256": h.hexdigest(), **dims})


def _probe_media_dims(asset: Asset, path) -> dict[str, int]:
    """``meta.width/height`` — the canvas's aspect truth (2026-09-13 用户拍板,
    产物卡跟源比例): the frame law (graph_store) and the card shape both read
    the source's real pixels. The chain head has the bytes local already — a
    container-header open costs nothing. The API-upload path's backfill seat
    (client uploads carry dims at creation); probe failure degrades to
    absence (the default strip), never an asset failure."""
    if asset.type not in (AssetType.VIDEO, AssetType.IMAGE) or path is None:
        return {}
    try:
        import av  # faster-whisper dep; no system ffmpeg needed

        with av.open(str(path)) as container:
            stream = (
                container.streams.video[0] if container.streams.video else None
            )
            if stream is None:
                return {}
            w = int(stream.codec_context.width or 0)
            hgt = int(stream.codec_context.height or 0)
            return {"width": w, "height": hgt} if w > 0 and hgt > 0 else {}
    except Exception:
        return {}


async def _extract_text_processor(asset: Asset, prior: ProcessResult) -> ProcessResult:
    """Extract text from a document-like asset (txt/md/pdf)."""
    if not asset.file_url:
        return ProcessResult()
    return ProcessResult(
        extracted_text=await extract_text(asset.file_url, local_path=prior.local_path)
    )


async def _slides_processor(asset: Asset, prior: ProcessResult) -> ProcessResult:
    """Slides: render PDF pages to images for stills backing.

    The generation agents (understand/plan / clip agents) read slide images
    directly, so we no longer extract OCR text here. Keep the page renders so
    they can be used as visual backing for stills/audiogram clips.
    """
    if not asset.file_url:
        return ProcessResult()
    slide_pages: list[str] | None = None
    if asset.file_url.lower().endswith(".pdf"):
        prefix = (f"{get_project_output_dir(asset.project_id, asset.user_id)}/slides-{asset.id}"
                  if asset.project_id else f"{library_dir(asset.user_id, asset.id)}/slides")
        pages = await render_pdf_pages_and_upload(
            asset.file_url, prefix, local_path=prior.local_path
        )
        slide_pages = pages or None
    return ProcessResult(slide_pages=slide_pages)


async def _audio_profile_processor(asset: Asset, prior: ProcessResult) -> ProcessResult:
    import av
    from app.tools.music.beats import audio_stream_profile

    if prior.local_path is None:
        raise ValueError("audio profile requires stored media bytes")

    stored = asset.meta or {}
    if (prior.meta.get("content_sha256") and prior.meta["content_sha256"] == stored.get("content_sha256")
            and "audio_profile" in stored):
        return ProcessResult(meta={"has_audio": True, "audio_profile": stored["audio_profile"]})

    def measure():
        with prior.local_path.open("rb") as media, av.open(media, options={"protocol_whitelist": ""}) as source:
            if asset.type == AssetType.VIDEO:
                if not source.streams.video:
                    raise ValueError("video source has no video stream")
                if not source.streams.audio:
                    return {"has_audio": False}
            return {"has_audio": True, "audio_profile": audio_stream_profile(source)}

    return ProcessResult(meta=await asyncio.to_thread(measure))


async def _asr_processor(asset: Asset, prior: ProcessResult) -> ProcessResult:
    """Transcribe a video/audio asset to text + word-level timestamps."""
    path = prior.local_path
    own_copy = False
    if path is None:
        # 素材源缓存: shared bytes — never reaped here (own_copy stays False).
        path = await download_to_cache(asset.file_url)
    if path is None:
        return ProcessResult()

    from app.providers.asr import transcribe  # lazy: heavy model deps

    try:
        # Transcription is CPU-bound; run it in a thread so the async event loop
        # stays responsive (worker concurrency).
        result = await asyncio.to_thread(transcribe, path)
        duration = result.get("duration")
        return ProcessResult(
            transcript=result["transcript"],
            duration_seconds=int(duration) if duration else None,
            meta={"words": result["words"], "language": result["language"], "word_provenance": "asr"},
        )
    finally:
        if own_copy:
            path.unlink(missing_ok=True)


async def _noop_processor(asset: Asset, _prior: ProcessResult) -> ProcessResult:
    """Placeholder for types with no text/transcript processor.

    IMAGE assets are consumed directly by the generation agents as raw media,
    so no preprocessing is needed here. VOICE_SAMPLE is only used for voice
    cloning.
    """
    return ProcessResult()


PROCESSORS: dict[AssetType, list[Processor]] = {
    # Every chain opens with the content hash (the understanding digest's
    # addressing key — cheap, uniform, degrade-on-error).
    AssetType.TRANSCRIPT: [_content_hash_processor, _extract_text_processor],
    AssetType.PAST_MATERIAL: [_content_hash_processor, _extract_text_processor],
    AssetType.SLIDES: [_content_hash_processor, _slides_processor],  # PDF page renders only
    # Upload measures bytes first. Explicit material reads also run ASR and prosody.
    AssetType.VIDEO: [_content_hash_processor, _audio_profile_processor, _asr_processor, prosody_processor],
    AssetType.AUDIO: [_content_hash_processor, _audio_profile_processor, _asr_processor, prosody_processor],
    AssetType.VOICE_SAMPLE: [_content_hash_processor, _audio_profile_processor],
    # IMAGE: content hash + deterministic visual anchors (faces / subject /
    # safe area, 期 1); the agents still consume the original image itself.
    AssetType.IMAGE: [_content_hash_processor, visual_anchors_processor],
    # WEB_PAGE: single-processor chain — the capture itself yields the bytes
    # to hash (born with no file and no text), so web_capture stamps
    # content_sha256 from its own yield (chain-head hash law mirrored).
    AssetType.WEB_PAGE: [web_capture_processor],
}


def _processing_stage_token(processor: Processor) -> str:
    """The processor's stage token for ``meta.processing_stage`` — derived
    from the function's own name (``_asr_processor`` → ``asr``), so the
    registry needs no parallel side table (禁侧门). The token is a machine
    fact; the user-language label maps client-side (内部工序名永不上屏)."""
    name = getattr(processor, "__name__", "") or "unknown"
    return name.removesuffix("_processor").lstrip("_")


ASSET_LEASE = timedelta(minutes=10)


def reset_asset_processing(asset: Asset) -> None:
    asset.processing_status = AssetStatus.PENDING
    asset.processing_error = None
    asset.processing_requested_at = func.now()
    asset.attempt = 0
    asset.claim_token = None
    asset.lease_until = None
    _clear_processing_stage(asset)


async def claim_pending_asset(db: AsyncSession) -> tuple[UUID, UUID] | None:
    while True:
        requested = Asset.processing_requested_at.is_not(None)
        needs_profile = (
            Asset.type.in_([AssetType.AUDIO, AssetType.VIDEO, AssetType.VOICE_SAMPLE])
            & Asset.file_url.is_not(None)
            & ~func.coalesce(Asset.meta.has_key("audio_profile"), False)
            & Asset.meta["has_audio"].as_boolean().is_distinct_from(False)
        )
        asset = await db.scalar(select(Asset).where(
            ((Asset.processing_status == AssetStatus.PENDING) & (requested | needs_profile))
            | ((Asset.processing_status == AssetStatus.PROCESSING) & (Asset.lease_until <= func.clock_timestamp()))
        ).order_by(requested.desc(), Asset.created_at, Asset.id).with_for_update(skip_locked=True).limit(1))
        if asset is None:
            return None
        if asset.attempt > settings.asset_max_attempts:
            project = await db.get(Project, asset.project_id) if asset.project_id else None
            lang = ((project.language if project else None) or "en").lower()
            asset.processing_status = AssetStatus.FAILED
            asset.processing_error = user_line("processing_gave_up", lang)
            asset.claim_token = asset.lease_until = None
            _clear_processing_stage(asset)
            await db.commit()
            continue
        token = uuid4()
        asset.processing_status = AssetStatus.PROCESSING
        asset.processing_error = None
        asset.claim_token = token
        asset.attempt += 1
        asset.lease_until = func.clock_timestamp() + ASSET_LEASE
        await db.commit()
        return asset.id, token


async def _owned_asset(db, asset_id, token):
    return await db.scalar(select(Asset).where(*job_lease.authority(
        Asset, asset_id, token, running=Asset.processing_status == AssetStatus.PROCESSING,
    )).with_for_update().execution_options(populate_existing=True))


def _clear_processing_stage(asset: Asset) -> None:
    """Terminal-state hygiene: the stage never outlives processing (终态清除
    — a settled row carries no stage; the live now-line reads live rows only,
    and rows predating the stage simply lack the key — read tolerance)."""
    if isinstance(asset.meta, dict) and "processing_stage" in asset.meta:
        cleaned = dict(asset.meta)
        cleaned.pop("processing_stage", None)
        asset.meta = cleaned


async def _record_reading_activity(db: AsyncSession, asset: Asset, status: str) -> None:
    """Persist a settled reading ActivityFrame in its project conversation.
    A tool-originated asset reuses its existing activity row; independent
    background processing uses the same frame shape and message writer."""
    if asset.project_id is None:
        return
    try:
        from app.chat.service import record_asset_activity

        project = await db.get(Project, asset.project_id)
        if project is None:
            return
        base = select(func.count(Asset.id)).where(Asset.project_id == asset.project_id)
        total = (await db.execute(base)).scalar_one()
        settled = (
            await db.execute(
                base.where(
                    Asset.processing_status.in_(
                        [AssetStatus.COMPLETED, AssetStatus.FAILED]
                    )
                )
            )
        ).scalar_one()
        # The user-perceived reading span (upload → processed) — the settled
        # row's "· 41s" whisper. Both stamps are tz-aware; a missing/negative
        # span simply omits the whisper (read tolerance's server mirror).
        duration_ms: int | None = None
        if asset.processed_at is not None and asset.created_at is not None:
            span_ms = int(
                (asset.processed_at - asset.created_at).total_seconds() * 1000
            )
            duration_ms = span_ms if span_ms >= 0 else None
        await record_asset_activity(
            db,
            project.user_id,
            asset.project_id,
            status=status,
            name=asset.display_name,
            count=settled,
            total=total,
            ref=str(asset.id),
            duration_ms=duration_ms,
            asset_type=str(getattr(asset.type, "value", asset.type)),
            at=None,
            turn_id=(asset.meta or {}).get("turn_id"),
        )
        await db.commit()
    except Exception as e:  # noqa: BLE001 — the beat is best-effort
        logger.warning(
            "asset_activity_reading_failed", asset_id=str(asset.id), error=str(e)
        )


async def _spawn_discovered_pages(
    db: AsyncSession, parent: Asset, urls: list[str]
) -> None:
    """Birth the capture's discovered sub-pages as child web_page assets.

    Every find goes through ``create_web_page_asset_from_url`` (the singular
    birth seat — static SSRF gate included), deduped against the project's
    existing web_page URLs (plan_turn's reuse law), marked
    ``meta.discovered_from`` = the parent id (the recursion gate the
    processor honors). Best-effort per URL: one refusal never sinks the rest.
    """
    from app.pipeline.assets import create_web_page_asset_from_url  # deferred

    rows = (
        (
            await db.execute(
                select(Asset).where(
                    Asset.project_id == parent.project_id,
                    Asset.type == AssetType.WEB_PAGE,
                )
            )
        )
        .scalars()
        .all()
    )
    existing = {
        (a.meta or {}).get("capture_url") for a in rows if isinstance(a.meta, dict)
    }
    born = 0
    for url in urls:
        if url in existing:
            continue
        try:
            child = await create_web_page_asset_from_url(
                db, parent.project_id, parent.user_id, url,
                turn_id=(
                    UUID(str(parent.meta["turn_id"]))
                    if (parent.meta or {}).get("turn_id") else None
                ),
            )
            child.meta = {
                **(child.meta or {}),
                "discovered_from": str(parent.id),
            }
            existing.add(url)
            born += 1
        except Exception as e:  # noqa: BLE001 — discovery is best-effort
            logger.info("web_capture_spawn_skipped", url=url, error=str(e))
    if born:
        await db.commit()
        logger.info(
            "web_capture_spawned", parent=str(parent.id), children=born
        )


async def process_asset(asset_id: UUID, token: UUID) -> None:
    beat = asyncio.create_task(job_lease.heartbeat(
        AsyncSessionLocal, Asset, asset_id, token, ASSET_LEASE,
        running=Asset.processing_status == AssetStatus.PROCESSING,
    ))
    try:
        await _process_asset(asset_id, token)
    finally:
        beat.cancel()
        await asyncio.gather(beat, return_exceptions=True)


async def _process_asset(asset_id: UUID, token: UUID) -> None:
    async with AsyncSessionLocal() as db:
        asset = await _owned_asset(db, asset_id, token)
        if asset is None:
            return
        await db.commit()
        # 链内单下载 (2026-10-06 用户拍板) → 素材源缓存 (2026-10-07): one local
        # copy for the whole chain — processors read it off ``prior.local_path``.
        # The copy lives in the shared source cache (indexed by object key), so
        # run-time readers (reframe / extraction) and the render staging reuse
        # the same bytes — never reaped here, the cache's LRU owns eviction.
        local_path: Path | None = None
        try:
            if asset.file_url:
                local_path = await download_to_cache(asset.file_url)
            profile_only = asset.processing_requested_at is None
            chain = ([_content_hash_processor, _audio_profile_processor] if profile_only
                     else PROCESSORS.get(asset.type, [_noop_processor]))
            result = ProcessResult(local_path=local_path)
            for processor in chain:
                # 工序信号上资产面 (ADR-095 §2): the poll-visible stage rides
                # meta (zero schema); the terminal branches below clear it.
                asset = await _owned_asset(db, asset_id, token)
                if asset is None:
                    return
                asset.meta = {**(asset.meta or {}), "processing_stage": _processing_stage_token(processor)}
                await db.commit()
                result.merge(await processor(asset, result))
            asset = await _owned_asset(db, asset_id, token)
            if asset is None:
                return
            if profile_only:
                # An explicit read can arrive during analysis. Its request stamp survives
                # this commit so the next claim runs ASR under a fresh lease.
                asset.meta = {**(asset.meta or {}), **result.meta}
                _clear_processing_stage(asset)
                asset.processing_status = AssetStatus.PENDING
                asset.attempt = 0
                asset.claim_token = asset.lease_until = None
                await db.commit()
                return
            if result.extracted_text is not None:
                asset.extracted_text = result.extracted_text
                # 页面读本写回 (world-seat 律): a web_page capture's text
                # lands in the project's readings seat too — the chat read
                # tool (get_web_page) consults it before ever re-fetching
                # the same URL.
                if asset.type == AssetType.WEB_PAGE and asset.project_id is not None:
                    capture_url = (result.meta or {}).get("capture_url")
                    if capture_url:
                        await upsert_page_reading(
                            db, asset.project_id, capture_url, result.extracted_text
                        )
            if result.transcript is not None:
                asset.transcript = result.transcript
            if result.duration_seconds is not None:
                asset.duration_seconds = result.duration_seconds
            if result.slide_pages is not None:
                asset.slide_pages = result.slide_pages
            if result.meta:
                # Keep upload/generation provenance while replacing processor facts.
                lineage = {k: v for k, v in (asset.meta or {}).items() if k in {
                    "prompt", "model", "seed", "reference_asset_ids", "camera_motion", "tags"
                }}
                asset.meta = {**result.meta, **lineage}
            _clear_processing_stage(asset)
            asset.processed_at = datetime.now(UTC)
            asset.claim_token = asset.lease_until = None
            asset.processing_status = AssetStatus.COMPLETED
            asset.processing_error = None
            await db.commit()
            # Sub-page discovery (ADR-121 B4): a homepage capture's same-host
            # finds are born as child web_page assets through the SAME
            # singular seat (same processor, same queue — 零新机制), marked
            # ``discovered_from`` so their own captures never re-discover.
            # Best-effort: a child birth failure (policy refusal, wiring
            # error) never disturbs the settled parent.
            if result.discovered_urls and asset.project_id is not None:
                await _spawn_discovered_pages(db, asset, result.discovered_urls)
            # ADR-113: no transcript card to flip — the asset row IS the
            # transcript's seat; the /graph read face and the transcript
            # endpoint read this status raw.
            await _record_reading_activity(db, asset, "completed")
            logger.info(
                "asset_processed",
                asset_id=str(asset_id),
                type=asset.type.value,
                chars=len((result.transcript or result.extracted_text) or ""),
            )
            # 期 1 素材理解前移: once the whole project set is COMPLETED, the
            # understanding materializes before any run asks (the warm itself
            # re-checks set completeness). Fire-and-forget so the tick moves
            # on; persona-bound assets (project_id=None) and derived capture_plan
            # visual crops never re-warm semantic understanding.
            is_capture_plan = (
                asset.type == AssetType.WEB_PAGE
                and isinstance((asset.meta or {}).get("origin"), dict)
                and (asset.meta or {}).get("origin", {}).get("kind") == "capture_plan"
            )
            if asset.project_id is not None and not is_capture_plan:
                from app.pipeline.understanding import (
                    warm_understanding,  # deferred: runtime-only edge
                )

                task = asyncio.create_task(warm_understanding(asset.project_id))
                _warm_tasks.add(task)
                task.add_done_callback(_warm_tasks.discard)
        except Exception as e:  # noqa: BLE001 — record any failure on the row
            logger.error("asset_processing_failed", asset_id=str(asset_id), error=str(e))
            await db.rollback()
            asset = await _owned_asset(db, asset_id, token)
            if asset is None:
                return
            asset.claim_token = asset.lease_until = None
            asset.processing_status = AssetStatus.FAILED
            asset.processing_error = str(e)
            _clear_processing_stage(asset)
            await db.commit()
            await _record_reading_activity(db, asset, "failed")
