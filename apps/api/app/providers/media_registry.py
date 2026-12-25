"""Single source of truth for selectable chat/image/video/voice/music models.

Centralizes provider ownership, capabilities, USD pricing lookup, and composer
catalog options across MiniMax and b.ai without duplicating price tables.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from app.config import settings
from app.providers import bai
from app.providers.llm.base import ProviderCapabilities

Modality = Literal["chat", "image", "video", "voice", "music", "search"]

MINIMAX_CHAT_MODELS: tuple[str, ...] = ("MiniMax-M4", "DeepSeek-Flash")


@dataclass(frozen=True)
class ModelEntry:
    id: str
    label: str
    provider: str
    modality: Modality
    capabilities: ProviderCapabilities | None = None


def resolve_chat_provider(model: str | None) -> str | None:
    if not model:
        return None
    if bai.is_bai_chat_model(model):
        return "bai"
    if model in MINIMAX_CHAT_MODELS or model.startswith("MiniMax-") or model == "DeepSeek-Flash":
        return "minimax"
    if model.startswith("deepseek-"):
        return "deepseek"
    if model.startswith("gemini-"):
        return "gemini"
    return None


def resolve_image_provider(model: str | None) -> str:
    if model and bai.is_bai_image_model(model):
        return "bai"
    return "minimax"


def resolve_video_provider(model: str | None) -> str:
    if model and bai.is_bai_video_model(model):
        return "bai"
    return "minimax"


def available_chat_models() -> list[str]:
    """Return configured cloud chat models across enabled providers."""
    models: list[str] = []
    if settings.minimax_api_key or settings.llm_provider == "minimax":
        models.extend(MINIMAX_CHAT_MODELS)
    if settings.bai_api_key:
        for model in settings.bai_chat_models:
            if model in bai.BAI_CHAT_PRICING and model not in models:
                models.append(model)
    return models


def default_chat_model(models: list[str] | None = None) -> str | None:
    available = models if models is not None else available_chat_models()
    if not available:
        return None
    if settings.minimax_model in available:
        return settings.minimax_model
    if "DeepSeek-Flash" in available:
        return "DeepSeek-Flash"
    return available[0]


def _active_music_model() -> tuple[str, str]:
    from app.pipeline.music import USER_MODEL
    from app.providers.music_gen import ACE_STEP_MODEL_ID, ace_step_configured

    if settings.music_generation_provider == "minimax" and settings.minimax_generation_api_key:
        return USER_MODEL, "minimax"
    if settings.music_generation_provider != "programmatic" and ace_step_configured():
        return ACE_STEP_MODEL_ID, "rookie"
    return "minimal-underscore-v3", "programmatic"


def is_ace_step_music_model(model: str | None) -> bool:
    from app.providers.music_gen import ACE_STEP_MODEL_ID

    return bool(model and model == ACE_STEP_MODEL_ID)


_MEDIA_DISPLAY_LABELS: dict[str, str] = {
    "ace-step-1.5": "ACE-Step 1.5",
    "minimal-underscore-v3": "Minimal Underscore v3",
    "music-3.0": "MiniMax Music 3.0",
    "seedance-2.6": "Seedance 2.6",
    "seedance-2.0": "Seedance 2.0",
    "seedance-2.0-mini": "Seedance 2.0 Mini",
    "minimax-h3-image": "MiniMax-H3-Image",
    "gpt-image-2": "GPT-Image-2",
    "qwen3-tts-1.7b": "Qwen3-TTS 1.7B",
}


def _active_asr_model() -> tuple[str, str]:
    model_name = (settings.asr_model or "base").strip()
    return f"faster-whisper-{model_name}", f"Faster Whisper ({model_name})"


def available_search_options() -> list[dict[str, str]]:
    options: list[dict[str, str]] = []
    if settings.minimax_api_key:
        options.append({"id": "minimax-search", "label": "MiniMax Search", "provider": "minimax"})
    if settings.deepseek_api_key:
        options.append({"id": "deepseek-search", "label": "DeepSeek Search", "provider": "deepseek"})
    if not options:
        options.append({"id": "duckduckgo", "label": "DuckDuckGo", "provider": "rookie"})
    return options


def default_search_model() -> str:
    return available_search_options()[0]["id"]


def default_media_models() -> dict[str, str]:
    from app.providers.voice import DEFAULT_TTS_MODEL
    from app.providers.voice_gen import QWEN_TTS_MODEL_ID, qwen_tts_configured

    music_id, _ = _active_music_model()
    asr_id, _ = _active_asr_model()
    voice_default = QWEN_TTS_MODEL_ID if qwen_tts_configured() else DEFAULT_TTS_MODEL
    return {
        "music": music_id,
        "video": settings.bai_video_model if settings.bai_api_key else settings.minimax_video_model,
        "voice": voice_default,
        "image": "image-01",
        "asr": asr_id,
        "search": default_search_model(),
    }


def available_media_options() -> dict[str, list[dict[str, str]]]:
    """Return selectable media options per modality for ``composer-models``."""
    from app.providers.voice import SUPPORTED_TTS_MODELS

    music_id, music_provider = _active_music_model()
    asr_id, asr_label = _active_asr_model()
    image_options: list[dict[str, str]] = [
        {"id": "image-01", "label": "MiniMax-Image-01", "provider": "minimax"},
    ]
    if settings.bai_api_key:
        video_options = [
            {
                "id": model_id,
                "label": _MEDIA_DISPLAY_LABELS.get(model_id, model_id),
                "provider": "bai",
            }
            for model_id in settings.bai_video_models
            if bai.is_bai_video_model(model_id)
        ]
        image_options.extend(
            {
                "id": model_id,
                "label": _MEDIA_DISPLAY_LABELS.get(model_id, model_id),
                "provider": "bai",
            }
            for model_id in settings.bai_image_models
            if bai.is_bai_image_model(model_id)
        )
    else:
        video_options = [
            {
                "id": settings.minimax_video_model,
                "label": settings.minimax_video_model,
                "provider": "minimax",
            }
        ]
    from app.pipeline.music import USER_MODEL
    from app.providers.music_gen import ACE_STEP_MODEL_ID, ace_step_configured

    music_options: list[dict[str, str]] = []
    if ace_step_configured():
        music_options.append(
            {
                "id": ACE_STEP_MODEL_ID,
                "label": _MEDIA_DISPLAY_LABELS[ACE_STEP_MODEL_ID],
                "provider": "rookie",
            }
        )
    if settings.music_generation_provider == "minimax" and settings.minimax_generation_api_key:
        music_options.append(
            {
                "id": USER_MODEL,
                "label": _MEDIA_DISPLAY_LABELS.get(USER_MODEL, USER_MODEL),
                "provider": "minimax",
            }
        )
    music_options.append(
        {
            "id": "minimal-underscore-v3",
            "label": _MEDIA_DISPLAY_LABELS["minimal-underscore-v3"],
            "provider": "programmatic",
        }
    )
    if not any(opt["id"] == music_id for opt in music_options):
        music_options.insert(
            0,
            {
                "id": music_id,
                "label": _MEDIA_DISPLAY_LABELS.get(music_id, music_id),
                "provider": music_provider,
            },
        )
    from app.providers.voice_gen import QWEN_TTS_MODEL_ID, qwen_tts_configured

    voice_options: list[dict[str, str]] = []
    if qwen_tts_configured():
        voice_options.append(
            {
                "id": QWEN_TTS_MODEL_ID,
                "label": _MEDIA_DISPLAY_LABELS[QWEN_TTS_MODEL_ID],
                "provider": "rookie",
            }
        )
    voice_options.extend(
        {"id": model_id, "label": model_id, "provider": "minimax"}
        for model_id in SUPPORTED_TTS_MODELS
        if model_id != QWEN_TTS_MODEL_ID
    )
    return {
        "music": music_options,
        "video": video_options,
        "voice": voice_options,
        "image": image_options,
        "asr": [{"id": asr_id, "label": asr_label, "provider": "rookie"}],
        "search": available_search_options(),
    }


def price_media_units(units: dict[str, float]) -> float:
    """Price mechanical media units across MiniMax, b.ai, and Rookie self-hosted SKUs (USD)."""
    from app.providers.llm.minimax import price_units as minimax_price_units
    from app.providers.music_gen import ACE_STEP_PRICE_USD, HDEMUCS_SEPARATE_PRICE_USD
    from app.providers.voice_gen import QWEN_TTS_PRICE_USD

    total = minimax_price_units(units)
    for model, count in units.items():
        if model == "ace_step_music_pieces":
            total += float(count) * ACE_STEP_PRICE_USD
        elif model == "hdemucs_separations":
            total += float(count) * HDEMUCS_SEPARATE_PRICE_USD
        elif model == "qwen_tts_pieces":
            total += float(count) * QWEN_TTS_PRICE_USD
        elif bai.is_bai_image_model(model):
            total += float(count) * float(bai.BAI_IMAGE_PRICING[model]["fallback_usd"])
        elif bai.is_bai_video_model(model):
            total += float(count) * float(bai.BAI_VIDEO_PRICING[model]["fallback_usd_per_second"])
    return total


def music_quote_usd_range(model: str) -> tuple[float, float]:
    from app.providers.llm.minimax import PRICING
    from app.providers.music_gen import ACE_STEP_MODEL_ID, ACE_STEP_PRICE_USD

    if model == ACE_STEP_MODEL_ID:
        return ACE_STEP_PRICE_USD, ACE_STEP_PRICE_USD
    if model in PRICING and "music_per_piece" in PRICING[model]:
        p = float(PRICING[model]["music_per_piece"])
        return p, p
    return 0.0, 0.0


def image_quote_usd_range(model: str = "image-01") -> tuple[float, float]:
    if bai.is_bai_image_model(model):
        return bai.image_quote_range_usd(model=model)
    from app.providers.llm.minimax import PRICING

    unit = float(PRICING["image-01"]["image_per_piece"])
    return unit, unit


def video_quote_usd_range(model: str, duration: int) -> tuple[float, float]:
    if bai.is_bai_video_model(model):
        allowed = bai.BAI_VIDEO_PRICING[model]["allowed_durations"]
        if duration not in allowed:
            raise ValueError(f"No bounded price for video model {model!r} and duration {duration}s.")
        return bai.video_quote_range_usd(duration, model=model)
    from app.providers.llm.minimax import PRICING

    sku = PRICING.get(model) or {}
    if "video_768p_second" not in sku or duration not in (5, 6):
        raise ValueError("No bounded price for the selected video model and duration.")
    exact = float(sku["video_768p_second"]) * float(duration)
    return exact, exact
