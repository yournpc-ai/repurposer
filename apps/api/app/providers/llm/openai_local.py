"""Standard OpenAI-compatible Chat Completions client for Rookie Desktop Plan A turns.

Used for local OpenAI and Google Gemini (OpenAI-compatible endpoint) API keys. Reuses
DeepSeekClient's battle-tested streaming & tool-call loop while sending clean standard
OpenAI Chat Completions payloads (no vendor-specific ``thinking`` field).
"""

from __future__ import annotations

from typing import Any

from app.providers.llm.base import ProviderCapabilities
from app.providers.llm.deepseek import DeepSeekClient, _project_messages


class OpenAILocalClient(DeepSeekClient):
    """OpenAI-compatible client for Plan A local-key turns (OpenAI & Gemini)."""

    def __init__(
        self,
        *,
        provider: str = "openai",
        api_key: str,
        model: str,
        base_url: str = "https://api.openai.com/v1",
        supports_video_input: bool = False,
        understands_video_audio: bool = False,
    ) -> None:
        super().__init__(api_key=api_key, base_url=base_url, model=model)
        self.provider = provider
        self.capabilities = ProviderCapabilities(
            supports_native_tools=True,
            supports_json_schema=True,
            reasoning_dialect=None,
            supports_constrained_decoding=False,
            prompt_cache=None,
            supports_image_input=True,
            supports_video_input=supports_video_input,
            supports_tool_result_images=False,
            understands_video_audio=understands_video_audio,
        )

    def _payload(
        self,
        messages: list[dict],
        *,
        temperature: float,
        thinking: bool,
        stream: bool,
        tools: list[dict] | None = None,
        tool_choice: str | dict = "auto",
        json_output: bool = False,
    ) -> dict:
        payload: dict[str, Any] = {
            "model": self.model,
            "messages": _project_messages(messages),
            "stream": stream,
        }
        # OpenAI o-series reasoning models reject explicit temperature; standard models accept it.
        if not self.model.startswith(("o1", "o3", "o4")):
            payload["temperature"] = temperature
        if stream:
            payload["stream_options"] = {"include_usage": True}
        if json_output:
            payload["response_format"] = {"type": "json_object"}
        if tools is not None:
            payload["tools"] = tools
            payload["tool_choice"] = tool_choice
        return payload
