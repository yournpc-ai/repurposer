"""Scripted provider gate for review visibility. No live quality claim."""

from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from playwright.async_api import expect

from app.tools.video.agents import video_reviewer
from app.tools.video.review import ContentReviewAnswer
from test.support.chat_http import tool

pytestmark = [pytest.mark.e2e_browser, pytest.mark.asyncio]


async def test_director_status_and_reload(studio, monkeypatch):
    studio.llm.capabilities.supports_tool_result_images = True
    model = AsyncMock(
        return_value=ContentReviewAnswer(verdict="ready", summary="INTERNAL_REVIEW_ONLY")
    )
    monkeypatch.setattr(video_reviewer, "client", SimpleNamespace(generate_stream=model))
    first = "Add the title Receipt from 0 to 2 seconds."
    studio.script(
        tool(
            "record_creative_decision",
            {"kind": "operation", "operation": "insert_text", "quote": first},
        ),
        tool("insert_text", {"text": "Receipt", "start_seconds": 0, "end_seconds": 2}),
        tool("answer", {}, "The title is in place."),
    )
    await studio.send(first)
    await expect(studio.page.get_by_text("The title is in place.", exact=True)).to_be_visible()
    studio.script(tool("review_video", {}), tool("answer", {}, "I checked the draft."))
    await studio.send("Please review this draft.")
    page = studio.page
    for state in ("first", "reload"):
        if state == "reload":
            await page.reload()
        reply = page.get_by_text("I checked the draft.", exact=True)
        await expect(reply).to_be_visible(timeout=75000)
        assert model.await_count == 1
        parts = model.await_args.kwargs["messages"][1]["content"]
        assert any(p["type"] == "image_url" for p in parts)
        fold = page.locator('[data-slot="work-fold"]').last
        await fold.get_by_role("button", name="Worked", exact=False).first.click()
        await studio.capture(
            state, reply, page.get_by_text("Director review complete", exact=False).last
        )
        assert "INTERNAL_REVIEW_ONLY" not in await page.locator("body").inner_text()
