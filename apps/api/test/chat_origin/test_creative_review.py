"""Approval, draft and historical review through the real Chat entry point."""

import json
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select

from app.chat.creative_review import from_message, read_review_basis
from app.chat.intent import intent_router
from app.editing.store import apply_composition_edits, content_of, project_timeline
from app.models.schemas import canonical_json_hash
from app.models.tables import (
    Composition,
    CompositionVersion,
    Conversation,
    CreditTransaction,
    ExportJob,
    MediaJob,
    Message,
    Output,
    Project,
    SourceSnapshot,
    User,
)
from test.support.chat_http import bare_reply, submit_and_reply, post_chat, scripted_chat, tool
from test.support.db_helpers import (
    ScriptedToolClient,
    _project,
    _user,
    bind_test_database,
    full_api_client,
)

pytestmark = [pytest.mark.chat_origin, pytest.mark.asyncio]

LEDGER = {
    "rhythm_axis": "Quiet",
    "style_anchor": "Receipt",
    "scene_material_plan": [{"scene": "Open", "materials": "Title"}],
}
TEXT = {"text": "Receipt", "start_seconds": 0, "end_seconds": 2}
VOICE = {"text": "Receipt", "language": "en"}
SCRIPT = "“Receipt”（画面 · 真实收据占满右侧，停留两秒。）轻声，给第一次购买的顾客安心。"


def present(script=SCRIPT, **fields):
    return submit_and_reply(
        {"awaiting_approval": True, "document": {"title": "Receipt", "content": script}, **fields},
        "请确认这份提案 [Receipt](#workbench:document/current)。",
    )


def done():
    return bare_reply("收到。")


async def send(db, patch, uid, pid, words, *calls, **kw):
    llm, frames = await scripted_chat(db, patch, uid, pid, words, list(calls), **kw)
    envelope = frames[-1][1]
    async with db() as session:
        row = await session.get(Message, UUID(envelope["turn_id"]))
        return from_message(row), envelope, llm


async def no_production(database):
    async with database() as db:
        for table in (CompositionVersion, MediaJob, ExportJob, CreditTransaction):
            assert await db.scalar(select(table.id)) is None


async def test_signed_history_keeps_original_but_only_exposes_current_document(database, monkeypatch):
    uid = await _user(database)
    pid = await _project(database, uid)
    _, first, _ = await send(database, monkeypatch, uid, pid, "制作宣传片。", *present())
    entry = first["turn"]["delivery"]["blocks"][0]
    block = entry["block"]
    # Simulate a historical document signed with an extra copy of the shot text.
    saved = {**block, "retired_excerpt": [SCRIPT]}
    async with database() as db:
        row = await db.get(Message, UUID(entry["message_id"]))
        review = from_message(row)
        row.blocks = [saved]
        review.pending.digest = canonical_json_hash(
            {"proposal": row.intent["proposal"], "block": saved, "prose": row.content}
        )
        review.stamp(row)
        await db.commit()
        async with full_api_client(database, await db.get(User, uid)) as client:
            history = await client.get(f"/api/v1/chat/conversations/{first['conversation_id']}")
            files = await client.get(f"/api/v1/projects/{pid}/workbench")
            assert history.json()["turns"][-1]["delivery"]["blocks"][0]["block"] == block
            assert files.json()["documents"] == [block]

    approved, _, _ = await send(
        database, monkeypatch, uid, pid, "可以", tool("insert_text", TEXT), done()
    )
    assert approved.can_make
    async with database() as db:
        work = (await db.scalars(select(Composition))).one()
        basis = await read_review_basis(
            db, owner_id=uid, project_id=pid, version_id=work.current_version_id
        )
        assert basis["commitments"]["approved"]["document"] == block
        assert (await db.get(Message, review.pending.message_id)).blocks == [saved]


async def test_revision_compaction_replay_and_old_output(database, monkeypatch):
    uid = await _user(database)
    pid = await _project(database, uid)
    source = uuid4()
    async with database() as db:
        db.add(
            SourceSnapshot(
                id=source,
                owner_id=uid,
                origin_project_id=pid,
                kind="image",
                digest="a" * 64,
                storage_key="receipt.png",
            )
        )
        await db.commit()
    _, first, _ = await send(database, monkeypatch, uid, pid, "做一支宣传片，只看预览。", *present())
    doc1 = first["turn"]["delivery"]["blocks"][0]["block"]
    words = "可以，但是开头别让人紧张。价格保留。"
    second_script = SCRIPT + " 开场先给收据，不要悬念。"
    review, second, revision = await send(
        database,
        monkeypatch,
        uid,
        pid,
        words,
        tool(
            "record_creative_decision",
            {"kind": "approve", "quote": words, "document_id": "doc-wrong"},
        ),
        tool("insert_text", TEXT),
        *present(
            second_script,
            feedback={
                "kind": "revise",
                "quote": words,
                "change": ["开头别让人紧张"],
                "keep": ["价格保留"],
            },
            evidence_ids=[str(source)],
        ),
    )
    doc2 = second["turn"]["delivery"]["blocks"][0]["block"]
    assert "current proposal" in str(revision.calls[1]["messages"])
    assert review.decision.change == ["开头别让人紧张"]
    assert doc1["id"] != doc2["id"]
    await no_production(database)
    async with database() as db:
        user = await db.get(User, uid)
        conv = await db.get(Conversation, UUID(first["conversation_id"]))
        conv.context = {
            **conv.context,
            "compact_summary": {"summary": "Discarded", "compacted_through_seq": 1000},
        }
        await db.commit()
        async with full_api_client(database, user) as client:
            turns = (await client.get(f"/api/v1/chat/conversations/{conv.id}")).json()["turns"]
            assert turns[0]["delivery"]["blocks"][0]["block"] == doc1
    request_id = str(uuid4())
    approval, third, llm = await send(
        database,
        monkeypatch,
        uid,
        pid,
        "可以",
        tool("freeze_director_ledger", LEDGER),
        tool("insert_text", TEXT),
        tool("export_video", {}),
        done(),
        client_request_id=request_id,
    )
    assert approval.status == "approved" and approval.basis.approved.document_id == doc2["id"]
    assert approval.basis.limit == "preview" and not approval.goal["wants_delivery"]
    assert second_script in str(llm.calls[0]["messages"])
    assert "Formal export" in str(llm.calls[-1]["messages"]) or "editable draft" in str(
        llm.calls[-1]["messages"]
    )
    async with full_api_client(database, user) as client:
        replay = await client.post(
            "/api/v1/chat",
            json={"project_id": str(pid), "message": "可以", "client_request_id": request_id},
        )
        assert replay.status_code == 409 and third["turn_id"] in replay.text
    async with database() as db:
        work = (await db.scalars(select(Composition))).one()
        version = await db.get(CompositionVersion, work.current_version_id)
        assert version.creative_state["director_ledger"]["rhythm_axis"] == "Quiet"
        assert not await db.scalar(select(ExportJob.id))
        output = Output(
            project_id=pid, type="video", composition_id=work.id, composition_version_id=version.id
        )
        db.add(output)
        await db.commit()
    duplicate, _, _ = await send(
        database, monkeypatch, uid, pid, "可以", tool("insert_text", TEXT), done()
    )
    assert duplicate.status == "duplicate"
    await send(
        database,
        monkeypatch,
        uid,
        pid,
        "只在片尾加一句，别动声音。",
        tool("insert_text", {**TEXT, "text": "End", "start_seconds": 2, "end_seconds": 3}),
        done(),
    )
    async with database() as db:
        current = await db.get(Composition, work.id)
        assert current.current_version_id != version.id
        old = await read_review_basis(db, owner_id=uid, project_id=pid, output_id=output.id)
        new = await read_review_basis(
            db, owner_id=uid, project_id=pid, version_id=current.current_version_id
        )
        assert old["commitments"]["approved"]["document"] == doc2
        assert old["commitments"]["approved"]["evidence"] == {str(source): "a" * 64}
        assert old["commitments"]["approved"]["approved_by"] == third["turn_id"]
        assert len(old["commitments"]["user_history"]) == 3
        assert old["commitments"]["user_instructions"] == [
            {"message_id": second["turn_id"], "keep": ["价格保留"], "change": ["开头别让人紧张"]}
        ]
        assert new["commitments"]["user_history"][-1]["text"].endswith("别动声音。")
        assert doc1["id"] not in str(new)
        with pytest.raises(ValueError):
            await read_review_basis(
                db, owner_id=uid, project_id=await _project(database, uid), output_id=output.id
            )
        original = await db.get(Message, approval.basis.approved.message_id)
        original.blocks = [{**doc2, "content": "Changed after approval"}]
        await db.flush()
        with pytest.raises(ValueError, match="proposal is unavailable or changed"):
            await read_review_basis(db, owner_id=uid, project_id=pid, output_id=output.id)


@pytest.mark.parametrize(
    "reply", ["第一张很好。", "我喜欢这个配色。", "音乐可以。", "可以，但是改第一幕。"]
)
async def test_partial_cannot_start_work(database, monkeypatch, reply):
    uid = await _user(database)
    pid = await _project(database, uid)
    await send(database, monkeypatch, uid, pid, "做一支宣传片。", *present())
    review, _, _ = await send(
        database,
        monkeypatch,
        uid,
        pid,
        reply,
        tool("insert_text", TEXT),
        tool("record_creative_decision", {"kind": "partial", "quote": reply}),
        bare_reply("还要调整哪里？"),
    )
    assert review.pending and not review.can_make and review.decision.kind == "partial"
    await no_production(database)


@pytest.mark.parametrize(
    "operation,args",
    [
        ("freeze_director_ledger", LEDGER),
        ("configure_timeline", {"background": "#ffffff"}),
        ("insert_text", TEXT),
        ("generate_voice", VOICE),
        ("preview", {}),
        ("export_video", {}),
        (
            "generate_image",
            {
                "shots": [
                    {
                        "subject": "A cup",
                        "style": "graphic",
                        "framing": "wide",
                        "lighting": "soft",
                        "material": "paper",
                        "camera": "locked",
                    }
                ]
            },
        ),
    ],
)
async def test_voice_only_and_ordinary_commission_cannot_start(
    database, monkeypatch, operation, args
):
    uid = await _user(database, settings={"confirm_execution": "auto", "confirm_credits": "auto"})
    pid = await _project(database, uid)
    _, _, llm = await send(
        database,
        monkeypatch,
        uid,
        pid,
        "做一支宣传片。完整口播稿是「今天开始」。",
        tool(operation, args),
        *present(),
    )
    assert "not authorized" in str(llm.calls[-1]["messages"])
    await no_production(database)


async def test_question_script_only_and_stale_version(database, monkeypatch):
    uid = await _user(database)
    pid = await _project(database, uid)
    await send(
        database,
        monkeypatch,
        uid,
        pid,
        "只看脚本。",
        tool("ask_user", {"question": "给谁看？"}, "确认受众。"),
    )
    answer, _, _ = await send(
        database,
        monkeypatch,
        uid,
        pid,
        "第一次购买的。",
        tool("insert_text", TEXT),
        *present(awaiting_approval=False),
    )
    assert not answer.can_make
    later, _, _ = await send(
        database, monkeypatch, uid, pid, "可以", tool("insert_text", TEXT), done()
    )
    assert later.basis.limit == "script" and not later.basis.approved
    await no_production(database)
    pid = await _project(database, uid)
    async with database() as db:
        work, version = await project_timeline(db, await db.get(Project, pid))
        await db.commit()
    await send(database, monkeypatch, uid, pid, "制作宣传片。", *present())
    async with database() as db:
        _, updated, _ = await apply_composition_edits(
            db,
            owner_id=uid,
            composition_id=work.id,
            base_version_id=version.id,
            content=content_of(version),
        )
    review, _, _ = await send(
        database, monkeypatch, uid, pid, "可以", tool("insert_text", TEXT), done()
    )
    assert review.status == "stale" and not review.basis.approved
    async with database() as db:
        assert (await db.get(Composition, work.id)).current_version_id == updated.id


@pytest.mark.parametrize("scope", ["style", "script"])
async def test_style_and_joint_approval(database, monkeypatch, scope, tmp_path):
    bind_test_database(monkeypatch, database)
    uid = await _user(database)
    pid = await _project(database, uid)
    from test.support.db_helpers import IMG_SNAPSHOT, _snapshots
    from test.support.style_frames import drawing, echo_frame_id, fake_png

    await _snapshots(database, uid, pid)
    renders = fake_png(monkeypatch, tmp_path)
    llm = ScriptedToolClient(
        [drawing(asset=IMG_SNAPSHOT), drawing(asset=IMG_SNAPSHOT),
         *present(review_scope=scope, frame_ids=["receipt"])],
        streaming=True,
    )
    echo_frame_id(monkeypatch, llm)
    monkeypatch.setattr(intent_router, "client", llm)
    monkeypatch.setattr("app.providers.llm.get_llm_client", lambda: llm)
    async with database() as db:
        async with full_api_client(database, await db.get(User, uid)) as client:
            events = await post_chat(client, pid, "制作一支宣传片。" + ("先看风格帧。" if scope == "style" else ""))
            block = events[-1][1]["turn"]["delivery"]["blocks"][0]["block"]
            assert block["content"] == SCRIPT and len(block["frames"]) == len(renders) == 1
            sid = block["frames"][0]["snapshot_id"]
            url = f"/api/v1/chat/projects/{pid}/style-frames/{sid}"
            assert (await client.get(url)).content == renders[0]
            view = {"visible_at_ms": 123456, "surface": "chat"}
            assert (await client.post(url + "/visible", json=view)).status_code == 204
    await no_production(database)
    from app.providers.llm.base import ToolGeneration

    if scope == "style":
        review, _, llm = await send(
            database, monkeypatch, uid, pid, "可以",
            ToolGeneration(content="这是完整稿。", tool_calls=[]),
            tool("read_style_frame", {"snapshot_id": sid}), tool("insert_text", TEXT), *present(),
        )
        assert "approved the visual direction only" in str(llm.calls[1]["messages"])
        assert review.basis.style and not review.can_make
        await no_production(database)
    review, _, llm = await send(
        database, monkeypatch, uid, pid, "就按这个做",
        tool("configure_timeline", {"background": "#ffffff"}), tool("insert_text", TEXT),
        tool("read_style_frame", {"snapshot_id": sid}), done(),
    )
    assert review.can_make and review.goal["wants_delivery"]
    first = json.loads(llm.calls[0]["messages"][-1]["content"])["creative_review"]
    assert first["style" if scope == "style" else "approved"]["frames"] == [{
        "snapshot_id": sid, "at_seconds": 1.5, "intent": "00:01 · Last light",
        "asset_ids": [str(IMG_SNAPSHOT)],
    }]
    for call in llm.calls:
        offered = {t["function"]["name"] for t in call["tools"]}
        assert "read_style_frame" in offered and "render_style_frame" not in offered
    assert "reference_only" in str(llm.calls[-1]["messages"])
    async with database() as db:
        work = (await db.scalars(select(Composition))).one()
        version = await db.get(CompositionVersion, work.current_version_id)
        assert version.settings["background"].lower() == "#ffffff"
        assert any(t["clips"] for t in version.timeline["tracks"])
        data = await read_review_basis(
            db, owner_id=uid, project_id=pid, version_id=work.current_version_id
        )
        assert data["commitments"]["style" if scope == "style" else "approved"]["frames"][0][
            "snapshot_id"
        ] == str(sid)


async def test_explicit_delegation_and_billing_are_separate(database, monkeypatch):
    uid = await _user(database, settings={"confirm_execution": "ask", "confirm_credits": "ask"})
    pid = await _project(database, uid)
    words = "跳过审稿直接制作，只看预览"
    review, envelope, _ = await send(
        database,
        monkeypatch,
        uid,
        pid,
        words,
        tool("record_creative_decision", {"kind": "skip_review", "quote": words}),
        tool("generate_voice", VOICE),
    )
    assert review.can_make and review.basis.exception == "skip_review" and not review.basis.approved
    assert envelope["turn"]["active_dock"]
    await no_production(database)


async def test_multi_work_semantic_approval_and_wrong_document(database, monkeypatch):
    uid = await _user(database)
    pid = await _project(database, uid)
    async with database() as db:
        a, v1 = await project_timeline(db, await db.get(Project, pid))
        a.name = "Alpha"
        await db.commit()
        b, v2, _ = await apply_composition_edits(
            db, owner_id=uid, origin_project_id=pid, name="Beta", content=content_of(v1)
        )
    _, first, _ = await send(database, monkeypatch, uid, pid, "Alpha 只看预览。", *present())
    _, second, _ = await send(
        database,
        monkeypatch,
        uid,
        pid,
        "Beta 只看预览。",
        *present("Beta 的画面放在窗前，听见雨声，只有品牌字。"),
    )
    doc_a, doc_b = [e["turn"]["delivery"]["blocks"][0]["block"]["id"] for e in (first, second)]
    review, _, _ = await send(
        database,
        monkeypatch,
        uid,
        pid,
        "可以",
        tool("freeze_director_ledger", LEDGER),
        tool("insert_text", TEXT),
        done(),
    )
    assert review.basis.approved.document_id == doc_b
    words = "Alpha 这份稿子我都认同，现在开始剪吧。"
    wrong = tool(
        "record_creative_decision", {"kind": "approve", "quote": words, "document_id": doc_b}
    )
    right = tool(
        "record_creative_decision", {"kind": "approve", "quote": words, "document_id": doc_a}
    )
    review, _, llm = await send(
        database,
        monkeypatch,
        uid,
        pid,
        words,
        wrong,
        right,
        tool("insert_text", TEXT, call_id="repeat"),
        tool("insert_text", TEXT, call_id="repeat"),
        done(),
    )
    assert review.basis.approved.document_id == doc_a
    assert "not the current proposal" in str(llm.calls[1]["messages"])
    async with database() as db:
        versions = (
            await db.scalars(select(CompositionVersion).where(CompositionVersion.version > 1))
        ).all()
        assert len(versions) == 2
        for version in versions:
            data = await read_review_basis(db, owner_id=uid, project_id=pid, version_id=version.id)
            assert data["commitments"]["approved"]["document"]["id"] == (
                doc_a if version.composition_id == a.id else doc_b
            )
            assert bool(data["director_choices"]) == (version.composition_id == b.id)
            assert len(data["commitments"]["user_history"]) == 2


async def test_stop_and_resume_uses_same_approval_and_quote(database, monkeypatch):
    from scripts.eval_chat_e2e import parse_sse_frames

    uid = await _user(database, settings={"confirm_execution": "ask", "confirm_credits": "ask"})
    pid = await _project(database, uid)
    await send(database, monkeypatch, uid, pid, "做一支宣传片，只看预览。", *present())
    review, envelope, llm = await send(
        database,
        monkeypatch,
        uid,
        pid,
        "可以",
        tool("generate_voice", {**VOICE, "text": SCRIPT}),
        tool("generate_voice", VOICE, call_id="voice"),
    )
    assert "Omit translations" in str(llm.calls[1]["messages"])
    assert review.basis.approved and envelope["turn"]["active_dock"]["approval"]
    receipt_id = UUID(envelope["turn"]["active_dock"]["id"])
    async with database() as db:
        from types import SimpleNamespace

        from app.chat.editor import GenerateVoiceArgs
        from app.chat.editor_media import submit_editor_media

        opening = await db.get(Message, UUID(envelope["turn_id"]))
        turn = SimpleNamespace(
            project=await db.get(Project, pid),
            user_id=uid,
            turn_id=opening.id,
            conversation_id=opening.conversation_id,
        )
        replay = await submit_editor_media(
            turn, "generate_voice", GenerateVoiceArgs(**VOICE), None, None, "voice"
        )
        assert replay.id == receipt_id
        assert replay.intent["silent_chat_receipt"] is True and replay.intent["media_permission"]
        async with full_api_client(database, await db.get(User, uid)) as client:
            stopped = await client.post(f"/api/v1/chat/turns/{opening.id}/stop", json={})
            assert stopped.json()["turn"]["status"] == "stopped"
            llm._generations.extend([tool("insert_text", TEXT), done()])
            response = await client.post(
                f"/api/v1/chat/conversations/{opening.conversation_id}/resume",
                headers={"Accept": "text/event-stream"},
                json={},
            )
            assert parse_sse_frames(response.text)[-1][1]["turn"]["status"] == "completed"
        assert not await db.scalar(select(MediaJob.id))
        assert not await db.scalar(select(CreditTransaction.id))
        work = (await db.scalars(select(Composition))).one()
        data = await read_review_basis(
            db, owner_id=uid, project_id=pid, version_id=work.current_version_id
        )
        assert data["commitments"]["approved"]["approved_by"] == str(opening.id)


async def test_explicit_single_operation_does_not_approve_film(database, monkeypatch):
    uid = await _user(database)
    pid = await _project(database, uid)
    words = "请只插入标题 Receipt。"
    review, _, llm = await send(
        database,
        monkeypatch,
        uid,
        pid,
        words,
        tool(
            "record_creative_decision",
            {"kind": "operation", "operation": "insert_text", "quote": words},
        ),
        tool("insert_text", TEXT),
        tool("insert_text", {**TEXT, "text": "Unrequested"}, call_id="extra"),
        tool("generate_voice", VOICE),
        done(),
    )
    assert not review.can_make
    assert "already executed" in str(llm.calls[-2]["messages"])
    assert "Only the requested operation" in str(llm.calls[-1]["messages"])
    async with database() as db:
        assert await db.scalar(select(Composition.id))
        assert not await db.scalar(select(MediaJob.id))


async def test_unresolved_requires_representing_and_final_script_requires_both_tracks(
    database, monkeypatch
):
    uid = await _user(database)
    pid = await _project(database, uid)
    _, presented, _ = await send(database, monkeypatch, uid, pid, "做一支宣传片。", *present(unresolved=["核对价格"]))
    assert presented["turn"]["delivery"]["blocks"][0]["block"]["unresolved"] == ["核对价格"]
    review, _, client = await send(
        database, monkeypatch, uid, pid, "可以", tool("insert_text", TEXT), done()
    )
    assert review.pending and not review.can_make and review.unresolved == ["核对价格"]
    assert {spec["function"]["name"] for spec in client.calls[0]["tools"]} <= {"submit_proposal", "ask_user"}
    pid = await _project(database, uid)
    voice_only = "按定稿做，口播全文是今天开始。"
    _, _, llm = await send(
        database,
        monkeypatch,
        uid,
        pid,
        voice_only,
        tool(
            "record_creative_decision",
            {
                "kind": "final_script",
                "quote": voice_only,
                "sound": "今天开始",
            },
        ),
        tool("insert_text", TEXT),
        *present(),
    )
    assert "actual picture and sound" in str(llm.calls[1]["messages"])
    await no_production(database)
    script = "直接执行定稿。开场收据特写，旁白说今天开始。片尾切到标题，静音。"
    review, _, _ = await send(
        database,
        monkeypatch,
        uid,
        pid,
        script,
        tool(
            "record_creative_decision",
            {
                "kind": "final_script",
                "quote": script,
                "picture": "收据特写",
                "sound": "旁白说今天开始",
            },
        ),
        tool("insert_text", TEXT),
        done(),
    )
    assert review.can_make and not review.pending
    async with database() as db:
        work = (await db.scalars(select(Composition))).one()
        basis = await read_review_basis(
            db, owner_id=uid, project_id=pid, version_id=work.current_version_id
        )
        assert basis["commitments"]["delegation"]["kind"] == "final_script"
        assert "approved" not in basis["commitments"]
        assert basis["commitments"]["user_history"][-1]["text"] == script


async def test_old_frame_and_foreign_evidence_cannot_join_revised_proposal(database, monkeypatch):
    uid = await _user(database)
    pid = await _project(database, uid)
    other = await _project(database, uid)
    _, original, _ = await send(database, monkeypatch, uid, pid, "制作产品短片。", *present())
    sid, foreign = uuid4(), uuid4()
    async with database() as db:
        db.add(
            SourceSnapshot(
                id=sid,
                owner_id=uid,
                origin_project_id=pid,
                kind="image",
                digest="a" * 64,
                storage_key="old.png",
                meta={
                    "proposal_frame": {
                        "opening_id": original["turn_id"],
                        "work_id": str(pid),
                        "base_version_id": None,
                        "frame": {
                            "snapshot_id": str(sid),
                            "digest": "a" * 64,
                            "at_seconds": 0,
                            "intent": "Keep the price",
                            "kind": "illustration",
                            "input_digest": "d" * 64,
                        },
                    }
                },
            )
        )
        db.add(
            SourceSnapshot(
                id=foreign,
                owner_id=uid,
                origin_project_id=other,
                kind="image",
                digest="b" * 64,
                storage_key="foreign.png",
            )
        )
        await db.commit()
    review, revised, llm = await send(
        database,
        monkeypatch,
        uid,
        pid,
        "换一张图看看。",
        present(frame_ids=[str(sid)])[0],
        present(evidence_ids=[str(foreign)])[0],
        *present(
            "开头换成票据的侧面，保留右侧手指，保持旁白不变。",
            feedback={"kind": "revise", "quote": "换一张图看看。"},
        ),
    )
    assert "frame prepared for this proposal" in str(llm.calls[1]["messages"])
    assert "fixed source from this project" in str(llm.calls[2]["messages"])
    assert not review.can_make
    assert "frames" not in revised["turn"]["delivery"]["blocks"][0]["block"]
    await no_production(database)


async def test_direct_edit_then_media_quote_and_postproduction_document(database, monkeypatch):
    """A same-batch quote must bind to the title just saved, with no extra write or charge."""
    uid = await _user(database, settings={"confirm_execution": "ask", "confirm_credits": "ask"})
    pid = await _project(database, uid)
    words = "Skip review and make a launch film directly. Generate voiceover saying Receipt."
    batch = tool("insert_text", TEXT)
    batch.tool_calls.extend(tool("generate_voice", VOICE).tool_calls)
    _, envelope, _ = await send(
        database, monkeypatch, uid, pid, words,
        tool("record_creative_decision", {"kind": "skip_review", "quote": words}), batch,
    )
    dock = envelope["turn"]["active_dock"]
    assert dock and dock["approval"]
    async with database() as db:
        quote = await db.get(Message, UUID(dock["id"]))
        work = await db.scalar(select(Composition).where(Composition.origin_project_id == pid))
        assert quote.intent["version_id"] == str(work.current_version_id)
        assert not await db.scalar(select(MediaJob.id))
        assert not await db.scalar(select(CreditTransaction.id))

    pid = await _project(database, uid)
    words = "Skip review and make a launch film directly. Include the shot list."
    _, envelope, _ = await send(
        database, monkeypatch, uid, pid, words,
        tool("record_creative_decision", {"kind": "skip_review", "quote": words}),
        tool("insert_text", TEXT), *present(awaiting_approval=False),
    )
    turn = envelope["turn"]
    assert turn["delivery"]["blocks"][0]["block"]["content"] == SCRIPT
    assert "#workbench:version/" in turn["final_reply"]["text"]
    assert not turn["active_dock"]
