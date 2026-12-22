"""Analyze and ingest a licensed WAV or MP3 recording into permanent object storage."""

import hashlib
import json
from pathlib import Path
from typing import Any, Literal

import structlog
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.catalog import Energy
from app.tools.music.loudness import measure_audio_acoustics

logger = structlog.get_logger()

_SOUND_EFFECT_ACOUSTIC_COLUMNS = (
    "waveform_peaks",
    "duration_ms",
    "peak_offset_ms",
    "lufs",
    "content_sha256",
)

_FOLEY_MATERIAL_BY_SLUG: dict[str, str] = {
    # paper_ink (5)
    "foley_page_turn": "paper_ink",
    "foley_sketch_leaf": "paper_ink",
    "foley_paper_crumple": "paper_ink",
    "foley_pencil_mark": "paper_ink",
    "foley_sheet_pull": "paper_ink",
    # mechanical (14)
    "foley_switch": "mechanical",
    "foley_mouse_down": "mechanical",
    "foley_cherry_key": "mechanical",
    "foley_url_typing": "mechanical",
    "foley_typing_roll": "mechanical",
    "foley_switch_confirm": "mechanical",
    "foley_unplug": "mechanical",
    "foley_olympus_shutter": "mechanical",
    "foley_latch_seat": "mechanical",
    "foley_key_unlock": "mechanical",
    "foley_spring_return": "mechanical",
    "foley_rail_scrape": "mechanical",
    "foley_zip_pull": "mechanical",
    "foley_phone_buzz": "mechanical",
    # acoustic_object (14)
    "foley_metal": "acoustic_object",
    "foley_steel": "acoustic_object",
    "foley_box_open": "acoustic_object",
    "foley_surface_tap": "acoustic_object",
    "foley_finger_snap": "acoustic_object",
    "foley_djembe_hit": "acoustic_object",
    "foley_gong_ring": "acoustic_object",
    "foley_glass_tick": "acoustic_object",
    "foley_small_bell": "acoustic_object",
    "foley_slam_stop": "acoustic_object",
    "foley_door_close": "acoustic_object",
    "foley_pot_knock": "acoustic_object",
    "foley_bottle_rattle": "acoustic_object",
    "foley_wood_knock": "acoustic_object",
    # room_ambience (3)
    "foley_clock_room": "room_ambience",
    "foley_machine_cycle": "room_ambience",
    "foley_turntable_bed": "room_ambience",
}


class Recording(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    slug: str = Field(pattern=r"^[a-z0-9][a-z0-9_-]{0,119}$")
    file: str
    name: str = Field(min_length=1, max_length=160)
    name_zh: str | None = None
    domain: Literal["interface", "video"] = "video"
    category: str
    subcategory: str | None = None
    moods: list[str]
    energy: Energy
    summary: str = Field(min_length=1, max_length=280)
    use_for: list[str]
    avoid: list[str]
    tags: list[str] = Field(default_factory=list)
    compatible_styles: list[str] = Field(default_factory=list)
    sync_cue: Literal["onset", "energy_peak", "end_peak"] = "energy_peak"
    mix_hint: str | None = Field(default=None, max_length=280)
    license: str = Field(min_length=1, max_length=100)
    source_provider: str = "curated"
    source_url: str | None = None
    attribution: str | None = None


def foley_material(entry: Recording) -> str:
    """Classify a Foley recording into its physical material family."""
    if entry.slug in _FOLEY_MATERIAL_BY_SLUG:
        return _FOLEY_MATERIAL_BY_SLUG[entry.slug]
    if entry.category == "ambience":
        return "room_ambience"
    if entry.category in {"type", "toggle", "tap", "select", "drag"}:
        return "mechanical"
    return "acoustic_object"


def _enrich_foley_entry(entry: Recording) -> Recording:
    material = foley_material(entry)
    tags = list(dict.fromkeys([*entry.tags, "foley", material]))
    return entry.model_copy(update={"tags": tags})


def analyze_audio(data: bytes) -> dict[str, Any]:
    """Measure BS.1770-4 loudness and short-transient acoustics via the shared module."""
    return measure_audio_acoustics(data)


def read_recording(entry: Recording, directory: Path) -> tuple[str, bytes]:
    path = (directory / entry.file).resolve()
    path.relative_to(directory.resolve())
    ext = path.suffix.lower().lstrip(".")
    if ext not in {"wav", "mp3"}:
        raise ValueError("Expected a WAV or MP3 file")
    return ext, path.read_bytes()


async def ingest_recording(db, entry: Recording, directory: Path, *, owner_id=None):
    from app.catalog.sync import search_document
    from app.models.tables import SoundEffect
    from app.providers import storage

    ext, data = read_recording(entry, directory)
    facts = analyze_audio(data)
    await db.execute(
        select(func.pg_advisory_xact_lock(func.hashtextextended("sfx/" + entry.slug, 0)))
    )
    row = await db.scalar(select(SoundEffect).where(SoundEffect.slug == entry.slug))
    if row and (
        row.owner_id != owner_id
        or row.engine_kind != "sample"
        or row.content_sha256 != facts["content_sha256"]
        or row.ext != ext
    ):
        raise ValueError("This slug already identifies a different asset")
    key = f"sfx/{entry.slug}.{ext}"
    if await storage.exists(key):
        if hashlib.sha256(await storage.read(key)).hexdigest() != facts["content_sha256"]:
            raise ValueError("Stored bytes do not match this immutable slug")
    else:
        await storage.save(key, data, "audio/wav" if ext == "wav" else "audio/mpeg")
    column_facts = {k: facts[k] for k in _SOUND_EFFECT_ACOUSTIC_COLUMNS}
    fields = {
        **entry.model_dump(exclude={"file"}),
        **column_facts,
        "storage_key": key,
        "ext": ext,
        "size_bytes": len(data),
    }
    fields["search_text"] = search_document(fields)
    if row is None:
        row = SoundEffect(
            engine_kind="sample",
            owner_id=owner_id,
            scope="user" if owner_id else "platform",
            status="ready" if owner_id else "curated",
            **fields,
        )
        db.add(row)
    else:
        for k, v in fields.items():
            setattr(row, k, v)
    await db.flush()
    return row


async def sync_curated_foley(
    db: AsyncSession, manifest_path: Path | None = None
) -> int:
    """Idempotently sync local CC0 Foley WAV recordings into object storage and DB."""
    from app.catalog.sync import search_document
    from app.models.tables import SoundEffect
    from app.providers import storage

    path = manifest_path or (Path(__file__).resolve().parents[2] / "assets/sfx/manifest.json")
    if not path.is_file():
        logger.warning("curated_foley_manifest_missing", path=str(path))
        return 0
    try:
        raw_entries = json.loads(path.read_text(encoding="utf-8"))
    except Exception as exc:  # noqa: BLE001
        logger.warning("curated_foley_manifest_invalid", path=str(path), error=str(exc))
        return 0
    if not isinstance(raw_entries, list):
        logger.warning("curated_foley_manifest_not_list", path=str(path))
        return 0

    directory = path.parent
    ingested = 0
    for raw in raw_entries:
        try:
            entry = _enrich_foley_entry(Recording.model_validate(raw))
            local_file = (directory / entry.file).resolve()
            local_file.relative_to(directory.resolve())
            if not local_file.is_file():
                logger.warning("curated_foley_file_missing", slug=entry.slug, file=entry.file)
                continue
            local_sha256 = hashlib.sha256(local_file.read_bytes()).hexdigest()
            row = await db.scalar(select(SoundEffect).where(SoundEffect.slug == entry.slug))
            if (
                row is not None
                and row.engine_kind == "sample"
                and row.content_sha256 == local_sha256
                and row.storage_key
                and await storage.exists(row.storage_key)
            ):
                # Fast-path: bytes already verified and stored; only refresh discovery fields.
                discovery = entry.model_dump(exclude={"file"})
                discovery["search_text"] = search_document(
                    {
                        **discovery,
                        "duration_ms": row.duration_ms,
                        "peak_offset_ms": row.peak_offset_ms,
                    }
                )
                changed = False
                for k, v in discovery.items():
                    if getattr(row, k) != v:
                        setattr(row, k, v)
                        changed = True
                if changed:
                    await db.flush()
                continue
            await ingest_recording(db, entry, directory)
            ingested += 1
        except Exception as exc:  # noqa: BLE001
            slug = raw.get("slug") if isinstance(raw, dict) else None
            logger.warning("curated_foley_entry_failed", slug=slug, error=str(exc))
    if ingested:
        logger.info("curated_foley_synced", ingested=ingested, total=len(raw_entries))
    return ingested
