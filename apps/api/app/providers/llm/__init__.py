"""Selectable text/code LLM boundary; media providers stay independent."""

from typing import TypeVar

from pydantic import BaseModel

from app.config import settings
from app.providers.llm.base import (
    DeltaCallback,
    LLMClient,
    LocalLlmBinding,
    ProviderCapabilities,
    ToolGeneration,
    current_chat_model,
    current_local_llm,
    suspend_local_llm,
)

T = TypeVar("T", bound=BaseModel)

_LOCAL_SENTINEL_KEY = "__rookie_desktop_local__"


def _local_llm_client(local: LocalLlmBinding) -> LLMClient:
    if local.provider == "deepseek":
        from app.providers.llm.deepseek import DeepSeekClient

        return DeepSeekClient(
            api_key=_LOCAL_SENTINEL_KEY,
            base_url="https://api.deepseek.com/v1",
            model=local.model,
        )
    if local.provider == "gemini":
        from app.providers.llm.gemini import GeminiClient

        return GeminiClient(
            api_key=_LOCAL_SENTINEL_KEY,
            base_url="https://generativelanguage.googleapis.com/v1beta/openai",
            model=local.model,
        )
    if local.provider == "openai":
        from app.providers.llm.openai import OpenAIClient

        return OpenAIClient(
            provider="openai",
            api_key=_LOCAL_SENTINEL_KEY,
            base_url="https://api.openai.com/v1",
            model=local.model,
        )
    if local.provider == "anthropic":
        from app.providers.llm.anthropic import AnthropicClient

        return AnthropicClient(
            api_key=_LOCAL_SENTINEL_KEY,
            base_url="https://api.anthropic.com/v1",
            model=local.model,
        )
    from app.providers.llm.minimax import MiniMaxClient

    return MiniMaxClient(
        api_key=_LOCAL_SENTINEL_KEY,
        base_url="https://api.minimax.io/v1",
        model=local.model,
    )


def _default_llm_client() -> LLMClient:
    if settings.llm_provider == "deepseek":
        from app.providers.llm.deepseek import deepseek_client

        return deepseek_client
    if settings.llm_provider == "gemini":
        from app.providers.llm.gemini import gemini_client

        return gemini_client
    if settings.llm_provider == "openai":
        from app.providers.llm.openai import openai_client

        return openai_client
    if settings.llm_provider == "anthropic":
        from app.providers.llm.anthropic import anthropic_client

        return anthropic_client
    from app.providers.llm.minimax import minimax_client

    return minimax_client


def _resolve_active_client() -> LLMClient:
    local = current_local_llm()
    if local is not None and local.kind == "api_key":
        return _local_llm_client(local)
    selected = current_chat_model()
    if selected and settings.bai_api_key:
        from app.providers.bai import BAIChatClient, is_bai_chat_model

        if is_bai_chat_model(selected):
            return BAIChatClient(model=selected)
    return _default_llm_client()


class RoutingLLMClient:
    """Dynamic proxy dispatching to ``BAIChatClient`` when a b.ai model is bound."""

    def _target(self) -> LLMClient:
        return _resolve_active_client()

    @property
    def provider(self) -> str:
        return self._target().provider

    @property
    def capabilities(self) -> ProviderCapabilities:
        return self._target().capabilities

    @property
    def model(self) -> str:
        return self._target().model

    async def generate(
        self,
        messages: list[dict],
        response_model: type[T],
        temperature: float = 0.3,
        thinking: bool = False,
        timeout_s: float | None = None,
    ) -> T:
        return await self._target().generate(
            messages,
            response_model,
            temperature=temperature,
            thinking=thinking,
            timeout_s=timeout_s,
        )

    async def generate_stream(
        self,
        messages: list[dict],
        response_model: type[T],
        temperature: float = 0.3,
        thinking: bool = False,
        on_delta: DeltaCallback | None = None,
        on_reasoning: DeltaCallback | None = None,
        timeout_s: float | None = None,
    ) -> T:
        return await self._target().generate_stream(
            messages,
            response_model,
            temperature=temperature,
            thinking=thinking,
            on_delta=on_delta,
            on_reasoning=on_reasoning,
            timeout_s=timeout_s,
        )

    async def generate_with_tools(
        self,
        messages: list[dict],
        tools: list[dict],
        temperature: float = 0.3,
        thinking: bool | None = None,
        tool_choice: str | dict = "auto",
    ) -> ToolGeneration:
        return await self._target().generate_with_tools(
            messages,
            tools,
            temperature=temperature,
            thinking=thinking,
            tool_choice=tool_choice,
        )

    async def generate_stream_with_tools(
        self,
        messages: list[dict],
        tools: list[dict],
        temperature: float = 0.3,
        thinking: bool | None = None,
        tool_choice: str | dict = "auto",
        on_delta: DeltaCallback | None = None,
        on_reasoning: DeltaCallback | None = None,
        on_tool_call: DeltaCallback | None = None,
    ) -> ToolGeneration:
        return await self._target().generate_stream_with_tools(
            messages,
            tools,
            temperature=temperature,
            thinking=thinking,
            tool_choice=tool_choice,
            on_delta=on_delta,
            on_reasoning=on_reasoning,
            on_tool_call=on_tool_call,
        )


_routing_llm_client = RoutingLLMClient()


def get_llm_client() -> LLMClient:
    """Return the active turn's local BYOK client or dynamic cloud/b.ai router."""
    local = current_local_llm()
    if local is not None and local.kind == "api_key":
        return _local_llm_client(local)
    return _routing_llm_client


def _minimax_video_review_fallback() -> tuple[LLMClient, bool] | None:
    """Return ``(MiniMaxClient, is_cloud_fallback)`` when MiniMax fallback is usable."""
    model = settings.review_video_model.strip()
    if not model:
        return None
    local = current_local_llm()
    if local is not None and local.kind == "api_key" and local.provider == "minimax":
        from app.providers.llm.minimax import MiniMaxClient

        return (
            MiniMaxClient(
                api_key=_LOCAL_SENTINEL_KEY,
                base_url="https://api.minimax.io/v1",
                model=model,
            ),
            False,
        )
    if not settings.minimax_api_key and settings.llm_provider != "minimax":
        return None
    from app.providers.llm.minimax import MiniMaxClient

    return MiniMaxClient(model=model), True


def _resolve_video_review_client() -> tuple[LLMClient, bool]:
    """Select the video review client: follow the active chat model first, fall back to MiniMax.

    Returns ``(client, is_cloud_fallback)`` where ``is_cloud_fallback`` is True when
    delegating to a server-side cloud client while a Desktop BYOK/CLI turn is bound.
    """
    provider = settings.review_video_provider.strip().lower()
    if provider == "bai" and settings.bai_api_key:
        from app.providers.bai import BAIChatClient, is_bai_chat_model

        model = settings.review_video_model.strip()
        if not is_bai_chat_model(model):
            model = "gemini-4-neon"
        return BAIChatClient(model=model), True
    if provider == "gemini" and settings.gemini_api_key:
        from app.providers.llm.gemini import GeminiClient

        model = settings.review_video_model.strip()
        if not model or not model.startswith("gemini-"):
            model = settings.gemini_model
        return GeminiClient(model=model), True
    if provider == "minimax":
        from app.providers.llm.minimax import MiniMaxClient

        model = settings.review_video_model.strip() or "MiniMax-M4"
        return MiniMaxClient(model=model), True

    local = current_local_llm()
    if local is not None and local.kind == "cli":
        fallback = _minimax_video_review_fallback()
        if fallback is not None:
            return fallback
        return _default_llm_client(), True

    primary = get_llm_client()
    if getattr(primary.capabilities, "supports_video_input", False):
        return primary, False

    fallback = _minimax_video_review_fallback()
    if fallback is not None:
        return fallback
    return primary, False


def get_video_review_client() -> LLMClient:
    """Return the active video review client for the current turn."""
    client, _ = _resolve_video_review_client()
    return client


class RoutingVideoReviewClient:
    """Dynamic proxy so ``video_reviewer`` follows the active chat model per turn."""

    def _target(self) -> LLMClient:
        client, _ = _resolve_video_review_client()
        return client

    @property
    def provider(self) -> str:
        return self._target().provider

    @property
    def capabilities(self) -> ProviderCapabilities:
        return self._target().capabilities

    @property
    def model(self) -> str:
        return self._target().model

    async def generate(
        self,
        messages: list[dict],
        response_model: type[T],
        temperature: float = 0.3,
        thinking: bool = False,
        timeout_s: float | None = None,
    ) -> T:
        client, is_cloud_fallback = _resolve_video_review_client()
        if is_cloud_fallback:
            with suspend_local_llm():
                return await client.generate(
                    messages,
                    response_model,
                    temperature=temperature,
                    thinking=thinking,
                    timeout_s=timeout_s,
                )
        return await client.generate(
            messages,
            response_model,
            temperature=temperature,
            thinking=thinking,
            timeout_s=timeout_s,
        )

    async def generate_stream(
        self,
        messages: list[dict],
        response_model: type[T],
        temperature: float = 0.3,
        thinking: bool = False,
        on_delta: DeltaCallback | None = None,
        on_reasoning: DeltaCallback | None = None,
        timeout_s: float | None = None,
    ) -> T:
        client, is_cloud_fallback = _resolve_video_review_client()
        if is_cloud_fallback:
            with suspend_local_llm():
                return await client.generate_stream(
                    messages,
                    response_model,
                    temperature=temperature,
                    thinking=thinking,
                    on_delta=on_delta,
                    on_reasoning=on_reasoning,
                    timeout_s=timeout_s,
                )
        return await client.generate_stream(
            messages,
            response_model,
            temperature=temperature,
            thinking=thinking,
            on_delta=on_delta,
            on_reasoning=on_reasoning,
            timeout_s=timeout_s,
        )

    async def generate_with_tools(
        self,
        messages: list[dict],
        tools: list[dict],
        temperature: float = 0.3,
        thinking: bool | None = None,
        tool_choice: str | dict = "auto",
    ) -> ToolGeneration:
        client, is_cloud_fallback = _resolve_video_review_client()
        if is_cloud_fallback:
            with suspend_local_llm():
                return await client.generate_with_tools(
                    messages,
                    tools,
                    temperature=temperature,
                    thinking=thinking,
                    tool_choice=tool_choice,
                )
        return await client.generate_with_tools(
            messages,
            tools,
            temperature=temperature,
            thinking=thinking,
            tool_choice=tool_choice,
        )

    async def generate_stream_with_tools(
        self,
        messages: list[dict],
        tools: list[dict],
        temperature: float = 0.3,
        thinking: bool | None = None,
        tool_choice: str | dict = "auto",
        on_delta: DeltaCallback | None = None,
        on_reasoning: DeltaCallback | None = None,
        on_tool_call: DeltaCallback | None = None,
    ) -> ToolGeneration:
        client, is_cloud_fallback = _resolve_video_review_client()
        if is_cloud_fallback:
            with suspend_local_llm():
                return await client.generate_stream_with_tools(
                    messages,
                    tools,
                    temperature=temperature,
                    thinking=thinking,
                    tool_choice=tool_choice,
                    on_delta=on_delta,
                    on_reasoning=on_reasoning,
                    on_tool_call=on_tool_call,
                )
        return await client.generate_stream_with_tools(
            messages,
            tools,
            temperature=temperature,
            thinking=thinking,
            tool_choice=tool_choice,
            on_delta=on_delta,
            on_reasoning=on_reasoning,
            on_tool_call=on_tool_call,
        )


_routing_video_review_client = RoutingVideoReviewClient()


def get_video_review_router() -> LLMClient:
    """Return the dynamic per-turn video review client router."""
    return _routing_video_review_client


def get_audio_review_client() -> LLMClient | None:
    """Optional lightweight audio-only critic when review_audio_provider is configured."""
    provider = settings.review_audio_provider.strip().lower()
    if provider == "bai" and settings.bai_api_key:
        from app.providers.bai import BAIChatClient, is_bai_chat_model

        model = settings.review_audio_model.strip()
        if not is_bai_chat_model(model):
            model = "gemini-4-neon"
        return BAIChatClient(model=model)
    if provider == "gemini" and settings.gemini_api_key:
        from app.providers.llm.gemini import GeminiClient

        return GeminiClient(model=settings.review_audio_model.strip() or "gemini-2.5-flash")
    return None


def price_text_tokens(
    prompt_tokens: int,
    completion_tokens: int,
    *,
    cached_tokens: int = 0,
    provider: str | None = None,
    model: str | None = None,
) -> float:
    """Price an estimate or aggregate token usage against its owning provider."""
    from app.providers.bai import is_bai_chat_model

    effective_model = model or (current_chat_model() if provider is None else None)
    if provider == "bai" or is_bai_chat_model(effective_model):
        from app.providers.bai import price_tokens as bai_price_tokens

        return bai_price_tokens(
            prompt_tokens,
            completion_tokens,
            model=effective_model,
            cached_tokens=cached_tokens,
        )
    # Keep "deepseek-" case-sensitive so MiniMax's "DeepSeek-Flash" alias falls through to MiniMax.
    selected = provider or (
        "deepseek" if effective_model and effective_model.startswith("deepseek-")
        else "gemini" if effective_model and effective_model.lower().startswith("gemini-")
        else "anthropic" if effective_model and effective_model.lower().startswith("claude-")
        else "openai" if effective_model and effective_model.lower().startswith(("gpt-", "o1", "o3", "o4"))
        else None
    )
    selected = selected or settings.llm_provider
    if selected == "deepseek":
        from app.providers.llm.deepseek import price_tokens

        return price_tokens(prompt_tokens, completion_tokens, model=effective_model)
    if selected == "gemini":
        from app.providers.llm.gemini import price_tokens

        return price_tokens(prompt_tokens, completion_tokens, model=effective_model, cached_tokens=cached_tokens)
    if selected == "openai":
        from app.providers.llm.openai import price_tokens

        return price_tokens(prompt_tokens, completion_tokens, model=effective_model, cached_tokens=cached_tokens)
    if selected == "anthropic":
        from app.providers.llm.anthropic import price_tokens

        return price_tokens(prompt_tokens, completion_tokens, model=effective_model, cached_tokens=cached_tokens)
    from app.providers.llm.minimax import price_tokens

    return price_tokens(prompt_tokens, completion_tokens, model=effective_model, cached_tokens=cached_tokens)
