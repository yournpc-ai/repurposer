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
CUSTOM_GRAPH_RECIPE_ID = "custom_graph"
CUSTOM_GRAPH_RECIPE_VERSION = 1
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
    peak_ratio: float | None = _tune_field("peak_ratio")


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


def _canonical_num(value: float | int, decimals: int = 4) -> int | float:
    f = 10**decimals
    scaled = float(value) * f
    lower = math.floor(scaled)
    nearest = lower + int(scaled - lower >= 0.5)
    val = nearest / f
    if val == 0:
        return 0
    return int(val) if val == int(val) else val


def _graph_number(value: Any, lo: float, hi: float, name: str, decimals: int = 4) -> int | float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not lo <= value <= hi:
        raise ValueError(f"{name} must be a finite number in [{lo}, {hi}].")
    if decimals == 0 and int(value) != value:
        raise ValueError(f"{name} must be an integer.")
    return _canonical_num(value, decimals)


def normalize_custom_sound_graph(raw: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(raw, dict):
        raise ValueError("Custom SoundGraph must be a JSON object.")
    for section, fields in (
        ("reverb", "predelayMs, decaySec, dampHz, mix"),
        ("echo", "delayMs, feedback, dampHz, mix"),
        ("reflections", "amount, taps"),
        ("glitch", "sampleHoldSteps, bitDepth, mix"),
    ):
        if section in raw and not isinstance(raw[section], dict):
            raise ValueError(f"{section} must be an object with {fields}. Omit it to disable.")
    raw_layers = raw.get("layers")
    if not isinstance(raw_layers, list) or not (1 <= len(raw_layers) <= 8):
        raise ValueError("Custom SoundGraph requires 1 to 8 layers.")
    duration_ms = _graph_number(raw.get("durationMs"), 25, 60000, "durationMs", 2)

    def _norm_env(env: Any) -> dict[str, Any]:
        if not isinstance(env, dict):
            raise ValueError("envelope is required.")
        out: dict[str, Any] = {"attackMs": _graph_number(env.get("attackMs"), 0.4, 30000, "envelope.attackMs", 2)}
        for k, lo, hi, dec in (
            ("riseMs", 0, 30000, 2), ("holdMs", 0, 60000, 2), ("decayMs", 0.4, 60000, 2),
            ("attackCurve", 0.1, 8, 4), ("riseCurve", 0.1, 8, 4), ("decayCurve", 0.1, 8, 4),
            ("releaseCurve", 0.1, 8, 4), ("sustain", 0, 1, 4), ("releaseMs", 0.4, 30000, 2),
            ("bellPower", 0.2, 8, 4), ("risePower", 0.2, 8, 4),
        ):
            if env.get(k) is not None:
                out[k] = _graph_number(env[k], lo, hi, f"envelope.{k}", dec)
        return out

    def _norm_filter(flt: Any) -> dict[str, Any]:
        if not isinstance(flt, dict):
            raise ValueError(f"Unsupported filter kind: {flt}")
        fkind = flt.get("kind") or flt.get("type")
        if fkind not in ("lowpass", "highpass", "bandpass", "peaking", "notch"):
            raise ValueError(f"Unsupported filter kind: {fkind}")
        raw_freq = flt.get("freqStart")
        if raw_freq is None:
            raw_freq = flt.get("freq") if flt.get("freq") is not None else flt.get("frequency")
        raw_q = flt.get("q") if flt.get("q") is not None else 1.0
        out: dict[str, Any] = {
            "kind": fkind,
            "freqStart": _graph_number(raw_freq, 20, 20000, "filter.freqStart", 2),
            "q": _graph_number(raw_q, 0.2, 20, "filter.q"),
        }
        if flt.get("freqEnd") is not None:
            out["freqEnd"] = _graph_number(flt["freqEnd"], 20, 20000, "filter.freqEnd", 2)
        if flt.get("curve") is not None:
            out["curve"] = _graph_number(flt["curve"], 0.1, 8, "filter.curve")
        if flt.get("gainDb") is not None:
            out["gainDb"] = _graph_number(flt["gainDb"], -24, 24, "filter.gainDb", 2)
        return out

    def _norm_pan(pan: Any) -> dict[str, Any]:
        if isinstance(pan, (int, float)) and not isinstance(pan, bool):
            return {"start": _graph_number(pan, -1, 1, "pan.start")}
        if not isinstance(pan, dict):
            raise ValueError("pan must be an object.")
        out: dict[str, Any] = {"start": _graph_number(pan.get("start"), -1, 1, "pan.start")}
        if pan.get("end") is not None:
            out["end"] = _graph_number(pan["end"], -1, 1, "pan.end")
        return out

    def _norm_pc(pc: Any) -> dict[str, Any]:
        if not isinstance(pc, dict):
            raise ValueError("pitchCurve must be an object.")
        return {
            "start": _graph_number(pc.get("start"), 0.05, 8, "pitchCurve.start"),
            "end": _graph_number(pc.get("end"), 0.05, 8, "pitchCurve.end"),
            "exponent": _graph_number(pc.get("exponent"), 0.1, 8, "pitchCurve.exponent"),
        }

    def normalize_layer(layer):

        if not isinstance(layer, dict):
            raise ValueError("expected an object.")
        common: dict[str, Any] = {
            "gain": _graph_number(layer.get("gain"), 0.01, 4, f"layers[{idx}].gain"),
            "envelope": _norm_env(layer.get("envelope")),
        }
        if layer.get("startMs") is not None:
            common["startMs"] = _graph_number(layer["startMs"], 0, float(duration_ms), "startMs", 2)
        if layer.get("durationMs") is not None:
            common["durationMs"] = _graph_number(layer["durationMs"], 4, float(duration_ms), "durationMs", 2)
        if layer.get("filter") is not None:
            common["filter"] = _norm_filter(layer["filter"])
        if layer.get("pan") is not None:
            common["pan"] = _norm_pan(layer["pan"])
        if layer.get("pitchCurve") is not None:
            common["pitchCurve"] = _norm_pc(layer["pitchCurve"])

        kind = layer.get("kind")
        if kind == "oscillator":
            wf = layer.get("waveform")
            if wf not in ("sine", "triangle", "sawtooth", "square"):
                raise ValueError("waveform must be sine, triangle, sawtooth or square.")
            out = {"kind": "oscillator", "waveform": wf, "freqStart": _graph_number(layer.get("freqStart"), 20, 20000, "freqStart", 2), **common}
            if layer.get("freqEnd") is not None:
                out["freqEnd"] = _graph_number(layer["freqEnd"], 20, 20000, "freqEnd", 2)
            if layer.get("voices") is not None:
                out["voices"] = int(_graph_number(layer["voices"], 1, 8, "voices", 0))
            if layer.get("detune") is not None:
                out["detune"] = _graph_number(layer["detune"], 0, 100, "detune", 2)
            if layer.get("curve") is not None:
                out["curve"] = _graph_number(layer["curve"], 0.1, 8, "curve")
            if layer.get("pitchDecayRate") is not None:
                out["pitchDecayRate"] = _graph_number(layer["pitchDecayRate"], 0.1, 200, "pitchDecayRate", 2)
            return out
        elif kind == "noise":
            color = layer.get("color", "white")
            if color not in ("white", "pink", "brown"):
                raise ValueError(f"Invalid noise color: {color}")
            if "filter" not in common:
                common["filter"] = {"kind": "bandpass", "freqStart": 1600.0, "q": 0.9}
            return {"kind": "noise", "color": color, **common}
        elif kind == "fm":
            out = {
                "kind": "fm",
                "carrierFreqStart": _graph_number(layer.get("carrierFreqStart"), 20, 18000, "carrierFreqStart", 2),
                "modRatio": _graph_number(layer.get("modRatio"), 0.1, 16, "modRatio"),
                "modIndexStart": _graph_number(layer.get("modIndexStart"), 0, 24, "modIndexStart"),
                "modIndexEnd": _graph_number(layer.get("modIndexEnd"), 0, 24, "modIndexEnd"),
                **common,
            }
            if layer.get("carrierFreqEnd") is not None:
                out["carrierFreqEnd"] = _graph_number(layer["carrierFreqEnd"], 20, 18000, "carrierFreqEnd", 2)
            if layer.get("secondaryRatio") is not None:
                out["secondaryRatio"] = _graph_number(layer["secondaryRatio"], 0.1, 16, "secondaryRatio")
            if layer.get("secondaryIndex") is not None:
                out["secondaryIndex"] = _graph_number(layer["secondaryIndex"], 0, 12, "secondaryIndex")
            return out
        elif kind == "pluck":
            return {
                "kind": "pluck",
                "freqStart": _graph_number(layer.get("freqStart"), 40, 6000, "freqStart", 2),
                "damping": _graph_number(layer.get("damping"), 0.85, 0.999, "damping"),
                "brightness": _graph_number(layer.get("brightness"), 0, 1, "brightness"),
                **common,
            }
        elif kind == "modal":
            ratios = layer.get("ratios")
            if not isinstance(ratios, list) or not (1 <= len(ratios) <= 12):
                raise ValueError("ratios requires 1 to 12 positive numbers.")
            norm_ratios = [_graph_number(r, 0.25, 24, f"ratios[{k}]") for k, r in enumerate(ratios)]
            out = {
                "kind": "modal",
                "freqStart": _graph_number(layer.get("freqStart"), 30, 8000, "freqStart", 2),
                "ratios": norm_ratios,
                **common,
            }
            for key in ("amps", "decaysMs"):
                if key in layer and (not isinstance(layer[key], list) or len(layer[key]) > len(ratios)):
                    raise ValueError(f"{key} must be an array with at most {len(ratios)} entries.")
            if layer.get("amps") is not None:
                out["amps"] = [_graph_number(a, 0, 2, f"amps[{k}]") for k, a in enumerate(layer["amps"][: len(norm_ratios)])]
            if layer.get("decaysMs") is not None:
                out["decaysMs"] = [_graph_number(d, 4, 60000, f"decaysMs[{k}]", 2) for k, d in enumerate(layer["decaysMs"][: len(norm_ratios)])]
            if layer.get("strike") is not None:
                out["strike"] = _graph_number(layer["strike"], 0, 1, "strike")
            return out
        else:
            raise ValueError(f"Unsupported SoundGraph layer kind: {kind}")

    layers = []
    for idx, layer in enumerate(raw_layers):
        try:
            layers.append(normalize_layer(layer))
        except ValueError as exc:
            raise ValueError(f"layers[{idx}].{exc}") from exc

    graph: dict[str, Any] = {"durationMs": duration_ms, "layers": layers}
    if raw.get("pitchCurve") is not None:
        graph["pitchCurve"] = _norm_pc(raw["pitchCurve"])
    if raw.get("glitch") is not None:
        g = raw["glitch"]
        graph["glitch"] = {
            "sampleHoldSteps": int(_graph_number(g.get("sampleHoldSteps"), 1, 128, "glitch.sampleHoldSteps", 0)),
            "bitDepth": int(_graph_number(g.get("bitDepth"), 2, 16, "glitch.bitDepth", 0)),
            "mix": _graph_number(g.get("mix"), 0, 1, "glitch.mix"),
        }
    if raw.get("drive") is not None:
        graph["drive"] = _graph_number(raw["drive"], 0, 8, "drive")
    if raw.get("bias") is not None:
        graph["bias"] = _graph_number(raw["bias"], -1, 1, "bias")
    if raw.get("echo") is not None:
        e = raw["echo"]
        graph["echo"] = {
            "delayMs": _graph_number(e.get("delayMs"), 8, 1200, "echo.delayMs", 2),
            "feedback": _graph_number(e.get("feedback"), 0, 0.85, "echo.feedback"),
            "dampHz": _graph_number(e.get("dampHz"), 200, 18000, "echo.dampHz", 2),
            "mix": _graph_number(e.get("mix"), 0, 1, "echo.mix"),
        }
    if raw.get("tiltDb") is not None:
        graph["tiltDb"] = _graph_number(raw["tiltDb"], -12, 12, "tiltDb", 2)
    if raw.get("volumeDb") is not None:
        graph["volumeDb"] = _graph_number(raw["volumeDb"], -24, 6, "volumeDb", 2)
    if raw.get("reflections") is not None:
        rf = raw["reflections"]
        taps = rf.get("taps")
        if not isinstance(taps, list) or len(taps) > 12:
            raise ValueError("reflections.taps must be an array of at most 12 objects.")
        normalized = []
        for idx, tap in enumerate(taps):
            path = f"reflections.taps[{idx}]"
            if not isinstance(tap, dict):
                raise ValueError(f"{path} must be an object with channel, delayMs and gain.")
            normalized.append({
                "channel": _graph_number(tap.get("channel"), 0, 1, f"{path}.channel", 0),
                "delayMs": _graph_number(tap.get("delayMs"), 1, 250, f"{path}.delayMs", 2),
                "gain": _graph_number(tap.get("gain"), 0, 1, f"{path}.gain"),
            })
        graph["reflections"] = {
            "amount": _graph_number(rf.get("amount"), 0, 1, "reflections.amount"),
            "taps": normalized,
        }
    if raw.get("reverb") is not None:
        rv = raw["reverb"]
        raw_predelay = rv.get("predelayMs") if rv.get("predelayMs") is not None else 12.0
        raw_damp = rv.get("dampHz") if rv.get("dampHz") is not None else 4500.0
        graph["reverb"] = {
            "predelayMs": _graph_number(raw_predelay, 0, 120, "reverb.predelayMs", 2),
            "decaySec": _graph_number(rv.get("decaySec"), 0.05, 4, "reverb.decaySec"),
            "dampHz": _graph_number(raw_damp, 400, 18000, "reverb.dampHz", 2),
            "mix": _graph_number(rv.get("mix"), 0, 1, "reverb.mix"),
        }
    if raw.get("width") is not None:
        graph["width"] = _graph_number(raw["width"], 0, 2, "width")
    if raw.get("highpass") is not None:
        graph["highpass"] = _graph_number(raw["highpass"], 20, 4000, "highpass", 2)
    if raw.get("lowpass") is not None:
        graph["lowpass"] = _graph_number(raw["lowpass"], 200, 20000, "lowpass", 2)
    if raw.get("tailFadeMs") is not None:
        graph["tailFadeMs"] = _graph_number(raw["tailFadeMs"], 1, 5000, "tailFadeMs", 2)
    if raw.get("loopable") is not None:
        if not isinstance(raw["loopable"], bool):
            raise ValueError("loopable must be a boolean.")
        graph["loopable"] = raw["loopable"]
    # No unrecognized or null DSP settings may disappear during normalization.
    _FILTER_ALIASES = {"type": "kind", "freq": "freqStart", "frequency": "freqStart"}

    def check_fields(source, normalized, path):
        if isinstance(source, dict):
            for key, value in source.items():
                mapped = _FILTER_ALIASES.get(key) if path.endswith(".filter") else None
                target_key = mapped if (mapped and mapped in normalized and value is not None) else key
                if target_key not in normalized:
                    raise ValueError(f"{path}.{key} is unsupported or null. Omit unused fields.")
                check_fields(value, normalized[target_key], f"{path}.{target_key}")
        elif isinstance(source, list):
            for i, value in enumerate(source):
                check_fields(value, normalized[i], f"{path}[{i}]")

    check_fields(raw, graph, "graph")
    return graph


def build_custom_sound_spec(
    graph: dict[str, Any],
    seed: int | None = None,
    tune: dict[str, Any] | None = None,
) -> dict[str, Any]:
    resolved_seed = DEFAULT_SOUND_SEED if seed is None else seed
    if isinstance(resolved_seed, bool) or not isinstance(resolved_seed, int) or not 0 <= resolved_seed <= 0xFFFFFFFF:
        raise ValueError("Seed must be an integer between 0 and 4294967295.")
    return {
        "channels": SOUND_CHANNELS,
        "engine": SOUND_ENGINE_NAME,
        "engine_version": SOUND_ENGINE_VERSION,
        "graph": normalize_custom_sound_graph(graph),
        "params": {},
        "recipe_id": CUSTOM_GRAPH_RECIPE_ID,
        "recipe_version": CUSTOM_GRAPH_RECIPE_VERSION,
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
            **({"graph": spec["graph"]} if "graph" in spec and spec["graph"] is not None else {}),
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
    """Bounded composition mixing and directing guidance for the editor."""
    return {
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
