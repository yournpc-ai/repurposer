"""Delivery failures through the Studio Chat protocol, including streamed text."""

from unittest.mock import AsyncMock
from uuid import UUID

import pytest
from sqlalchemy import select

from app.chat.creative_review import from_message
from app.models.schemas import MediaInput
from app.models.tables import CreditTransaction, ExportJob, MediaJob, Message, Output, Project, User, Wallet
from app.providers.llm.base import ToolGeneration
from test.support.chat_http import scripted_chat, tool
from test.support.db_helpers import _project, _user, full_api_client

pytestmark = [pytest.mark.chat_origin, pytest.mark.asyncio]

OLD = "先让音乐骤停，字标落下。（画面 · 人物转向收据，确认声响起，最后安静落版。）"
NEW = "先留室内声，让字标慢慢浮现。（画面 · 人物转向收据，确认声响起，最后安静落版。）"
CHANGE = "安心是对的，但开头别让人紧张。"
CLAIM = "改好了，请看[新版](#workbench:document/current)。"


def draft(content):
    return tool(
        "answer",
        {"document": {"title": "安心", "content": content}, "awaiting_approval": True},
        "请看[安心](#workbench:document/current)。",
    )


@pytest.mark.parametrize("billing", ["auto", "ask"])
async def test_approved_promo_delivers_mp4_with_account_billing(database, monkeypatch, billing):
    from app.pipeline.export_jobs import _finish

    uid = await _user(database, settings={"confirm_execution": "auto", "confirm_credits": billing})
    pid = await _project(database, uid)
    async with database.begin() as db:
        db.add(Wallet(user_id=uid, balance=1000))
    image = MediaInput(type="image", mime="image/png", data_url="data:image/png;base64,AA==")
    monkeypatch.setattr("app.tools.video.preview.saved_preview_media", AsyncMock(return_value=(
        (image,), {"sheet_sha256": "c" * 64, "sample_seconds": [0], "audio_available_to_model": False},
    )))

    async def finish_render(receipt, **kwargs):
        async with database.begin() as db:
            job = await db.get(ExportJob, UUID(receipt.intent["export_job"]))
            await _finish(db, job, await db.get(Project, pid), "succeeded",
                          files={"video": "local://promo.mp4", "video_sha256": "b" * 64},
                          gate={"status": "passed", "video_sha256": "b" * 64})
            return await db.get(Message, receipt.id, populate_existing=True)

    monkeypatch.setattr("app.chat.editor_media.wait_for_media_result", finish_render)
    request = "帮弧光制作宣传片。"
    await scripted_chat(database, monkeypatch, uid, pid, request, [draft(NEW)])
    _, events = await scripted_chat(database, monkeypatch, uid, pid, "没问题，开始吧。", [
        tool("update_steps", {"steps": [{"title": "剪辑", "status": "in_progress"},
                                       {"title": "交片", "status": "pending"}]}),
        tool("insert_text", {"text": "弧光", "start_seconds": 0, "end_seconds": 12}),
        tool("preview", {}), tool("export_video", {}), tool("answer", {}, "成片已交付。"),
    ])
    turn = events[-1][1]["turn"]
    async with database() as db:
        review = from_message(await db.get(Message, UUID(turn["turn_id"])))
        assert review.status == "approved" and review.basis.limit == "delivery"
        assert review.goal["request"] == request and review.goal["wants_delivery"]
        if billing == "ask":
            assert turn["active_dock"]["approval"]
            assert not await db.scalar(select(ExportJob.id))
            assert not await db.scalar(select(CreditTransaction.id))
            async with full_api_client(database, await db.get(User, uid)) as client:
                response = await client.post(f"/api/v1/chat/messages/{turn['active_dock']['id']}/answer",
                                             json={"kind": "option", "option_id": "approve"})
                assert response.status_code == 200, response.text
                turn = response.json()["turn"]
        output = (await db.scalars(select(Output))).one()
        assert [item["id"] for item in turn["delivery"]["outputs"]] == [str(output.id)]
        assert not turn["delivery"].get("blocks")
        assert all(step["status"] == "done" for step in turn["work"]["steps"])
        assert turn["status"] == "completed" and not turn["active_dock"]


@pytest.mark.parametrize(
    "missing",
    [
        ToolGeneration(content=CLAIM, tool_calls=[]),
        ToolGeneration(content="已经改好了。", tool_calls=[]),
        tool("answer", {}, CLAIM),
        tool("answer", {"feedback": {"kind": "revise", "quote": CHANGE}}, "改好了。"),
        draft(" " + OLD),
    ],
)
async def test_repair_before_any_delivery(database, monkeypatch, missing):
    uid = await _user(database)
    pid = await _project(database, uid)
    await scripted_chat(database, monkeypatch, uid, pid, "做宣传片。", [draft(OLD)])
    llm, events = await scripted_chat(
        database, monkeypatch, uid, pid, CHANGE, [missing, draft(NEW)]
    )
    assert len(llm.calls) == 2 and OLD in str(llm.calls[1]["messages"])
    assert "改好了" not in str(events) and "document/current" not in str(events)
    async with database() as db:
        async with full_api_client(database, await db.get(User, uid)) as client:
            turns = (
                await client.get("/api/v1/chat/conversations/" + events[-1][1]["conversation_id"])
            ).json()["turns"]
        assert len(turns) == 2
        docs = [t["delivery"]["blocks"][0]["block"] for t in turns]
        assert [b["content"] for b in docs] == [OLD, NEW]
        assert docs[0]["id"] != docs[1]["id"]
        assert docs[1] == events[-1][1]["turn"]["delivery"]["blocks"][0]["block"]
        for t, b in zip(turns, docs, strict=True):
            assert "#workbench:document/" + b["id"] in t["final_reply"]["text"]
    _, approval = await scripted_chat(
        database, monkeypatch, uid, pid, "可以", [tool("answer", {}, "收到。")]
    )
    async with database() as db:
        review = from_message(await db.get(Message, UUID(approval[-1][1]["turn_id"])))
        assert review.basis.approved.document_id == docs[1]["id"]


async def test_missing_twice_then_discussion(database, monkeypatch):
    uid = await _user(database)
    pid = await _project(database, uid)
    await scripted_chat(database, monkeypatch, uid, pid, "做宣传片。", [draft(OLD)])
    _, events = await scripted_chat(
        database, monkeypatch, uid, pid, CHANGE, [ToolGeneration(content=CLAIM, tool_calls=[])] * 2
    )
    turn = events[-1][1]["turn"]
    assert "未能" in turn["final_reply"]["text"] and "document/current" not in str(events)
    assert not (turn.get("delivery") or {}).get("blocks")
    _, events = await scripted_chat(
        database, monkeypatch, uid, pid, "可以", [tool("answer", {}, "收到。")]
    )
    async with database() as db:
        assert not from_message(await db.get(Message, UUID(events[-1][1]["turn_id"]))).can_make
    _, events = await scripted_chat(
        database,
        monkeypatch,
        uid,
        pid,
        "为什么这样开场？",
        [ToolGeneration(content="让观众先听到环境音。", tool_calls=[])],
    )
    assert events[-1][1]["turn"]["final_reply"]["text"] == "让观众先听到环境音。"


async def test_site_preflight_does_not_design_or_narrate(database, monkeypatch):
    uid = await _user(database, settings={"confirm_execution": "auto", "confirm_credits": "auto"})
    pid = await _project(database, uid)
    batch = tool("search_voices", {"language": "en"}, call_id="library")
    batch.tool_calls.extend(
        tool(
            "design_voice",
            {"name": "Nova", "prompt": "Calm, precise", "preview_text": "Welcome."},
            call_id="design",
        ).tool_calls
    )
    llm, events = await scripted_chat(
        database,
        monkeypatch,
        uid,
        pid,
        "帮 https://agentveil.dev/ 制作宣传片。",
        [
            batch,
            tool("generate_voice", {"language": "en", "text": "Welcome."}),
            draft(OLD),
        ],
    )
    assert len(llm.calls) == 3
    results = {
        m["tool_call_id"]: m["content"] for m in llm.calls[2]["messages"] if m["role"] == "tool"
    }
    assert "Verified stock voices" in results["library"]
    assert "not authorized" in results["design"]
    assert sum("not authorized" in str(content) for content in results.values()) == 2
    async with database() as db:
        opening = await db.get(Message, UUID(events[-1][1]["turn_id"]))
        assert not opening.intent.get("voice_design_requests")
        for table in (MediaJob, CreditTransaction):
            assert await db.scalar(select(table.id)) is None


async def test_discussion_can_refer_to_a_real_draft(database, monkeypatch):
    uid = await _user(database)
    pid = await _project(database, uid)
    _, first = await scripted_chat(database, monkeypatch, uid, pid, "做宣传片。", [draft(OLD)])
    target = first[-1][1]["turn"]["delivery"]["blocks"][0]["block"]["id"]
    question = "为什么这样开场？"
    body = f"在[原稿](#workbench:document/{target})里，这个停顿让观众注意到字标。"
    feedback = {"feedback": {"kind": "clarify", "quote": question}}
    _, events = await scripted_chat(
        database,
        monkeypatch,
        uid,
        pid,
        question,
        [
            tool("answer", feedback, body.replace(target, "doc-missing")),
            tool("answer", feedback, body),
        ],
    )
    assert "doc-missing" not in str(events)
    turn = events[-1][1]["turn"]
    assert turn["final_reply"]["text"] == body and not (turn.get("delivery") or {}).get("blocks")


async def test_limit_before_opening(database, monkeypatch):
    from test.support.db_helpers import bind_test_database

    bind_test_database(monkeypatch, database)
    uid = await _user(database)
    pid = await _project(database, uid)
    async with database() as db:
        async with full_api_client(database, await db.get(User, uid)) as client:
            response = await client.post(
                "/api/v1/chat",
                json={
                    "project_id": str(pid),
                    "message": "Make a promo.",
                    "attachments": [
                        {"id": str(UUID(int=i + 1)), "type": "file", "name": f"{i}.png"}
                        for i in range(11)
                    ],
                },
            )
        assert response.status_code == 422 and "10" in response.text
        assert await db.scalar(select(Message.id)) is None


async def test_retry_after_missing_document_keeps_original_for_revision(database, monkeypatch):
    uid = await _user(database)
    pid = await _project(database, uid)
    await scripted_chat(database, monkeypatch, uid, pid, "做宣传片。", [draft(OLD)])
    await scripted_chat(
        database, monkeypatch, uid, pid, CHANGE, [ToolGeneration(content=CLAIM, tool_calls=[])] * 2
    )
    llm, events = await scripted_chat(
        database, monkeypatch, uid, pid, "再试一次", [draft(OLD), draft(NEW)]
    )
    assert len(llm.calls) == 2
    assert "revision_source" in str(llm.calls[0]["messages"])
    turn = events[-1][1]["turn"]
    assert turn["delivery"]["blocks"][0]["block"]["content"] == NEW


async def test_render_failure_still_delivers_text_without_style_approval(database, monkeypatch):
    from test.support.style_frames import drawing

    async def broken(*args):
        raise RuntimeError("preview unavailable")

    uid = await _user(database)
    pid = await _project(database, uid)
    monkeypatch.setattr("app.chat.style_frames.render_png", broken)
    _, events = await scripted_chat(database, monkeypatch, uid, pid, "做宣传片。", [
        drawing(), draft(NEW),
    ])
    turn = events[-1][1]["turn"]
    block = turn["delivery"]["blocks"][0]["block"]
    assert not block.get("frames") and block["content"] == NEW
    assert "没有附图" in turn["final_reply"]["text"]
    assert block["id"] in turn["final_reply"]["text"]
    assert block["awaiting_approval"]


async def test_invitation_needs_a_real_link_body_and_scope(database, monkeypatch):
    uid = await _user(database)
    pid = await _project(database, uid)
    _, events = await scripted_chat(database, monkeypatch, uid, pid, "做宣传片。", [
        draft("请点击这个链接查看完整稿件 [稿名](#workbench:document/current)"),
        tool("answer", {"document": {"title": "未邀请", "content": OLD}}, "等你通过。"),
        tool("answer", {"document": {"title": "[安心]", "content": NEW},
                        "awaiting_approval": True}, "听雨声。 #workbench:document/current"),
    ])
    turn = events[-1][1]["turn"]
    block = turn["delivery"]["blocks"][0]["block"]
    assert block["content"] == NEW and block["awaiting_approval"]
    assert f"[安心](#workbench:document/{block['id']})" in turn["final_reply"]["text"]
    assert "未邀请" not in str(events) and "document/current" not in str(events)


async def test_first_timed_proposal_without_link_needs_delivery_but_chat_does_not(database, monkeypatch):
    uid = await _user(database)
    pid = await _project(database, uid)
    timing = "0–2 秒 先留室内声，字标亮起。\n2–5 秒 收据在镜头里静静停留。"
    llm, events = await scripted_chat(database, monkeypatch, uid, pid, "做一支宣传片。", [
        ToolGeneration(content=timing, tool_calls=[]), draft(NEW),
    ])
    assert len(llm.calls) == 2
    assert timing not in str(events)
    assert any(m["role"] == "assistant" and timing in str(m["content"]) for m in llm.calls[-1]["messages"])
    assert events[-1][1]["turn"]["delivery"]["blocks"][0]["block"]["content"] == NEW
    pid = await _project(database, uid)
    _, events = await scripted_chat(database, monkeypatch, uid, pid, "解释这两段节奏。", [
        ToolGeneration(content=timing, tool_calls=[]),
    ])
    turn = events[-1][1]["turn"]
    assert turn["final_reply"]["text"] == timing and not turn.get("delivery")
