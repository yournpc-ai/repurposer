"""Music library service: CRUD + generation + default-catalog seeding + in-use guard.

Audio bytes live in object storage under ``music/{music_id}.{ext}``; this layer
owns the DB rows, the MiniMax generation call (media generation via the Model
boundary is legal at the Graph layer — same class as the image calls in
``pipeline/images.py``), and the object-vs-row lifecycle. Deletion refuses a
piece still referenced by any clip's ``render_spec.music``.
"""

import asyncio
import hashlib
import io
import math
from collections.abc import Sequence
from dataclasses import dataclass
from fractions import Fraction
from typing import Any, NotRequired, TypedDict
from uuid import NAMESPACE_DNS, UUID, uuid4, uuid5

import av
import httpx
import numpy as np
import structlog
from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.providers.llm.base import LLMError
from app.providers.llm.minimax import minimax_client
from app.metering import record_media_usage
from app.catalog.curated_music import (
    ACE_STEP_MODEL,
    CURATED_MUSIC_CATALOG,
    CuratedMusicEntry,
    CuratedMusicSectionSpec,
)
from app.models.tables import Music, Output
from app.providers.storage import library_dir, delete, exists, read, save

logger = structlog.get_logger()

# ---- object-storage mechanics ----------------------------------------------
# The generated piece's bytes are persisted under ``music/{music_id}.{ext}``
# in object storage; the ``Music`` row's ``file_path`` is that object key.
# Bytes never live in the DB. (通用件随消费方，N-42 批④：音乐库消费侧即本层。)

AUDIO_EXT = "mp3"
CURRENT_MUSIC_ANALYSIS_VERSION = 2


@dataclass(frozen=True)
class GeneratedMusic:
    """A generated music piece ready to persist."""

    audio_bytes: bytes
    ext: str
    duration_seconds: int | None
    size_bytes: int
    model: str
    generation_id: str | None
    extra_meta: dict[str, Any] | None = None


@dataclass(frozen=True)
class CuratedMusicAudio:
    """Validated local audio bytes for a curated catalog piece."""

    audio_bytes: bytes
    ext: str
    duration_seconds: int
    size_bytes: int
    content_sha256: str


def probe_music_duration_seconds(data: bytes) -> int:
    """Decode real audio and return its duration using the Music integer contract."""
    container = av.open(io.BytesIO(data), mode="r")
    try:
        if not container.streams.audio:
            raise ValueError("music source has no audio stream")
        stream = container.streams.audio[0]
        if stream.duration is not None and stream.time_base is not None:
            duration = Fraction(stream.duration) * Fraction(stream.time_base)
        elif container.duration is not None:
            duration = Fraction(container.duration, av.time_base)
        else:
            raise ValueError("music source has no decodable duration")
        if duration < 1:
            raise ValueError("music source is shorter than one second")
        try:
            next(container.decode(audio=0))
        except StopIteration as e:
            raise ValueError("music source decoded to zero audio frames") from e
        return int(duration)
    finally:
        container.close()


def measure_audio_lufs(data: bytes) -> float | None:
    """True BS.1770-4 K-weighted gated integrated loudness (LUFS).

    Returns rounded dB LUFS (e.g. -14.2) or None when audio is silent or undecodable.
    """
    from app.tools.music.loudness import measure_integrated_lufs

    return measure_integrated_lufs(data)


def compute_waveform_peaks(data: bytes, bins: int = 72) -> list[float]:
    """Compute normalized RMS waveform peaks (0..1) for Studio presets playback UI."""
    try:
        chunks: list[np.ndarray] = []
        with av.open(io.BytesIO(data), mode="r") as container:
            if not container.streams.audio:
                return []
            resampler = av.AudioResampler(format="flt", layout="mono", rate=16000)
            for frame in container.decode(audio=0):
                for resampled in resampler.resample(frame):
                    chunks.append(resampled.to_ndarray().reshape(-1))
            for resampled in resampler.resample(None):
                chunks.append(resampled.to_ndarray().reshape(-1))
        if not chunks:
            return []
        pcm = np.concatenate(chunks).astype(np.float32, copy=False)
        if pcm.size < bins:
            return []
        segments = np.array_split(pcm, bins)
        rms = [float(np.sqrt(np.mean(seg * seg))) for seg in segments]
        peak = max(rms) if rms else 0.0
        if peak <= 1e-6 or not math.isfinite(peak):
            return [0.05] * bins
        return [round(max(0.05, min(1.0, val / peak)), 3) for val in rms]
    except Exception as exc:  # noqa: BLE001
        logger.warning("compute_waveform_peaks_failed", error=str(exc))
        return []


def music_file_path(music_id: UUID) -> str:
    """Return the object storage key for a music piece's audio file."""
    return f"music/{music_id}.{AUDIO_EXT}"


async def persist_music(
    music_id: UUID, generated: GeneratedMusic | CuratedMusicAudio, *, owner_id: UUID | None = None
) -> tuple[str, int]:
    """Upload generated or curated audio bytes to object storage.

    Returns (object_key, size). The key is ``music/{music_id}.{ext}``.
    """
    key = f"{library_dir(owner_id, music_id)}/music.{AUDIO_EXT}" if owner_id else music_file_path(music_id)
    await save(key, generated.audio_bytes, content_type="audio/mpeg")
    return key, len(generated.audio_bytes)


async def music_disk_path(music_id: UUID) -> bool:
    """Return whether the music object exists in storage.

    Kept as an async compatibility shim for code that used ``music_disk_path``
    to check file existence.
    """
    return await exists(music_file_path(music_id))

# Default model for MiniMax music generation; platform catalog pieces are imported
# from curated MiniMax Music 3.0 renders and never generated implicitly at startup.
USER_MODEL = "music-3.0"


def is_minimax_music_unavailable_error(exc: Exception) -> bool:
    """Return True when MiniMax rejects ``/music_generation`` due to account deprecation/plan gating (e.g. code 2153/2061)."""
    msg = str(exc).lower()
    return any(
        needle in msg
        for needle in (
            "no longer available to new users",
            "music api is no longer available",
            "code 2153",
            "2153",
            "token plan not support",
            "code 2061",
        )
    )


async def generate_music(
    prompt: str,
    *,
    model: str = USER_MODEL,
    is_instrumental: bool = True,
    compatible_styles: list[str] | None = None,
    allow_synth_fallback: bool = True,
    duration_seconds: int = 64,
) -> GeneratedMusic:
    """Generate a music piece via MiniMax and download the bytes.

    Calls MiniMax ``/v1/music_generation`` first. If the account is gated by
    MiniMax Music API deprecation or plan limits (e.g. code 2153/2061) and
    ``allow_synth_fallback=True``, cleanly falls back to the built-in stereo
    48 kHz studio underscore synthesizer so permanent music library generation
    never dead-ends.
    """
    try:
        result = await minimax_client.generate_music(
            prompt,
            model=model,
            is_instrumental=is_instrumental,
            output_format="url",
            audio_format=AUDIO_EXT,
        )
    except LLMError as exc:
        if not (allow_synth_fallback and is_minimax_music_unavailable_error(exc)):
            raise
        import asyncio
        from app.tools.music.score import synthesize_commercial_underscore_mp3

        logger.warning(
            "minimax_music_unavailable_falling_back_to_studio_synth",
            reason=str(exc),
            compatible_styles=compatible_styles,
        )
        mp3_bytes, dur_s, synth_meta = await asyncio.to_thread(
            synthesize_commercial_underscore_mp3,
            prompt,
            compatible_styles=compatible_styles,
            duration_seconds=duration_seconds,
        )
        return GeneratedMusic(
            audio_bytes=mp3_bytes,
            ext=AUDIO_EXT,
            duration_seconds=dur_s,
            size_bytes=len(mp3_bytes),
            model="minimal-underscore-v3",
            generation_id=f"synth-{uuid4().hex[:12]}",
            extra_meta={
                "fallback_from": "minimax_music",
                "fallback_reason": str(exc),
                **synth_meta,
            },
        )
    if not result.audio_url:
        raise LLMError("MiniMax music generation returned no audio URL")
    await record_media_usage({"music_pieces": 1.0})

    async with httpx.AsyncClient(timeout=120) as client:
        dl = await client.get(result.audio_url)
        dl.raise_for_status()
        audio_bytes = dl.content

    duration_seconds_measured = (
        int(result.duration_ms // 1000) if result.duration_ms is not None else None
    )
    size = result.size_bytes if result.size_bytes else len(audio_bytes)
    logger.info(
        "music_generated",
        model=model,
        duration_seconds=duration_seconds_measured,
        size_bytes=size,
        generation_id=result.generation_id,
    )
    return GeneratedMusic(
        audio_bytes=audio_bytes,
        ext=AUDIO_EXT,
        duration_seconds=duration_seconds_measured,
        size_bytes=size,
        model=model,
        generation_id=result.generation_id,
    )


class MusicInUseError(Exception):
    """Raised when deleting a music piece still referenced by clips."""

    def __init__(self, music_id: UUID, count: int) -> None:
        self.music_id = music_id
        self.count = count
        super().__init__(f"Music {music_id} is referenced by {count} clip(s)")


_ARC_90S_SECTIONS: list[CuratedMusicSectionSpec] = [
    {
        "name": "intro",
        "label": "Intro",
        "label_zh": "铺垫起势",
        "start_ratio": 0.0,
        "end_ratio": 0.16,
        "energy": "calm",
        "voice_friendly": True,
    },
    {
        "name": "groove",
        "label": "Groove",
        "label_zh": "稳定律动",
        "start_ratio": 0.16,
        "end_ratio": 0.50,
        "energy": "medium",
        "voice_friendly": True,
    },
    {
        "name": "drop",
        "label": "Drop",
        "label_zh": "高潮爆点",
        "start_ratio": 0.50,
        "end_ratio": 0.80,
        "energy": "energetic",
        "voice_friendly": False,
    },
    {
        "name": "outro",
        "label": "Outro",
        "label_zh": "自然收尾",
        "start_ratio": 0.80,
        "end_ratio": 1.0,
        "energy": "calm",
        "voice_friendly": True,
    },
]

_SHORT_HOOK_SECTIONS: list[CuratedMusicSectionSpec] = [
    {
        "name": "hook",
        "label": "Hook",
        "label_zh": "瞬时起势",
        "start_ratio": 0.0,
        "end_ratio": 0.20,
        "energy": "medium",
        "voice_friendly": False,
    },
    {
        "name": "peak",
        "label": "Peak",
        "label_zh": "密集卡点",
        "start_ratio": 0.20,
        "end_ratio": 0.85,
        "energy": "energetic",
        "voice_friendly": False,
    },
    {
        "name": "sting",
        "label": "Sting",
        "label_zh": "干脆收拍",
        "start_ratio": 0.85,
        "end_ratio": 1.0,
        "energy": "dramatic",
        "voice_friendly": False,
    },
]


def build_music_sections(
    entry: CuratedMusicEntry, duration_seconds: int | None
) -> list[dict[str, Any]]:
    """Expand curated section specs (exact seconds or normalized ratios) into concrete windows."""
    if not duration_seconds or duration_seconds <= 0:
        return []
    specs = entry.get("section_specs") or (
        _SHORT_HOOK_SECTIONS if entry.get("format_kind") == "short_hook" else _ARC_90S_SECTIONS
    )
    sections: list[dict[str, Any]] = []
    for spec in specs:
        if "start_seconds" in spec and "end_seconds" in spec:
            start = round(max(0.0, min(float(duration_seconds), float(spec["start_seconds"]))), 1)
            end = round(max(0.0, min(float(duration_seconds), float(spec["end_seconds"]))), 1)
        else:
            start = round(duration_seconds * float(spec.get("start_ratio", 0.0)), 1)
            end = round(duration_seconds * float(spec.get("end_ratio", 1.0)), 1)
        if end <= start:
            continue
        item: dict[str, Any] = {
            "name": spec["name"],
            "label": spec["label"],
            "label_zh": spec["label_zh"],
            "start_seconds": start,
            "end_seconds": end,
            "energy": spec["energy"],
            "voice_friendly": bool(spec["voice_friendly"]),
            "recommended": bool(spec.get("recommended", False)),
        }
        if spec.get("note"):
            item["note"] = spec["note"]
        if spec.get("note_zh"):
            item["note_zh"] = spec["note_zh"]
        sections.append(item)
    return sections


_TEXTURE_FAMILY_BY_MOOD: dict[str, str] = {
    entry["mood"]: entry["texture_family"] for entry in CURATED_MUSIC_CATALOG
}

RETIRED_CURATED_MOODS: frozenset[str] = frozenset(
    {
        "holiday-jingle-joy",
        "holiday-nutcracker-doorstep",
        "holiday-market-waltz",
        "holiday-carol-rush",
    }
)

# Backwards-compatible alias for scripts/tests importing the curated catalog.
MUSIC3_CURATED_CATALOG = CURATED_MUSIC_CATALOG


def default_music_id(mood: str) -> UUID:
    """Deterministic UUID for a v2 curated platform BGM track (stable across runs)."""
    return uuid5(NAMESPACE_DNS, f"rookie:v2:music:{mood}")


async def list_music(db: AsyncSession, user_id: UUID | None = None) -> list[Music]:
    """List visible music pieces (public/platform + caller's own, excluding archived)."""
    public_clause = or_(Music.is_public.is_(True), Music.scope == "platform")
    owner_clause = (
        or_(public_clause, Music.generated_by_user_id == user_id)
        if user_id is not None
        else public_clause
    )
    where_clause = and_(Music.status != "archived", owner_clause)
    result = await db.execute(
        select(Music).where(where_clause).order_by(Music.created_at.desc())
    )
    return list(result.scalars().all())


async def search_music_library(
    db: AsyncSession,
    *,
    owner_id: UUID | None = None,
    mood: str | None = None,
    tags: list[str] | None = None,
    query: str | None = None,
    genre: str | None = None,
    energy: str | None = None,
    bpm_min: int | None = None,
    bpm_max: int | None = None,
    instrumental_only: bool = True,
    voice_friendly: bool | None = None,
    texture_family: str | None = None,
    exclude_recent_ids: Sequence[UUID] = (),
    ids=(),
    limit: int = 20,
    platform_catalog: bool = False,
) -> list[Music]:
    """Multi-facet acoustic search over the permanent music library."""
    from app.catalog.audio_search import search_audio
    return await search_audio(
        db,
        Music,
        owner_id,
        query=query,
        ids=ids,
        limit=limit,
        mood=mood,
        tags=tags,
        genre=genre,
        energy=energy,
        bpm_min=bpm_min,
        bpm_max=bpm_max,
        instrumental_only=instrumental_only,
        platform_catalog=platform_catalog,
        voice_friendly=voice_friendly,
        texture_family=texture_family,
        exclude_recent_ids=exclude_recent_ids,
    )


async def increment_music_use_count(db: AsyncSession, music_id: UUID) -> None:
    """Increment ``use_count`` on a library music row when attached to a composition."""
    row = await db.get(Music, music_id)
    if row is not None:
        row.use_count = int(row.use_count or 0) + 1
        await db.flush()


async def get_music(db: AsyncSession, music_id: UUID) -> Music | None:
    """Get a music piece by id."""
    return await db.get(Music, music_id)


async def get_music_by_mood(db: AsyncSession, mood: str) -> Music | None:
    """Get the first music piece matching a mood key (mood is non-unique)."""
    result = await db.execute(
        select(Music)
        .where(Music.mood == mood)
        .order_by(Music.is_favorite.desc(), Music.created_at.asc())
        .limit(1)
    )
    return result.scalars().first()


async def resolve_bed_track(
    db: AsyncSession, project: Any, requested: str | None
) -> Music | None:
    """The new video chain's music-bed resolution (音频三态, VIDEO_PROJECT
    §15): an explicit ``off`` is terminal (never re-opened by a default);
    absent a choice the persona skin's ``musicId``/``musicMood`` leads, then
    the curated Tech House default. ``None`` = no bed.
    """
    if requested == "off":
        return None
    from app.memory.brand import resolve_music_ref  # deferred: memory edge
    from app.platform.project_context import resolve_persona  # deferred: cycle

    persona = await resolve_persona(db, project)  # None-safe
    brand_ref: Any = None
    if persona is not None:
        block = persona.brand or {}
        brand_ref = block.get("musicId") or block.get("musicMood")
    for ref in (brand_ref, "clean-signal-pulse", "sunlit-city-groove"):
        if not ref:
            continue
        track = await resolve_music_ref(db, ref)
        if track is not None and (
            track.is_public or track.generated_by_user_id == project.user_id
        ):
            return track
    available = await list_music(db, user_id=project.user_id)
    return available[0] if available else None


async def create_music_from_generation(
    db: AsyncSession,
    *,
    prompt: str,
    generated: GeneratedMusic,
    mood: str | None = None,
    title: str | None = None,
    user_id: UUID | None = None,
    license: str | None = None,
    source_url: str | None = None,
    attribution: str | None = None,
    is_public: bool = True,
    tags: list[str] | None = None,
    compatible_styles: list[str] | None = None,
    scope: str | None = None,
    status: str | None = None,
    instrumental: bool = True,
    is_favorite: bool = False,
) -> Music:
    """Persist generated audio to object storage and create the DB row.

    Multiple tracks may share the same ``mood``; pieces are addressed by ``id``.
    """
    music_id = uuid4()
    base_mood = (mood or f"custom-{music_id.hex[:8]}").strip().lower()[:50]
    title = title or _default_title(prompt, base_mood)
    eff_scope = scope or ("platform" if user_id is None else "user")
    eff_status = status or ("curated" if eff_scope == "platform" else "ready")

    from app.tools.music.beats import analyze_audio_profile, analyze_beat_grid

    meta: dict[str, Any] = {
        **(generated.extra_meta or {}),
        "content_sha256": hashlib.sha256(generated.audio_bytes).hexdigest(),
        "audio_profile": await asyncio.to_thread(analyze_audio_profile, generated.audio_bytes),
    }
    file_path, size_bytes = await persist_music(music_id, generated, owner_id=user_id)
    detected_bpm: int | None = None
    try:
        ref_bpm = meta.get("reference_bpm") or meta.get("bpm")
        grid = analyze_beat_grid(
            generated.audio_bytes,
            reference_bpm=float(ref_bpm) if ref_bpm is not None else None,
        )
        if grid is not None:
            meta["beat_grid"] = grid
            meta.pop("bpm", None)
            meta.pop("beats", None)
            meta.pop("origin", None)
            detected_bpm = round(grid["bpm"])
    except Exception as e:  # noqa: BLE001 — analysis is best-effort
        logger.warning("beat_grid_birth_failed", music_id=str(music_id), error=str(e))
    if not meta.get("waveform_peaks"):
        peaks = compute_waveform_peaks(generated.audio_bytes)
        if peaks:
            meta["waveform_peaks"] = peaks

    lufs = measure_audio_lufs(generated.audio_bytes)
    duration_seconds = generated.duration_seconds
    if duration_seconds is None:
        try:
            duration_seconds = probe_music_duration_seconds(generated.audio_bytes)
        except Exception:  # noqa: BLE001
            duration_seconds = None

    clean_tags = [str(t).strip().lower() for t in (tags or []) if str(t).strip()]
    clean_styles = [str(s).strip() for s in (compatible_styles or []) if str(s).strip()]
    search_text = " ".join(
        part
        for part in [title, base_mood, *clean_tags, *clean_styles]
        if part
    )
    music = Music(
        id=music_id,
        mood=base_mood,
        title=title,
        ext=generated.ext,
        file_path=file_path,
        size_bytes=size_bytes,
        duration_seconds=duration_seconds,
        bpm=detected_bpm,
        prompt=prompt,
        model=generated.model,
        generation_id=generated.generation_id,
        license=license,
        source_url=source_url,
        attribution=attribution,
        is_public=is_public,
        generated_by_user_id=user_id,
        scope=eff_scope,
        status=eff_status,
        tags=clean_tags,
        compatible_styles=clean_styles,
        instrumental=instrumental,
        lufs=lufs,
        use_count=0,
        is_favorite=is_favorite,
        search_text=search_text,
        meta=meta,
    )
    db.add(music)
    await db.commit()
    await db.refresh(music)
    logger.info(
        "music_created",
        music_id=str(music_id),
        mood=base_mood,
        scope=eff_scope,
        lufs=lufs,
        user_id=str(user_id),
    )
    return music


async def update_music_metadata(
    db: AsyncSession,
    music_id: UUID,
    *,
    title: str | None = None,
    license: str | None = None,
    source_url: str | None = None,
    attribution: str | None = None,
    is_public: bool | None = None,
) -> Music | None:
    """Update editable metadata fields; returns None if the piece doesn't exist."""
    music = await db.get(Music, music_id)
    if music is None:
        return None
    if title is not None:
        music.title = title
    if license is not None:
        music.license = license
    if source_url is not None:
        music.source_url = source_url
    if attribution is not None:
        music.attribution = attribution
    if is_public is not None:
        music.is_public = is_public
    await db.commit()
    await db.refresh(music)
    return music


async def is_music_in_use(db: AsyncSession, music_id: UUID) -> int:
    """Count clip outputs whose render_spec.music references this piece.

    Portable Python-side scan (works on both Postgres and the SQLite test DB).
    On Postgres this could be a single JSONB-containment query; the library is
    small enough that the scan is fine and keeps tests dialect-agnostic.
    """
    target = str(music_id)
    result = await db.execute(
        select(Output.render_spec).where(Output.render_spec.isnot(None))
    )
    count = 0
    for (spec,) in result.all():
        if not isinstance(spec, dict):
            continue
        music = spec.get("music")
        if not isinstance(music, dict):
            continue
        if music.get("music_id") == target:
            count += 1
    return count


async def delete_music(db: AsyncSession, music_id: UUID) -> Music | None:
    """Delete a music piece's DB row and object storage file.

    Raises ``MusicInUseError`` (→ 409) if any clip references it. Returns the
    deleted row (for response shaping) or None if the piece doesn't exist.
    """
    music = await db.get(Music, music_id)
    if music is None:
        return None
    in_use = await is_music_in_use(db, music_id)
    if in_use > 0:
        raise MusicInUseError(music_id, in_use)
    await delete(music.file_path)
    await db.delete(music)
    await db.commit()
    logger.info("music_deleted", music_id=str(music_id), mood=music.mood)
    return music


async def seed_default_music(db: AsyncSession) -> list[Music]:
    """Reconcile imported Music 3.0 catalog recordings with their database rows."""
    from app.tools.music.beats import analyze_audio_profile, analyze_beat_grid

    created: list[Music] = []
    changed = False
    # Permanently delete retired holiday/seasonal tracks (DB row + audio/stem objects; never archive).
    for retired_mood in RETIRED_CURATED_MOODS:
        retired_row = await get_music_by_mood(db, retired_mood)
        if retired_row is not None:
            keys_to_delete: list[str] = []
            if retired_row.file_path:
                keys_to_delete.append(retired_row.file_path)
            stems_meta = (retired_row.meta or {}).get("stems") if isinstance(retired_row.meta, dict) else None
            if isinstance(stems_meta, dict):
                for stem_val in stems_meta.values():
                    stem_key = stem_val.get("storage_key") if isinstance(stem_val, dict) else stem_val
                    if isinstance(stem_key, str) and stem_key.strip():
                        keys_to_delete.append(stem_key.strip())
            for storage_key in keys_to_delete:
                try:
                    await delete(storage_key)
                except Exception as exc:  # noqa: BLE001 — missing object must not block DB cleanup
                    logger.warning(
                        "retired_music_object_delete_failed",
                        mood=retired_mood,
                        key=storage_key,
                        error=str(exc),
                    )
            await db.delete(retired_row)
            changed = True
            logger.info("retired_music_permanently_deleted", music_id=str(retired_row.id), mood=retired_mood)
    for entry in CURATED_MUSIC_CATALOG:
        mood = entry["mood"]
        row = await get_music_by_mood(db, mood)
        music_id = row.id if row is not None else default_music_id(mood)
        key = row.file_path if row is not None else music_file_path(music_id)
        if row is None:
            try:
                object_exists = await exists(key)
            except Exception as e:  # noqa: BLE001 — storage unreachable at startup
                logger.error("curated_music_check_failed", mood=mood, error=str(e))
                continue
            if not object_exists:
                logger.warning("curated_music_missing_object", mood=mood, key=key)
                continue

        meta = dict((row.meta or {}) if row is not None else {})
        expected_digest = meta.get("content_sha256")
        existing_grid = meta.get("beat_grid")
        stale_grid = (
            not isinstance(existing_grid, dict)
            or not existing_grid.get("beats")
            or existing_grid.get("analyzer_version") != CURRENT_MUSIC_ANALYSIS_VERSION
        )
        needs_bytes = (
            row is None
            or not expected_digest
            or row.duration_seconds is None
            or not row.size_bytes
            or row.lufs is None
            or "audio_profile" not in meta
            or stale_grid
            or not meta.get("waveform_peaks")
        )
        data: bytes | None = None
        duration_seconds: int | None = None
        if needs_bytes:
            try:
                data = await read(key)
                actual_digest = hashlib.sha256(data).hexdigest()
                duration_seconds = probe_music_duration_seconds(data)
            except Exception as e:  # noqa: BLE001 — per-piece startup degradation
                logger.warning("curated_music_probe_failed", mood=mood, error=str(e))
                continue
            if expected_digest is not None and actual_digest != expected_digest:
                logger.error(
                    "curated_music_digest_mismatch",
                    mood=mood,
                    expected=expected_digest,
                    actual=actual_digest,
                )
                continue
            meta["content_sha256"] = actual_digest
            if "audio_profile" not in meta:
                meta["audio_profile"] = await asyncio.to_thread(analyze_audio_profile, data)
            if stale_grid:
                try:
                    grid = analyze_beat_grid(data, reference_bpm=entry["reference_bpm"])
                except Exception as e:  # noqa: BLE001 — analysis is best-effort
                    logger.warning("curated_beat_grid_failed", mood=mood, error=str(e))
                else:
                    if grid is not None:
                        meta["beat_grid"] = grid
            if not meta.get("waveform_peaks"):
                peaks = compute_waveform_peaks(data)
                if peaks:
                    meta["waveform_peaks"] = peaks

        # Single source of truth: remove stale top-level beat grid copies if present.
        for stale_key in ("bpm", "beats", "origin"):
            meta.pop(stale_key, None)

        effective_duration = duration_seconds if duration_seconds is not None else (row.duration_seconds if row is not None else None)
        sections = build_music_sections(entry, effective_duration)
        stem_manifest = entry.get("stem_manifest")
        if isinstance(stem_manifest, dict) and stem_manifest:
            existing_stems = meta.get("stems") if isinstance(meta.get("stems"), dict) else {}
            if len(existing_stems) < len(stem_manifest) or not meta.get("stems_available"):
                verified_stems: dict[str, dict[str, Any]] = {}
                for s_name, s_info in stem_manifest.items():
                    s_key = s_info.get("storage_key") if isinstance(s_info, dict) else None
                    if not s_key:
                        continue
                    try:
                        if await exists(s_key):
                            verified_stems[s_name] = dict(s_info)
                    except Exception as exc:  # noqa: BLE001 — degrade gracefully if storage fails
                        logger.warning("curated_stem_check_failed", mood=mood, stem=s_name, error=str(exc))
                if len(verified_stems) >= 3:
                    meta["stems"] = verified_stems
                    meta["stems_available"] = True

        meta.update({
            "title_zh": entry["title_zh"],
            "category": entry["category"],
            "format_kind": entry["format_kind"],
            "author": entry["author"],
            "style": entry["style"],
            "reference_bpm": entry["reference_bpm"],
            "keyscale": entry.get("keyscale") or "",
            "texture_family": entry["texture_family"],
            "voice_friendly": entry["voice_friendly"],
            "original_filename": entry["original_filename"],
            "provenance": entry["provenance"],
            "generation_prompt": entry["generation_prompt"],
            "sections": sections,
        })
        grid_meta = meta.get("beat_grid")
        resolved_bpm = (
            round(grid_meta["bpm"])
            if isinstance(grid_meta, dict) and grid_meta.get("bpm")
            else entry["reference_bpm"]
        )
        lufs_val = measure_audio_lufs(data) if data is not None else (row.lufs if row is not None else None)
        search_text = " ".join(
            part
            for part in [
                entry["title"],
                entry["title_zh"],
                entry["mood"],
                entry["category"],
                entry["texture_family"],
                entry["style"],
                entry["energy"],
                entry["format_kind"],
                entry["summary"],
                *entry["tags"],
                *entry["use_for"],
                *entry["compatible_styles"],
            ]
            if part
        )
        discovery: dict[str, Any] = {
            "genre": entry["style"].lower(),
            "energy": entry["energy"],
            "bpm": resolved_bpm,
            "summary": entry["summary"],
            "tags": list(entry["tags"]),
            "compatible_styles": list(entry["compatible_styles"]),
            "use_for": list(entry["use_for"]),
            "avoid": list(entry["avoid"]),
            "search_text": search_text,
        }
        if row is None:
            if data is None or duration_seconds is None:
                raise RuntimeError(f"curated music {mood} was not probed")
            row = Music(
                id=music_id,
                mood=mood,
                title=entry["title"],
                ext=AUDIO_EXT,
                file_path=key,
                size_bytes=len(data),
                duration_seconds=duration_seconds,
                prompt=entry["generation_prompt"],
                model=ACE_STEP_MODEL,
                generation_id=None,
                license=entry["license"],
                source_url=entry["source_url"],
                attribution=entry["attribution"],
                is_public=True,
                generated_by_user_id=None,
                scope="platform",
                status="curated",
                instrumental=True,
                lufs=lufs_val,
                meta=meta,
                **discovery,
            )
            db.add(row)
            created.append(row)
            changed = True
            continue

        updates: dict[str, Any] = {
            "title": entry["title"],
            "ext": AUDIO_EXT,
            "prompt": entry["generation_prompt"],
            "model": ACE_STEP_MODEL,
            "generation_id": None,
            "license": entry["license"],
            "source_url": entry["source_url"],
            "attribution": entry["attribution"],
            "is_public": True,
            "generated_by_user_id": None,
            "scope": "platform",
            "status": "curated",
            "instrumental": True,
            "meta": meta,
            **discovery,
        }
        if lufs_val is not None:
            updates["lufs"] = lufs_val
        if data is not None:
            updates["size_bytes"] = len(data)
            updates["duration_seconds"] = duration_seconds
        for field, value in updates.items():
            if getattr(row, field) != value:
                setattr(row, field, value)
                changed = True

    if changed:
        await db.commit()
        for row in created:
            await db.refresh(row)
        logger.info("curated_music_reconciled", created=len(created))
    return created


def _default_title(prompt: str, mood: str) -> str:
    """Best-effort title for a generated piece from its prompt/mood."""
    stripped = prompt.strip().splitlines()[0] if prompt.strip() else mood
    return stripped[:80] if stripped else mood


__all__ = [
    "AUDIO_EXT",
    "CURRENT_MUSIC_ANALYSIS_VERSION",
    "CURATED_MUSIC_CATALOG",
    "MUSIC3_CURATED_CATALOG",
    "CuratedMusicAudio",
    "CuratedMusicEntry",
    "CuratedMusicSectionSpec",
    "MusicInUseError",
    "USER_MODEL",
    "build_music_sections",
    "compute_waveform_peaks",
    "create_music_from_generation",
    "default_music_id",
    "delete_music",
    "generate_music",
    "get_music",
    "get_music_by_mood",
    "increment_music_use_count",
    "is_music_in_use",
    "list_music",
    "measure_audio_lufs",
    "probe_music_duration_seconds",
    "resolve_bed_track",
    "search_music_library",
    "seed_default_music",
    "update_music_metadata",
]
