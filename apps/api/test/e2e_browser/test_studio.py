"""Live Studio turns and their durable browser and PostgreSQL projections."""
import asyncio
import re
import subprocess
from pathlib import Path

from playwright.async_api import expect
import pytest
from sqlalchemy import select

from app.models.tables import Composition, CompositionVersion, SkillVersion
from test.support.db_helpers import prepared_document_args
from test.support.chat_http import tool
from scripts.eval_chat_e2e import parse_sse_frames

pytestmark = [pytest.mark.e2e_browser, pytest.mark.asyncio]

READY = "Your launch draft is ready."


async def test_opening_turn_releases_sidebar_activity(studio):
    page = studio.page
    await page.get_by_role("button", name="Open sidebar", exact=True).click()
    studio.script(tool("answer", {}, "Ready to edit."))
    response = await studio.send("Say you're ready.")
    await response.finished()
    await expect(page.get_by_text("Ready to edit.", exact=True)).to_be_visible()
    current = page.locator('[data-conversation-id][data-active="true"]')
    await expect(current).to_be_visible()
    await expect(current.locator(".ui-conv-dots")).to_have_count(0)
    await expect(page.locator('[data-slot="pending-conversation-row"]')).to_have_count(0)


def create_draft(studio):
    studio.script(tool("load_skill", {"skill_id": "kinetic-typography-craft"}),
                  tool("configure_timeline", {"name": "Launch film"}),
                  tool("insert_text", {"text": "Imagine, design, launch", "start_seconds": 0, "end_seconds": 3}),
                  tool("answer", {}, READY))


async def test_composer_context_usage_and_gallery_loading(studio):
    from asyncio import Event
    from dataclasses import replace

    from app.models.tables import Conversation

    page = studio.page
    effort = page.get_by_role("button", name="XHigh", exact=True)
    await expect(effort.locator("svg")).to_have_count(1)
    attach = page.get_by_role("button", name="Attach files", exact=True)
    await attach.hover()
    await expect(page.get_by_role("tooltip")).to_have_text("Attach files")
    studio.script(replace(tool("answer", {}, "Ready to edit."), prompt_tokens=30_000))
    response = await studio.send("Say you're ready.")
    frames = parse_sse_frames(await response.text())
    usage = [data for name, data in frames if name == "conversation.context_usage"]
    assert usage[0]["estimated"] and usage[-1]["input_tokens"] == 30_000
    assert usage[-1]["capacity"] == 1_000_000 and not usage[-1]["estimated"]
    ring = page.get_by_role("button", name="Context remaining 97%")
    await ring.hover()
    await expect(page.get_by_role("tooltip")).to_have_text("Context remaining 97%")
    await page.reload()
    await expect(ring).to_be_visible()

    # Pre-meter conversations recover an explicitly estimated reading on open.
    async with studio.database() as db:
        conversation = await db.scalar(select(Conversation).where(Conversation.project_id == studio.project))
        assert conversation.context["context_usage"]["input_tokens"] == 30_000
        conversation.context = {k: v for k, v in conversation.context.items() if k != "context_usage"}
        await db.commit()
    await page.reload()
    estimate = page.get_by_role("button", name=re.compile(r"^Context remaining ≈\d+%$"))
    await estimate.hover()
    await expect(page.get_by_role("tooltip")).to_have_text(await estimate.get_attribute("aria-label"))

    loaded = Event()
    async def delay_catalog(route):
        await loaded.wait()
        await route.continue_()
    await page.route("**/catalog/fonts", delay_catalog)
    try:
        await page.goto(page.url.split("/projects/")[0] + "/presets", wait_until="domcontentloaded")
        await expect(page.locator("[aria-busy=true] .ui-sklc").first).to_be_visible()
    finally:
        loaded.set()
    await expect(page.locator("[aria-busy=true] .ui-sklc")).to_have_count(0)


async def test_reasoning_depth_selection_matches_the_trigger_and_request(studio):
    page = studio.page
    await page.context.add_cookies([{"name": "repurposer-lang", "value": "zh", "url": page.url.split("/projects/")[0]}])
    await page.reload()
    composer = page.locator('[data-slot="chat-composer"]')
    menu = page.get_by_role("menu")
    await expect(menu).to_have_count(0)
    await composer.get_by_role("button", name="极深", exact=True).click()
    checked = menu.get_by_role("menuitemradio", checked=True)
    await expect(checked.get_by_text("极深", exact=True)).to_be_visible()
    await expect(menu).not_to_contain_text("默认")
    await menu.get_by_text("深度", exact=True).click()
    await expect(menu).to_have_count(0)
    await page.reload()
    await composer.get_by_role("button", name="深度", exact=True).click()
    await expect(checked.get_by_text("深度", exact=True)).to_be_visible()
    await page.keyboard.press("Escape")

    studio.script(tool("answer", {}, "准备好了。"))
    editor = composer.get_by_role("textbox")
    await editor.fill("回复准备好了。")
    async with page.expect_request(lambda r: r.method == "POST" and r.url.endswith("/api/v1/chat")) as pending:
        await editor.press("Enter")
    assert (await pending.value).post_data_json["reasoning_effort"] == "high"
    await expect(page.get_by_text("准备好了。", exact=True).last).to_be_visible()


async def test_mobile_composer_send_and_stop_share_toolbar_geometry(studio):
    from asyncio import Event

    async with await studio.page.context.browser.new_context(
        viewport={"width": 304, "height": 802}, has_touch=True, is_mobile=True,
        storage_state=await studio.page.context.storage_state(), reduced_motion="reduce",
    ) as context:
        page = await context.new_page()
        await page.goto(studio.page.url)
        composer = page.locator('[data-slot="chat-composer"]')
        # The saved model replaces the temporary reasoning pill once loaded.
        await expect(composer.locator(".ui-mdpc__trigger")).to_be_visible()
        buttons = composer.locator("button.composer-control, button.ui-mdpc__trigger")
        await expect(buttons).to_have_count(4)
        measure = """buttons => buttons.map(b => {
            const {x, y, width, height} = b.getBoundingClientRect();
            return [x, y, width, height, height - 2 * parseFloat(getComputedStyle(b).borderTopWidth)];
        })"""
        idle = await buttons.evaluate_all(measure)
        assert all(row[1] == idle[0][1] and row[3:] == [44, 24] for row in idle), idle
        await expect(composer.get_by_role("button", name="XHigh")).to_have_css("font-size", "13px")
        await expect(buttons.first.locator("svg")).to_have_css("width", "14px")
        assert all(a[0] + a[2] <= b[0] for a, b in zip(idle, idle[1:])), idle
        assert idle[-1][0] + idle[-1][2] <= 304
        release = Event()
        async def hold_chat(route):
            await release.wait()
            await route.continue_()
        await page.route("**/api/v1/chat", hold_chat)
        studio.script(tool("answer", {}, "Ready to edit."))
        await composer.get_by_role("textbox").fill("Start editing.")
        await buttons.last.tap()
        try:
            stop = composer.locator("button[data-stop]")
            await expect(stop).to_be_visible()
            stop_box = await stop.bounding_box()
            assert [stop_box[k] for k in ("x", "y", "width", "height")] == idle[-1][:4]
            await composer.screenshot(path=studio.folder / "mobile-composer-actions.png")
        finally:
            release.set()
        await expect(page.get_by_text("Ready to edit.", exact=True)).to_be_visible()


@pytest.mark.parametrize("width,touch", [(1280, False), (304, True)])
@pytest.mark.parametrize("surface", ["home", "chat"])
async def test_composer_toolbar_aligns_with_text(studio, width, touch, surface):
    async with await studio.page.context.browser.new_context(
        viewport={"width": width, "height": 802}, has_touch=touch, is_mobile=touch,
        color_scheme="dark", storage_state=await studio.page.context.storage_state(), reduced_motion="reduce",
    ) as context:
        page = await context.new_page()
        if surface == "home":
            await page.goto(studio.page.url.split("/projects/")[0] + "/home")
            await page.get_by_role("dialog").get_by_role("button", name="Skip", exact=True).last.click()
        else:
            await page.goto(studio.page.url)
        composer = page.locator(f'[data-slot="{surface}-composer"]')
        await composer.get_by_role("textbox").fill("给 https://agent.oxvalue.ai/")
        layout = await composer.evaluate("""el => {
            const text = document.createRange();
            text.selectNodeContents(el.querySelector('[contenteditable="true"]'));
            const plus = el.querySelector('button.composer-control[data-variant="ghost"] path').getBoundingClientRect();
            const send = el.querySelector('button.composer-control[data-variant="primary"]');
            const {left, right} = el.getBoundingClientRect();
            const faceRight = send.getBoundingClientRect().right - parseFloat(getComputedStyle(send).borderRightWidth);
            return [text.getBoundingClientRect().left - left, plus.left - left, right - faceRight, send.offsetHeight];
        }""")
        text_inset, plus_inset, send_inset, hit = layout
        assert max(layout[:3]) - min(text_inset, plus_inset, send_inset) <= 2, layout
        assert hit == (44 if touch else 36)
        await composer.screenshot(path=studio.folder / "toolbar.png")


async def test_compact_account_preferences_fit_beside_labels(studio):
    page = studio.page
    await page.locator('button.ui-as-side__item[aria-haspopup="dialog"]').click()
    menu = page.get_by_role("dialog")
    for label in ("Theme", "Language"):
        group = menu.get_by_role("radiogroup", name=label)
        button = group.get_by_role("radio").first
        await expect(button).to_have_css("height", "22px")
        caption = await menu.get_by_text(label, exact=True).bounding_box()
        bounds = await group.bounding_box()
        assert caption["x"] + caption["width"] + 4 <= bounds["x"]


async def test_cite_timed_transcript_word_in_composer(studio):
    page = studio.page
    async def with_output(route):
        response = await route.fetch()
        data = await response.json()
        data["outputs"] = [{"id": "quoted-output", "type": "video", "status": "completed",
                            "files": {"video": "/test-output.mp4"}, "composition_version_id": "quoted-version"}]
        await route.fulfill(response=response, json=data)

    await page.evaluate("localStorage.setItem('repurposer-theme', 'system')")
    await page.route("**/workbench", with_output)
    await page.route("**/quoted-version/storyboard?*", lambda route: route.fulfill(json={"words": [
        {"text": "LegitEvi", "start": 12.475, "end": 13.520, "clip_id": "vo"},
        {"text": "flips", "start": 13.520, "end": 13.900, "clip_id": "vo"},
    ]}))
    await page.route("**/test-output.mp4", lambda route: route.fulfill(status=204))
    await page.reload()
    studio.script(tool("answer", {}, "See [Preview](#workbench:output/quoted-output)."))
    await studio.send("Show the delivered video.")
    await page.get_by_role("button", name="Preview", exact=True).click()

    composer = page.get_by_role("textbox")
    await composer.fill("Change ")
    word = page.get_by_role("button", name="LegitEvi · 00:12.475–00:13.520")
    await word.hover()
    cite = page.get_by_role("button", name="Cite in chat")
    await cite.click()
    await expect(composer).to_be_focused()
    chip = composer.locator('[data-mention-id="quoted-output"][data-mention-quote="LegitEvi"]')
    await expect(chip).to_contain_text("00:12.475–00:13.520")
    for scheme, fill in [("dark", "rgba(255, 255, 255, 0.1)"), ("light", "rgba(0, 0, 0, 0.06)")]:
        await page.emulate_media(color_scheme=scheme)
        await expect(chip).to_have_css("background-color", fill)
    await expect(composer).to_contain_text("Change")
    second = page.get_by_role("button", name="flips · 00:13.520–00:13.900")
    await second.focus()
    await page.keyboard.press("Tab")
    await expect(cite).to_be_focused()
    await page.keyboard.press("Enter")
    await expect(composer.locator("[data-mention-quote]")).to_have_count(2)


async def test_revised_titles_play_inline_after_choice_and_reload(studio, monkeypatch):
    from unittest.mock import AsyncMock

    from app.models.schemas import MediaInput
    from app.models.tables import CreditTransaction, ExportJob

    # Stand in for the evidence renderer sent to the scripted model. The browser
    # still fetches and plays the real scoped video spec from the saved version.
    monkeypatch.setattr("app.tools.video.preview.saved_preview_media", AsyncMock(return_value=(
        (MediaInput(type="video", mime="video/mp4", data_url="data:video/mp4;base64,AA=="),),
        {"sheet_sha256": "a" * 64, "sample_seconds": [0], "audio_available_to_model": False},
    )))
    page = studio.page
    words = "Make an editable silent draft with two title scenes. Skip script review."
    studio.script(tool("record_creative_decision", {"kind": "skip_review", "quote": words}),
                  tool("insert_text", {"items": [
        {"text": title, "start_seconds": i * 3, "end_seconds": (i + 1) * 3}
        for i, title in enumerate(("Opening", "Ending"))
    ]}), tool("answer", {}, READY))
    await studio.send(words)
    await expect(page.get_by_text(READY, exact=True)).to_be_visible()
    async with studio.database() as db:
        ledger_before = set(await db.scalars(select(CreditTransaction.id)))
        draft = await db.scalar(select(CompositionVersion).join(
            Composition, Composition.current_version_id == CompositionVersion.id
        ).where(Composition.origin_project_id == studio.project))
        titles = {c["object"]["text"]: c["clip_id"] for t in draft.timeline["tracks"] for c in t["clips"]}
    studio.script(tool("ask_user", {"question": "Which pair of titles?", "options": [
        {"id": "bookends", "label": "First light / After dark"},
        {"id": "journey", "label": "Here / Home"},
    ]}))
    request = await studio.send("Recommend better titles for the opening and ending.")
    envelope = parse_sse_frames(await request.text())[-1][1]
    question = envelope["turn"]["active_dock"]
    ranges = [{"start_seconds": 0, "end_seconds": 2}, {"start_seconds": 4, "end_seconds": 6}]
    summary = "Both titles are in the cut."
    studio.script(
        tool("preview", {"ranges": [{"start_seconds": 1, "end_seconds": 2}]}),
        tool("edit_text", {"scope": "clip", "clip_id": titles["Opening"], "text": "First light"}),
        tool("edit_text", {"scope": "clip", "clip_id": titles["Ending"], "text": "After dark"}),
        tool("preview", {"ranges": [{"start_seconds": 2, "end_seconds": 3}]}),
        tool("preview", {"ranges": ranges, "emit_clip": True}),
        tool("answer", {}, summary),
    )
    async with page.expect_response(lambda r: r.url.endswith(f"/{question['id']}/answer")) as resumed:
        await page.get_by_role("option", name="First light / After dark").click()
    final = parse_sse_frames(await (await resumed.value).text())[-1][1]["turn"]
    assert final["turn_id"] != envelope["turn_id"]
    assert final["user"]["qa"][0]["answer"] == "First light / After dark"
    async with studio.database() as db:
        version = (await db.scalars(select(CompositionVersion).where(CompositionVersion.version == draft.version + 2, CompositionVersion.composition_id == draft.composition_id))).one()
        assert [(b["composition_version_id"], b["content_digest"], b["scrub"]) for b in (entry["block"] for entry in final["delivery"]["blocks"])] == [
            (str(version.id), version.content_digest, {"kind": "range", **window}) for window in ranges
        ]
        assert await db.scalar(select(ExportJob.id)) is None
        assert set(await db.scalars(select(CreditTransaction.id))) == ledger_before

    response = page.locator("article[data-turn-status]").filter(has_text=summary)
    players = response.locator("video[controls]")
    for reload in (False, True):
        if reload:
            await page.reload()
        await expect(page.get_by_text(summary, exact=True)).to_be_visible()
        worked = response.get_by_role("button", name=re.compile("^Worked")).last
        await expect(worked).to_have_attribute("aria-expanded", "false")
        await expect(players).to_have_count(2)
        for video in await players.all():
            await video.wait_for(state="visible")
            await expect(video).to_have_js_property("paused", True)
            await video.press("Space")
            await expect(video).to_have_js_property("paused", False)
            await video.press("Space")
            await expect(video).to_have_js_property("paused", True)


async def test_sidebar_reopen_and_navigation_reuse_loaded_lists(studio):
    from asyncio import Event

    from app.models.tables import Conversation, Message

    async with studio.database() as db:
        first = await db.scalar(select(Conversation).where(Conversation.project_id == studio.project))
        first.title = "Opening cut"
        db.add(Message(conversation_id=first.id, seq=1, role="assistant", content="Ready to edit."))
        second = Conversation(project_id=studio.project, user_id=first.user_id, title="Revised cut")
        db.add(second)
        await db.commit()
    page = studio.page
    requests = []
    release = Event()
    delay_refresh = False
    async def hold_refresh(route):
        requests.append(route.request.url)
        if delay_refresh:
            await release.wait()
        await route.continue_()
    await page.route("**/api/v1/projects?skip=0&limit=10&*", hold_refresh)
    conversation_reads = []
    page.on("request", lambda req: conversation_reads.append(req.url)
            if req.method == "GET" and req.url.endswith(f"/projects/{studio.project}/conversations") else None)
    await page.reload()
    tree = page.locator('[data-slot="project-conversations-tree"]')
    try:
        await page.get_by_role("button", name="Open sidebar", exact=True).click()
        await expect(tree.get_by_text("Opening cut", exact=True)).to_be_visible()
        baseline = (len(requests), len(conversation_reads))
        delay_refresh = True
        for conv in (first, second):
            await tree.get_by_role("button", name=re.compile(conv.title)).click()
            await expect(page).to_have_url(re.compile(str(conv.id)))
        await page.get_by_role("link", name="Home", exact=True).click()
        await expect(page).to_have_url(re.compile(r"/home$"))
        await page.get_by_role("dialog").get_by_role("button", name="Skip", exact=True).last.click()
        await page.set_viewport_size({"width": 375, "height": 760})
        opener = page.get_by_role("button", name="Open sidebar", exact=True)
        for _ in range(2):
            await opener.click()
            await expect(tree.get_by_text("Revised cut", exact=True)).to_be_visible()
            await page.get_by_role("dialog").get_by_role("button", name="Close", exact=True).click()
            await expect(tree).not_to_be_attached()
        assert (len(requests), len(conversation_reads)) == baseline
        # Even while a real refresh is in flight the sheet shows the saved rows.
        await page.evaluate("window.dispatchEvent(new Event('focus'))")
        await opener.click()
        await expect(tree.get_by_text("Revised cut", exact=True)).to_be_visible()
        assert len(requests) == baseline[0] + 1
    finally:
        release.set()


async def test_mobile_thread_stays_aligned_after_second_turn(studio):
    page = studio.page
    await page.set_viewport_size({"width": 304, "height": 802})
    for reply in ("First reply.", "Second reply."):
        studio.script(tool("answer", {}, reply))
        await studio.send(f"Say '{reply}'")
        await expect(page.get_by_text(reply, exact=True)).to_be_visible()

    log = page.get_by_role("log")
    rail = page.locator('[data-slot="turn-minimap"]')
    await expect(log).to_have_attribute("data-has-minimap", "true")
    for width in (304, 375, 767):
        await page.set_viewport_size({"width": width, "height": 802})
        await expect(rail).to_be_hidden()
        await expect(log).to_have_css("padding-left", "16px")
        await expect(log).to_have_css("padding-right", "16px")
        reply_box = await page.get_by_text("Second reply.", exact=True).bounding_box()
        composer_box = await page.locator('[data-slot="chat-composer"]').bounding_box()
        assert abs(reply_box["x"] - composer_box["x"]) <= 1

    await page.set_viewport_size({"width": 768, "height": 802})
    await expect(rail).to_be_visible()
    await expect(log).to_have_css("padding-left", "44px")


async def test_mobile_sidebar_slides_from_bottom(studio):
    page = studio.page
    await page.emulate_media(reduced_motion="no-preference")
    # Measure from the click, including the frame in which the native dialog moves focus.
    sample_motion = """(button, opening) => new Promise((resolve, reject) => {
        const frames = [];
        const deadline = performance.now() + 1500;
        function sample() {
            const panel = document.querySelector('dialog[open] .ui-dlgc__panel');
            if (panel) {
                const {top, bottom} = panel.getBoundingClientRect();
                frames.push([top, bottom]);
            }
            const done = opening ? panel && !panel.getAnimations().some(a => a.playState === 'running') : !panel;
            if (done) resolve(frames);
            else if (performance.now() > deadline) reject(new Error('Sidebar did not settle'));
            else requestAnimationFrame(sample);
        }
        button.click();
        requestAnimationFrame(sample);
    })"""
    for width, height in ((375, 740), (667, 375)):
        await page.set_viewport_size({"width": width, "height": height})
        opener = page.get_by_role("button", name="Open sidebar", exact=True)
        await expect(opener).to_be_visible()
        frames = await opener.evaluate(sample_motion, True)
        tops = [round(top, 1) for top, _ in frames]
        assert tops[0] > height - 40, (width, tops)
        assert all(b <= a + 1 for a, b in zip(tops, tops[1:])), (width, tops)
        assert abs(frames[-1][1] - height) < 1, (width, frames[-1])
        close = page.get_by_role("dialog").get_by_role("button", name="Close", exact=True)
        closing = [round(top, 1) for top, _ in await close.evaluate(sample_motion, False)]
        assert closing[-1] > (tops[-1] + height) / 2, (width, closing)
        assert all(b >= a - 1 for a, b in zip(closing, closing[1:])), (width, closing)


async def test_mobile_question_dock_and_worked_spacing(studio):
    from dataclasses import replace

    from test.support.media_helpers import group_payload

    async with await studio.page.context.browser.new_context(
        viewport={"width": 375, "height": 740}, has_touch=True, is_mobile=True,
        storage_state=await studio.page.context.storage_state(), reduced_motion="reduce",
    ) as context:
        page = await context.new_page()
        await page.goto(studio.page.url)
        items = [item.model_dump(mode="json") for item in group_payload().items[:2]]
        for option in items[0]["options"]:
            option["description"] = "使用官网的字体和颜色，让观众看到每条论断及其研究出处。" * 12
        studio.script(tool("prepare_video_materials", await prepared_document_args(studio.database, studio.project), "I checked the available footage."),
                      tool("ask_user", {"question": "Choose the production settings", "items": items},
                           "Choose the options below."))
        await replace(studio, page=page).send("Help me choose the settings for my video.")
        dock = page.locator('[data-slot="question-dock"]')
        await expect(dock).to_be_visible()
        choices = dock.get_by_role("listbox")
        for width in (320, 375, 768, 1024, 1280):
            await page.set_viewport_size({"width": width, "height": 740})
            if width < 768:
                await expect(choices).to_have_css("scrollbar-width", "none")
                assert await choices.evaluate("el => el.scrollHeight > el.clientHeight")
            size = await dock.evaluate("el => [el.scrollWidth, el.clientWidth]")
            assert size[0] == size[1], (width, size)
            assert await page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        await page.set_viewport_size({"width": 375, "height": 740})
        await expect(page.locator('[data-slot="chat-composer"]')).to_be_hidden()
        fixed = [dock.locator(".ui-dcc__head"), dock.get_by_text(items[0]["question"], exact=True), dock.get_by_role("button", name="Continue", exact=True).filter(has_text="Continue")]
        before = [await loc.bounding_box() for loc in fixed]
        await choices.evaluate("el => el.scrollTop = el.scrollHeight")
        assert await choices.evaluate("el => el.scrollTop > 0")
        assert [await loc.bounding_box() for loc in fixed] == before
        assert await dock.evaluate("el => el.scrollHeight === el.clientHeight")
        await expect(dock.get_by_role("button", name="Continue", exact=True).filter(has_text="Continue")).to_be_in_viewport()
        await dock.get_by_role("option").first.tap()
        await expect(dock.get_by_text(items[1]["question"], exact=True)).to_be_visible()
        await dock.get_by_role("option").first.tap()
        studio.script(tool("answer", {}, "Settings saved."))
        await dock.get_by_role("button", name="Submit", exact=True).tap()
        await expect(page.get_by_text("Settings saved.", exact=True)).to_be_visible()
        worked = page.get_by_role("button", name=re.compile("^Worked")).first
        await expect(worked).to_be_attached()
        reply_actions = page.locator('[data-slot="message-action-bar"]').last
        for width, gap in [(304, "12px"), (375, "12px"), (1024, "24px")]:
            await page.set_viewport_size({"width": width, "height": 360})
            await expect(reply_actions).to_have_css("margin-top", gap)
            await expect(reply_actions).to_have_css("margin-bottom", gap)
            await expect(worked).to_have_attribute("aria-expanded", "false")


async def test_question_to_video(studio):
    page = studio.page
    question = "Which direction should the launch take?"
    intro = "Let's choose a direction."
    framing = "Pick a direction below."
    ask = tool("ask_user", {"question": question, "options": [
        {"id": "bold", "label": "Bold typography"}, {"id": "quiet", "label": "Quiet editorial"},
    ]}, framing)
    ask.tool_calls.extend(tool("update_steps", {"steps": [
        {"title": "Choose a direction", "status": "in_progress"}, {"title": "Edit the film", "status": "pending"},
    ]}).tool_calls)
    studio.script(tool("prepare_video_materials", await prepared_document_args(studio.database, studio.project), intro), ask)
    response = await studio.send("Create a launch film. Ask me about its direction first.")
    frames = parse_sse_frames(await response.text())
    event, envelope = frames[-1]
    assert event == "turn.settled"
    turn = envelope["turn"]
    assert turn["final_reply"]["role"] == "framing" and turn["final_reply"]["text"] == framing
    assert turn["active_dock"]["question"]["question"] == question
    assert any(item["kind"] == "note" and item["text"] == intro for item in turn["work"]["items"])
    choice = page.get_by_role("option", name="Bold typography")
    steps = page.get_by_test_id("steps-plan-card")
    await studio.capture("01-question", page.get_by_text(framing, exact=True),
                         page.get_by_text(question, exact=True), choice)
    await page.reload()
    await expect(choice).to_be_visible()
    worked = page.get_by_role("button", name=re.compile(r"^Worked(?: for |$)"))
    await expect(worked).to_have_count(1)
    await worked.click()
    await expect(page.get_by_text(intro, exact=True)).to_be_visible()
    await worked.click()
    await expect(page.locator('[data-slot="chat-composer"] [contenteditable="true"]')).to_be_editable()
    # A creative choice does not authorize production. Ask about the actual script.
    studio.script(tool("answer", {
        "document": {"title": "Launch", "content": "Imagine, design, launch. (Each word lands in turn on black. Silence.)"},
        "awaiting_approval": True,
    }, "Review [Launch](#workbench:document/current) before I cut the draft."))
    await choice.click()
    await expect(page.get_by_role("button", name="Launch", exact=True).first).to_be_visible()
    async with studio.database() as db:
        assert not await db.scalar(select(Composition).where(Composition.origin_project_id == studio.project))
    create_draft(studio)
    await studio.send("Approved.")
    reply = page.get_by_text(READY, exact=True)
    await expect(reply).to_be_visible(timeout=15000)
    async with studio.database() as db:
        compositions = list(await db.scalars(select(Composition).where(Composition.origin_project_id == studio.project)))
        assert len(compositions) == 1
        versions = list(await db.scalars(select(CompositionVersion).where(
            CompositionVersion.composition_id == compositions[0].id)))
        head = next(v for v in versions if v.id == compositions[0].current_version_id)
        assert len(versions) == 3 and head.skill_provenance["skill_reference"]["skill_id"] == "kinetic-typography-craft"
        assert len(head.scenes) == 1
        studio.report["pg"].update(compositions=len(compositions), composition_versions=len(versions))
    rows = await studio.messages()
    assert any(row.answer and row.answer.get("option_id") == "bold" for row in rows)
    watch = next(row.intent["playback"]["title"] for row in rows if (row.intent or {}).get("playback"))
    assert watch.startswith("Watch ") and "v3" not in watch
    assert any(row.content == f"{READY}\n\n[{watch}](#workbench:version/{head.id}) "
               "Independent review is still pending for this draft." for row in rows)
    open_btn = page.get_by_role("button", name=watch, exact=True)
    await studio.capture("02-draft", reply, open_btn)
    await expect(page.get_by_title("Live draft preview")).to_be_visible(timeout=30000)
    for step in ("03-timeline", "04-reload"):
        if step.endswith("reload"):
            await page.reload()
        await expect(reply).to_be_visible()
        opener = page.get_by_role("button", name="Open preview pane", exact=True)
        if await opener.is_visible():
            await opener.click()
        player = page.get_by_role("tabpanel")
        live_frame = player.get_by_title("Live draft preview")
        await expect(live_frame).to_have_attribute("sandbox", "allow-scripts")
        await expect(player.get_by_role("button", name="Play draft")).to_be_enabled()
        await expect(player.get_by_role("slider", name="Draft frame")).to_be_enabled()
        await player.get_by_role("button", name="Play draft").click()
        await player.get_by_role("button", name="Pause draft").click()
        await expect(worked).to_have_count(2)
        decision = page.locator("article[data-turn-status]").filter(has=page.get_by_text(question, exact=True))
        # The framing is on the first turn. Its answer and proposal share the second.
        disclosure = page.locator("article[data-turn-status]").filter(
            has=page.get_by_text(framing, exact=True)
        ).get_by_role("button", name=re.compile(r"^Worked"))
        if await disclosure.get_attribute("aria-expanded") == "true":
            await disclosure.click()
        await disclosure.press("Enter")
        await expect(disclosure).to_be_focused()
        await expect(disclosure).to_have_attribute("aria-expanded", "true")
        await studio.capture(step, reply, decision.get_by_text(question, exact=True),
                             decision.get_by_text("Bold typography", exact=True),
                             page.get_by_role("tab", name=watch, exact=True), live_frame)


async def test_template_slot_preview(studio):
    page = studio.page
    create_draft(studio)
    # An unapproved write cannot produce a ready message. The editor must
    # recover with an actual proposal before this new commission is cut.
    studio.llm._generations.append(tool("answer", {
        "document": {"title": "Launch", "content": "Imagine, design, launch. (White title on black, three seconds. Silence.)"},
        "awaiting_approval": True,
    }, "Please approve [Launch](#workbench:document/current)."))
    await studio.send("Create a launch film with a title I can replace.")
    await expect(page.get_by_role("button", name="Launch", exact=True).first).to_be_visible()
    await expect(page.get_by_text(READY, exact=True)).to_have_count(0)
    create_draft(studio)
    await studio.send("Approved.")
    reply = page.get_by_text(READY, exact=True)
    await studio.capture("01-draft", reply)
    async with studio.database() as db:
        version = await db.scalar(select(CompositionVersion)
                                  .join(Composition, Composition.current_version_id == CompositionVersion.id)
                                  .where(Composition.origin_project_id == studio.project))
        version_id = str(version.id)
    saved = await page.evaluate("""async versionId => {
        const response = await fetch('/api/v1/skills/templatize', {
            method: 'POST', headers: {'Content-Type': 'application/json',
                Authorization: 'Bearer ' + localStorage.getItem('repurposer-token')},
            body: JSON.stringify({composition_version_id: versionId, save: true}),
        });
        return {status: response.status, body: await response.json()};
    }""", version_id)
    assert saved["status"] == 200, saved["body"]
    skill_id = saved["body"]["skill_version_id"]
    async with studio.database() as db:
        skills = list(await db.scalars(select(SkillVersion)))
        assert len(skills) == 1 and str(skills[0].id) == skill_id
        assert "composition_template_v1" in skills[0].capability_report["supported"]
        studio.report["pg"]["skill_versions"] = len(skills)
    studio.script(tool("answer", {}, f"Open [Launch template](#workbench:skill/{skill_id})."))
    await studio.send("Show the saved template's numbered slots.")
    receipt = page.get_by_role("button", name="Launch template", exact=True)
    for step in ("02-saved", "03-reload"):
        if step.endswith("reload"):
            await page.reload()
        await studio.capture(step, receipt, reply)
    async with page.expect_response(lambda r: f"/skills/{skill_id}/slot-preview" in r.url) as pending:
        await receipt.click()
    response = await pending.value
    assert response.status == 200
    preview = await response.json()
    assert "[01]" in preview["copyable_checklist"] and preview["slots"][0]["code"] == "[01]"
    await studio.capture("04-slot-preview", page.get_by_role("tabpanel").get_by_text(preview["slots"][0]["label_en"], exact=True))


async def test_sound_lab_preview_and_citation(studio):
    page = studio.page
    studio.script(tool("answer", {}, "Open [Sound Lab](#workbench:sounds)."))
    await studio.send("Show me the sound library.")
    await page.get_by_role("button", name="Sound Lab", exact=True).click()
    search = page.get_by_role("searchbox", name="Search sounds")
    await page.evaluate("""() => {
        const start = AudioBufferSourceNode.prototype.start;
        AudioBufferSourceNode.prototype.start = function (...args) {
            window.previewBuffer = this.buffer;
            return start.apply(this, args);
        };
    }""")
    await search.fill("glass")
    await page.get_by_text("Tap Glass", exact=True).first.click()
    await page.wait_for_function("window.previewBuffer?.numberOfChannels === 2")
    browser_hash = await page.evaluate("""async () => {
        const buf = window.previewBuffer;
        const pcm = new DataView(new ArrayBuffer(buf.length * 4));
        for (let ch = 0; ch < 2; ch++) {
            buf.getChannelData(ch).forEach((x, i) => pcm.setInt16(4*i + 2*ch, Math.round(32767*x), true));
        }
        const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", pcm.buffer));
        return Array.from(bytes, x => x.toString(16).padStart(2, "0")).join("");
    }""")
    node_hash = subprocess.check_output(
        ["node", "--import", "tsx", "--input-type=module", "-e",
         """import {synthesizeWav} from './src/index.ts'; import {createHash} from 'node:crypto';
         const {wav} = synthesizeWav({recipeId:'tap_glass'});
         console.log(createHash('sha256').update(wav.subarray(44)).digest('hex'));"""],
        cwd=Path(__file__).resolve().parents[4] / "packages/sound-engine", text=True,
    ).strip()
    assert browser_hash == node_hash
    await expect(page.get_by_role("slider")).to_have_count(7)
    pitch = page.get_by_role("slider", name="Pitch", exact=True)
    await search.fill("")
    await page.get_by_role("combobox", name="Category").click()
    await page.get_by_role("option", name="Tap", exact=True).click()
    await expect(page.get_by_text("Tap Glass", exact=True).first).to_be_visible()
    await page.get_by_text("Tap Glass", exact=True).first.click()
    await pitch.focus()
    await pitch.press("ArrowRight")
    await pitch.blur()
    await studio.capture("05-sound-lab", page)
    await page.get_by_role("button", name="Cite in chat").click()
    await expect(page.get_by_role("textbox")).to_contain_text('"pitch_st":0.5')


async def test_live_title_selection_reaches_chat(studio):
    from scripts.eval_case_checks import send_selected_title

    words = "Make a two-second editable title card for 起航. Skip script review."
    studio.script(tool("record_creative_decision", {"kind": "skip_review", "quote": words}),
                  tool("insert_text", {"text":"起航","start_seconds":0,"end_seconds":2}), tool("insert_text", {"text": "01 / 03", "start_seconds": 0, "end_seconds": 2,
                              "position": "bottom_left", "font_size": 26}), tool("answer", {}, READY))
    opening = await studio.send(words)
    done = parse_sse_frames(await opening.text())[-1][1]
    await expect(studio.page.get_by_text(READY, exact=True)).to_be_visible()
    async with studio.database() as db:
        version = (await db.scalars(select(CompositionVersion).join(
            Composition, Composition.current_version_id == CompositionVersion.id
        ).where(Composition.origin_project_id == studio.project))).one()
        assert any(clip["object"].get("text") == "01 / 03"
                   for track in version.timeline["tracks"] for clip in track["clips"])
    studio.script(tool("answer", {}, "I can see the selected title."))
    hit = await send_selected_title(studio.page, studio.project, done["conversation_id"], studio.folder,
                                    "Read this selected title.", {"scenes": version.scenes, "settings": version.settings})
    turn = parse_sse_frames((studio.folder / "turn-3.sse").read_text())[-1][1]["turn"]
    saved = next(row for row in await studio.messages() if str(row.id) == turn["turn_id"])
    assert hit["frame"] > 0
    assert hit["version_id"] == str(version.id)
    assert saved.intent["runtime_objects"] == [{**hit, "composition_id": str(version.composition_id)}]
    assert "Read this selected title." in turn["user"]["text"] and "runtime_objects" not in turn["user"]["text"]


async def test_story_direction_stays_in_one_turn_until_script_review(studio, monkeypatch):
    page = studio.page
    direction = "让观众记住什么？"
    studio.script(
        tool("prepare_video_materials", await prepared_document_args(studio.database, studio.project)),
        tool("ask_user", {
            "inline": True, "slot": "story_direction", "question": direction,
            "items": [
                {"slot": "story_direction", "question": direction, "options": [
                    {"id": "trust", "label": "每个数字都有依据"},
                    {"id": "quick", "label": "几秒钟就能完成"},
                ]},
                {"slot": "film_language", "question": "怎样讲述？", "options": [
                    {"id": "silent", "label": "只用屏幕字"},
                    {"id": "voice", "label": "用旁白"},
                ]},
            ],
        }, "我想从一个数字往回追，给观众看它的来处。"),
    )
    response = await studio.send("给产品制作一条宣传片。")
    first = parse_sse_frames(await response.text())[-1][1]["turn"]
    assert first["active_dock"]["inline"] and not first.get("final_reply")
    dock = page.locator('[data-slot="question-dock"]')
    await expect(page.get_by_text(direction, exact=True)).to_have_count(1)
    await dock.get_by_role("option").first.click()
    await expect(dock.get_by_text("怎样讲述？", exact=True)).to_be_visible()
    await dock.get_by_role("option").first.click()
    studio.script(tool("answer", {
        "document": {"title": "数字从哪里来", "content": "0–3 秒　一个数字亮起。（点击后展开出处。）"},
        "awaiting_approval": True,
    }, "我把从数字回到依据的过程写进了[完整编导稿](#workbench:document/current)。音乐在出处出现时停一拍。**如果这个停顿合适，回我可以，我就开始剪预览。**"))
    release = asyncio.Event()
    generate = studio.llm.generate_stream_with_tools

    async def wait_for_resume(**kwargs):
        await release.wait()
        return await generate(**kwargs)

    monkeypatch.setattr(studio.llm, "generate_stream_with_tools", wait_for_resume)
    articles = page.locator("article[data-turn-status]")
    try:
        await dock.get_by_role("button", name="Submit", exact=True).click()
        await expect(dock).to_have_count(0)
        await expect(articles).to_have_count(1)
        await expect(articles.get_by_text("Thinking", exact=True)).to_have_count(1)
        await expect(articles.locator('[data-slot="inline-ask"] button')).to_have_attribute("aria-expanded", "false")
        # The shared disclosure keeps its clipped children mounted for animation.
        await expect(articles.get_by_text(direction, exact=True)).not_to_be_in_viewport()
        await expect(articles.get_by_text("每个数字都有依据 · 只用屏幕字", exact=True)).not_to_be_in_viewport()
        await studio.capture("inline-resumed", articles)
    finally:
        release.set()
    for reload in (False, True):
        if reload:
            await page.reload()
        await expect(articles).to_have_count(1)
        await expect(articles).to_have_attribute("data-turn-status", "completed")
        await expect(articles.get_by_text("如果这个停顿合适，回我可以，我就开始剪预览。", exact=True)).to_be_visible()
        await expect(articles.get_by_text("每个数字都有依据", exact=True)).to_have_count(0)
        await articles.get_by_role("button", name=re.compile("^Worked")).first.click()
        ask = articles.locator('[data-slot="inline-ask"]')
        await ask.get_by_role("button", name="Asked for your input").click()
        await expect(ask.get_by_text("每个数字都有依据 · 只用屏幕字", exact=True)).to_be_visible()
    rows = await studio.messages()
    assert [str(m.id) for m in rows if m.role == "user"] == [first["turn_id"]]
