"""Rewind against the real chat routes, durable receipts and immutable version store."""

import asyncio
from datetime import datetime
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select

from app.chat.creative_review import ensure_current_opening, from_message
from app.chat.service import _create_message, list_conversation_messages
from app.chat.turn_projection import conversation_turns
from app.editing.store import apply_composition_edits, content_of, project_timeline
from app.models.schemas import AssetType
from app.models.tables import (
    Asset,
    Composition,
    CompositionVersion,
    Conversation,
    ExportJob,
    MediaJob,
    Message,
    Output,
    Project,
    User,
)
from app.platform.conversation_context import latest_pending_question
from test.support.chat_http import bare_reply, submit_and_reply, scripted_chat, tool
from test.support.db_helpers import _project, _user, bind_test_database, full_api_client

pytestmark = [pytest.mark.chat_origin, pytest.mark.asyncio]


def proposal(title):
    return submit_and_reply(
        {
            "awaiting_approval": True,
            "document": {
                "title": title,
                "content": "“Receipt”（画面 · 真实收据占满右侧，停留两秒。）轻声，让顾客安心。",
            },
        },
        f"请确认这份提案 [{title}](#workbench:document/current)。",
    )


def insert(title, start=0):
    return tool("insert_text", {"text": title, "start_seconds": start, "end_seconds": start + 2})


def done():
    return bare_reply("收到。")


@pytest.mark.parametrize("restore", [True, False])
async def test_rewind_preview_history_and_next_edit(database, monkeypatch, restore):
    uid = await _user(database)
    pid = await _project(database, uid, "Receipt")
    async with database.begin() as db:
        owner = await db.get(User, uid)
        work, blank = await project_timeline(db, await db.get(Project, pid))
    _, first = await scripted_chat(
        database, monkeypatch, uid, pid, "制作宣传片。", [*proposal("第一稿")]
    )
    cid = UUID(first[-1][1]["conversation_id"])
    path = f"/api/v1/chat/conversations/{cid}"
    kept = first[-1][1]["turn"]
    async with full_api_client(database, owner) as client:
        before = (await client.get(f"/api/v1/projects/{pid}/conversations")).json()[0]
    _, second = await scripted_chat(
        database, monkeypatch, uid, pid, "可以", [insert("Opening"), done()]
    )
    tid = UUID(second[-1][1]["turn_id"])
    _, third = await scripted_chat(
        database,
        monkeypatch,
        uid,
        pid,
        "撤回专用修改，结尾加字再给一稿。",
        [insert("End", 2), *proposal("字幕改版")],
    )
    end_id = UUID(third[-1][1]["turn_id"])
    doc_id = third[-1][1]["turn"]["delivery"]["blocks"][0]["block"]["id"]
    async with database.begin() as db:
        versions = list(
            await db.scalars(select(CompositionVersion).order_by(CompositionVersion.version))
        )
        assert [v.version for v in versions] == [1, 2, 3]
        conv = await db.get(Conversation, cid)
        conv.context = {
            **conv.context,
            "compact_summary": {"summary": "旧摘要", "compacted_through_seq": 999},
        }
        receipt = await _create_message(
            db,
            cid,
            "assistant",
            "",
            turn_id=end_id,
            intent={"media_result": {"charged_credits": 3}},
        )
        question = await _create_message(
            db,
            cid,
            "assistant",
            "",
            turn_id=end_id,
            question={"question": "withdrawn?", "options": [{"id": "x", "label": "x"}]},
        )
        asset = Asset(user_id=uid, project_id=pid, type=AssetType.IMAGE, title="Still")
        output = Output(
            project_id=pid,
            type="video",
            composition_id=work.id,
            composition_version_id=versions[-1].id,
        )
        db.add_all(
            [
                asset,
                output,
                MediaJob(
                    id=uuid4(),
                    receipt_id=receipt.id,
                    project_id=pid,
                    kind="image",
                    status="succeeded",
                    attempt=1,
                    request={},
                    authorized_credits=5,
                ),
            ]
        )
        original_ids = set(await db.scalars(select(Message.id)))
    rewind = f"{path}/turns/{tid}/rewind"
    async with full_api_client(database, owner) as client:
        preview = (await client.get(rewind + "-preview")).json()
        assert (
            preview["can_rewind"]
            and preview["retracted_turns"] == 2
            and preview["has_billed_artifacts"]
        )
        assert preview["documents"] == [{"id": doc_id, "title": "字幕改版", "frame_count": 0}]
        assert preview["compositions"] == [
            {
                "composition_id": str(work.id),
                "name": "Receipt",
                "current_version": 3,
                "current_version_id": str(versions[-1].id),
                "current_clip_count": 2,
                "target_version": 1,
                "target_version_id": str(blank.id),
                "target_clip_count": 0,
                "edit_count": 2,
            }
        ]
        assert len((await client.get(path)).json()["turns"]) == 3
        result = await client.post(rewind, json={} if restore else {"revert_timeline": False})
        assert result.status_code == 200, result.text
        assert result.json() == {
            "restored_user_text": "可以",
            "retracted_turn_count": 2,
            "retracted_document_ids": [doc_id],
            "reverted_compositions": preview["compositions"] if restore else [],
        }
        assert (await client.get(rewind + "-preview")).status_code == 404
        assert (await client.post(rewind, json={})).status_code == 404
        assert (
            await client.post(
                f"/api/v1/chat/messages/{question.id}/answer",
                json={"kind": "option", "option_id": "x"},
            )
        ).status_code == 404
        history = (await client.get(path)).json()
        assert [t["turn_id"] for t in history["turns"]] == [kept["turn_id"]]
        assert history["compact_summary"] is None
        sidebar = (await client.get(f"/api/v1/projects/{pid}/conversations")).json()[0]
        assert (
            sidebar["session_state"] == "awaiting_approval" and not sidebar["has_pending_question"]
        )
        assert (
            sidebar["updated_at"] == before["updated_at"]
            and sidebar["message_count"] == before["message_count"]
        )
        bench = (await client.get(f"/api/v1/projects/{pid}/workbench")).json()
        assert [d["title"] for d in bench["documents"]] == ["第一稿"]
        assert len(bench["compositions"][0]["versions"]) == 3
    expected_base = blank.id if restore else versions[-1].id
    async with database() as db:
        assert (await db.get(Composition, work.id)).current_version_id == expected_base
        assert await db.get(Asset, asset.id)
        assert (await db.get(Output, output.id)).composition_version_id == versions[-1].id
        rows = list(await db.scalars(select(Message)))
        assert {m.id for m in rows} == original_ids
        start = (await db.get(Message, tid)).seq
        for row in rows:
            if row.seq >= start:
                assert row.turn_state == "retracted" and datetime.fromisoformat(
                    row.intent["retracted_at"]
                )
        assert await latest_pending_question(db, cid) is None
        assert [t["turn_id"] for t in await conversation_turns(db, cid)] == [kept["turn_id"]]
        assert all(m.seq < start for m in await list_conversation_messages(db, cid))
        await ensure_current_opening(db, await db.get(Message, UUID(kept["turn_id"])))
        context = (await db.get(Conversation, cid)).context
        assert all(item["turn_id"] == kept["turn_id"] for item in context["items"])
        assert "context_usage" not in context

    # A kept cut can be edited without replaying the dropped approval.
    llm, next_turn = await scripted_chat(
        database,
        monkeypatch,
        uid,
        pid,
        "可以" if restore else "片尾再加一条文字。",
        [insert("New", 0 if restore else 4), done()],
        conversation_id=str(cid),
    )
    assert "撤回专用修改" not in str(llm.calls[0]["messages"])
    async with database() as db:
        next_opening = await db.get(Message, UUID(next_turn[-1][1]["turn_id"]))
        review = from_message(next_opening)
        assert review.status == ("approved" if restore else "edit")
        assert tid not in review.basis.user_messages and end_id not in review.basis.user_messages
        head = await db.get(
            CompositionVersion, (await db.get(Composition, work.id)).current_version_id
        )
        assert head.version == 4 and head.base_version_id == expected_base
    async with full_api_client(database, owner) as client:
        again = (await client.get(f"{path}/turns/{next_opening.id}/rewind-preview")).json()
        assert again["retracted_turns"] == 1 and not again["has_billed_artifacts"]
        assert again["compositions"][0]["target_version_id"] == str(expected_base)
        assert again["compositions"][0]["edit_count"] == 1


@pytest.mark.parametrize("blocker", ["in_flight", "export", "media"])
async def test_rewind_rechecks_admission_and_paid_receipts(database, monkeypatch, blocker):
    uid = await _user(database)
    pid = await _project(database, uid)
    async with database.begin() as db:
        owner = await db.get(User, uid)
        _, blank = await project_timeline(db, await db.get(Project, pid))
    _, frames = await scripted_chat(
        database, monkeypatch, uid, pid, "制作宣传片。", [*proposal("提案")]
    )
    cid, tid = UUID(frames[-1][1]["conversation_id"]), UUID(frames[-1][1]["turn_id"])
    link = f"/api/v1/chat/conversations/{cid}/turns/{tid}/rewind"
    async with full_api_client(database, owner) as client:
        initial = (await client.get(link + "-preview")).json()
        assert (
            initial["can_rewind"]
            and not initial["compositions"]
            and not initial["has_billed_artifacts"]
        )
        async with database.begin() as db:
            if blocker == "in_flight":
                (await db.get(Message, tid)).turn_state = "in_flight"
            else:
                receipt = await _create_message(db, cid, "assistant", "", turn_id=tid)
                fields = dict(
                    id=uuid4(),
                    project_id=pid,
                    receipt_id=receipt.id,
                    attempt=1,
                    authorized_credits=4,
                )
                job = (
                    ExportJob(**fields, status="running", render_spec={}, version_id=blank.id)
                    if blocker == "export"
                    else MediaJob(**fields, status="queued", kind="voice", request={})
                )
                db.add(job)
        preview = (await client.get(link + "-preview", headers={"Accept-Language": "zh"})).json()
        assert not preview["can_rewind"] and "停止" in preview["blocked_reason"]
        assert (await client.post(link, json={"revert_timeline": False})).status_code == 409
        async with database.begin() as db:
            assert (await db.get(Message, tid)).turn_state != "retracted"
            if blocker != "in_flight":
                (await db.get(type(job), job.id)).status = "succeeded"
                if blocker == "media":
                    (await db.get(Message, receipt.id)).intent = {
                        "media_result": {"charged_credits": 0}
                    }
        if blocker != "in_flight":
            after = (await client.get(link + "-preview")).json()
            assert after["can_rewind"] and after["has_billed_artifacts"] == (blocker == "export")


async def test_rewind_requires_owned_self_linked_opening(database, monkeypatch):
    uid, stranger = await _user(database), await _user(database)
    pid = await _project(database, uid)
    _, frames = await scripted_chat(database, monkeypatch, uid, pid, "咨询", [done()])
    cid, tid = UUID(frames[-1][1]["conversation_id"]), UUID(frames[-1][1]["turn_id"])
    async with database.begin() as db:
        owner, foreign = await db.get(User, uid), await db.get(User, stranger)
        other = Conversation(user_id=uid, project_id=pid)
        db.add(other)
        child = await db.scalar(
            select(Message.id).where(Message.turn_id == tid, Message.role == "assistant")
        )
    for user, conv, turn in [(foreign, cid, tid), (owner, other.id, tid), (owner, cid, child)]:
        link = f"/api/v1/chat/conversations/{conv}/turns/{turn}/rewind"
        async with full_api_client(database, user) as client:
            assert (await client.get(link + "-preview")).status_code == 404
            assert (await client.post(link, json={})).status_code == 404


async def test_rewind_multiple_works_and_competing_confirmations(database, monkeypatch):
    bind_test_database(monkeypatch, database)
    uid = await _user(database)
    pid = await _project(database, uid, "Feature")
    async with database.begin() as db:
        owner = await db.get(User, uid)
        conv = Conversation(user_id=uid, project_id=pid)
        db.add(conv)
    async with database.begin() as db:
        conv = await db.get(Conversation, conv.id)
        prefix = await _create_message(db, conv.id, "user", "Kept")
        prefix.turn_state = "settled"
        summary = {"summary": "Kept only", "compacted_through_seq": prefix.seq}
        conv.context = {"compact_summary": summary}
        a, a1 = await project_timeline(db, await db.get(Project, pid))
        b, b1, _ = await apply_composition_edits(
            db,
            owner_id=uid,
            origin_project_id=pid,
            name="Teaser",
            content=content_of(a1),
            commit=False,
        )
        c, c1, _ = await apply_composition_edits(
            db,
            owner_id=uid,
            origin_project_id=pid,
            name="Separate cut",
            content=content_of(a1),
            commit=False,
        )

        async def write(base, request):
            _, version, _ = await apply_composition_edits(
                db,
                owner_id=uid,
                composition_id=base.composition_id,
                base_version_id=base.id,
                content=content_of(base),
                request_id=request,
                commit=False,
            )
            return version

        # A template has only its request id. A later proposal can reference
        # the very cut we need to unwind.
        first = await _create_message(
            db, conv.id, "user", "First\nline", intent={"editor_commits": [{"request": "template"}]}
        )
        first.turn_state = "settled"
        a2 = await write(a1, "template")
        second = await _create_message(
            db,
            conv.id,
            "user",
            "Second",
            intent={
                "creative_review": {"composition_id": str(a.id), "version_id": str(a2.id)},
                "editor_commits": [{"request": "end"}, {"request": "teaser"}, {"request": "old"}],
            },
        )
        second.turn_state = "settled"
        await write(a2, "end")
        await write(b1, "teaser")
        c3 = await write(await write(c1, "old"), "other-chat")

    link = f"/api/v1/chat/conversations/{conv.id}/turns/{first.id}/rewind"
    async with full_api_client(database, owner) as client:
        preview = (await client.get(link + "-preview")).json()
        assert {
            v["name"]: (v["current_version"], v["target_version"], v["edit_count"])
            for v in preview["compositions"]
        } == {"Feature": (3, 1, 2), "Teaser": (2, 1, 1)}
        responses = await asyncio.gather(client.post(link), client.post(link))
        assert sorted(r.status_code for r in responses) == [200, 404]
        assert (
            next(r.json() for r in responses if r.is_success)["restored_user_text"] == "First\nline"
        )
        async with database() as db:
            assert (await db.get(Conversation, conv.id)).context["compact_summary"] == summary
            assert (await db.get(Composition, a.id)).current_version_id == a1.id
            assert (await db.get(Composition, b.id)).current_version_id == b1.id
            assert (await db.get(Composition, c.id)).current_version_id == c3.id
            stamp = (await db.get(Message, first.id)).intent["retracted_at"]
        again = await client.post(f"/api/v1/chat/conversations/{conv.id}/turns/{prefix.id}/rewind")
        assert again.json()["retracted_turn_count"] == 1
        async with database() as db:
            assert (await db.get(Message, first.id)).intent["retracted_at"] == stamp


async def test_first_approval_after_rewind_to_implicit_blank(database, monkeypatch):
    uid = await _user(database)
    pid = await _project(database, uid)
    await scripted_chat(database, monkeypatch, uid, pid, "制作宣传片。", [*proposal("第一稿")])
    _, frames = await scripted_chat(
        database, monkeypatch, uid, pid, "可以", [insert("Opening"), done()]
    )
    cid, tid = frames[-1][1]["conversation_id"], frames[-1][1]["turn_id"]
    async with database() as db:
        owner = await db.get(User, uid)
    async with full_api_client(database, owner) as client:
        result = await client.post(f"/api/v1/chat/conversations/{cid}/turns/{tid}/rewind")
        assert result.json()["reverted_compositions"][0]["target_version"] == 1
    _, replay = await scripted_chat(
        database, monkeypatch, uid, pid, "可以", [insert("Revised"), done()], conversation_id=cid
    )
    async with database() as db:
        opening = await db.get(Message, UUID(replay[-1][1]["turn_id"]))
        assert from_message(opening).status == "approved"
        versions = list(
            await db.scalars(select(CompositionVersion).order_by(CompositionVersion.version))
        )
        assert len(versions) == 3 and versions[2].base_version_id == versions[0].id


async def test_rewind_qa_reply_reopens_question_dock_for_reselection(database, monkeypatch):
    uid = await _user(database)
    pid = await _project(database, uid, "TalkingHead")
    async with database.begin() as db:
        owner = await db.get(User, uid)

    from app.chat.intent import intent_router
    from test.support.db_helpers import ScriptedToolClient

    ask_turn = [
        tool(
            "ask_user",
            {
                "question": "这支口播想走哪种质感？",
                "options": [
                    {"id": "a", "label": "暖调胶片访谈", "description": "本色纪实"},
                    {"id": "b", "label": "清透玻璃数据", "description": "浅色实验室"},
                ],
                "recommended_id": "a",
            },
            content="我先看过原片内容了，先选一个你更偏好的视觉方向：",
        )
    ]
    _, first = await scripted_chat(
        database, monkeypatch, uid, pid, "帮我剪一下这段口播。", ask_turn
    )
    cid = UUID(first[-1][1]["conversation_id"])
    ask_id = UUID(first[-1][1]["turn"]["active_dock"]["id"])

    # Answer the question with option "a" via the real answer route.
    async with full_api_client(database, owner) as client:
        llm = ScriptedToolClient([done()], streaming=True)
        monkeypatch.setattr(intent_router, "client", llm)
        monkeypatch.setattr("app.providers.llm.get_llm_client", lambda: llm)
        ans = await client.post(
            f"/api/v1/chat/messages/{ask_id}/answer",
            json={"kind": "option", "option_id": "a"},
        )
        assert ans.status_code == 200, ans.text
        history_before = (await client.get(f"/api/v1/chat/conversations/{cid}")).json()
        assert len(history_before["turns"]) == 2
        assert history_before["turns"][0].get("active_dock") is None
        qa_turn_id = history_before["turns"][1]["turn_id"]

        # Rewind the QA answer turn: QuestionDock should reopen cleanly with empty composer text.
        rew = await client.post(
            f"/api/v1/chat/conversations/{cid}/turns/{qa_turn_id}/rewind",
            json={},
        )
        assert rew.status_code == 200, rew.text
        assert rew.json()["restored_user_text"] == ""
        assert rew.json()["retracted_turn_count"] == 1

        history_after = (await client.get(f"/api/v1/chat/conversations/{cid}")).json()
        assert len(history_after["turns"]) == 1
        assert history_after["turns"][0]["status"] == "awaiting_user_reply"
        assert history_after["turns"][0]["active_dock"]["id"] == str(ask_id)
        sidebar = (await client.get(f"/api/v1/projects/{pid}/conversations")).json()[0]
        assert sidebar["has_pending_question"] is True

        # Re-select option "b" on the reopened QuestionDock.
        llm2 = ScriptedToolClient([done()], streaming=True)
        monkeypatch.setattr(intent_router, "client", llm2)
        monkeypatch.setattr("app.providers.llm.get_llm_client", lambda: llm2)
        ans2 = await client.post(
            f"/api/v1/chat/messages/{ask_id}/answer",
            json={"kind": "option", "option_id": "b"},
        )
        assert ans2.status_code == 200, ans2.text
        history_reanswered = (await client.get(f"/api/v1/chat/conversations/{cid}")).json()
        assert len(history_reanswered["turns"]) == 2
        assert history_reanswered["turns"][1]["user"]["qa"][0]["answer"] == "清透玻璃数据"
