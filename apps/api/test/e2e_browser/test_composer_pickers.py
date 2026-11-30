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
