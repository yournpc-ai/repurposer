"""Backward-compatible alias for the standalone OpenAIClient."""

from app.providers.llm.openai import OpenAIClient as OpenAILocalClient

__all__ = ["OpenAILocalClient"]
