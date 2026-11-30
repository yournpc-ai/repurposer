"""Live Studio turns and their durable browser and PostgreSQL projections."""
import re
import subprocess
from pathlib import Path

from playwright.async_api import expect
import pytest
from sqlalchemy import select

from app.editing.catalog import MOTION_BLOCK_CATALOG
from app.models.tables import Composition, CompositionVersion, SkillVersion
from test.support.chat_http import tool
from scripts.eval_chat_e2e import parse_sse_frames

pytestmark = [pytest.mark.e2e_browser, pytest.mark.asyncio]

PRESETS = ["kinetic_beat:typewriter_swap", "kinetic_beat:marquee_wall", "ui_montage:fan_slide"]
READY = "Your launch draft is ready."


def create_draft(studio):
    studio.script(tool("load_skill", {"skill_id": "kinetic-launch"}),
                  tool("create_video", {"name": "Launch film", "motion_blocks": [
                      {"block_id": "kinetic_beat", "duration_seconds": 3,
                       "props": {"mode": "typewriter_swap", "words": ["Imagine", "Design", "Launch"]}},
                  ]}), tool("answer", {}, READY))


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
    await page.route("**/catalog/blocks?**", delay_catalog)
    try:
        await page.goto(page.url.split("/projects/")[0] + "/presets", wait_until="domcontentloaded")
        await expect(page.locator("[aria-busy=true] .ui-sklc").first).to_be_visible()
    finally:
        loaded.set()
    await expect(page.locator("[aria-busy=true] .ui-sklc")).to_have_count(0)


async def test_mobile_composer_send_and_stop_share_toolbar_geometry(studio):
    from asyncio import Event

    async with await studio.page.context.browser.new_context(
        viewport={"width": 304, "height": 802}, has_touch=True, is_mobile=True,
        storage_state=await studio.page.context.storage_state(), reduced_motion="reduce",
    ) as context:
        page = await context.new_page()
        await page.goto(studio.page.url)
        composer = page.locator('[data-slot="chat-composer"]')
        buttons = composer.locator("button.composer-control")
        await expect(buttons).to_have_count(4)
        measure = """buttons => buttons.map(b => {
            const {x, y, width, height} = b.getBoundingClientRect();
            return [x, y, width, height, height - 2 * parseFloat(getComputedStyle(b).borderTopWidth)];
        })"""
        idle = await buttons.evaluate_all(measure)
        assert all(row[1] == idle[0][1] and row[3:] == [44, 24] for row in idle), idle
        await expect(composer.get_by_role("button", name="XHigh")).to_have_css("font-size", "12px")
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
        {"mp4_sha256": "a" * 64, "sample_seconds": [0], "audio_available_to_model": False},
    )))
    page = studio.page
    studio.script(tool("create_video", {"name": "Bookends", "motion_blocks": [
        {"block_id": "statement_hook", "duration_seconds": 3, "props": {"headline": title}}
        for title in ("Opening", "Ending")
    ]}), tool("answer", {}, READY))
    await studio.send("Make an editable silent draft with two title scenes.")
    await expect(page.get_by_text(READY, exact=True)).to_be_visible()
    async with studio.database() as db:
        ledger_before = set(await db.scalars(select(CreditTransaction.id)))
    studio.script(tool("ask_user", {"question": "Which pair of titles?", "options": [
        {"id": "bookends", "label": "First light / After dark"},
        {"id": "journey", "label": "Here / Home"},
    ]}))
    request = await studio.send("Recommend better titles for the opening and ending.")
    envelope = parse_sse_frames(await request.text())[-1][1]
    question = envelope["assistant_message"]
    ranges = [{"start_seconds": 0, "end_seconds": 2}, {"start_seconds": 4, "end_seconds": 6}]
    summary = "Both titles are in the cut."
    studio.script(
        tool("preview_range", {"start_seconds": 1, "end_seconds": 2}),
        tool("update_motion_block", {"patches": [
            {"clip_id": "clp_mg_1", "props_patch": {"headline": "First light"}},
            {"clip_id": "clp_mg_2", "props_patch": {"headline": "After dark"}},
        ]}),
        tool("preview_range", {"start_seconds": 2, "end_seconds": 3}),
        tool("preview_range", {"ranges": ranges}),
        tool("answer", {}, summary),
    )
    async with page.expect_response(lambda r: r.url.endswith(f"/{question['id']}/answer")) as resumed:
        await page.get_by_role("option", name="First light / After dark").click()
    final = parse_sse_frames(await (await resumed.value).text())[-1][1]["follow_up"]
    assert final["run_id"] == question["run_id"]
    assert final["turn_id"] == question["turn_id"] == envelope["user_message"]["id"]
    async with studio.database() as db:
        version = (await db.scalars(select(CompositionVersion).where(CompositionVersion.version == 2))).one()
        assert [(b["composition_version_id"], b["content_digest"], b["scrub"]) for b in final["blocks"]] == [
            (str(version.id), version.content_digest, {"kind": "range", **window}) for window in ranges
        ]
        assert await db.scalar(select(ExportJob.id)) is None
        assert set(await db.scalars(select(CreditTransaction.id))) == ledger_before

    response = page.locator('[data-slot="assistant-response"]').filter(has_text=summary)
    players = response.locator("[data-preview-slot]")
    for reload in (False, True):
        if reload:
            await page.reload()
        await expect(page.get_by_text(summary, exact=True)).to_be_visible()
        worked = response.get_by_role("button", name=re.compile("^Worked")).last
        await expect(worked).to_have_attribute("aria-expanded", "false")
        await expect(players).to_have_count(2)
        for player in await players.all():
            await player.hover()
            await player.get_by_role("button", name="Play video").click()
            await player.get_by_role("button", name="Pause video").click()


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
        studio.script(tool("list_project_media", {}, "I checked the available footage."),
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
        fixed = [dock.locator(".ui-dcc__head"), dock.get_by_text(items[0]["question"], exact=True), dock.locator(".ui-dcc__foot")]
        before = [await loc.bounding_box() for loc in fixed]
        await choices.evaluate("el => el.scrollTop = el.scrollHeight")
        assert await choices.evaluate("el => el.scrollTop > 0")
        assert [await loc.bounding_box() for loc in fixed] == before
        assert await dock.evaluate("el => el.scrollHeight === el.clientHeight")
        await expect(dock.get_by_role("button", name="Next", exact=True).filter(has_text="Next")).to_be_in_viewport()
        await dock.get_by_role("option").first.tap()
        await expect(dock.get_by_text(items[1]["question"], exact=True)).to_be_visible()
        await dock.get_by_role("option").first.tap()
        studio.script(tool("answer", {}, "Settings saved."))
        await dock.get_by_role("button", name="Submit", exact=True).tap()
        await expect(page.get_by_text("Settings saved.", exact=True)).to_be_visible()
        worked = page.get_by_role("button", name=re.compile("^Worked")).first
        await expect(worked).to_be_attached()
        item = worked.locator('xpath=ancestor::*[@data-slot="message-scroller-item"][1]')
        turn = page.locator('[data-slot="turn-block"]').filter(has=worked)
        actions = turn.locator('[data-slot="user-message-action-bar"]').first
        response = turn.locator('[data-slot="assistant-response"]').first
        for width, margin, gap in [(304, "-6px", 16), (375, "-6px", 16), (1024, "0px", 24)]:
            await page.set_viewport_size({"width": width, "height": 740})
            await expect(item).to_have_css("margin-top", margin)
            await expect(item).to_have_css("margin-bottom", margin)
            actions_box = await actions.bounding_box()
            response_box = await response.bounding_box()
            assert abs(response_box["y"] - (actions_box["y"] + actions_box["height"]) - gap) <= 1


async def test_question_to_video(studio):
    page = studio.page
    question = "Which direction should the launch take?"
    intro = "Let's choose a direction."
    ask = tool("ask_user", {"question": question, "options": [
        {"id": "bold", "label": "Bold typography"}, {"id": "quiet", "label": "Quiet editorial"},
    ]}, "Pick a direction below.")
    ask.tool_calls.extend(tool("update_steps", {"steps": [
        {"title": "Choose a direction", "status": "in_progress"}, {"title": "Edit the film", "status": "pending"},
    ]}).tool_calls)
    studio.script(tool("list_project_media", {}, intro), ask)
    response = await studio.send("Create a launch film. Ask me about its direction first.")
    frames = parse_sse_frames(await response.text())
    assert any(intro in str(payload) for event, payload in frames if event in {"assistant.interim_prose", "assistant.delta"}), frames
    choice = page.get_by_role("option", name="Bold typography")
    waiting = page.get_by_role("button", name=re.compile(r"Waiting for your answer… .+"))
    steps = page.get_by_test_id("steps-plan-card")
    await expect(steps.get_by_text("Choose a direction")).to_be_visible()
    await studio.capture("01-question", page.get_by_text(re.compile("Let.s choose a direction")), choice, waiting)
    await page.reload()
    await expect(choice).to_be_visible()
    await expect(steps.get_by_text("Choose a direction")).to_be_visible()
    await expect(waiting).to_be_visible()
    worked = page.get_by_role("button", name=re.compile("^Worked for"))
    await expect(worked).to_have_count(0)
    await expect(page.locator('[data-slot="chat-composer"] [contenteditable="true"]')).to_be_editable()
    create_draft(studio)
    await choice.click()
    reply = page.get_by_text(READY, exact=True)
    await expect(reply).to_be_visible(timeout=15000)
    async with studio.database() as db:
        compositions = list(await db.scalars(select(Composition).where(Composition.origin_project_id == studio.project)))
        assert len(compositions) == 1
        versions = list(await db.scalars(select(CompositionVersion).where(
            CompositionVersion.composition_id == compositions[0].id)))
        assert len(versions) == 1 and versions[0].skill_provenance["skill_reference"]["skill_id"] == "kinetic-launch"
        studio.report["pg"].update(compositions=len(compositions), composition_versions=len(versions))
    rows = await studio.messages()
    assert any(row.answer and row.answer.get("option_id") == "bold" for row in rows)
    assert any(row.content == READY for row in rows)
    open_btn = page.get_by_role("button", name="Open preview pane")
    await studio.capture("02-draft", reply, open_btn)
    await open_btn.click()
    for step in ("03-timeline", "04-reload"):
        if step.endswith("reload"):
            await page.reload()
        await expect(reply).to_be_visible()
        opener = page.get_by_role("button", name="Open preview pane", exact=True)
        if await opener.is_visible():
            await opener.click()
        player = page.get_by_role("tabpanel")
        await expect(player.get_by_role("button", name="Play video")).to_be_attached()
        await expect(worked).to_have_count(1)
        await expect(steps).to_have_count(0)
        chip = page.get_by_role("button", name="Bold typography", exact=True)
        if not await chip.is_visible():
            await worked.click()
        await chip.focus()
        await expect(page.get_by_text(question, exact=True)).to_be_visible()
        await studio.capture(step, reply, chip,
                             player.get_by_text("Launch film", exact=True), player.get_by_text("Scenes (1)", exact=True))


async def test_preset_selection(studio):
    page = studio.page
    studio.script(tool("show_video_presets", {"preset_ids": PRESETS}),
                  tool("answer", {}, "Choose a motion study."))
    response = await studio.send("Show me three motion presets.")
    frames = parse_sse_frames(await response.text())
    birth = next(p for e, p in frames if e == "assistant.candidates")
    assert [m["preset_id"] for m in birth["members"]] == PRESETS
    plays = page.get_by_role("button", name=re.compile("^Play "))
    use = page.get_by_role("button", name="Use", exact=True)
    ordinals = [page.get_by_text(n, exact=True) for n in ("01", "02", "03")]
    await expect(plays).to_have_count(3)
    titles = await plays.evaluate_all("buttons => buttons.map(b => b.getAttribute('aria-label'))")
    await expect(use).to_have_count(3)
    await studio.capture("01-candidates", *ordinals)
    studio.script(tool("select_video_preset", {"candidate_set_id": birth["candidate_set_id"], "member_index": 1}),
                  tool("answer", {}, "The second motion study is selected."))
    await use.nth(1).click()
    selected = page.get_by_role("button", name="Selected", exact=True)
    await expect(page.get_by_text("The second motion study is selected.", exact=True)).to_be_visible()
    for step in ("02-selection", "03-reload"):
        if step.endswith("reload"):
            await page.reload()
        await expect(plays).to_have_count(3)
        assert await plays.evaluate_all("buttons => buttons.map(b => b.getAttribute('aria-label'))") == titles
        buttons = page.get_by_role("button", name=re.compile("^(Use|Selected)$"))
        await expect(buttons.nth(1)).to_have_attribute("aria-pressed", "true")
        await expect(use).to_have_count(2)
        await studio.capture(step, *ordinals, selected)
    logs = [r.intent for r in await studio.messages() if (r.intent or {}).get("type") == "candidates_log"]
    assert any(e.get("selected") == [1] and e["candidate_set_id"] == birth["candidate_set_id"]
               for log in logs for e in log["events"])
    studio.report["pg"]["candidates_log"] = len(logs)


async def test_template_slot_preview(studio):
    page = studio.page
    create_draft(studio)
    await studio.send("Create a launch film with kinetic typography.")
    reply = page.get_by_text(READY, exact=True)
    await studio.capture("01-draft", reply)
    studio.script(tool("save_composition_as_skill", {"name": "launch-template", "description": "Reusable launch film."}),
                  tool("answer", {}, "The template is saved."))
    await studio.send("Save the current film as a template.")
    receipt = page.get_by_role("button", name="Slot Promo", exact=True)
    for step in ("02-saved", "03-reload"):
        if step.endswith("reload"):
            await page.reload()
        await expect(page.get_by_text("The template is saved.", exact=True)).to_be_visible()
        await page.get_by_role("button", name=re.compile("^Worked for")).last.click()
        await studio.capture(step, receipt, reply, page.get_by_text("The template is saved.", exact=True))
    async with studio.database() as db:
        versions = list(await db.scalars(select(SkillVersion)))
        assert len(versions) == 1 and "slot_blueprint_v1" in versions[0].capability_report["supported"]
        studio.report["pg"]["skill_versions"] = len(versions)
    assert any(row.content == "The template is saved." for row in await studio.messages())
    async with page.expect_response(lambda r: r.url.endswith(f"/skills/{versions[0].id}/slot-preview")
                                    or f"/skills/{versions[0].id}/slot-preview?" in r.url) as pending:
        await receipt.click()
    response = await pending.value
    assert response.status == 200 and "[01]" in (await response.json())["copyable_checklist"]
    await studio.capture("04-slot-preview", page.get_by_role("dialog"))


async def open_preset_library(page):
    presets_btn = page.get_by_role("button", name="Presets", exact=True)
    await presets_btn.click()


async def test_sound_lab_preview_and_citation(studio):
    page = studio.page
    await open_preset_library(page)
    await page.get_by_role("radio", name="Sounds", exact=True).click()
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


async def test_visual_preset_galleries_and_citation(studio):
    page = studio.page
    await page.set_viewport_size({"width": 1440, "height": 900})
    await page.emulate_media(reduced_motion="no-preference")
    await open_preset_library(page)
    for kind, label, name, alternate, count, citation in (
        ("blocks", "Blocks", "Logo Wall", "标志墙", len(MOTION_BLOCK_CATALOG), "block_id: logo_wall"),
        ("text", "Text", "Neon Pulse", "霓虹辉光", 24, "text_preset: neon_pulse"),
    ):
        if kind == "text":
            await page.emulate_media(reduced_motion="reduce")
        await page.get_by_role("radio", name=label, exact=True).click()
        gallery = page.get_by_role("region", name=label, exact=True)
        await expect(gallery.get_by_role("article")).to_have_count(count)
        card = gallery.get_by_role("article", name=name, exact=True)
        await expect(card.get_by_text(alternate, exact=True)).to_be_visible()
        await card.evaluate("(el) => el.scrollIntoView({block: 'start'})")
        await card.hover()
        if kind == "text":
            await card.get_by_role("button", name=f"Play {name}").click()
        await expect(card.get_by_role("button", name=f"Pause {name}")).to_be_visible()
        await expect(gallery.locator(".__remotion-player")).to_have_count(1)
        await card.get_by_role("button", name="Cite in chat").click()
        composer = page.get_by_role("textbox")
        await expect(composer).to_contain_text(citation)
        await studio.capture(f"workbench-{kind}-gallery", card, composer)


async def test_interactive_blocks_in_chinese_gallery(studio):
    page = studio.page
    await page.evaluate("document.cookie = 'repurposer-lang=zh;path=/'")
    await page.reload()
    await page.emulate_media(reduced_motion="no-preference")
    await page.get_by_role("button", name="预设库", exact=True).click()
    await page.get_by_role("radio", name="动效块", exact=True).click()
    gallery = page.get_by_role("region", name="动效块", exact=True)
    for block_id, title, category in (
        ("zoom_follows_click", "点击推焦", "光标动效"),
        ("browser_url_load", "浏览器载入", "界面"),
    ):
        card = gallery.get_by_role("article", name=title, exact=True)
        await expect(card.get_by_text(category, exact=True)).to_be_visible()
        await expect(card.locator("p").last).to_contain_text(re.compile(r"[\u4e00-\u9fff]"))
        await card.hover()
        await expect(card.get_by_role("button", name=f"暂停{title}")).to_be_visible()
        await card.get_by_role("button", name="引用到对话").click()
        await expect(page.get_by_role("textbox")).to_contain_text(f"block_id: {block_id}")
