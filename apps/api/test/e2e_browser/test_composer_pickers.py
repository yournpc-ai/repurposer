"""Overflowing composer menus retain editor focus while browsing their last item."""
from playwright.async_api import expect
import pytest


@pytest.mark.e2e_browser
@pytest.mark.asyncio
async def test_scroll_composer_pickers(studio):
    page = studio.page
    names = [f"Sound {i:02}" for i in range(24)]
    modes = [f"Mode {i:02}" for i in range(24)]
    await page.route(f"**/projects/{studio.project}/assets", lambda route: route.fulfill(json=[
        {"id": f"sound-{i}", "type": "audio", "title": name} for i, name in enumerate(names)
    ]))
    await page.route("**/api/v1/chat/skills", lambda route: route.fulfill(json={"items": [
        {"reference": {"kind": "builtin", "skill_id": f"mode-{i}", "version": "1"},
         "skill_id": f"mode-{i}", "name": name, "description": "Editing mode", "capabilities": []}
        for i, name in enumerate(modes)
    ]}))
    await page.reload()
    editor = page.get_by_role("textbox")
    menu = page.locator(".composer-picker")
    for trigger, last_label in (("@", names[-1]), ("/", modes[-1])):
        await editor.fill(trigger)
        last = menu.get_by_role("button", name=last_label, exact=False)
        await expect(last).to_be_attached()
        await menu.hover()
        await page.mouse.wheel(0, 2500)
        await expect(last).to_be_in_viewport(ratio=1)
        await expect(editor).to_be_focused()
        await editor.press("Escape")
        await editor.fill("")
        await editor.fill(trigger)
        await expect(last).to_be_attached()
        await editor.press("ArrowUp")
        await expect(last).to_be_in_viewport(ratio=1)
        await editor.press("Enter")
        await expect(menu).to_have_count(0)
        await expect(editor).to_contain_text(last_label)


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
    await attach.click()
    panel = studio.page.get_by_role("dialog", name="Attach files")
    chooser = panel.locator('input[type="file"][multiple]')
    for ext, mime in (("mp3", "audio/mpeg"), ("wav", "audio/wav"), ("m4a", "")):
        path = tmp_path / f"my-music.{ext}"
        subprocess.run([os.getenv("ROOKIE_FFMPEG", "ffmpeg"), "-loglevel", "error", "-f", "lavfi",
                        "-i", "sine=frequency=440:duration=0.25", str(path)], check=True)
        async with studio.page.expect_response(lambda r: r.request.method == "POST" and
                                                r.url.endswith(f"/projects/{studio.project}/assets")) as pending:
            await chooser.set_input_files({"name": path.name, "mimeType": mime, "buffer": path.read_bytes()})
        assert (await pending.value).ok
    async with studio.database() as db:
        assets = list(await db.scalars(select(Asset).where(Asset.project_id == studio.project,
                                                           Asset.title.like("my-music.%"))))
        assert len(assets) == 3 and all(a.type == "audio" for a in assets)
        for asset in assets:
            assert await storage.read(asset.file_url) == (tmp_path / asset.title).read_bytes()
    await panel.press("Escape")
    studio.script(tool("answer", {}, "The three recordings are attached."))
    response = await studio.send("Keep my music with this project.")
    attachments = response.request.post_data_json["attachments"]
    assert {a["id"] for a in attachments} == {str(a.id) for a in assets}
