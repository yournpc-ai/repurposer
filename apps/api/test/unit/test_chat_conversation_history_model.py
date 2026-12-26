"""Unit tests for per-conversation model & reasoning_effort extraction on history load."""

from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest

from app.chat.context import model_history_rows
from app.chat.routes import _conversation_model_preferences, conversation_history


def _msg(role: str, intent: dict | None = None, *, turn_state: str = "settled", seq: int = 1):
    mid = uuid4()
    return SimpleNamespace(
        id=mid,
        turn_id=mid,
        role=role,
        intent=intent,
        turn_state=turn_state,
        seq=seq,
    )


def test_conversation_model_preferences_uses_latest_user_turn_and_ignores_assistant():
    rows = [
        _msg("user", {"chat_model": "DeepSeek-Flash", "reasoning_effort": "high"}, seq=1),
        _msg("assistant", {"chat_model": "MiniMax-M4", "reasoning_effort": "low"}, seq=2),
        _msg("user", {"chat_model": " cli:agy:gemini-4-neon-high ", "reasoning_effort": "xhigh"}, seq=3),
        _msg("assistant", None, seq=4),
    ]
    assert _conversation_model_preferences(rows) == ("cli:agy:gemini-4-neon-high", "xhigh")


def test_conversation_model_preferences_backfills_missing_field_and_skips_retracted():
    raw_rows = [
        _msg("user", {"chat_model": "DeepSeek-Flash", "reasoning_effort": "high"}, seq=1),
        _msg("user", {"chat_model": "MiniMax-M4"}, seq=2),
        _msg(
            "user",
            {"chat_model": "gpt-6.3-astra", "reasoning_effort": "max"},
            turn_state="retracted",
            seq=3,
        ),
    ]
    visible = model_history_rows(raw_rows)
    assert _conversation_model_preferences(visible) == ("MiniMax-M4", "high")


@pytest.mark.asyncio
async def test_conversation_history_returns_chat_model_and_reasoning_effort():
    user_id = uuid4()
    conv_id = uuid4()
    conv = SimpleNamespace(id=conv_id, user_id=user_id, context={"compact_summary": None})
    db = SimpleNamespace(get=AsyncMock(return_value=conv), commit=AsyncMock())
    messages = [
        _msg("user", {"chat_model": "DeepSeek-Flash", "reasoning_effort": "xhigh"}, seq=1),
        _msg("assistant", {}, seq=2),
    ]

    with (
        patch("app.chat.editor_recovery.recover_interrupted_edits", AsyncMock(return_value=False)),
        patch("app.chat.routes.list_conversation_messages", AsyncMock(return_value=messages)),
        patch("app.chat.routes.conversation_turns", AsyncMock(return_value=[{"turn_id": "t1"}])),
        patch("app.chat.conversation_context.history_context_usage", AsyncMock(return_value=None)),
    ):
        payload = await conversation_history(
            conv_id,
            db,
            current_user=SimpleNamespace(id=user_id),
        )

    assert payload["chat_model"] == "DeepSeek-Flash"
    assert payload["reasoning_effort"] == "xhigh"
    assert payload["turns"] == [{"turn_id": "t1"}]
