"""Unit tests for Plan A desktop local-model relay, transport, and 0-credit metering."""

from __future__ import annotations

import asyncio
import base64
import json
from uuid import uuid4

import httpx
import pytest

from app.metering import bind_conversation_turn, fold_conversation_usage, record_usage
from app.platform.desktop_relay import DesktopRelayHub
from app.providers.llm import get_llm_client
from app.providers.llm.base import LLMError, bind_chat_model, parse_local_chat_model, validate_chat_model


class _FakeWebSocket:
    def __init__(self) -> None:
        self.sent: list[dict] = []
        self.on_send = None

    async def send_text(self, text: str) -> None:
        msg = json.loads(text)
        self.sent.append(msg)
        if self.on_send:
            await self.on_send(msg)


def test_validate_and_parse_local_chat_models():
    assert validate_chat_model("MiniMax-M4") == "MiniMax-M4"
    assert validate_chat_model("local:deepseek:deepseek-chat") == "local:deepseek:deepseek-chat"
    assert validate_chat_model("cli:agy:gemini-4-neon-high") == "cli:agy:gemini-4-neon-high"
    assert parse_local_chat_model("local:gemini:gemini-2.5-pro") == ("api_key", "gemini", "gemini-2.5-pro")
    assert parse_local_chat_model("cli:agy:gemini-4-neon-high") == ("cli", "agy", "gemini-4-neon-high")
    assert parse_local_chat_model("MiniMax-M4") is None

    with pytest.raises(ValueError):
        validate_chat_model("local:evil:gpt-4")
    with pytest.raises(ValueError):
        validate_chat_model("cli:evil:gemini")
    with pytest.raises(ValueError):
        validate_chat_model("local:openai:bad model with spaces")


def test_get_llm_client_routes_to_local_provider_client():
    uid = uuid4()
    with bind_chat_model("local:openai:gpt-4.1", user_id=uid):
        client = get_llm_client()
        assert client.provider == "openai"
        assert client.model == "gpt-4.1"
    with bind_chat_model("local:deepseek:deepseek-chat", user_id=uid):
        client = get_llm_client()
        assert client.provider == "deepseek"
        assert client.model == "deepseek-chat"
    with bind_chat_model("cli:agy:gemini-4-neon-high", user_id=uid):
        client = get_llm_client()
        assert client.provider == "agy"
        assert client.model == "gemini-4-neon-high"
        from app.chat.intent import intent_router

        assert intent_router.client.provider == "agy"
        assert intent_router.client.model == "gemini-4-neon-high"


@pytest.mark.asyncio
async def test_local_transport_strips_authorization_and_streams_response():
    hub = DesktopRelayHub()
    uid = uuid4()
    ws = _FakeWebSocket()
    conn = hub.register(uid, ws)  # type: ignore[arg-type]

    async def respond(msg: dict) -> None:
        if msg["type"] != "llm_request":
            return
        req_id = msg["requestId"]
        # Server must NEVER forward any Authorization header over the tunnel.
        assert "authorization" not in {k.lower() for k in msg["headers"]}
        assert msg["provider"] == "deepseek"
        conn.handle_message(
            {
                "type": "llm_response_head",
                "requestId": req_id,
                "status": 200,
                "headers": {"content-type": "text/event-stream"},
            }
        )
        conn.handle_message(
            {
                "type": "llm_response_chunk",
                "requestId": req_id,
                "dataBase64": base64.b64encode(b"data: {\"ok\":true}\n\n").decode("ascii"),
            }
        )
        conn.handle_message({"type": "llm_response_end", "requestId": req_id})

    ws.on_send = respond
    transport = hub.transport_for(uid, "deepseek")
    async with httpx.AsyncClient(transport=transport) as client:
        res = await client.post(
            "https://api.deepseek.com/v1/chat/completions",
            headers={"Authorization": "Bearer __should_be_stripped__", "Content-Type": "application/json"},
            json={"model": "deepseek-chat", "messages": []},
        )
        assert res.status_code == 200
        assert res.text == 'data: {"ok":true}\n\n'


@pytest.mark.asyncio
async def test_local_transport_fails_cleanly_when_desktop_offline():
    hub = DesktopRelayHub()
    transport = hub.transport_for(uuid4(), "openai")
    async with httpx.AsyncClient(transport=transport) as client:
        with pytest.raises(LLMError) as exc_info:
            await client.post("https://api.openai.com/v1/chat/completions", json={})
        assert exc_info.value.user_key == "provider_unavailable"


@pytest.mark.asyncio
async def test_local_model_metering_logs_tokens_and_charges_zero_credits():
    uid = uuid4()
    pid = uuid4()
    added: list[object] = []

    class _FakeDb:
        def add(self, row: object) -> None:
            added.append(row)

    with (
        bind_chat_model("local:deepseek:deepseek-chat", user_id=uid),
        bind_conversation_turn(conversation_id=uuid4(), turn_id=uuid4(), project_id=pid) as usage,
    ):
        await record_usage(
            {"prompt_tokens": 1200, "completion_tokens": 350},
            provider="deepseek",
            model="deepseek-chat",
            cost_usd=0.05,
        )

    cost = await fold_conversation_usage(
        _FakeDb(),
        user_id=uid,
        project_id=pid,
        accrued=usage.accrued,
        turn_id=uuid4(),
    )
    assert cost == 0.0
    assert len(added) == 1
    row = added[0]
    assert getattr(row, "model") == "local:deepseek:deepseek-chat"
    assert getattr(row, "cost_usd") == 0.0
    assert getattr(row, "prompt_tokens") == 1200
    assert getattr(row, "completion_tokens") == 350


@pytest.mark.asyncio
async def test_cli_relay_streams_deltas_and_returns_result():
    hub = DesktopRelayHub()
    uid = uuid4()
    ws = _FakeWebSocket()
    conn = hub.register(uid, ws)  # type: ignore[arg-type]

    async def respond(msg: dict) -> None:
        if msg["type"] != "cli_request":
            return
        req_id = msg["requestId"]
        assert msg["cli"] == "agy"
        assert msg["model"] == "gemini-4-neon-high"
        conn.handle_message({"type": "cli_delta", "requestId": req_id, "text": "Hello "})
        conn.handle_message({"type": "cli_delta", "requestId": req_id, "text": "from Gemini!"})
        conn.handle_message(
            {
                "type": "cli_end",
                "requestId": req_id,
                "text": "Hello from Gemini!",
                "usage": {"inputTokens": 42, "outputTokens": 10},
            }
        )

    ws.on_send = respond
    deltas: list[str] = []
    res = await hub.run_cli_turn(
        uid,
        cli="agy",
        model="gemini-4-neon-high",
        prompt="Say hi",
        on_delta=lambda d: deltas.append(d),
    )
    assert "".join(deltas) == "Hello from Gemini!"
    assert res["text"] == "Hello from Gemini!"
    assert res["usage"]["inputTokens"] == 42
