"""Selectable text/code LLM boundary; media providers stay independent."""

from app.config import settings
from app.providers.llm.base import LLMClient, current_local_llm

_LOCAL_SENTINEL_KEY = "__rookie_desktop_local__"


def get_llm_client() -> LLMClient:
    """Return the active turn's local BYOK / CLI client or the deployment's cloud client."""
    local = current_local_llm()
    if local is not None:
        if local.kind == "cli":
            from app.providers.llm.cli_local import LocalCliClient

            return LocalCliClient(
                user_id=local.user_id,
                cli=local.provider,
                model=local.model,
            )
        if local.provider == "deepseek":
            from app.providers.llm.deepseek import DeepSeekClient

            return DeepSeekClient(
                api_key=_LOCAL_SENTINEL_KEY,
                base_url="https://api.deepseek.com/v1",
                model=local.model,
            )
        if local.provider == "gemini":
            from app.providers.llm.openai_local import OpenAILocalClient

            return OpenAILocalClient(
                provider="gemini",
                api_key=_LOCAL_SENTINEL_KEY,
                base_url="https://generativelanguage.googleapis.com/v1beta/openai",
                model=local.model,
                supports_video_input=True,
                understands_video_audio=True,
            )
        if local.provider == "openai":
            from app.providers.llm.openai_local import OpenAILocalClient

            return OpenAILocalClient(
                provider="openai",
                api_key=_LOCAL_SENTINEL_KEY,
                base_url="https://api.openai.com/v1",
                model=local.model,
            )
        from app.providers.llm.minimax import MiniMaxClient

        return MiniMaxClient(
            api_key=_LOCAL_SENTINEL_KEY,
            base_url="https://api.minimax.io/v1",
            model=local.model,
        )

    if settings.llm_provider == "deepseek":
        from app.providers.llm.deepseek import deepseek_client

        return deepseek_client
    if settings.llm_provider == "gemini":
        from app.providers.llm.gemini import gemini_client

        return gemini_client
    from app.providers.llm.minimax import minimax_client

    return minimax_client


def get_video_review_client() -> LLMClient:
    """Pin a video reviewer on the existing MiniMax deployment when configured."""
    if settings.llm_provider == "minimax" and (model := settings.review_video_model.strip()):
        from app.providers.llm.minimax import MiniMaxClient

        return MiniMaxClient(model=model)
    return get_llm_client()


def price_text_tokens(
    prompt_tokens: int,
    completion_tokens: int,
    *,
    cached_tokens: int = 0,
    provider: str | None = None,
    model: str | None = None,
) -> float:
    """Price an estimate or aggregate token usage against its owning provider."""
    selected = provider or (
        "deepseek" if model and model.startswith("deepseek-")
        else "gemini" if model and model.startswith("gemini-")
        else None
    )
    selected = selected or settings.llm_provider
    if selected == "deepseek":
        from app.providers.llm.deepseek import price_tokens

        return price_tokens(prompt_tokens, completion_tokens, model=model)
    if selected == "gemini":
        from app.providers.llm.gemini import price_tokens

        return price_tokens(prompt_tokens, completion_tokens, model=model)
    from app.providers.llm.minimax import price_tokens

    return price_tokens(prompt_tokens, completion_tokens, model=model, cached_tokens=cached_tokens)
