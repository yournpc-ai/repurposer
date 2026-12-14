"""Drive live Chat over FastAPI and PostgreSQL, controlling only the provider's timing."""

import asyncio
from io import BytesIO

from PIL import Image, ImageChops

from playwright.async_api import expect
import pytest

from app.models.tables import Output
from app.providers import storage
from test.support.chat_http import tool
from test.support.media_helpers import encode_mp4

pytestmark = [pytest.mark.e2e_browser, pytest.mark.asyncio]


async def settled_pixels(page, article):
    await article.scroll_into_view_if_needed()
    # The model chooser can mount after history.
    await expect(page.locator('[data-slot="chat-composer"] .ui-mdpc__name')).to_be_visible()
    await article.evaluate("""async el => {
        await document.fonts.ready;
        await Promise.allSettled(document.getAnimations()
          .filter(a => Number.isFinite(a.effect.getComputedTiming().endTime)).map(a => a.finished));
    }""")
    bar = article.locator('[data-reveal-mode="always"]')
    await expect(bar).to_have_css("opacity", "1")
    await expect(bar).to_have_css("transform", "none")
    # Chromium can retain a separate compositor layer for one paint after the
    # ActionBar finishes moving. Compare only settled, consecutive paints.
    # This comparison is about the journal and its controls. The composer's
    # decorative snowfall has its own perpetual animation, even at rest.
    style = '[data-slot="chat-composer"] [aria-hidden="true"]:has(> canvas) { visibility: hidden !important; }'
    # Keep the header's translucent button corners on the same compositing
    # path before and after navigation. Still compare every viewport pixel.
    style += ' [data-slot="studio-header"] .ui-buttonc { transform: translateZ(0); }'
    previous = None
    for _ in range(12):
        await article.evaluate("() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))")
        current = await page.screenshot(caret="hide", style=style)
        if previous == current:
            return current
        previous = current
    raise AssertionError("Viewport pixels kept changing after the Turn animations finished")


async def set_layout(page, layout):
    if layout == "phone":
        await page.set_viewport_size({"width": 375, "height": 812})
    elif layout == "workbench":
        await page.set_viewport_size({"width": 786, "height": 950})
        await page.evaluate("localStorage.setItem('repurposer-workbench-width', '360')")
        await page.reload()
        await page.get_by_role("button", name="Open preview pane", exact=True).click()
        pane = page.locator('[data-slot="workbench-pane"]')
        await expect(pane).to_be_visible()
        lane = page.locator(".ui-th-lane")
        await expect(pane).to_have_css("width", "360px")
        await expect(lane).to_have_css("width", "360px")


@pytest.mark.parametrize("layout", ["desktop", "workbench", "phone"])
async def test_live_turn_journal(studio, monkeypatch, tmp_path, layout):
    page = studio.page
    await set_layout(page, layout)
    await page.emulate_media(reduced_motion="no-preference")
    # Keep the model waiting after two real tool executions so the live rail is measurable.
    release = asyncio.Event()
    provider = studio.llm.generate_stream_with_tools

    async def gated(**kwargs):
        if len(studio.llm.calls) == 2:
            await release.wait()
        return await provider(**kwargs)

    monkeypatch.setattr(studio.llm, "generate_stream_with_tools", gated)
    steps = [
        {"title": title, "status": "in_progress" if i == 0 else "pending"}
        for i, title in enumerate(["Assemble the opening", "Mix the soundtrack", "Review the cut"])
    ]
    movie = encode_mp4(tmp_path / "opening.mp4", width=320, height=180, frames=12, fill_rgb=(57, 96, 130))
    video_key = f"projects/{studio.project}/opening.mp4"
    await storage.save(video_key, movie.read_bytes(), "video/mp4")
    async with studio.database() as db:
        output = Output(project_id=studio.project, type="video", files={"video": video_key})
        db.add(output)
        await db.commit()
    cols = ["A deliberately wide comparison column " + str(i) for i in range(9)]
    table = "\n".join("| " + " | ".join(row) + " |" for row in (cols, ["---"] * 9, cols))
    text = (
        "The material is ready.\n\n"
        + table
        + f"\n\n[视频详情](#workbench:output/{output.id})"
    )
    studio.script(
        tool("update_steps", {"steps": steps}),
        tool("load_skill", {"skill_id": "kinetic-typography"}, "I’ll check the timing."),
        tool("answer", {}, text),
    )
    await studio.send("Inspect the material and explain the editing plan.")
    fold = page.locator('[data-slot="work-fold"]').last
    plan = fold.get_by_test_id("steps-plan-card")
    run = fold.locator('[data-slot="action-run"]').last
    try:
        await expect(plan).to_be_visible()
        await expect(run).to_have_attribute("data-status", "thinking")
        assert (await plan.bounding_box())["y"] < (await run.bounding_box())["y"]
        await studio.capture("01-live", fold, plan)
        await studio.capture("02-steps-above-active", plan, run)
        # Detach the POST reader mid-execution and reattach through the seq cursor.
        await page.reload()
        await expect(plan).to_be_visible()
        await expect(run).to_have_attribute("data-status", "thinking")
    finally:
        release.set()
    await expect(fold).to_have_attribute("data-collapsed", "true")
    body = fold.locator(".ui-tclc__body")
    await expect(body).to_have_css("grid-template-rows", "0px")
    assert await body.evaluate("el => getComputedStyle(el).transitionDuration.split(',')[0]") == "0.46s"
    await studio.capture("03-worked", fold)
    await fold.get_by_role("button", name="Worked", exact=False).first.click()
    await expect(plan).to_be_visible()
    await studio.capture("04-reopened", plan, run)
    await fold.get_by_role("button", name="Worked", exact=False).first.click()
    chip = page.locator("button[data-workbench-href]")
    await expect(chip).to_be_visible()
    table_node = page.locator(".ui-th-table-breakout")
    await expect(table_node).to_be_visible()
    table_frame = table_node.locator(".ui-th-table-frame")
    if layout == "desktop":
        article_width = (await page.locator("article[data-turn-status]").last.bounding_box())["width"]
        assert (await table_node.bounding_box())["width"] > article_width
    await table_frame.evaluate("el => { el.scrollLeft = 64 }")
    assert await table_frame.evaluate("el => el.scrollLeft") > 0
    await table_frame.evaluate("el => { el.scrollLeft = 0 }")
    await studio.capture("05-table", table_node, chip)
    article = page.locator("article[data-turn-status]").last
    await expect(article.locator('[data-slot="message-action-bar"]')).to_be_visible()
    await page.mouse.move(0, 0)
    await page.evaluate("document.fonts.ready")
    await article.scroll_into_view_if_needed()
    before = await article.bounding_box()
    viewport_pixels = await settled_pixels(page, article)
    actions = article.locator('[data-reveal-mode="always"]')
    action_geometry = await actions.bounding_box()
    await page.reload()
    await expect(chip).to_be_visible()
    await page.evaluate("document.fonts.ready")
    await article.scroll_into_view_if_needed()
    assert await article.bounding_box() == before
    reloaded_viewport = await settled_pixels(page, article)
    viewport_diff = ImageChops.difference(
        Image.open(BytesIO(viewport_pixels)).convert("RGB"), Image.open(BytesIO(reloaded_viewport)).convert("RGB")
    )
    assert await actions.bounding_box() == action_geometry
    if viewport_diff.getbbox():
        (studio.folder / "viewport-before.png").write_bytes(viewport_pixels)
        (studio.folder / "viewport-after.png").write_bytes(reloaded_viewport)
    assert viewport_diff.getbbox() is None
    studio.report["refresh"] = {
        "viewport_different_pixels": 0,
        "different_pixels": 0,
        "article_box": before,
        "viewport": page.viewport_size,
        "chat_width": (await page.locator(".ui-th-lane").bounding_box())["width"],
        "fold_duration_ms": 460,
    }
    await studio.capture("06-reload", article)
    await chip.click()
    await expect(page.get_by_role("tab", name="视频详情", exact=True)).to_be_visible()
    video = page.locator('video[src*="opening.mp4"]')
    await expect(video).to_be_visible()
    await page.wait_for_function("() => document.querySelector('video[src*=\"opening.mp4\"]')?.videoWidth === 320")
    await studio.capture("07-workbench-link", page.get_by_role("tab", name="视频详情", exact=True), video)


@pytest.mark.parametrize("layout", ["desktop", "workbench", "phone"])
async def test_dock_ownership_and_stop(studio, monkeypatch, layout):
    page = studio.page
    await set_layout(page, layout)
    options = [
        {"id": "warm", "label": "Warm", "description": "Soft light"},
        {"id": "cool", "label": "Cool", "description": "Cool light"},
    ]
    for inline, prompt, question in [
        (False, "Help choose a style.", "Which direction?"),
        (True, "Check the lighting choice.", "Which light?"),
    ]:
        count = await page.locator("article[data-turn-status]").count()
        studio.script(
            tool(
                "ask_user",
                {"inline": inline, "question": question, "options": options, "default_path": "Warm"},
                "Choose the light for the opening.",
            )
        )
        await (await studio.send(prompt)).finished()
        dock = page.locator('[data-slot="question-dock"]')
        await expect(dock).to_be_visible()
        pending = page.locator("article[data-turn-status]").last
        await expect(pending.locator('[data-slot="message-action-bar"]')).to_have_count(0 if inline else 1)
        await expect(page.get_by_text(question, exact=True)).to_have_count(1)
        if inline:
            await expect(pending.locator('[data-slot="inline-ask"]')).to_contain_text("Waiting for your answer")
            await expect(pending.get_by_text("Thinking", exact=True)).to_have_count(0)
        await studio.capture("09-inline-dock" if inline else "08-handoff-dock", dock)
        studio.script(tool("answer", {}, "The choice is saved."))
        await dock.get_by_text("Warm", exact=True).click()
        await expect(dock).to_have_count(0)
        articles = page.locator("article[data-turn-status]")
        await expect(articles).to_have_count(count + (1 if inline else 2))
        await expect(articles.last).to_have_attribute("data-turn-status", "completed")
        if inline:
            await expect(articles.last.locator('[data-slot="work-fold"]')).to_have_attribute(
                "data-collapsed", "true"
            )
            await articles.last.get_by_role("button", name="Worked", exact=False).first.click()
            ask = articles.last.locator('[data-slot="inline-ask"]')
            toggle = ask.get_by_role("button", name="Asked for your input")
            await expect(toggle).to_have_attribute("aria-expanded", "false")
            await toggle.click()
            await expect(ask.get_by_text(question, exact=True)).to_be_visible()
            await expect(ask.get_by_text("Warm", exact=True)).to_be_visible()
        else:
            await expect(articles.last.get_by_text(question, exact=True)).to_be_visible()
        await studio.capture("09-inline-answer" if inline else "08-handoff-answer", articles.last)
        await page.reload()
        await expect(articles).to_have_count(count + (1 if inline else 2))
    waiting = asyncio.Event()
    release = asyncio.Event()
    old = studio.llm.generate_stream_with_tools
    start_calls = len(studio.llm.calls)

    async def hold(**kwargs):
        if len(studio.llm.calls) > start_calls:
            waiting.set()
            await release.wait()
        return await old(**kwargs)

    monkeypatch.setattr(studio.llm, "generate_stream_with_tools", hold)
    steps = [
        {"title": title, "status": "in_progress" if i == 0 else "pending"}
        for i, title in enumerate(["Assemble the opening", "Mix the soundtrack", "Review the cut"])
    ]
    studio.script(tool("update_steps", {"steps": steps}))
    await studio.send("Assemble the footage, mix the soundtrack and review this edit.")
    await asyncio.wait_for(waiting.wait(), 5)
    last = page.locator("article[data-turn-status]").last
    plan = last.get_by_test_id("steps-plan-card")
    await expect(plan).to_be_visible()
    worked = last.get_by_role("button", name="Worked", exact=False).first
    retry = last.get_by_role("button", name="Retry", exact=True)
    allow_stop = asyncio.Event()
    received_stop = asyncio.Event()

    async def hold_stop(route):
        received_stop.set()
        await allow_stop.wait()
        await route.continue_()

    await page.route("**/turns/*/stop", hold_stop)
    try:
        await (
            page.locator('[data-slot="chat-composer"]')
            .get_by_role("button", name="Stop", exact=True)
            .click()
        )
        await expect(last).to_have_attribute("data-turn-status", "stopped")
        await asyncio.wait_for(received_stop.wait(), 5)
        await expect(
            page.locator('[data-slot="chat-composer"]').get_by_role("button", name="Stop", exact=True)
        ).to_have_count(0)
        await expect(worked).to_have_attribute("aria-expanded", "false")
        await expect(last.get_by_text("You stopped this turn.", exact=True)).to_be_visible()
        await expect(retry).to_have_count(0)
        await expect(plan.locator('[data-status="stopped"]')).to_have_count(1)
        await expect(last.locator('[data-slot="message-action-bar"]')).to_have_count(0)
        async with page.expect_response(lambda r: r.url.endswith("/stop") and r.request.method == "POST") as pending:
            allow_stop.set()
        response = await pending.value
        assert response.ok
        turn = (await response.json())["turn"]
        assert turn["status"] == "stopped" and turn["work"]["collapsed"]
        await expect(worked).to_have_attribute("aria-expanded", "false")
    finally:
        allow_stop.set()
        release.set()
    bar = last.locator('[data-slot="message-action-bar"]')
    await expect(retry).to_have_count(0)
    await expect(bar.get_by_role("button", name="Copy response")).to_be_visible()
    await expect(bar.get_by_role("button", name="Bad response")).to_be_visible()
    good = bar.get_by_role("button", name="Good response")
    receipt = turn["final_reply"]["message_id"]
    async with page.expect_response(lambda r: r.url.endswith(f"/messages/{receipt}/feedback")) as saved:
        await good.click()
    assert (await saved.value).ok
    await page.reload()
    await expect(last).to_have_attribute("data-turn-status", "stopped")
    await expect(worked).to_have_attribute("aria-expanded", "false")
    await expect(last.get_by_text("You stopped this turn.", exact=True)).to_have_count(1)
    await expect(retry).to_have_count(0)
    await expect(good).to_have_attribute("aria-pressed", "true")
    await studio.capture("10-stop", last)
    await worked.click()
    await expect(plan.locator('[data-status="stopped"]')).to_be_visible()
    await worked.click()


async def test_pure_thinking_freezes_at_first_text_and_survives_reload(studio, monkeypatch):
    first_text, finish = asyncio.Event(), asyncio.Event()
    provider = studio.llm.generate_stream_with_tools

    from app.chat.routes import TurnStream

    async def gated(**kwargs):
        await first_text.wait()
        return await provider(**kwargs)

    # A provider fragment still has no seat until the terminal call is known.
    # Hold after the production stream has published its first persisted reply.
    refresh = TurnStream.refresh

    async def hold_final(stream, *args, **kwargs):
        await refresh(stream, *args, **kwargs)
        if kwargs.get("current_only") and stream.partial_id:
            await finish.wait()

    monkeypatch.setattr(TurnStream, "refresh", hold_final)

    monkeypatch.setattr(studio.llm, "generate_stream_with_tools", gated)
    studio.script(tool("answer", {}, "The footage is ready."))
    await studio.send("Is the footage ready?")
    article = studio.page.locator("article[data-turn-status]").last
    try:
        await expect(article.get_by_text("Thinking", exact=True)).to_be_visible()
        await expect(article.locator(".ui-thinkc__time")).to_have_text("1s")
        first_text.set()
        await expect(article).to_have_attribute("data-turn-status", "streaming_final")
        await expect(article.get_by_text("The footage is ready.", exact=True)).to_be_visible()
        fold = article.locator('[data-slot="work-fold"]')
        await expect(article.locator(".ui-thinkc__time")).to_have_count(0)
        await expect(fold).to_have_count(0)  # no work items means no empty Worked
        await studio.page.reload()
        await expect(article.get_by_text("The footage is ready.", exact=True)).to_be_visible()
        await expect(fold).to_have_count(0)
    finally:
        first_text.set()
        finish.set()
    await expect(article).to_have_attribute("data-turn-status", "completed")
    await studio.page.reload()
    await expect(article.get_by_text("The footage is ready.", exact=True)).to_be_visible()
    await expect(fold).to_have_count(0)
