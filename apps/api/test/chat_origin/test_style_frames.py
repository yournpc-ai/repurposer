"""HTTP boundaries for untrusted drawings and immutable, private proposal attachments."""

from dataclasses import replace
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select

from app.chat.creative_review import from_message
from app.chat.intent import intent_router
from app.models.tables import (
    Composition,
    CreditTransaction,
    ExportJob,
    MediaJob,
    Message,
    Output,
    SourceSnapshot,
    User,
)
from app.providers import storage
from test.support.chat_http import post_chat, tool
from test.support.db_helpers import (
    ScriptedToolClient,
    _project,
    _user,
    bind_test_database,
    full_api_client,
)
from test.support.style_frames import drawing, echo_frame_id, fake_png

pytestmark = [pytest.mark.chat_origin, pytest.mark.asyncio]


def invite(scope="script"):
    return tool(
        "answer",
        {
            "document": {
                "title": "Sun",
                "content": "The sun falls below the horizon. Hold for two beats.",
            },
            "awaiting_approval": True,
            "review_scope": scope,
            "frame_ids": ["receipt"],
        },
        "Watch the last ray of light. What do you think?",
    )


def setup(database, monkeypatch, *calls):
    bind_test_database(monkeypatch, database)
    llm = ScriptedToolClient(list(calls), streaming=True)
    echo_frame_id(monkeypatch, llm)
    monkeypatch.setattr(intent_router, "client", llm)
    monkeypatch.setattr("app.providers.llm.get_llm_client", lambda: llm)
    return llm


@pytest.mark.parametrize("missing", [True, False])
async def test_broken_or_unseen_image_cannot_approve(database, monkeypatch, tmp_path, missing):
    owner = await _user(database)
    project = await _project(database, owner)
    other = await _project(database, owner)
    stranger = await _user(database)
    fake_png(monkeypatch, tmp_path)
    llm = setup(database, monkeypatch, drawing(), invite())
    async with database() as db, full_api_client(database, await db.get(User, owner)) as client:
        request_id = str(uuid4())
        events = await post_chat(
            client, project, "Make a short film.", client_request_id=request_id
        )
        turn = events[-1][1]["turn"]
        assert "export function" not in str(events)
        block = turn["delivery"]["blocks"][0]["block"]
        assert (block["frames"][0]["width"], block["frames"][0]["height"]) == (960, 540)
        sid = block["frames"][0]["snapshot_id"]
        url = f"/api/v1/chat/projects/{project}/style-frames/{sid}"
        assert (await client.get(url.replace(str(project), str(other)))).status_code == 404
        assert (
            await client.post(
                "/api/v1/chat",
                json={
                    "message": "change it",
                    "project_id": str(other),
                    "mentions": [{"type": "proposal_frame", "id": sid, "label": "Sun"}],
                },
            )
        ).status_code == 404
        replay = await client.post(
            "/api/v1/chat",
            json={
                "message": "Make a short film.",
                "project_id": str(project),
                "client_request_id": request_id,
            },
        )
        assert replay.status_code == 409 and len(llm.calls) == 2
        if missing:
            for ms in (101, 102):
                assert (
                    await client.post(
                        url + "/visible", json={"visible_at_ms": ms, "surface": "document"}
                    )
                ).status_code == 204
            opening = await db.get(Message, UUID(turn["turn_id"]))
            assert opening.intent["frame_views"][sid]["visible_at_ms"] == 101
            snap = await db.get(SourceSnapshot, UUID(sid))
            await storage.delete(snap.storage_key)
            assert (await client.get(url)).status_code == 404
        llm._generations.extend(
            [
                tool("insert_text", {"text": "Sun", "start_seconds": 0, "end_seconds": 3}),
                tool("answer", {}, "Please reopen the picture."),
            ]
        )
        events = await post_chat(client, project, "可以")
        decision = await db.get(Message, UUID(events[-1][1]["turn_id"]))
        assert decision.intent["frame_feedback"]["frame_ids"] == [sid]
        assert not from_message(decision).can_make
        for table in (Composition, Output, CreditTransaction, ExportJob, MediaJob):
            assert await db.scalar(select(table.id)) is None
    async with database() as db, full_api_client(database, await db.get(User, stranger)) as foreign:
        assert (await foreign.get(url)).status_code == 404
        assert (
            await foreign.post(url + "/visible", json={"visible_at_ms": 123, "surface": "chat"})
        ).status_code == 404


async def test_failed_render_and_foreign_source_leave_only_discussion(
    database, monkeypatch, tmp_path
):
    owner = await _user(database)
    project = await _project(database, owner)
    other = await _project(database, owner)
    sid = uuid4()
    async with database() as db:
        db.add(
            SourceSnapshot(
                id=sid,
                owner_id=owner,
                origin_project_id=other,
                kind="image",
                digest="a" * 64,
                storage_key="private.png",
            )
        )
        await db.commit()
    renders = fake_png(monkeypatch, tmp_path)

    async def broken(*args):
        renders.append(None)
        raise RuntimeError("preview unavailable")

    monkeypatch.setattr("app.chat.style_frames.render_png", broken)
    llm = setup(
        database,
        monkeypatch,
        drawing(asset=sid),
        drawing(),
        tool(
            "answer",
            {
                "review_scope": "style",
                "document": {"title": "Sun", "content": "The sun fills the entire window."},
            },
            "Please approve.",
        ),
        tool("answer", {}, "The image failed. We can still discuss the light."),
    )
    async with database() as db, full_api_client(database, await db.get(User, owner)) as client:
        events = await post_chat(client, project, "Please propose the opening.")
        turn = events[-1][1]["turn"]
        assert renders == [None] and len(llm.calls) == 4
        assert "image failed" in turn["final_reply"]["text"]
        assert not turn.get("delivery")
        assert not await db.scalar(
            select(SourceSnapshot.id).where(SourceSnapshot.origin_project_id == project)
        )
        assert not await db.scalar(select(Composition.id))


async def test_bare_text_cannot_lose_frame_and_multiple_revisions_keep_old_images(
    database, monkeypatch, tmp_path
):
    from app.providers.llm.base import ToolGeneration

    owner = await _user(database)
    project = await _project(database, owner)
    renders = fake_png(monkeypatch, tmp_path)
    llm = setup(
        database,
        monkeypatch,
        drawing(),
        ToolGeneration(content="Here is the picture.", tool_calls=[]),
        tool("answer", {}, "Here it is."),
        invite("style"),
    )
    async with database() as db, full_api_client(database, await db.get(User, owner)) as client:

        def receipt(events):
            return events[-1][1]["turn"]["delivery"]["blocks"][0]["block"]["frames"][0][
                "snapshot_id"
            ]

        ids = [receipt(await post_chat(client, project, "Please propose a visual direction."))]
        assert len(llm.calls) == 4
        for words, color in [
            ("Keep the curve, make it warmer.", "#994433"),
            ("Make it brighter.", "#f07432"),
        ]:
            new = invite("style")
            new.tool_calls[0].arguments["feedback"] = {
                "kind": "revise",
                "quote": "@Frame " + words,
                "keep": ["Keep the curve"] if len(ids) == 1 else [],
                "change": [words.split(", ")[-1]],
            }
            stale = invite("style")
            stale.tool_calls[0].arguments["frame_ids"] = [ids[-1]]
            llm._generations.extend(
                [
                    tool("read_style_frame", {"snapshot_id": ids[-1]}),
                    drawing(color=color),
                    stale,
                    new,
                ]
            )
            events = await post_chat(
                client,
                project,
                "@Frame\u00a0" + words,
                mentions=[{"type": "proposal_frame", "id": ids[-1], "label": "Frame"}],
            )
            ids.append(receipt(events))
            assert "reference_only" in str(llm.calls[-3]["messages"])
            assert "frame prepared for this proposal" in str(llm.calls[-1]["messages"])
        assert len(set(ids)) == len(renders) == 3
        assert "Keep the curve" in str(llm.calls[-1])
        for sid in ids:
            assert (
                await client.get(f"/api/v1/chat/projects/{project}/style-frames/{sid}")
            ).status_code == 200
        assert not await db.scalar(select(Composition.id))


async def test_stop_and_resume_during_render_fences_old_upload(database, monkeypatch, tmp_path):
    from types import SimpleNamespace

    from app.chat import style_frames
    from app.chat.creative_review import Review
    from app.chat.service import TurnStopped
    from app.models.schemas import CreativeCommitments
    from app.models.tables import Conversation, Project
    from app.tools.video.style_frames import StyleFrameArgs

    owner = await _user(database)
    project = await _project(database, owner)
    cid, tid = uuid4(), uuid4()
    bind_test_database(monkeypatch, database)
    review = Review(
        basis=CreativeCommitments(project_id=project, work_id=uuid4(), conversation_id=cid)
    )
    async with database() as db:
        db.add(Conversation(id=cid, project_id=project, user_id=owner))
        await db.flush()
        opening = Message(
            id=tid,
            turn_id=tid,
            role="user",
            content="Try a frame",
            seq=1,
            conversation_id=cid,
            turn_state="in_flight",
        )
        review.stamp(opening)
        db.add(opening)
        await db.commit()
    fake_png(monkeypatch, tmp_path)
    render = style_frames.render_png

    async def late(*args):
        png = await render(*args)
        async with database() as writer:
            current = await writer.get(Message, tid)
            current.turn_state = "cancelled"
            await writer.commit()
            current.turn_state = "in_flight"
            current.intent = {**current.intent, "resume_after_seq": 5}
            await writer.commit()
        return png

    monkeypatch.setattr(style_frames, "render_png", late)
    async with database() as db:
        turn = SimpleNamespace(
            project=await db.get(Project, project),
            db=db,
            creative_review=review,
            conversation_id=cid,
            turn_id=tid,
            frame_resume_seq=None,
        )
        args = StyleFrameArgs(**drawing().tool_calls[0].arguments)
        with pytest.raises(TurnStopped):
            await style_frames.execute_style_frame(turn, args)
        assert not await db.scalar(select(SourceSnapshot.id))
        assert not list(tmp_path.rglob("*.png"))
        turn.frame_resume_seq = 5
        monkeypatch.setattr(style_frames, "render_png", render)
        result = await style_frames.execute_style_frame(turn, args)
        assert result.ok
        sid = await db.scalar(select(SourceSnapshot.id))
        assert sid
        with pytest.raises(ValueError):
            await style_frames.presented_frame(db, turn.project, sid)


async def test_stop_offering_redraw_after_three_candidates(database, monkeypatch, tmp_path):
    owner = await _user(database)
    project = await _project(database, owner)
    rendered = fake_png(monkeypatch, tmp_path)
    llm = setup(
        database,
        monkeypatch,
        drawing(),
        drawing(color="#224466"),
        drawing(color="#777777"),
        invite("style"),
    )
    async with database() as db, full_api_client(database, await db.get(User, owner)) as client:
        events = await post_chat(client, project, "Try a shot.")
        assert len(rendered) == 3
        assert len(events[-1][1]["turn"]["delivery"]["blocks"][0]["block"]["frames"]) == 1

        def names(call):
            return {item["function"]["name"] for item in call["tools"]}

        assert "render_style_frame" in names(llm.calls[2])
        assert "render_style_frame" not in names(llm.calls[3])
        assert "answer" in names(llm.calls[3])


@pytest.mark.parametrize("changed", [None, "script", "blocker", "scope"])
async def test_quote_retry_uses_accepted_model_prose(database, monkeypatch, tmp_path, changed):
    renders = fake_png(monkeypatch, tmp_path)
    owner = await _user(database)
    project = await _project(database, owner)
    first = replace(invite(), content=(
        "Hold on the last ray of light. [Sun](#workbench:document/current) "
        "Does the quiet opening work? Approve the script to start the preview."
    ))
    first.tool_calls[0].arguments["frame_quotes"] = ["The last ray of light"]
    retry = replace(invite(), content="Watch the light fade in [Sun](#workbench:document/current). Shall I cut a preview?")
    args = retry.tool_calls[0].arguments
    args["frame_quotes"] = ["Hold for two beats."]
    if changed == "script":
        args["document"]["content"] = "Open on the ocean. Hold for two beats."
        retry = replace(retry, content="Open on the ocean. [Sun](#workbench:document/current) Shall I make this cut?")
    elif changed == "blocker":
        args["unresolved"] = ["Which release date is correct?"]
        retry = replace(retry, content="Before we proceed, which release date is correct? [Sun](#workbench:document/current)")
    elif changed == "scope":
        args["review_scope"] = "style"
        retry = replace(retry, content="Do you like this palette? [Sun](#workbench:document/current) I'll draft the script next.")
    setup(database, monkeypatch, drawing(), first, retry)
    async with database() as db, full_api_client(database, await db.get(User, owner)) as client:
        words = "Please propose the opening style first." if changed == "scope" else "Make a short film."
        events = await post_chat(client, project, words)
        turn = events[-1][1]["turn"]
        entry, = turn["delivery"]["blocks"]
        block = entry["block"]
        expected = retry.content.replace("document/current", "document/" + block["id"])
        assert turn["final_reply"]["text"] == expected
        assert "resubmitted" not in str(events)
        assert block["frame_quotes"] == args["frame_quotes"] and len(renders) == 1
        row = await db.get(Message, UUID(entry["message_id"]))
        review = from_message(row)
        assert row.content == expected and review.pending.document_id == block["id"]
        assert review.pending.scope == args["review_scope"]
        assert review.unresolved == args.get("unresolved", [])
        history = await client.get("/api/v1/chat/conversations/" + events[-1][1]["conversation_id"])
        assert history.json()["turns"][-1]["final_reply"]["text"] == expected


async def test_quote_repair_requires_model_to_write_final_prose(database, monkeypatch, tmp_path):
    """A malformed intermediate retry cannot supply the final invitation."""
    fake_png(monkeypatch, tmp_path)
    owner = await _user(database)
    project = await _project(database, owner)
    first = replace(invite(), content=(
        "我把最后一道光写进了[完整编导稿](#workbench:document/current)。音乐停在这一拍。"
    ))
    first.tool_calls[0].arguments["frame_quotes"] = ["Not in the document"]
    invalid = tool("answer", {
        "awaiting_approval": True, "document": {"content": "缺少标题"},
    }, "无效重试。回复「可以」，我就开始制作预览。")
    retry = replace(invite(), content="")
    retry.tool_calls[0].arguments["frame_quotes"] = ["Hold for two beats."]
    final = replace(invite(), content=(
        "我把最后一道光写进了[完整编导稿](#workbench:document/current)。"
        "如果这一拍合适，回我一句可以，我就按这个节奏剪预览。想让光多停一会儿也可以告诉我。"
    ))
    final.tool_calls[0].arguments["frame_quotes"] = ["Hold for two beats."]
    setup(database, monkeypatch, drawing(), first, invalid, retry, final)
    async with database() as db, full_api_client(database, await db.get(User, owner)) as client:
        events = await post_chat(client, project, "给品牌做宣传片。")
        view = events[-1][1]["turn"]
        entry, = view["delivery"]["blocks"]
        text = view["final_reply"]["text"]
        assert "无效重试" not in str(events)
        assert text == final.content.replace("document/current", "document/" + entry["block"]["id"])
        assert entry["block"]["frames"] and entry["block"]["review_scope"] == "script"
        row = await db.get(Message, UUID(entry["message_id"]))
        assert row.content == text and from_message(row).pending.document_id == entry["block"]["id"]
        history = await client.get("/api/v1/chat/conversations/" + events[-1][1]["conversation_id"])
        assert history.json()["turns"][-1]["final_reply"]["text"] == text
