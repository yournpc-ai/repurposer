"""Unit tests for Rookie's native /api/v1/automations SSE engine and email delivery."""

from __future__ import annotations

import json
import uuid

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from app.dependencies import get_current_user_required, get_db
from app.metering import record_usage
from app.platform.automations import _markdown_to_simple_html, automations_router
from app.providers.llm.base import ToolCall, ToolGeneration


class _FakeUser:
    def __init__(self):
        self.id = uuid.uuid4()
        self.email = "founder@rookie.ai"


class _FakeDb:
    async def commit(self):
        return None


def _make_app(user: _FakeUser) -> FastAPI:
    app = FastAPI()
    app.include_router(automations_router, prefix="/api/v1/automations")
    app.dependency_overrides[get_current_user_required] = lambda: user
    app.dependency_overrides[get_db] = lambda: _FakeDb()
    return app


def _parse_sse(raw: str) -> list[tuple[str, dict]]:
    events: list[tuple[str, dict]] = []
    for block in raw.strip().split("\n\n"):
        ev_name = "message"
        data_line = ""
        for line in block.splitlines():
            if line.startswith("event:"):
                ev_name = line.split(":", 1)[1].strip()
            elif line.startswith("data:"):
                data_line = line.split(":", 1)[1].strip()
        if data_line:
            events.append((ev_name, json.loads(data_line)))
    return events


@pytest.mark.asyncio
async def test_automations_cloud_leads_runs_tools_emits_leads_and_bills_credits(monkeypatch):
    user = _FakeUser()
    billed: list[dict] = []

    class _FakeClient:
        provider = "minimax"

        def __init__(self):
            self.calls = 0

        async def generate_stream_with_tools(self, *, messages, tools, on_delta=None, **_kwargs):
            self.calls += 1
            if self.calls == 1:
                await record_usage({"prompt_tokens": 500, "completion_tokens": 40}, provider="minimax", model="DeepSeek-Flash")
                return ToolGeneration(
                    content="",
                    tool_calls=[ToolCall(id="tc_1", name="search_web", arguments={"query": "Show HN video"})],
                )
            if on_delta:
                await on_delta("Scouting complete.")
            await record_usage({"prompt_tokens": 900, "completion_tokens": 120}, provider="minimax", model="DeepSeek-Flash")
            return ToolGeneration(
                content="Scouting complete.",
                tool_calls=[
                    ToolCall(
                        id="tc_2",
                        name="emit_leads",
                        arguments={
                            "summary": "Found 1 launch.",
                            "leads": [
                                {
                                    "productName": "ClipCraft",
                                    "platform": "Show HN",
                                    "postUrl": "https://news.ycombinator.com/item?id=123",
                                    "websiteUrl": "https://clipcraft.example",
                                    "commentDraft": "Love the timeline scrub speed.",
                                    "composerPrompt": "Make a 20s launch video for ClipCraft.",
                                }
                            ],
                        },
                    )
                ],
            )

    fake_client = _FakeClient()
    monkeypatch.setattr("app.platform.automations.peek_balance", lambda _db, _uid: _async_val(1000))
    monkeypatch.setattr("app.platform.automations.get_llm_client", lambda: fake_client)
    monkeypatch.setattr(
        "app.platform.automations.web_search",
        lambda q, max_results=8: _async_val([{"title": "ClipCraft", "url": "https://news.ycombinator.com/item?id=123", "snippet": "Launch"}]),
    )

    async def fake_charge(_db, **kwargs):
        billed.append(kwargs)
        return 7

    class _FakeSessionCtx:
        async def __aenter__(self):
            return _FakeDb()

        async def __aexit__(self, *args):
            return False

    monkeypatch.setattr("app.platform.automations.AsyncSessionLocal", lambda: _FakeSessionCtx())
    monkeypatch.setattr("app.platform.automations.charge_chat_tokens", fake_charge)

    app = _make_app(user)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.post(
            "/api/v1/automations/run",
            json={"kind": "leads", "prompt": "Find launches", "model": "DeepSeek-Flash", "day": "2026-12-21"},
        )
    assert resp.status_code == 200
    events = _parse_sse(resp.text)
    names = [e[0] for e in events]
    assert "start" in names
    assert "tool" in names
    assert "result" in names
    result = dict(events)["result"]
    assert result["structured"]["leads"][0]["productName"] == "ClipCraft"
    assert result["usage"]["creditsCharged"] == 7
    assert len(billed) == 1
    assert billed[0]["billing_phase"] == "automation"


@pytest.mark.asyncio
async def test_automations_byok_daily_report_charges_zero_credits(monkeypatch):
    user = _FakeUser()
    charge_called = False

    class _FakeByokClient:
        async def generate_stream_with_tools(self, *, messages, tools, on_delta=None, **_kwargs):
            report = "# Daily Report\n- 3 leads scouted\n- 2 videos created"
            if on_delta:
                await on_delta(report)
            await record_usage({"prompt_tokens": 600, "completion_tokens": 80}, provider="anthropic", model="claude-sonnet-4-6")
            return ToolGeneration(
                content=report,
                tool_calls=[],
            )

    async def fake_charge(_db, **kwargs):
        nonlocal charge_called
        charge_called = True
        return 10

    monkeypatch.setattr("app.platform.automations.get_llm_client", lambda: _FakeByokClient())
    monkeypatch.setattr("app.platform.automations.charge_chat_tokens", fake_charge)

    app = _make_app(user)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.post(
            "/api/v1/automations/run",
            json={
                "kind": "daily_report",
                "prompt": "Summarize today",
                "model": "local:anthropic:claude-sonnet-4-6",
                "day": "2026-12-21",
                "local_context": {"summary": {"leads": 3, "videos": 2, "comments": 1, "skipped": 0}},
            },
        )
    assert resp.status_code == 200
    events = _parse_sse(resp.text)
    start_ev = next(d for n, d in events if n == "start")
    assert start_ev["provider"] == "byok"
    result_ev = next(d for n, d in events if n == "result")
    assert "# Daily Report" in result_ev["text"]
    assert result_ev["usage"]["creditsCharged"] == 0
    assert charge_called is False


def test_markdown_to_simple_html_escapes_html_and_renders_links():
    rendered = _markdown_to_simple_html("# Report <script>x</script>\n- [Show HN](https://news.ycombinator.com/item?id=1)")
    assert "<script>" not in rendered
    assert "&lt;script&gt;" in rendered
    assert "href='https://news.ycombinator.com/item?id=1'" in rendered


async def _async_val(val):
    return val
