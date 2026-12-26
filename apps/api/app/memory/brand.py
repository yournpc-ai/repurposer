"""Music-library lookup shared with ordinary Composition audio preparation."""

from typing import Any
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.tables import Music
from app.pipeline.music import CURATED_MUSIC_CATALOG, get_music, get_music_by_mood

PERSONA_CRAFT_KEYS = ("aspect", "fillMode", "captionEnabled")

_LIBRARY_MOODS = {entry["mood"] for entry in CURATED_MUSIC_CATALOG}
_MOOD_SYNONYMS = {
    "city-pop": "sunlit-city-groove",
    "city pop": "sunlit-city-groove",
    "travel": "sunlit-city-groove",
    "vlog": "sunlit-city-groove",
    "lofi": "sunlit-nylon-acoustic",
    "lo-fi": "sunlit-nylon-acoustic",
    "acoustic": "sunlit-nylon-acoustic",
    "cafe": "sunlit-nylon-acoustic",
    "ambient": "horizon-warm-ambient",
    "night": "velvet-rhodes-study",
    "piano": "felt-piano-soliloquy",
    "cinematic": "cinema-strings-rise",
    "funk": "crisp-indie-funk",
    "swiss": "dry-studio-groove",
    "electronic": "sculptural-modular-idm",
    "tech house": "sculptural-modular-idm",
    "tech-house": "sculptural-modular-idm",
    "showreel": "sculptural-modular-idm",
    "dark": "brutalist-dark-pulse",
    "energetic": "flagship-live-drive",
    "corporate": "clean-signal-pulse",
    "professional": "clean-signal-pulse",
    "business": "clean-signal-pulse",
    "saas": "clean-signal-pulse",
    "manifesto": "clean-signal-pulse",
    "editorial": "curious-pizzicato-pulse",
    "calm": "velvet-rhodes-study",
    "east": "modern-ink-air",
    "zen": "modern-ink-air",
    "percussion": "snap-stomp-drive",
    "tension": "low-strings-undercurrent",
    # Legacy v1 mood aliases for graceful brand/persona resolution:
    "vlog-nagoya-citypop": "sunlit-city-groove",
    "vlog-cafe-acoustic": "sunlit-nylon-acoustic",
    "vlog-night-rail": "horizon-warm-ambient",
    "vlog-golden-cinema": "felt-piano-soliloquy",
    "craft-swiss-funk": "dry-studio-groove",
    "craft-tech-arpeggio": "sculptural-modular-idm",
    "craft-dark-impact": "brutalist-dark-pulse",
    "promo-keynote-percussion": "clean-signal-pulse",
    "promo-editorial-truth": "clean-signal-pulse",
    "promo-hybrid-anthem": "cinema-strings-rise",
    "hook-launch-22s": "snap-stomp-drive",
    "hook-showreel-15s": "sculptural-modular-idm",
    "launch-band-drive": "flagship-live-drive",
    "launch-funk-punch": "crisp-indie-funk",
    "editorial-neo-ink": "modern-ink-air",
    "explainer-vox-pluck": "felt-piano-soliloquy",
    "explainer-minimal-rhodes": "velvet-rhodes-study",
    "explainer-science-curiosity": "curious-pizzicato-pulse",
    "explainer-doc-tension": "low-strings-undercurrent",
}


def normalize_mood(mood: str | None) -> str | None:
    if not isinstance(mood, str):
        return None
    key = mood.strip().lower()
    if key in _LIBRARY_MOODS:
        return key
    return _MOOD_SYNONYMS.get(key) or _MOOD_SYNONYMS.get(mood.strip())


async def resolve_music_ref(db: AsyncSession, ref: Any) -> Music | None:
    """Resolve a library UUID or one of the catalog's existing mood names."""
    if not isinstance(ref, str) or not ref.strip():
        return None
    ref = ref.strip()
    if ref.lower() == "none":
        return None
    try:
        return await get_music(db, UUID(ref))
    except ValueError:
        pass
    key = normalize_mood(ref)
    return await get_music_by_mood(db, key) if key is not None else None
