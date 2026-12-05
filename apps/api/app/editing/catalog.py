"""Unified two-level catalog metadata for Sound Recipes and Voices.

Static registry (zero SQL tables). Discovery and decision metadata (name, desc,
domain, category, use_for, avoid) MUST NEVER enter content_digest or audio spec
hashes so refining model-facing copy never invalidates caches.
"""

from __future__ import annotations

import hashlib
import json
import math
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

SOUND_ENGINE_NAME = "repurposer-sound-engine"
SOUND_MIRROR = json.loads((Path(__file__).parents[1] / "catalog" / "sound_engine_catalog.json").read_bytes())
SOUND_ENGINE_VERSION = SOUND_MIRROR["engine_version"]
SOUND_RECIPE_CATALOG = SOUND_MIRROR["recipes"]
SOUND_ACOUSTICS = SOUND_MIRROR["acoustics"]
TUNE_SCHEMA = SOUND_MIRROR["tune_schema"]
SOUND_SAMPLE_RATE = 48000
SOUND_CHANNELS = 2
DEFAULT_SOUND_SEED = 1248

SoundRecipeId = Literal[*SOUND_RECIPE_CATALOG]


def _tune_field(key: str):
    axis = TUNE_SCHEMA[key]
    return Field(default=None, ge=axis["min"], le=axis["max"], description=axis["description"])


class SoundTuneArgs(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    pitch_st: float | None = _tune_field("pitch_st")
    tone_pct: float | None = _tune_field("tone_pct")
    length_scale: float | None = _tune_field("length_scale")
    space_pct: float | None = _tune_field("space_pct")
    punch_pct: float | None = _tune_field("punch_pct")
    variation_pct: float | None = _tune_field("variation_pct")
    volume_db: float | None = _tune_field("volume_db")


VOICE_CATALOG: tuple[dict[str, Any], ...] = (
    {
        "voice_id": "presenter_male",
        "languages": ("en", "zh", "fr", "de", "es", "it"),
        "style": "Clear neutral presenter (default multilingual male)",
    },
    {
        "voice_id": "English_Trustworthy_Man",
        "languages": ("en",),
        "style": "Authoritative, warm trustworthy US English male (institutional / tech founder)",
    },
    {
        "voice_id": "English_Graceful_Lady",
        "languages": ("en",),
        "style": "Refined British English female (academic / executive / European brand)",
    },
    {
        "voice_id": "English_Gentle-voiced_man",
        "languages": ("en",),
        "style": "Composed, resonant US English male (thoughtful explainer / advisory)",
    },
    {
        "voice_id": "Chinese (Mandarin)_Reliable_Executive",
        "languages": ("zh",),
        "style": "Composed authoritative Mandarin male executive (沉稳高管)",
    },
    {
        "voice_id": "Chinese (Mandarin)_News_Anchor",
        "languages": ("zh",),
        "style": "Crisp professional Mandarin female anchor (新闻女声)",
    },
    {
        "voice_id": "Chinese (Mandarin)_Male_Announcer",
        "languages": ("zh",),
        "style": "Resonant authoritative Mandarin male announcer (播报男声)",
    },
    {
        "voice_id": "French_FemaleAnchor",
        "languages": ("fr",),
        "style": "Mature professional French female anchor",
    },
    {
        "voice_id": "German_FriendlyMan",
        "languages": ("de",),
        "style": "Sincere poised German male presenter",
    },
    {
        "voice_id": "Spanish_RationalMan",
        "languages": ("es",),
        "style": "Measured rational Spanish male narrator",
    },
    {
        "voice_id": "Italian_Narrator",
        "languages": ("it",),
        "style": "Composed Italian male narrator",
    },
)

VERIFIED_VOICE_IDS = tuple(v["voice_id"] for v in VOICE_CATALOG)

VoiceId = Literal[
    "presenter_male",
    "English_Trustworthy_Man",
    "English_Graceful_Lady",
    "English_Gentle-voiced_man",
    "Chinese (Mandarin)_Reliable_Executive",
    "Chinese (Mandarin)_News_Anchor",
    "Chinese (Mandarin)_Male_Announcer",
    "French_FemaleAnchor",
    "German_FriendlyMan",
    "Spanish_RationalMan",
    "Italian_Narrator",
]

def normalize_sound_params(recipe_id: str, overrides: dict[str, Any] | None = None) -> dict[str, int | float]:
    recipe = SOUND_RECIPE_CATALOG.get(recipe_id)
    if recipe is None:
        raise ValueError(f"Unknown sound recipe: {recipe_id}")
    specs = recipe["params"]
    overrides = overrides or {}
    unknown = set(overrides) - set(specs)
    if unknown:
        raise ValueError(f"Unknown parameters for {recipe_id}: {', '.join(sorted(unknown))}")
    normalized: dict[str, int | float] = {}
    for key in sorted(specs):
        spec = specs[key]
        raw = overrides.get(key, spec["default"])
        if isinstance(raw, bool) or not isinstance(raw, (int, float)) or not math.isfinite(raw):
            raise ValueError(f"Parameter '{key}' must be a finite number.")
        clamped = max(spec["min"], min(spec["max"], float(raw)))
        step = spec["step"]
        # Match JS Math.round, including ties toward positive infinity.
        scaled = clamped / step if step >= 1 else clamped * 1000
        lower = math.floor(scaled)
        nearest = lower + int(scaled - lower >= 0.5)
        val = nearest * step if step >= 1 else nearest / 1000
        normalized[key] = int(val) if step >= 1 else float(val)
    return normalized


def normalize_sound_tune(overrides: dict[str, Any] | None = None) -> dict[str, float | int]:
    given = overrides or {}
    if set(given) - TUNE_SCHEMA.keys():
        raise ValueError("Unknown tune parameter")
    result = {}
    for key, axis in TUNE_SCHEMA.items():
        value = given.get(key, axis["default"])
        if isinstance(value, bool) or not isinstance(value, (float, int)) or not math.isfinite(value):
            raise ValueError(f"Invalid tune parameter {key}")
        bounded = min(axis["max"], max(axis["min"], value))
        units = bounded * 1_000_000 if key == "length_scale" else bounded / axis["step"]
        floor = math.floor(units)
        nearest = floor + int(units - floor >= 0.5)
        normalized = nearest / 1_000_000 if key == "length_scale" else nearest * axis["step"]
        result[key] = int(normalized) if normalized == int(normalized) else normalized
    return result


def build_sound_spec(
    recipe_id: str,
    params: dict[str, Any] | None = None,
    seed: int | None = None,
    tune: dict[str, Any] | None = None,
) -> dict[str, Any]:
    recipe = SOUND_RECIPE_CATALOG.get(recipe_id)
    if recipe is None:
        raise ValueError(f"Unknown sound recipe: {recipe_id}")
    resolved_seed = DEFAULT_SOUND_SEED if seed is None else seed
    if isinstance(resolved_seed, bool) or not isinstance(resolved_seed, int) or not 0 <= resolved_seed <= 0xFFFFFFFF:
        raise ValueError("Seed must be an integer between 0 and 4294967295.")
    return {
        "channels": SOUND_CHANNELS,
        "engine": SOUND_ENGINE_NAME,
        "engine_version": SOUND_ENGINE_VERSION,
        "params": normalize_sound_params(recipe_id, params),
        "recipe_id": recipe["id"],
        "recipe_version": recipe["version"],
        "sample_rate": SOUND_SAMPLE_RATE,
        "seed": resolved_seed,
        "tune": normalize_sound_tune(tune),
    }


def sound_spec_digest(spec: dict[str, Any]) -> str:
    """Hash synthesis identity only; never includes discovery metadata."""
    canonical = json.dumps(
        {
            "channels": spec["channels"],
            "engine": spec["engine"],
            "engine_version": spec["engine_version"],
            "params": {k: spec["params"][k] for k in sorted(spec["params"])},
            "recipe_id": spec["recipe_id"],
            "recipe_version": spec["recipe_version"],
            "sample_rate": spec["sample_rate"],
            "seed": spec["seed"],
            **({"tune": spec["tune"]} if "tune" in spec else {}),
        },
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    return hashlib.sha256(canonical).hexdigest()


def editor_catalog_guidance() -> dict[str, Any]:
    """Bounded composition style and mixing guidance for the editor."""
    from app.editing.styles import STYLE_PRESET_CATALOG

    return {
        "style_presets": [
            {
                "id": s["id"],
                "name": s["name"],
                "desc": s["desc"],
                "visual_signature": s["visual_signature"],
                "default_transition": s["default_transition"],
                "bgm_mood": s["bgm_mood"],
                "sfx_palette": list(s["sfx_palette"]),
            }
            for s in STYLE_PRESET_CATALOG.values()
        ],
        "mixing_guidelines": {
            "bgm_under_dialogue_db": [-26, -22],
            "sfx_normalized_peak_dbfs": -2.0,
            "sfx_typical_gain_db": [-14, -10],
            "sfx_restraint": "Place SFX only on genuine visual kinetic beats (title entrances, scene cuts, card pops); omit SFX on static stretches.",
        },
        "directing_guidelines": {
            "audio_reuse_first": "Call search_voices and search_music before design_voice or generate_music so saved voiceprints and BGM tracks compound across projects.",
            "narration": "Write a cohesive script and record it with generate_voice and place it with insert_audio.",
        },
    }


def catalog_prompt_index() -> dict[str, Any]:
    """Full registry projection for explicit catalog consumers."""
    from app.editing.text_presets import TEXT_STYLE_PRESET_CATALOG

    return {
        **editor_catalog_guidance(),
        "text_style_presets": [
            {
                "id": t["id"],
                "name": t["name"],
                "use_for": t["use_for"],
                "visual_signature": t["visual_signature"],
            }
            for t in TEXT_STYLE_PRESET_CATALOG.values()
        ],
        "sound_recipes": [
            {
                "id": r["id"],
                "domain": r["domain"],
                "category": r["category"],
                "name": r["name"],
                "desc": r["desc"],
                "sync_cue": r["sync_cue"],
                "suggested_duration_ms": r["suggested_duration_ms"],
                "params": {k: f"{v['min']}-{v['max']}{v['unit']} (def {v['default']})" for k, v in r["params"].items()},
            }
            for r in SOUND_RECIPE_CATALOG.values()
        ],
        "voices": [
            {"voice_id": v["voice_id"], "languages": list(v["languages"]), "style": v["style"]}
            for v in VOICE_CATALOG
        ],
    }
