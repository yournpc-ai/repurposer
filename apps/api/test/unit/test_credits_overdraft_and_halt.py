"""Unit tests for negative-balance chat settlement and immediate CreditsInsufficientError halt."""
from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import pytest


@pytest.mark.asyncio
async def test_charge_chat_tokens_allows_negative_balance_via_mutate():
    from app.platform import billing

    db = MagicMock()
    db.scalar = AsyncMock(return_value=None)
    user_id = uuid4()
    turn_id = uuid4()

    with (
        patch.object(billing, "get_or_create_wallet", new=AsyncMock()),
        patch.object(billing, "_mutate", new=AsyncMock()) as mutate_mock,
        patch.object(billing.settings, "credits_cost_multiplier", 1.5),
    ):
        charged = await billing.charge_chat_tokens(
            db,
            user_id=user_id,
            turn_id=turn_id,
            cost_usd=0.18,
            prompt_tokens=1000,
            completion_tokens=200,
            model="DeepSeek-Flash",
        )

    assert charged == 27
    mutate_mock.assert_awaited_once()
    kwargs = mutate_mock.await_args.kwargs
    assert kwargs["user_id"] == user_id
    assert kwargs["kind"] == "capture"
    assert kwargs["amount"] == -27
    assert "require_balance" not in kwargs or kwargs["require_balance"] is None


def test_failure_detail_maps_credits_insufficient_error():
    from app.chat.routes import _failure_detail
    from app.platform.billing import CreditsInsufficientError

    detail = _failure_detail(CreditsInsufficientError(balance=-17, required=7), "zh")
    assert detail == {"code": "credits.insufficient", "balance": -17, "required": 7}


@pytest.mark.asyncio
async def test_prepare_chat_turn_gates_cloud_models_when_balance_not_positive():
    from app.chat import service
    from app.models.schemas import ChatRequest
    from app.platform.billing import CreditsInsufficientError

    db = MagicMock()
    user_id = uuid4()
    req = ChatRequest(project_id=uuid4(), message="Make a 45s video", chat_model="DeepSeek-Flash")

    with (
        patch.object(service, "peek_balance", new=AsyncMock(return_value=-12)),
        patch("app.config.settings.credits_cost_multiplier", 1.5),
    ):
        with pytest.raises(CreditsInsufficientError) as exc_info:
            await service.prepare_chat_turn(db, user_id, req)

    assert exc_info.value.balance == -12
    assert exc_info.value.required == 1


@pytest.mark.asyncio
async def test_editor_tool_propagates_credits_insufficient_instead_of_swallowing():
    from app.chat import editor
    from app.platform.billing import CreditsInsufficientError

    turn = SimpleNamespace(
        db=MagicMock(),
        project=SimpleNamespace(id=uuid4(), user_id=uuid4()),
        conversation_id=uuid4(),
        turn_id=uuid4(),
        text="Record the voiceover now",
        _video_base_ref=None,
    )
    args = editor.GenerateVoiceArgs(
        voice_id=str(uuid4()),
        text="Hello from the miniature workshop.",
        language="en",
    )
    with patch("app.chat.editor_media.generate_media", new=AsyncMock(side_effect=CreditsInsufficientError(balance=0, required=7))):
        with pytest.raises(CreditsInsufficientError) as exc_info:
            await editor.execute_editor(turn, "generate_voice", args)

    assert exc_info.value.balance == 0
    assert exc_info.value.required == 7
