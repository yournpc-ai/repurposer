"""Overflowing composer menus retain editor focus while browsing their last item."""
from playwright.async_api import expect
import pytest


@pytest.mark.e2e_browser
@pytest.mark.asyncio
async def test_scroll_composer_mentions(studio):
    page = studio.page
    names = [f"Sound {i:02}" for i in range(24)]
    await page.route(f"**/projects/{studio.project}/assets", lambda route: route.fulfill(json=[
        {"id": f"sound-{i}", "type": "audio", "title": name} for i, name in enumerate(names)
    ]))
    await page.reload()
    editor = page.get_by_role("textbox")
    menu = page.locator(".composer-picker")
    await editor.fill("@")
    last_label = names[-1]
    last = menu.get_by_role("option", name=last_label, exact=False)
    await expect(last).to_be_attached()
    await menu.hover()
    await page.mouse.wheel(0, 2500)
    await expect(last).to_be_in_viewport(ratio=1)
    await expect(editor).to_be_focused()
    await editor.press("Escape")
    await editor.fill("")
    await editor.fill("@")
    await expect(last).to_be_attached()
    await editor.press("ArrowUp")
    await expect(last).to_be_in_viewport(ratio=1)
    await editor.press("Enter")
    await expect(menu).to_have_count(0)
    await expect(editor).to_contain_text(last_label)


@pytest.mark.e2e_browser
@pytest.mark.asyncio
async def test_search_library_at_original_mention_position(studio):
    page = studio.page
    await page.route("**/assets/library/materials", lambda route: route.fulfill(json=[
        {"id": "sky", "type": "image", "title": "sky.jpg"},
        {"id": "sky-video", "type": "video", "title": "sky.mp4"},
    ]))
    editor = page.get_by_role("textbox")
    await editor.fill("Use  here")
    await editor.evaluate("(el) => window.getSelection().collapse(el.firstChild, 4)")
    await page.keyboard.insert_text("@")
    await expect(page.get_by_role("listbox")).to_be_visible()
    await page.get_by_role("tab", name="Library", exact=False).click()
    search = page.get_by_role("searchbox")
    await search.fill("missing")
    await expect(page.get_by_text("No matches", exact=True)).to_be_visible()
    await search.fill("sky")
    await page.get_by_role("combobox", name="All types").select_option("image")
    await expect(page.get_by_role("listbox").get_by_role("option")).to_have_count(1)
    await search.press("Enter")
    await expect(editor).to_be_focused()
    await expect(editor).to_contain_text("Use @sky.jpg")
    await expect(editor).to_contain_text("here")
    await expect(editor.locator('[data-mention-id="sky"]')).to_have_count(1)
    await editor.fill("/rough-cut")
    await expect(page.locator(".composer-picker")).to_have_count(0)


@pytest.mark.e2e_browser
@pytest.mark.asyncio
async def test_composer_uploads_music_formats_as_audio(studio, tmp_path):
    import os
    import subprocess

    from sqlalchemy import select
    from app.models.tables import Asset
    from app.providers import storage
    from test.support.chat_http import tool

    attach = studio.page.get_by_role("button", name="Attach files")
    for ext, mime in (("mp3", "audio/mpeg"), ("wav", "audio/wav"), ("m4a", "")):
        path = tmp_path / f"my-music.{ext}"
        subprocess.run([os.getenv("ROOKIE_FFMPEG", "ffmpeg"), "-loglevel", "error", "-f", "lavfi",
                        "-i", "sine=frequency=440:duration=0.25", str(path)], check=True)
        async with studio.page.expect_response(lambda r: r.request.method == "POST" and
                                                r.url.endswith(f"/projects/{studio.project}/assets")) as pending:
            async with studio.page.expect_file_chooser() as chosen:
                await attach.click()
            await (await chosen.value).set_files({"name": path.name, "mimeType": mime, "buffer": path.read_bytes()})
        assert (await pending.value).ok
    async with studio.database() as db:
        assets = list(await db.scalars(select(Asset).where(Asset.project_id == studio.project,
                                                           Asset.title.like("my-music.%"))))
        assert len(assets) == 3 and all(a.type == "audio" for a in assets)
        for asset in assets:
            assert await storage.read(asset.file_url) == (tmp_path / asset.title).read_bytes()
    await expect(studio.page.locator('[data-upload-state="done"]')).to_have_count(3)
    editor = studio.page.get_by_role("textbox")
    await editor.fill("@my-music")
    await expect(studio.page.get_by_role("listbox").get_by_role("option")).to_have_count(3)
    await editor.press("Escape")
    studio.script(tool("answer", {}, "The three recordings are attached."))
    response = await studio.send("Keep my music with this project.")
    attachments = response.request.post_data_json["attachments"]
    assert {a["id"] for a in attachments} == {str(a.id) for a in assets}


@pytest.mark.e2e_browser
@pytest.mark.asyncio
async def test_model_picker_applies_model_and_effort_to_chat(studio):
    from test.support.chat_http import tool

    page = studio.page
    trigger = page.locator(".ui-mdpc__trigger")
    await trigger.click()
    menu = page.get_by_role("dialog", name="Chat model")
    await menu.get_by_role("option", name="M4,", exact=False).click()
    await trigger.press("ArrowDown")
    await menu.get_by_role("radio", name="Max", exact=True).click()
    await menu.get_by_role("button", name="Media models", exact=False).click()
    await expect(menu.get_by_text("speech-2.8-hd")).to_be_visible()
    await page.keyboard.press("Escape")
    await expect(trigger).to_be_focused()
    studio.script(tool("answer", {}, "Ready to help."))
    response = await studio.send("Describe this project.")
    body = response.request.post_data_json
    assert (body["chat_model"], body["reasoning_effort"]) == ("MiniMax-M4", "max")
