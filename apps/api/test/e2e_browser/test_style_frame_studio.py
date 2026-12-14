"""Offline UI and real CDP pixels, with scripted tool calls only."""

import hashlib

import pytest
from playwright.async_api import expect
from sqlalchemy import select

from app.models.tables import Composition, CreditTransaction, MediaJob, Output, SourceSnapshot
from app.providers import storage
from test.support.chat_http import tool
from test.support.style_frames import drawing, echo_frame_id

pytestmark = [pytest.mark.e2e_browser, pytest.mark.asyncio]


def proposal(scope, title):
    beat = "01–03s · A single circle comes into view, just before sunset."
    return tool(
        "answer",
        {
            "review_scope": scope,
            "frame_ids": ["receipt"],
            "awaiting_approval": True,
            "document": {
                "title": title,
                "content": beat + "\n\nHold the light. Let the sound fade.",
            },
        },
        "Look at the light in [the opening](#workbench:document/current). How does this feel?",
    )


@pytest.mark.parametrize("phone", [False, True])
async def test_style_frame_studio(studio, monkeypatch, phone):
    page = studio.page
    if phone:
        await page.set_viewport_size({"width": 375, "height": 812})
    echo_frame_id(monkeypatch, studio.llm)
    studio.script(drawing(phone), proposal("style", "First light"))
    chat = page.locator('[data-style-frame="chat"]')
    document = page.locator('[data-style-frame="document"]')
    async with page.expect_response(lambda r: r.url.endswith("/visible"), timeout=45000) as view:
        await studio.send("Propose a visual direction for a brand film.")
    assert (await view.value).status == 204
    await expect(document).to_have_count(0)
    img = chat.locator("img")
    w, h = await img.evaluate("el => [el.clientWidth, el.clientHeight]")
    assert abs(w / h - (9 / 16 if phone else 16 / 9)) < 0.02
    await studio.capture("first", chat)
    await img.click()
    await expect(page.get_by_role("dialog")).to_be_visible()
    await page.keyboard.press("Escape")
    await expect(page.get_by_role("dialog")).to_have_count(0)
    await expect(chat.get_by_role("button", name="Quote frame")).to_have_count(0)
    await expect(chat.locator("figcaption")).to_have_text("00:01 · Last light")
    await expect(chat.locator("blockquote")).to_have_count(0)
    initial = next(m for m in await studio.messages() if m.blocks)
    sid = initial.blocks[0]["frames"][0]["snapshot_id"]
    studio.script(
        tool("read_style_frame", {"snapshot_id": sid}),
        drawing(phone, "#874435"),
        proposal("script", "Last light"),
    )
    await studio.send("Make it warmer and show the script.")
    await expect(chat).to_have_count(2, timeout=45000)
    await expect(chat.last.locator("img")).to_be_attached()
    if phone:
        await expect(document).to_have_count(0)
        await page.get_by_role("button", name="the opening").last.click()
    await expect(document.locator("img")).to_be_visible()
    await expect(document.locator("figcaption")).to_have_text("00:01 · Last light")
    await expect(document.locator("blockquote")).to_have_count(0)
    await expect(page.get_by_text("A single circle", exact=False)).to_have_count(1)
    await studio.capture("joint", document)
    await expect(document.get_by_role("button", name="Quote frame")).to_have_count(0)
    if phone:
        dialog = page.get_by_role("dialog")
        await dialog.get_by_role("button", name="Close preview pane", exact=True).click()
        await expect(dialog).to_have_count(0)
    before = len(studio.llm.calls)
    streams = []
    page.on("request", lambda req: streams.append(req.url) if "/events?after_seq=" in req.url else None)
    await page.reload()
    await expect(chat).to_have_count(2)
    await expect(chat.get_by_role("button", name="Quote frame")).to_have_count(0)
    await page.locator('[data-slot="message-scroller-viewport"]').hover()
    await page.mouse.wheel(0, -2500)
    await expect(chat.first).to_be_in_viewport()
    await expect(chat.first.locator("img")).to_be_visible()
    await page.get_by_role("button", name="the opening").first.click()
    await expect(document.locator("img")).to_be_visible()
    await expect(page.get_by_role("heading", name="First light", level=1)).to_be_visible()
    assert len(studio.llm.calls) == before
    assert streams == []
    assert not any(m.mentions for m in await studio.messages())
    assert str(sid) in str(studio.llm.calls[2])
    async with studio.database() as db:
        assert not await db.scalar(
            select(CreditTransaction.id).where(CreditTransaction.kind != "grant")
        )
        for table in (Composition, Output, MediaJob):
            assert not await db.scalar(select(table.id))
        frames = list(await db.scalars(select(SourceSnapshot).order_by(SourceSnapshot.captured_at)))
        assert len(frames) == 2 and frames[0].digest != frames[1].digest
        for i, frame in enumerate(frames):
            data = await storage.read(frame.storage_key)
            assert hashlib.sha256(data).hexdigest() == frame.digest
            (studio.folder / f"fixture-{i}.png").write_bytes(data)
