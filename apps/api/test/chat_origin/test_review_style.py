"""D → C → E. Real local storage and Chat, isolated renderer and provider responses."""

import base64
import hashlib
import io
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import UUID

import pytest
from PIL import Image, ImageDraw
from sqlalchemy import select

from app.chat.intent import intent_router
from app.editing.store import content_of
from app.editing.video_spec import compile_video_spec
from app.models.tables import Composition, CompositionVersion, Output, SourceSnapshot, User
from app.providers import storage
from app.tools.video.agents import video_reviewer
from app.tools.video.review import ContentReviewAnswer, build_draft_review_dossier
from test.support.chat_http import bare_reply, submit_and_reply, post_chat, scripted_chat, tool
from test.support.db_helpers import (
    ScriptedToolClient,
    _project,
    _user,
    bind_test_database,
    full_api_client,
)
from test.support.media_helpers import encode_mp4
from test.support.style_frames import drawing, echo_frame_id

pytestmark = [pytest.mark.chat_origin, pytest.mark.asyncio]

SCRIPT_BEAT = "Receipt（画面 · 收据在右侧，左边留白。）"
DONE = bare_reply("完成。")


class MediaClient(ScriptedToolClient):
    def __init__(self, *a, **kw):
        super().__init__(*a, **kw)
        self.capabilities.supports_tool_result_images = True


def invite(scope, feedback=None):
    return submit_and_reply(
        {
            "document": {
                "title": "Payment",
                "content": SCRIPT_BEAT + "停留两秒。" + (feedback or "").removeprefix("@Frame "),
            },
            "review_scope": scope,
            "awaiting_approval": True,
            "frame_ids": ["receipt"],
            **(
                {"feedback": {"kind": "revise", "quote": feedback, "change": [feedback]}}
                if feedback
                else {}
            ),
        },
        "看看这份 [Payment](#workbench:document/current)。",
    )


def png(color, size=(960, 540), busy=False):
    buf = io.BytesIO()
    image = Image.new("RGB", size, color)
    draw = ImageDraw.Draw(image)
    draw.rectangle((600, 100, 900, 420), fill="white")
    draw.text((640, 160), "Receipt", fill="black", font_size=36)
    if busy:
        for y in range(0, 500, 50):
            draw.text((24, y), "Sale !  $99", fill="red", font_size=44)
    image.save(buf, "PNG")
    return buf.getvalue()


def parts(model, turn):
    return model.await_args_list[turn].kwargs["messages"][1]["content"]


def images(wire):
    return [
        base64.b64decode(x["image_url"]["url"].split(",")[1])
        for x in wire
        if x["type"] == "image_url"
    ]


@pytest.mark.parametrize("scope", ["style", "script"])
async def test_approved_png_and_actual_shot_on_review_wire(database, monkeypatch, tmp_path, scope):
    owner = await _user(database)
    pid = await _project(database, owner)
    bind_test_database(monkeypatch, database)
    monkeypatch.setattr("app.config.settings.s3_endpoint_url", f"local://{tmp_path}/objects")
    rendered = []

    async def draw(args, *_):
        data = png(["teal", "navy", "purple"][len(rendered)])
        rendered.append(data)
        return data

    monkeypatch.setattr("app.chat.style_frames.render_png", draw)
    llm = ScriptedToolClient([drawing(intent="00:01 · Receipt"), *invite(scope)], streaming=True)
    echo_frame_id(monkeypatch, llm)
    monkeypatch.setattr(intent_router, "client", llm)
    monkeypatch.setattr("app.providers.llm.get_llm_client", lambda: llm)
    async with database() as db, full_api_client(database, await db.get(User, owner)) as client:

        async def present(text, **kw):
            events = await post_chat(client, pid, text, **kw)
            block = events[-1][1]["turn"]["delivery"]["blocks"][0]["block"]
            sid = block["frames"][0]["snapshot_id"]
            url = f"/api/v1/chat/projects/{pid}/style-frames/{sid}"
            assert (await client.get(url)).content == rendered[-1]
            assert (
                await client.post(
                    url + "/visible", json={"visible_at_ms": 123456, "surface": "chat"}
                )
            ).status_code == 204
            return sid

        ids = [await present("做一支宣传片。" + ("先看风格帧。" if scope == "style" else ""))]
        if scope == "script":
            for text, color in [("蓝色背景。", "#001177"), ("更偏紫色。", "#990077")]:
                llm._generations.extend(
                    [
                        tool("read_style_frame", {"snapshot_id": ids[-1]}),
                        drawing(color=color, intent="00:01 · Receipt"),
                        *invite(scope, "@Frame " + text),
                    ]
                )
                ids.append(
                    await present(
                        "@Frame\u00a0" + text,
                        mentions=[{"type": "proposal_frame", "id": ids[-1], "label": "Frame"}],
                    )
                )
    sid = ids[-1]

    monkeypatch.setattr("test.support.db_helpers.ScriptedToolClient", MediaClient)

    async def send(words, *actions, **kw):
        return await scripted_chat(database, monkeypatch, owner, pid, words, list(actions), **kw)

    read = tool("read_style_frame", {"snapshot_id": sid})
    if scope == "style":
        await send(
            "可以",
            read,
            *submit_and_reply(
                {"document": {"title": "Payment", "content": SCRIPT_BEAT}, "awaiting_approval": True},
                "完整稿 [Payment](#workbench:document/current)。",
            ),
        )
    actual = png("black", busy=True)

    async def render(route, spec, frames, **kw):
        return SimpleNamespace(
            json=lambda: {
                "frames": [{"frame": n, "png": base64.b64encode(actual).decode()} for n in frames],
                "audio": {},
            }
        )

    monkeypatch.setattr("app.tools.video.preview._preview_request", render)
    model = AsyncMock(return_value=ContentReviewAnswer())
    monkeypatch.setattr(video_reviewer, "client", SimpleNamespace(generate_stream=model))
    editor, _ = await send(
        "可以",
        tool("read_style_frame", {"snapshot_id": sid}),
        tool("insert_text", {"text": "Receipt", "start_seconds": 3, "end_seconds": 5}),
        tool("review_video", {}),
        DONE,
    )
    assert model.await_count == 1, [str(c["messages"][-1])[:360] for c in editor.calls]
    wire = parts(model, 0)
    assert images(wire)[-2:] == [actual, rendered[-1]]
    assert all(b not in images(wire) for b in rendered[:-1])
    assert "R01 APPROVED VISUAL REFERENCE" in wire[-2]["text"] and sid in wire[-2]["text"]
    assert "F" in wire[-4]["text"] and "4s" in wire[-4]["text"]
    prompt = wire[-1]["text"]
    assert '"basis": "screen_text"' in prompt and '"target_s": 4.0' in prompt
    assert '"scope": "' + ("style" if scope == "style" else "approved") + '"' in prompt
    assert "data:image" not in prompt and "export function render" not in prompt
    assert hashlib.sha256(rendered[-1]).hexdigest() in prompt
    assert all(old not in prompt for old in ids[:-1])
    assert '"result": "unknown"' in str(editor.calls[-1]["messages"])
    async with database() as db:
        work = (await db.scalars(select(Composition))).one()
        version = await db.get(CompositionVersion, work.current_version_id)
        target = dict(
            project_id=pid, owner_id=owner, version_id=version.id, current_request="Review"
        )
        snap = await db.get(SourceSnapshot, UUID(sid))
        key = snap.storage_key
        if scope == "style":
            # Unauthorized, stale receipt, missing file and byte mismatch fail independently.
            for kind in ("foreign", "stale", "missing", "different"):
                if kind == "foreign":
                    snap.origin_project_id = await _project(database, owner)
                elif kind == "stale":
                    snap.meta = {
                        **snap.meta,
                        "proposal_frame": {**snap.meta["proposal_frame"], "work_id": str(owner)},
                    }
                elif kind == "missing":
                    await storage.delete(key)
                else:
                    await storage.save(key, actual, content_type="image/png")
                dossier, _ = await build_draft_review_dossier(db, **target)
                assert dossier["style_references"][0]["status"] == "unavailable", kind
                assert "_reference_media" not in dossier
                await db.rollback()
                snap = await db.get(SourceSnapshot, UUID(sid))
            return
        spec = compile_video_spec(
            content_of(version),
            {},
            composition_id=work.id,
            version_id=version.id,
            content_digest=version.content_digest,
        )
        movie = encode_mp4(
            tmp_path / "old.mp4",
            width=spec["width"],
            height=spec["height"],
            frames=spec["duration_frames"],
            fps=spec["fps"]["num"],
            fill_rgb=(5, 6, 210),
        ).read_bytes()
        await storage.save("old.mp4", movie, content_type="video/mp4")
        output = Output(
            project_id=pid,
            type="video",
            composition_id=work.id,
            composition_version_id=version.id,
            render_spec=spec,
            render_status="completed",
            payload={"composition_digest": version.content_digest, "execution_digest": "a" * 64},
            files={"video": "old.mp4"},
        )
        db.add(output)
        await db.commit()
    _, revision = await send(
        "放弃此前风格方向，片尾加上 New look。",
        tool("insert_text", {"text": "New look", "start_seconds": 5, "end_seconds": 6}),
        DONE,
    )
    async with database() as db:
        assert (await db.get(Composition, work.id)).current_version_id != version.id

    async def old_review():
        await send(
            "只审这版。",
            tool("review_video", {"output_id": str(output.id)}),
            DONE,
            mentions=[{"type": "output", "id": str(output.id), "label": "Old"}],
        )

    await old_review()
    historical = parts(model, 1)
    assert images(historical)[-1] == rendered[-1] and len(images(historical)) == 2
    assert str(version.id) in str(historical) and "New look" not in str(historical)
    assert "F01" in historical[1]["text"] and "R01" in historical[-2]["text"]
    assert '"target_s": 4.0' in historical[-1]["text"]
    async with database() as db:
        report = (await db.get(Output, output.id)).quality["content_review"]
        assert report["evidence_scope"]["style_references"][0]["snapshot_id"] == sid
        assert "data:image" not in str(report) and report["verification_incomplete"]
    await old_review()
    assert model.await_count == 2
    await storage.delete(key)
    await old_review()
    assert model.await_count == 3
    assert (
        len(images(parts(model, 2))) == 1
        and '"status": "unavailable"' in parts(model, 2)[-1]["text"]
    )

    # A later user override applies only to the newly edited version. The reviewer
    # must cite a later, exact user message, not its own interpretation as authority.
    await storage.save(key, rendered[-1], content_type="image/png")
    model.return_value = ContentReviewAnswer(
        style_comparisons=[
            {
                "style_id": "R01",
                "result": "waived",
                "waiver_quote": "放弃此前风格方向",
                "waiver_message_id": revision[-1][1]["turn_id"],
            }
        ]
    )
    editor, _ = await send("再看看当前草稿。", tool("review_video", {}), DONE)
    assert "放弃此前风格方向" in parts(model, 3)[-1]["text"]
    assert '"result": "waived"' in str(editor.calls[-1]["messages"])


@pytest.mark.parametrize("formal", [False, True])
@pytest.mark.parametrize("billing", ["auto", "free", "ask"])
async def test_correct_v5_delivery_scope(database, monkeypatch, tmp_path, formal, billing):
    """A new film includes delivery unless the user explicitly stops at a preview."""
    from app.chat import editor_media
    from app.models.tables import CreditTransaction, ExportJob, Message, Wallet
    from app.tools.video import export
    from test.support.style_frames import fake_png

    from app.platform import configs
    from app.models.tables import Project

    if billing == "free":
        monkeypatch.setitem(configs._cache, "video.usd_per_second", 0.0)
    uid = await _user(database, settings={
        "confirm_credits": "ask" if billing == "ask" else "auto", "confirm_execution": "auto",
    })
    pid = await _project(database, uid, title="Arc")
    bind_test_database(monkeypatch, database)
    monkeypatch.setattr("test.support.db_helpers.ScriptedToolClient", MediaClient)
    frames = fake_png(monkeypatch, tmp_path)
    client = ScriptedToolClient([drawing(), *invite("style")], streaming=True)
    echo_frame_id(monkeypatch, client)
    monkeypatch.setattr(intent_router, "client", client)
    monkeypatch.setattr("app.providers.llm.get_llm_client", lambda: client)
    request = "帮弧光白瓷杯做一支 12 秒的横屏宣传片。只用这两张图。先给我看一张风格帧，确认方向后再交完整编导稿。"
    if not formal:
        request += "只看预览，先别导出。"
    async with database() as db, full_api_client(database, await db.get(User, uid)) as http:
        db.add(Wallet(user_id=uid, balance=1000))
        await db.commit()
        turn = (await post_chat(http, pid, request))[-1][1]["turn"]
        block = turn["delivery"]["blocks"][0]["block"]
        sid = block["frames"][0]["snapshot_id"]
        url = f"/api/v1/chat/projects/{pid}/style-frames/{sid}"
        assert (await http.get(url)).content == frames[0]

    async def send(words, *actions):
        return await scripted_chat(database, monkeypatch, uid, pid, words, list(actions))

    read = tool("read_style_frame", {"snapshot_id": sid})
    from app.providers.llm.base import ToolGeneration

    # Two real failure shapes: an unbound link, then an unsent shot sequence.
    link = "完整稿 [Arc](#workbench:document/current)。"
    shots = "- **00:00–00:03** 一道线缓慢浮现，只有轻轻的呼吸。\n- **00:03–00:06** 画面在字标上停下，音乐收住。"
    repair, script = await send(
        "可以。", read,
        ToolGeneration(content=link, tool_calls=[]),
        ToolGeneration(content=link + "\n" + shots, tool_calls=[]),
        *submit_and_reply({"document": {"title": "Arc", "content": SCRIPT_BEAT}, "awaiting_approval": True},
             "完整稿 [Arc](#workbench:document/current)。确认后做预览。"),
    )
    assert any(m["role"] == "assistant" and shots in str(m["content"]) for m in repair.calls[-2]["messages"])
    assert "document/current" not in str(script) and shots not in str(script)
    assert script[-1][1]["turn"]["delivery"]["blocks"][0]["block"]["content"] == SCRIPT_BEAT
    async with database() as db:
        assert await db.scalar(select(CompositionVersion.id)) is None

    actual = png("black")

    async def render(route, spec, frames, **kw):
        return SimpleNamespace(json=lambda: {
            "frames": [{"frame": n, "png": base64.b64encode(actual).decode()} for n in frames],
            "audio": {},
        })

    async def queued(row, **kw):
        assert row.intent["export_job"]
        row.intent = {**row.intent, "media_result": {"status": "failed", "role": "export"}}
        return row

    monkeypatch.setattr(editor_media, "wait_for_media_result", queued)
    monkeypatch.setattr("app.tools.video.preview._preview_request", render)
    reviewer = AsyncMock(return_value=ContentReviewAnswer(
        verdict="ready",
        style_comparisons=[{
            "style_id": "R01", "frame_id": "F01", "result": "departure",
            "match_reason": "Same receipt reveal", "observation": "The receipt has a tighter crop.",
        }],
        findings=[{
            "kind": "observed_issue", "category": "commitment", "channel": "pixels",
            "frame_id": "F01", "style_id": "R01", "observed": "Less negative space on the left.",
            "requirement": SCRIPT_BEAT, "suggestion": "Give the receipt more breathing room.",
        }],
    ))
    monkeypatch.setattr(video_reviewer, "client", SimpleNamespace(generate_stream=reviewer))
    quote = AsyncMock(wraps=export.export_quote)
    monkeypatch.setattr(export, "export_quote", quote)
    llm, result = await send(
        "开始制作",
        *(tool("insert_text", {"text": str(i), "start_seconds": i*3, "end_seconds": i*3+3}) for i in range(4)),
        tool("preview", {}), tool("review_video", {}), tool("export_video", {}), DONE,
    )
    assert reviewer.await_count == 1
    wire = parts(reviewer, 0)
    assert images(wire)[-2:] == [actual, frames[0]]
    report = json.loads(next(m["content"] for m in llm.calls[-1]["messages"] if m.get("name") == "review_video"))
    assert report["verdict"] == "ready" and not report["hard_defects"]
    assert report["director_upgrades"][0]["style_id"] == "R01"
    async with database() as db:
        version = (await db.scalars(select(CompositionVersion).order_by(CompositionVersion.version.desc()))).first()
        assert version.version == 5 and str(version.id) in str(wire)
        opening = await db.get(Message, UUID(result[-1][1]["turn_id"]))
        assert opening.intent["creative_review"]["status"] == "approved"
        jobs = (await db.scalars(select(ExportJob))).all()
        holds = (await db.scalars(select(CreditTransaction).where(CreditTransaction.kind == "hold"))).all()
        assert (await db.get(Project, pid)).title == "Arc"
        if not (formal and billing == "ask"):
            reply = result[-1][1]["turn"]["final_reply"]["text"]
            assert f"#workbench:version/{version.id}" in reply
            if formal:
                assert "尚未交付" in reply
            else:
                assert "导出" not in reply
        assert (quote.await_count, len(holds), len(jobs)) == (
            int(formal), int(formal and billing == "auto"), int(formal and billing != "ask"),
        )
        dock = result[-1][1]["turn"].get("active_dock")
        assert bool(dock) == (formal and billing == "ask")
        if dock:
            permission = await db.get(Message, UUID(dock["id"]))
            assert permission.intent["version_id"] == str(version.id)
            assert permission.turn_id == opening.id
        if jobs:
            assert (jobs[0].authorized_credits == 0) == (billing == "free")
        assert all(j.version_id == version.id for j in jobs)
        assert await db.scalar(select(Output.id)) is None
