"""Offline Studio contract. No live model or creative quality verdict."""

import io
from types import SimpleNamespace
from unittest.mock import AsyncMock
from hashlib import sha256
from uuid import UUID

import pytest
from PIL import Image
from playwright.async_api import expect

from sqlalchemy import select

from app.models.tables import Composition, CompositionVersion, ExportJob
from app.providers.llm.base import ToolGeneration
from app.tools.video.agents import video_reviewer
from app.tools.video.review import ContentReviewAnswer
from test.support.style_frames import drawing, echo_frame_id
from test.support.chat_http import tool

pytestmark = [pytest.mark.e2e_browser, pytest.mark.asyncio]


def script(title, body):
    return tool(
        "answer",
        {"document": {"title": title, "content": body}, "awaiting_approval": True,
         "frame_ids": ["receipt"]},
        f"Review [{title}](#workbench:document/current).",
    )


async def test_home_nine_and_revised_documents(studio, monkeypatch):
    # These are nine tiny local test images and canned tool calls, never a
    # substitute for a creative acceptance run with the original mixed assets.
    studio.llm.capabilities.supports_tool_result_images = True
    echo_frame_id(monkeypatch, studio.llm)
    page = studio.page
    await page.goto("/".join(page.url.split("/")[:3]) + "/home")
    upload = page.get_by_role("button", name="Upload files", exact=True)
    await expect(upload).to_be_visible(timeout=20000)
    skip = page.get_by_role("button", name="Skip", exact=True)
    if await skip.count():
        await skip.first.click()
    buf = io.BytesIO()
    Image.new("RGB", (32, 24), "red").save(buf, "PNG")
    files = [
        {"name": f"source-{n}.png", "mimeType": "image/png", "buffer": buf.getvalue()}
        for n in range(11)
    ]
    async with page.expect_file_chooser() as picker:
        await upload.click()
    await (await picker.value).set_files(files)
    await expect(page.get_by_text("You can attach up to 10", exact=False).first).to_be_visible()
    async with page.expect_file_chooser() as picker:
        await upload.click()
    await (await picker.value).set_files(files[:9])
    request_text = "帮 Loop Store 制作宣传片。只要草稿，先别导出。"
    await page.get_by_role("textbox").first.fill(request_text)
    await expect(page.locator('[data-slot="spinner"]')).to_have_count(0, timeout=20000)
    old = "The title lands on the first beat. Hold on the receipt."
    new = "The title fades in before the music. Hold on the receipt."
    studio.script(drawing(), script("First draft", old))
    await studio.capture("composer", upload)
    async with page.expect_request(
        lambda r: r.url.endswith("/api/v1/chat") and r.method == "POST"
    ) as request:
        await page.get_by_role("button", name="Send", exact=True).click()
    body = (await request.value).post_data_json
    assert body["first_message"] and len(body["attachments"]) == 9
    studio.project = UUID(body["project_id"])
    await studio.capture("first", page.get_by_text(old, exact=True).last)
    assert len([m for m in await studio.messages() if m.role == "user"]) == 1
    studio.script(
        ToolGeneration(content="[Missing](#workbench:document/current)", tool_calls=[]),
        drawing(color="#624532"),
        script("Second draft", new),
    )
    await studio.send("安心是对的，但开头别让人紧张。")
    await studio.capture("second", page.get_by_text(new, exact=True).last)
    for state in ("live", "reload"):
        if state == "reload":
            await page.reload()
        for title, content in (("First draft", old), ("Second draft", new)):
            await page.get_by_role("button", name=title, exact=True).first.click()
            await studio.capture(state + title.split()[0], page.get_by_text(content, exact=True).last)
        assert "Missing" not in await page.locator("body").inner_text()
    assert len(studio.llm.calls) == 5
    rows = await studio.messages()
    assert len({row.conversation_id for row in rows}) == 1
    users = [row for row in rows if row.role == "user"]
    assert len(users) == 2 and len({a["id"] for a in users[0].attachments}) == 9
    docs = [
        (row, block)
        for row in rows
        for block in row.blocks or []
        if block.get("kind") == "director_script"
    ]
    assert [block["content"] for _, block in docs] == [old, new]
    for row, block in docs:
        assert f"#workbench:document/{block['id']}" in row.content
    studio.report["pg"].update(
        project_id=str(studio.project),
        conversation_id=str(users[0].conversation_id),
        attachments=[a["name"] for a in users[0].attachments],
        drafts=[
            {
                "message_id": str(row.id),
                "id": block["id"],
                "reply": row.content,
                "sha256": sha256(block["content"].encode()).hexdigest(),
            }
            for row, block in docs
        ],
    )


    sid = docs[-1][1]["frames"][0]["snapshot_id"]
    assert sid != docs[0][1]["frames"][0]["snapshot_id"]
    assert await page.locator('[data-style-frame="document"] img').last.is_visible()
    model = AsyncMock(side_effect=[
        ContentReviewAnswer(findings=[{
            "kind": "observed_issue", "category": "commitment", "channel": "pixels", "frame_id": "F01",
            "observed": "Missing receipt", "requirement": "Hold on the receipt.",
            "suggestion": "Add the receipt.", "preserve": "Keep title", "recheck_seconds": [0.5, 1.3],
        }]),
        ContentReviewAnswer(verdict="ready"),
    ])
    monkeypatch.setattr(video_reviewer, "client", SimpleNamespace(generate_stream=model))
    studio.script(
        tool("read_style_frame", {"snapshot_id": sid}),
        tool("insert_text", {"text": "Loop Store", "start_seconds": 0, "end_seconds": 1.5}),
        tool("insert_sfx", {"recipe_id": "select_tick", "place_at_seconds": 0.2}),
        tool("preview", {}), tool("review_video", {}),
        tool("insert_text", {"text": "Receipt", "start_seconds": 1.5, "end_seconds": 3}),
        tool("preview", {}), tool("review_video", {}),
        tool("answer", {}, "草稿已保存。"),
    )
    await studio.send("可以。")
    link = page.locator('button[data-workbench-href^="#workbench:version/"]').last
    await expect(link).to_be_visible(timeout=90000)
    assert model.await_count == 2
    async with studio.database() as db:
        comp = (await db.scalars(select(Composition).where(Composition.origin_project_id == studio.project))).one()
        versions = (await db.scalars(select(CompositionVersion).where(
            CompositionVersion.composition_id == comp.id,
        ).order_by(CompositionVersion.version))).all()
        assert len(versions) == 4 and comp.current_version_id == versions[-1].id
        assert not await db.scalar(select(ExportJob.id))
    for call, version in zip(model.await_args_list, versions[-2:], strict=True):
        parts = call.kwargs["messages"][1]["content"]
        assert str(version.id) in str(parts) and str(sid) in str(parts) and new in str(parts)
        assert "安心是对的" in str(parts) and request_text in str(parts)
        assert sum(p["type"] == "image_url" for p in parts) >= 2
    assert "Missing receipt" in str(model.await_args_list[1].kwargs["messages"])
    await studio.capture("handoff", link)
    assert (await link.inner_text()).startswith("观看") and "v4" not in await link.inner_text()
    assert await link.get_attribute("data-workbench-href") == f"#workbench:version/{versions[-1].id}"
    player = page.get_by_title("Live draft preview")
    await expect(player).to_be_visible(timeout=30000)
    for state in ("play", "reopen"):
        if state == "reopen":
            await page.reload()
        play = page.get_by_role("button", name="Play draft")
        await expect(play).to_be_enabled(timeout=30000)
        await expect(player).to_have_attribute("sandbox", "allow-scripts")
        assert str(versions[-1].id) in await player.get_attribute("src")
        await play.click()
        await expect(page.get_by_role("button", name="Pause draft")).to_be_visible()
        slider = page.locator("input[type=range]").first
        await expect(slider).to_have_value(await slider.get_attribute("max"), timeout=10000)
        await studio.capture(state, player, link)
    rows = await studio.messages()
    assert len({row.conversation_id for row in rows}) == 1
    assert [row.content for row in rows if row.role == "user"] == [
        request_text, "安心是对的，但开头别让人紧张。", "可以。",
    ]
    studio.report["pg"].update(reviewed=[str(v.id) for v in versions[-2:]], player=str(comp.current_version_id))
