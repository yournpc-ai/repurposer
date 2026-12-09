"""Read the selected runtime object, immutable cuts, actual cached files and stopped export."""

import asyncio
from contextlib import asynccontextmanager, nullcontext
import json
import os
import re
import tempfile
from fractions import Fraction
from pathlib import Path
from uuid import UUID
from urllib.parse import urlsplit

from playwright.async_api import async_playwright, expect
from sqlalchemy import select

from app.editing.timing import SOURCE_TIMEBASE, ticks_to_frames
from app.models.database import AsyncSessionLocal
from app.models.tables import Asset, CreditTransaction, ExportJob, MediaJob, Message, SourceSnapshot
from app.providers import storage
from scripts.eval_chat_runtime import exported, history, request, settle, stream_turn


@asynccontextmanager
async def studio_page(client, route, folder):
    origin = os.getenv("EVAL_STUDIO_ORIGIN", "http://localhost:3000")
    parts = urlsplit(origin)
    if (
        parts.scheme != "http"
        or parts.hostname not in ("localhost", "127.0.0.1")
        or parts.netloc != parts.hostname + (f":{parts.port}" if parts.port else "")
        or parts.path.strip("/")
    ):
        raise ValueError("Expected loopback Studio origin")
    profile = (await request(client, "GET", "/api/v1/auth/profile")).json()
    async with async_playwright() as pw:
        pin = os.getenv("EVAL_MEDIA_SPKI")
        args = []
        if pin:
            if not re.fullmatch(r"[A-Za-z0-9+/]{43}=", pin):
                raise ValueError("Invalid loopback media certificate fingerprint")
            args = [f"--ignore-certificate-errors-spki-list={pin}"]
        browser = await pw.chromium.launch(executable_path=os.getenv("ROOKIE_CHROME") or None, args=args)
        page = await browser.new_page(locale="en", viewport={"width": 1500, "height": 1000})
        try:
            await page.context.add_cookies([{"name": "repurposer-lang", "value": "en", "url": origin}])
            await page.goto(origin)
            await page.evaluate(
                """([token,user]) => {
                localStorage.setItem('repurposer-token', token);
                localStorage.setItem('repurposer-user',JSON.stringify(user));
            }""",
                [client.headers["Authorization"].removeprefix("Bearer "), profile],
            )
            await page.goto(origin + route)
            yield page
        except Exception as exc:
            diagnostic = [f"{type(exc).__name__}: {exc}"]
            if not page.is_closed():
                try:
                    diagnostic.append(await page.locator("body").aria_snapshot(timeout=3000))
                    await page.screenshot(path=folder / "browser-failure.png", timeout=3000)
                except Exception as capture_error:
                    diagnostic.append(f"Browser diagnostics failed: {capture_error}")
            (folder / "browser-failure.txt").write_text("\n".join(diagnostic))
            raise
        finally:
            await browser.close()


async def delete_reused_source_project(client, owner, projects, versions, fixtures):
    source, target = projects
    if source == target or len(versions) != 3 or not versions[1] or not versions[2]:
        raise ValueError("Both independent project drafts are required before deletion")
    originals = {UUID(fixtures[key]) for key in ("speaker", "harbour")}
    async with AsyncSessionLocal() as db:
        for cut in versions[1:3]:
            ids = {UUID(c["source"]["snapshot_id"]) for c in clips(cut).values() if c.get("source")}
            bound = set(await db.scalars(select(SourceSnapshot.asset_id).where(
                SourceSnapshot.id.in_(ids), SourceSnapshot.owner_id == owner,
                SourceSnapshot.asset_id.in_(originals),
            )))
            if bound != originals:
                raise ValueError("Each project must use both original library clips before deletion")
    await request(client, "DELETE", f"/api/v1/projects/{source}")
    bundle = (await request(client, "POST", f"/api/v1/projects/{target}/compositions/{versions[2].id}/runtime-bundle")).json()
    return bundle["manifest"]["provenance"]["version_id"] == str(versions[2].id)


async def publish_case_template(client, owner, project, version, folder):
    """Build the Home card from the rights-checked template and its public demo."""
    from app.models.tables import ShowcaseDemo
    from scripts.produce_flagship_showcase import render_flagship

    result = (await request(client, "POST", "/api/v1/skills/templatize", json={
        "composition_version_id": str(version.id), "publish_ready_check": True, "save": True,
    })).json()
    if not result["public_eligible"] or result["blocking_issues"] or not result["skill_version_id"]:
        raise ValueError("The fixed version did not pass the public template gate")
    if not any(entry["category"] == "platform_music" for entry in result["attributions"]):
        raise ValueError("Template has no verified platform catalog music attribution")
    template = result["skill_version_id"]
    movie = folder / "template-demo.mp4"
    await render_flagship(result["demo_video_spec"], movie)
    key = f"{storage.get_project_output_dir(project, owner)}/templates/{template}.mp4"
    await storage.save(key, movie.read_bytes(), content_type="video/mp4")
    async with AsyncSessionLocal.begin() as db:
        db.add(ShowcaseDemo(
            style_tag="Travel montage", style_tag_zh="旅行混剪",
            slug=f"ws-3a-{template}", section="travel", title=f"Harbour · {str(version.id)[:8]}",
            prompt="用自己的镜头和标题做一条旅行短片。", video_url=storage.public_url(key),
            template_reference={"kind": "external", "skill_version_id": template},
        ))
    return {"skill_version_id": template, "title": f"Harbour · {str(version.id)[:8]}",
            "attributions": result["attributions"], "public_eligible": result["public_eligible"]}


async def home_opening(client, index, prompt, value, library, folder, *, card_title=None):
    # Exercise Gallery -> HomeComposer -> project launch -> the first Chat request.
    template = index == 3
    async with studio_page(client, "/home", folder) as page:
        composer = page.locator('[data-slot="home-composer"]')
        editor = composer.get_by_role("textbox")
        await expect(editor).to_be_visible()
        await page.add_locator_handler(
            page.get_by_role("button", name=re.compile("^(Skip|跳过)$")).first,
            lambda locator: locator.click(),
        )
        if template:
            await page.get_by_role("radio", name=re.compile("^(Templates|模板)$")).click()
        elif not card_title:
            catalog = (await request(client, "GET", "/api/v1/catalog/showcase-demos")).json()
            card_title = next(item["title"] for item in catalog["items"]
                              if item["section"] == "travel" and item["featured"] and not item["template_reference"])
        action = "(Use template|套用模板)" if template else "(Make a similar video|拍同款)"
        name = re.compile("^" + action + " · " + (re.escape(card_title) + "$" if card_title else ""))
        choice = page.get_by_role("button", name=name).first
        await choice.click()
        label = await choice.get_attribute("aria-label")
        initial = await editor.inner_text()
        if not template:
            await expect(composer.get_by_text(re.compile("^(Reference|参考视频)$"))).to_be_visible()
        elif not initial.strip():
            raise ValueError("Home card did not prefill the composer")
        slots = editor.locator('[data-brief-slot="required"]')
        for _ in range(await slots.count()):
            await slots.first.click()
            await page.keyboard.insert_text("维港渡轮")
        await editor.press("End")
        await page.keyboard.insert_text(" " + prompt)
        await composer.locator('[data-tour="composer-assets"]').click()
        if isinstance(value, dict):
            await page.locator('input[type="file"][multiple]').set_input_files(value["file"])
            await page.keyboard.press("Escape")
            await expect(composer.locator('[data-upload-state="done"]')).to_have_count(1, timeout=120000)
        else:
            asset = next(m for m in library if m["id"] == value)
            await page.get_by_role("button", name=asset["label"], exact=True).click()
        await page.screenshot(path=folder / f"home-opening-{index}.png")
        mount = nullcontext() if template else page.expect_response(
            lambda r: r.url.endswith("/assets/from-showcase") and r.request.method == "POST", timeout=120000
        )
        async with mount as reference, page.expect_response(
            lambda r: r.url.endswith("/api/v1/chat") and r.request.method == "POST", timeout=120000
        ) as pending:
            await composer.locator('[data-tour="composer-send"]').click()
        response = await pending.value
        wire = response.request.post_data_json
        if (
            not response.ok
            or not wire.get("first_message")
            or prompt not in wire["message"]
            or bool(wire.get("template_version_id")) != template
        ):
            raise ValueError("Home opening did not preserve the selected Chat contract")
        ids = [m["id"] for m in wire.get("mentions", []) if m["type"] == "asset"]
        ids.extend(m["id"] for m in wire.get("attachments", []))
        if reference is not None:
            mounted = await (await reference.value).json()
            if not mounted.get("snapshot_id") or mounted["id"] not in ids:
                raise ValueError("Home opening lost its reference video")
            ids.remove(mounted["id"])
        if len(ids) != 1 or (isinstance(value, str) and ids[0] != value):
            raise ValueError("Home opening lost its selected source")
        launch = {
            "action": label, "prefill": initial, "message": wire["message"],
            "project": wire["project_id"], "template": wire.get("template_version_id"), "asset": ids[0],
        }
        (folder / f"home-request-{index}.json").write_text(json.dumps(launch, ensure_ascii=False, indent=2))
        async with asyncio.timeout(720):
            (folder / f"turn-{index}.sse").write_text(await response.text())
        return launch


async def browser_evidence(client, project, conversation, folder, edit_prompt=None):
    rows = await history(client, conversation)
    async with studio_page(client, f"/projects/{project}?c={conversation}", folder) as page:
        cdp = await page.context.new_cdp_session(page)
        await cdp.send("Network.enable")
        await cdp.send("Network.setCacheDisabled", {"cacheDisabled": True})
        await page.reload()
        composer = page.locator('[data-slot="chat-composer"]')
        await expect(composer).to_be_visible(timeout=30000)
        if edit_prompt is None:
            if not rows:
                raise ValueError("Empty replay transcript")
            for turn in rows:
                await expect(page.locator(f'article[data-turn-minimap-id="{turn["turn_id"]}"]')).to_have_count(1)
            await page.screenshot(path=folder / "hard-refresh.png")
            return True
        version = json.loads((folder / "version-2.json").read_text())
        return await send_selected_title(page, project, conversation, folder, edit_prompt, version)


async def send_selected_title(page, project, conversation, folder, edit_prompt, version):
    composer = page.locator('[data-slot="chat-composer"]')
    opener = page.get_by_role("button", name=re.compile("^(Open preview pane|打开右侧预览)$"))
    panel = page.get_by_role("tabpanel")
    await expect(opener.or_(panel).first).to_be_visible()
    if await opener.is_visible():
        await opener.click()
    picker = page.get_by_role("button", name=re.compile("^(Select an object|点选对象)$"))
    await expect(panel).to_be_visible()
    # An exported cut opens in the MP4 player. Open its editable version from project files.
    close = page.get_by_role("tablist").get_by_role("button", name=re.compile("^(Close|关闭) "))
    if not await picker.is_visible():
        for _ in range(await close.count()):
            await close.first.click()
        await panel.get_by_role("button", name=re.compile(r"v\d+ · [\d.]+s$")).click()
    slider = panel.get_by_role("slider", name=re.compile("^(Draft frame|草稿帧)$"))
    await expect(slider).to_be_enabled()
    if await slider.input_value() == "0":
        await slider.press("ArrowRight")
        await expect(slider).not_to_have_value("0")
    opening_frame = int(await slider.input_value())
    await picker.click()
    frame = page.frame_locator('iframe[title="Live draft preview"], iframe[title="实时草稿预览"]')
    title = frame.locator('[data-object-kind="text"]').filter(has_text="起航").first
    box = await title.bounding_box()
    if not box:
        raise ValueError("First scene title is not visible in the live iframe")
    await page.mouse.click(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
    cite = page.get_by_role("button", name=re.compile("^(Reference .* in chat|将 .* 引用到对话)$"))
    await cite.first.wait_for()
    await cite.first.click()
    chip = composer.locator('[data-mention-type="runtime_object"]')
    target = json.loads(await chip.last.get_attribute("data-mention-target"))
    if target["object_kind"] == "text" and target["frame"] == opening_frame:
        await page.screenshot(path=folder / "live-selection.png")
        editor = composer.get_by_role("textbox")
        await editor.press("End")
        await page.keyboard.insert_text(" " + edit_prompt)
        async with page.expect_response(
            lambda r: r.url.endswith("/api/v1/chat") and r.request.method == "POST", timeout=720000
        ) as pending:
            await editor.press("Enter")
        response = await pending.value
        wire = response.request.post_data_json
        prose, _, envelope = wire["message"].rpartition("\n\n")
        if (
            not response.ok
            or wire.get("project_id") != str(project)
            or wire.get("conversation_id") != conversation
            or edit_prompt not in prose
            or json.loads(envelope) != {"runtime_objects": [target]}
        ):
            raise ValueError("Selected title edit did not reach the active Chat")
        path = folder / "turn-3.sse"
        async with asyncio.timeout(720):
            path.write_text(await response.text())
        return target
    raise ValueError("Point selection did not cite a text object")


async def cache_state(client, project, version):
    bundle = (
        await request(client, "POST", f"/api/v1/projects/{project}/compositions/{version.id}/runtime-bundle")
    ).json()
    manifest = bundle["manifest"]
    cache = Path(tempfile.gettempdir())

    def fingerprint(path):
        stat = path.stat()
        return [stat.st_ino, stat.st_size, stat.st_mtime_ns]

    scenes = {
        s["scene_id"]: {
            "digest": s["scene_digest"],
            "file": fingerprint(cache / "repurposer-scene-cache" / (s["scene_digest"] + ".mp4")),
        }
        for s in manifest["scenes"]
    }
    # Derive the key with the same acoustic contract and frame rounding as Render.
    command = """import {computeAudioDigest} from '@rookie/html-runtime-contract';
    let raw=''; for await (const chunk of process.stdin) raw+=chunk;
    const {manifest:m,audio_events:events}=JSON.parse(raw);
    const {num,den}=m.output.fps;
    console.log(await computeAudioDigest({engine_version:'rookie-four-bus-v1',sample_rate:48000,
      duration_samples:Math.round(m.duration_frames*48000*den/num),audio_buses:m.audio_buses,events}));"""
    process = await asyncio.create_subprocess_exec(
        "node",
        "--import",
        "tsx",
        "--input-type=module",
        "-e",
        command,
        cwd=Path(__file__).resolve().parents[2] / "render",
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
    )
    data, _ = await process.communicate(
        json.dumps({"manifest": manifest, "audio_events": bundle["audio_events"]}).encode()
    )
    if process.returncode:
        raise ValueError("Could not derive audio digest")
    digest = data.decode().strip()
    return {
        "scenes": scenes,
        "audio": {
            "digest": digest,
            "file": fingerprint(cache / "repurposer-four-bus-audio" / digest / "audio.m4a"),
        },
    }


async def stop_export(client, project, conversation, endpoint, body, folder, budget):
    # An opening alone cannot prove a refund. Wait for this project's actual queued job.
    from scripts.eval_chat_runtime import head

    before = await head(project)
    path = folder / "turn-3.sse"
    task = asyncio.create_task(stream_turn(client, endpoint, body, path))
    opening_id = None
    approval = None
    try:
        async with asyncio.timeout(720):
            while True:
                if opening_id is None and path.exists():
                    with path.open() as stream:
                        frame = re.search(
                            r"^event: turn.started\ndata: (.+)\n", stream.read(8192), re.MULTILINE
                        )
                    if frame:
                        opening_id = UUID(json.loads(frame[1])["turn_id"])
                async with AsyncSessionLocal() as db:
                    jobs = (
                        select(ExportJob)
                        .join(Message, Message.id == ExportJob.receipt_id)
                        .where(
                            Message.turn_id == opening_id,
                            ExportJob.project_id == project,
                            ExportJob.status.in_(["queued", "running"]),
                        )
                    )
                    job = await db.scalar(jobs)
                    if job:
                        receipt = await db.get(Message, job.receipt_id)
                        break
                if task.done() and not approval:
                    done = task.result().done_payload
                    row = done["turn"].get("active_dock")
                    async with AsyncSessionLocal() as db:
                        receipt = await db.get(Message, UUID(row["id"])) if row else None
                        permission = (receipt.intent or {}).get("media_permission") if receipt else None
                    if (
                        permission
                        and receipt.intent.get("tool") == "export_video"
                        and 0 <= permission["quote"]["total"][1] <= budget
                    ):
                        approval = asyncio.create_task(
                            stream_turn(
                                client,
                                f"/api/v1/chat/messages/{receipt.id}/answer",
                                {"kind": "option", "option_id": "approve"},
                                folder / "turn-3-permission.sse",
                            )
                        )
                    else:
                        raise ValueError("Export did not reach cancellable work")
                if approval and approval.done():
                    approval.result()
                    async with AsyncSessionLocal() as db:
                        if not await db.scalar(jobs):
                            raise ValueError("Authorized export did not reach cancellable work")
                await asyncio.sleep(0.1)
        await request(
            client,
            "POST",
            f"/api/v1/chat/turns/{receipt.turn_id}/stop",
            json={},
        )
        await settle(project)
        async with AsyncSessionLocal() as db:
            stopped = await db.get(ExportJob, job.id)
            tx = (
                await db.scalars(
                    select(CreditTransaction).where(CreditTransaction.ref["export_id"].astext == str(job.id))
                )
            ).all()
            opening = await db.get(Message, receipt.turn_id)
            return {
                "opening": str(receipt.turn_id),
                "tool": receipt.intent["tool"],
                "turn_state": opening.turn_state,
                "credits_reserved": job.authorized_credits,
                "status": stopped.status,
                "ledger": [[t.kind, t.amount] for t in tx],
                "version_unchanged": (await head(project)).id == before.id,
            }
    finally:
        for pending in [task, approval]:
            if pending and not pending.done():
                pending.cancel()
        await asyncio.gather(*(p for p in [task, approval] if p), return_exceptions=True)


def clips(version):
    return {c["clip_id"]: c for track in version.timeline["tracks"] for c in track["clips"]}


def onset_aligned_cut_count(videos, music, snaps, settings, exchanges):
    selected = {}
    for turn in exchanges:
        for event in turn:
            if event["ok"] and event["tool"] in {"insert_visual", "split_clip", "insert_audio", "insert_text"}:
                args = event["executed_arguments"]
                for item in args.get("items", [args]):
                    if anchor := item.get("audio_clip_id"):
                        selected.setdefault(anchor, set()).update(
                            item[key] for key in ("start_onset_index", "end_onset_index", "onset_index")
                            if item.get(key) is not None)
    fps = settings["fps"]
    rate = settings["timebase"]
    aligned_frames = set()
    for m in music:
        source = m.get("source") or {}
        snap = next((s for s in snaps if str(s.id) == source.get("snapshot_id")), None)
        if not snap:
            continue
        if m.get("source_time_curve"):
            raise ValueError("Onset scoring requires a constant-rate music clip")
        source_range = source["source_range"]
        points = snap.meta.get("audio_profile", {}).get("onsets", [])
        for idx in selected.get(m["clip_id"], ()):
            t = Fraction(str(points[idx]["t"])) * SOURCE_TIMEBASE
            if not source_range["start"] <= t < source_range["end"]:
                continue
            elapsed = (t - source_range["start"]) / SOURCE_TIMEBASE / Fraction(str(m.get("playback_rate", 1)))
            ticks = m["range"]["start"] + elapsed * rate
            if ticks < m["range"]["end"]:
                aligned_frames.add(ticks_to_frames(ticks.numerator, rate * ticks.denominator, fps["num"], fps["den"]))
    return sum(ticks_to_frames(c["range"]["start"], rate, fps["num"], fps["den"]) in aligned_frames
                  for c in videos)


def boundary_reply_texts(history, opening):
    replies = []
    for turn in history:
        if turn["turn_id"] != opening:
            continue
        dock = turn.get("active_dock") or {}
        if not dock.get("approval"):
            question = dock.get("question") or {}
            replies.append(question.get("question"))
            replies.extend(item["question"] for item in question.get("items", []))
        replies.append((turn.get("final_reply") or {}).get("text"))
    return list(dict.fromkeys(text for text in replies if text and text.strip()))


def talking_head_edit_checks(before, edited, final, snapshots, speaker_id, harbour_id, export_version):
    """Track the requested local edits from Turn 3 through the delivered head."""
    by_id = {str(s.id): s for s in snapshots}
    speakers = {sid for sid, s in by_id.items() if str(s.asset_id) == speaker_id}
    foregrounds = {
        sid for sid, s in by_id.items()
        if s.meta.get("media", {}).get("has_alpha") is True
        and s.meta.get("origin", {}).get("kind") == "extract_subject"
        and s.meta["origin"].get("parent_snapshot_id") in speakers
    }
    original = clips(before)

    def yellow(span):
        if not span.get("color"):
            return False
        r, g, b = bytes.fromhex(span["color"][1:])
        return r >= 180 and g >= 140 and b < min(r, g) / 2

    def evidence(version):
        layers = [(track["order"], c, by_id[c["source"]["snapshot_id"]])
                  for track in version.timeline["tracks"] for c in track["clips"] if c.get("source")]
        yellow_titles = {key for key, c in clips(version).items()
                         if any(yellow(span) for span in c["object"].get("spans") or [])
                         and c["object"]["spans"] != original.get(key, {}).get("object", {}).get("spans")}
        overlays = {(fg["clip_id"], bg["clip_id"]) for front, fg, top in layers for back, bg, bottom in layers
                    if str(top.id) in foregrounds and str(bottom.asset_id) == harbour_id and front > back
                    and max(fg["range"]["start"], bg["range"]["start"]) < min(fg["range"]["end"], bg["range"]["end"])}
        audible = {c["clip_id"] for _, c, snap in layers if str(snap.id) in speakers
                   and c["object"]["kind"] in ("video", "audio") and not c["object"].get("muted")
                   and c["object"].get("gain_db", 0) > -60 and snap.meta.get("media", {}).get("has_audio", snap.kind == "audio")}
        trimmed = any(str(snap.id) in speakers and snap.meta.get("words") and c["source"].get("source_range")
                      and c["source"]["source_range"]["end"] - c["source"]["source_range"]["start"] < snap.duration_ticks
                      for _, c, snap in layers)
        return yellow_titles, overlays, audible, trimmed

    titles, overlays, audio, _ = evidence(edited)
    final_titles, final_overlays, final_audio, trimmed = evidence(final)
    pinned = titles | audio | {key for pair in overlays for key in pair}

    def bindings(version):
        result = {}
        for key, clip in clips(version).items():
            if key not in pinned:
                continue
            obj = clip["object"]
            result[key] = {
                field: clip.get(field) for field in ("source", "range", "source_time_curve", "playback_rate")
            }
            result[key].update({field: obj.get(field) for field in (
                "kind", "text", "spans", "fit", "layout", "crop", "transform", "opacity", "muted"
            )})
        return result
    return {
        "foreground_over_harbour": bool(final_overlays),
        "speaker_audio_kept": bool(final_audio),
        "asr_with_trimmed_source": bool(trimmed),
        "keyword_changed_to_yellow": bool(final_titles),
        "local_edit_committed": bool(
            before.composition_id == edited.composition_id == final.composition_id and before.id != edited.id
            and str(final.id) == export_version
            and titles and titles <= final_titles and overlays and overlays <= final_overlays and audio and audio <= final_audio
            and bindings(edited) == bindings(final)
        ),
    }


async def check_case(name, client, owner, projects, versions, exchanges, fixtures, card, folder):
    project, final = projects[-1], versions[-1]
    proof = card["evidence"]
    current = clips(final)
    objects = [c["object"] for c in current.values()]
    ids = {c["source"]["snapshot_id"] for c in current.values() if c.get("source")}
    if name == "CASE-02" and versions[2]:
        ids.update(c["source"]["snapshot_id"] for c in clips(versions[2]).values() if c.get("source"))
    async with AsyncSessionLocal() as db:
        snaps = list(await db.scalars(select(SourceSnapshot).where(SourceSnapshot.id.in_(ids))))
    used = {str(s.asset_id) for s in snaps}
    checks = {}
    if name in ("CASE-01", "CASE-03", "CASE-07"):
        before = versions[1]
        checks["local_edit_committed"] = bool(
            before
            and versions[2]
            and before.composition_id == final.composition_id
            and versions[2].id != before.id
            and versions[2].id == final.id
        )
    if name == "CASE-01":
        checks.update(
            three_scenes=len(final.scenes) >= 3,
            html_program=bool(final.timeline.get("scene_programs")),
            rich_text=any(o.get("spans") for o in objects),
            rough_marks=any(o.get("rough") for o in objects),
        )
        target = before.scenes[2]["scene_id"]

        def programs(version):
            return {p["scene_id"]: p for p in version.timeline.get("scene_programs", [])}

        earlier, later = programs(before), programs(final)
        checks["third_scene_changed"] = earlier.get(target) != later.get(target) or any(
            c.get("scene_id") == target and c != clips(before).get(k) for k, c in current.items()
        )
        checks["unaffected_programs"] = {k: v for k, v in earlier.items() if k != target} == {
            k: v for k, v in later.items() if k != target
        }
        cache_after = await cache_state(client, project, final)
        proof["cache_after"] = cache_after
        checks["untouched_cache"] = all(
            proof["cache_before"]["scenes"][s["scene_id"]] == cache_after["scenes"][s["scene_id"]]
            for s in before.scenes
            if s["scene_id"] != target
        )
        checks["preview_from_zero"] = any(
            e["ok"]
            and e["tool"] == "preview_range"
            and any(
                win["start_seconds"] == 0 for win in (e["arguments"].get("ranges") or [{"start_seconds": 0}])
            )
            for turn in exchanges[:2]
            for e in turn
        )
        third = before.scenes[2]["range"]
        checks["unaffected_clips"] = all(
            current.get(k) == c
            for k, c in clips(before).items()
            if c["range"]["end"] <= third["start"] or c["range"]["start"] >= third["end"]
        )
    if name == "CASE-02":
        before, edited = versions[1:3]
        if not before or not edited:
            raise ValueError("Missing the saved draft before or after the requested local edit")
        checks.update(talking_head_edit_checks(before, edited, final, snaps, proof["source_assets"]["speaker"],
                                              proof["source_assets"]["harbour"], card["media_probe"]["version_id"]))
    if name == "CASE-03":
        videos = [c for c in current.values() if c["object"]["kind"] == "video"]
        checks["atomic_batch"] = any(
            e["ok"]
            and e["tool"] in {"insert_visual", "insert_text", "insert_audio", "insert_shape", "insert_scene_program",
                              "split_clip", "animate_object", "set_mask"}
            and len(e["arguments"].get("items", [])) > 1
            for turn in exchanges
            for e in turn
        )
        checks["mask_or_flash_title"] = any(
            o["kind"] == "text"
            and (
                o.get("mask")
                or (c.get("primitives") or {}).get("mask")
                or any(a["property"] == "opacity" for a in c.get("animations", []))
            )
            for c in current.values()
            for o in [c["object"]]
        )
        cuts = {c["range"]["start"] for c in videos}
        checks["location_audio_across_cut"] = any(
            c["object"]["kind"] == "audio"
            and t["role"] in ("foley", "dialogue", "effect", "sfx")
            and any(c["range"]["start"] < at < c["range"]["end"] for at in cuts)
            for t in final.timeline["tracks"]
            for c in t["clips"]
        )
        checks["forty_picture_cuts"] = len(videos) >= 40
        checks["ten_distinct_camera_sources"] = len({c["source"]["snapshot_id"] for c in videos}) >= 10
        music = [c for t in final.timeline["tracks"] if t["role"] == "music" for c in t["clips"]]
        cuts_before = clips(before)
        checks["two_cuts_moved"] = (
            sum(
                c["clip_id"] in cuts_before and cuts_before[c["clip_id"]]["range"] != c["range"]
                for c in videos
            )
            >= 2
        )
        checks["title_color_changed"] = any(
            c["object"]["kind"] == "text"
            and k in cuts_before
            and c["object"]["style"]["color"] != cuts_before[k]["object"]["style"]["color"]
            for k, c in current.items()
        )
        aligned = onset_aligned_cut_count(videos, music, snaps, final.settings, exchanges)
        proof["onset_aligned_cuts"] = aligned
        checks["majority_cuts_on_nearest_onset_frame"] = aligned >= max(1, len(videos) / 2)
    if name == "CASE-04":
        async with AsyncSessionLocal() as db:
            assets = [await db.get(Asset, UUID(fixtures[key])) for key in ("harbour", "speaker")]
            jobs = list(
                await db.scalars(
                    select(MediaJob).where(
                        MediaJob.project_id.in_(projects),
                        MediaJob.kind.in_(["generate_video", "generate_image"]),
                    )
                )
            )
        first = {c["source"]["snapshot_id"] for c in clips(versions[1]).values() if c.get("source")}
        checks["permanent_tos_library"] = not storage.is_local_storage() and all(
            asset and asset.file_url.startswith(storage.library_dir(owner, asset.id) + "/") for asset in assets
        )
        checks["both_projects_use_h3_snapshot"] = all(
            asset and (asset.meta.get("origin") or {}).get("model") == "MiniMax-H3"
            and any(s.asset_id == asset.id and str(s.id) in first for s in snaps) for asset in assets
        )
        checks["no_regeneration"] = not jobs
        checks["preview_after_delete"] = proof["preview_after_delete"]
        after = await exported(client, owner, project, final, folder / "after-delete")
        checks["source_delete_isolated"] = (
            after["passed"]
            and after["sha256"] == card["media_probe"]["sha256"]
            and all(await asyncio.gather(*(storage.exists(asset.file_url) for asset in assets)))
        )
    if name == "CASE-05":
        calls = [e for e in exchanges[0] if e["tool"] == "probe_reference_video" and e["ok"]]
        checks["reference_observed_before_approval"] = any(
            e.get("media_refs") and "audio_profile" in e["text"] for e in calls
        )
        checks["distinct_deliveries"] = (
            proof["first_delivery"]["output_id"] != proof["second_delivery"]["output_id"]
        )
        checks["compare_then_refine"] = bool(
            proof["first_delivery"]["passed"]
            and proof["second_delivery"]["passed"]
            and versions[2].id != final.id
            and any(
                e["tool"] == "compare_video_frames"
                and e["ok"]
                and {e["arguments"].get("left_output_id"), e["arguments"].get("right_output_id")}
                == {proof["first_delivery"]["output_id"], proof["second_delivery"]["output_id"]}
                for e in exchanges[-1]
            )
        )
    if name == "CASE-06":
        async with AsyncSessionLocal() as db:
            opening = await db.get(Message, UUID(proof["openings"][2]["opening"]))
            ref = opening.intent.get("template_reference") or {}
            checks["template_opening_context"] = ref.get("version_id") == proof["template"] and bool(
                ref.get("slots")
            )
            checks["template_independent_of_skill"] = not opening.intent.get("skill")
        checks["two_home_actions"] = len(proof["home_openings"]) == 2 and len(set(projects)) == 2
        checks["prompt_and_template_added_scene"] = len(versions[1].scenes) > len(versions[0].scenes) and len(
            final.scenes
        ) > len(versions[2].scenes)
        checks["replacement_used"] = proof["source_assets"]["speaker"] in used
        checks["prompt_delivered"] = proof["first_delivery"]["passed"]
    if name == "CASE-07":
        hit = proof["hit"]
        old, new = clips(before), current
        changes = {k for k in old.keys() | new.keys() if old.get(k) != new.get(k)}
        checks["scene_settings_sources_unchanged"] = (
            before.settings == final.settings
            and before.scenes == final.scenes
            and before.sources == final.sources
        )
        checks["only_selected_title_changed"] = changes == {hit["clip_id"]} and hit["version_id"] == str(
            before.id
        )
        old_clip, new_clip = old[hit["clip_id"]], new[hit["clip_id"]]
        a, b = old_clip["object"], new_clip["object"]
        checks["selected_object_identity"] = a["object_id"] == b["object_id"] == hit["object_id"]

        def without(record, *keys):
            return {k: v for k, v in record.items() if k not in keys}

        def strokes(obj):
            single = obj["style"].get("stroke")
            return ([single] if single else []) + (obj.get("strokes") or [])

        checks["only_font_and_stroke_changed"] = (
            without(old_clip, "object") == without(new_clip, "object")
            and without(a, "style", "strokes") == without(b, "style", "strokes")
            and without(a["style"], "font_size", "stroke") == without(b["style"], "font_size", "stroke")
        )
        checks["larger_outlined_title"] = (
            b["style"]["font_size"] > a["style"]["font_size"]
            and strokes(a) != strokes(b)
            and any(s["width"] > 0 and s["color"].lower() == "#ffffff" for s in strokes(b))
        )
        previous = proof["cache_before"]
        latest = await cache_state(client, project, final)
        proof["cache_after"] = latest
        others = set(previous["scenes"]) - {hit["scene_id"]}
        checks["scene_cache_reused"] = bool(
            others
            and previous["scenes"].keys() == latest["scenes"].keys()
            and all(previous["scenes"][s] == latest["scenes"][s] for s in others)
            and previous["scenes"][hit["scene_id"]]["digest"] != latest["scenes"][hit["scene_id"]]["digest"]
        )
        checks["audio_cache_reused"] = previous["audio"] == latest["audio"]
    if name == "CASE-08":
        stop = proof["stop"]
        ledger = stop["ledger"]
        aside = json.loads((folder / "history-2.json").read_text())
        second = proof["openings"][1]["opening"]
        proof["boundary_reply"] = boundary_reply_texts(aside, second)
        checks["boundary_reply_recorded"] = bool(proof["boundary_reply"])
        checks["side_chat_preserved_version"] = versions[0] is not None and versions[0].id == versions[1].id
        checks["stopped_export_refunded"] = (
            stop["status"] == "cancelled"
            and stop["version_unchanged"]
            and stop["credits_reserved"] > 0
            and ["hold", -stop["credits_reserved"]] in ledger
            and ["release", stop["credits_reserved"]] in ledger
            and sum(v for _, v in ledger) == 0
        )
        checks["resumed_edit"] = versions[1].id != final.id
    return checks
