"""Chat activity and questions — chat origin contracts."""
from __future__ import annotations

from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select

from app.chat.context import conversation_messages
from app.models.schemas import (
    BrandProfile,
    BrandSourceRef,
    BriefAnswerItem,
    BriefSlotSource,
    CreativeState,
    ProjectBrief,
    QuestionPayload,
    seal_creative_state,
)
from app.models.tables import Conversation, Message, Project, SourceSnapshot, User
from test.support.chat_http import bare_reply, scripted_chat, tool
from test.support.db_helpers import full_api_client
from test.support.media_helpers import (
    group_payload,
    group_request,
)

pytestmark = pytest.mark.chat_origin


URL = "https://www.legitevi.com/en"


SNAPSHOT_ID = uuid4()


def website_pending():
    ref = BrandSourceRef(snapshot_id=str(SNAPSHOT_ID), digest="a" * 64)
    state = seal_creative_state(CreativeState(
        brand_profile=BrandProfile(
            extractor_version="website-brand-v1",
            source_refs=[ref],
            content_digest="c" * 64,
        ),
        source_refs=[ref],
    ))
    return ProjectBrief(
        prompt=f"给 {URL} 做一只宣传片",
        creative_state=state,
    )


def add_website_snapshot(db, owner_id, project_id):
    db.add(SourceSnapshot(
        id=SNAPSHOT_ID,
        owner_id=owner_id,
        origin_project_id=project_id,
        kind="web",
        storage_key="sources/legitevi.json",
        digest="a" * 64,
        meta={
            "canonical_url": URL,
            "lines": [{"line_id": "line_0000", "text": "Citations should be universal."}],
            "views": [{
                "view_id": "hero",
                "storage_key": "sources/hero.png",
                "digest": "b" * 64,
                "width": 1440,
                "height": 900,
            }],
        },
    ))


async def ask_group(database, monkeypatch, user, project, conversation, mentions=None):
    payload = group_payload()
    _, frames = await scripted_chat(
        database, monkeypatch, user.id, project.id, "给官网做一支宣传片",
        [tool("ask_user", {"question": payload.question,
                           "items": [item.model_dump(mode="json") for item in payload.items],
                           "default_path": payload.default_path}, "请确认制作设置。")],
        conversation_id=str(conversation.id), mentions=mentions or [],
        attachments=[{"id": "source", "name": "logo.png", "type": "image"}],
    )
    response = frames[-1][1]
    question = response["turn"]["active_dock"]
    return UUID(response["turn_id"]), UUID(question["id"]), QuestionPayload.model_validate(question["question"])


@pytest.mark.asyncio
async def test_group_answer_settles_one_row_and_backfills_all_slots_atomically(
    database, monkeypatch
):
    async with database() as db:
        user = User(id=uuid4(), email=f"{uuid4().hex}@example.com")
        project = Project(
            id=uuid4(),
            user_id=user.id,
            title="Website promo",
            pending_brief=ProjectBrief().model_dump(mode="json"),
        )
        conversation = Conversation(id=uuid4(), user_id=user.id, project_id=project.id)
        db.add(user)
        await db.flush()
        db.add(project)
        await db.flush()
        db.add(conversation)
        await db.flush()
        await db.commit()
        user_id, project_id, conversation_id = user.id, project.id, conversation.id
    opening_id, question_id, payload = await ask_group(database, monkeypatch, user, project, conversation,
        [{"type": "asset", "id": "source", "label": "logo.png"}])
    request = group_request(payload)

    continuations = []

    async def no_model_follow_up(*args, **kwargs):
        assert kwargs["creative_choice_submitted"]
        continued_request = args[4]
        assert continued_request.message == "给官网做一支宣传片"
        assert [m.label for m in continued_request.mentions] == ["logo.png"]
        from app.chat.service import _interim_prose_callback, _lock_turn_for_final_commit
        assert kwargs["turn_id"] != opening_id
        await _interim_prose_callback(args[0], conversation_id, turn_id=kwargs["turn_id"])("检查来源")
        async with database() as writer:
            assert (await _lock_turn_for_final_commit(writer, kwargs["turn_id"])).turn_state == "in_flight"
        continuations.append(conversation_messages(kwargs["recent"]))
        return None, None

    monkeypatch.setattr("app.models.database.AsyncSessionLocal", database)
    monkeypatch.setattr("app.chat.service._plan_turn", no_model_follow_up)
    async with full_api_client(database, user) as client, database() as db:
        url = f"/api/v1/chat/messages/{question_id}/answer"
        response = await client.post(url, json=request.model_dump(mode="json"))
        assert response.status_code == 200, response.text
        answered = await db.get(Message, question_id)
        assert response.json()["turn"].get("final_reply") is None
        assert answered.answer["kind"] == "group"
        assert len(answered.answer["answers"]) == len(request.answers)
        assert [m["role"] for m in continuations[0]] == ["user", "assistant", "user"]
        assert continuations[0][0]["content"] == "给官网做一支宣传片\n[attached: logo.png]"
        for item in payload.items:
            assert f"{item.question} {item.options[0].label}" in continuations[0][-1]["content"]
        stored = ProjectBrief.model_validate((await db.get(Project, project_id)).pending_brief)
        assert stored.brief.production_direction.value == "官网推广 · 用真实案例演示产品"
        assert stored.brief.target_seconds.value == 30
        assert stored.brief.narration_language.value == "en"
        assert stored.brief.subtitle_languages.value == ["en"]
        assert stored.brief.aspect.value == "16:9"
        assert stored.brief.constraints == []
        assert stored.creative_state is not None
        assert stored.creative_state.brief.target_seconds.value == 30
        assert stored.creative_state.content_digest
        assert (
            await db.scalar(
                select(func.count(Message.id)).where(Message.conversation_id == conversation_id)
            )
        ) == 4
        assert (await db.get(Message, opening_id)).turn_state == "settled"
        replay = await client.post(url, json=request.model_dump(mode="json"))
        assert replay.status_code == 409


async def _answer_group_bail(database, monkeypatch, answers):
    async with database() as db:
        user = User(id=uuid4(), email=f"{uuid4().hex}@example.com")
        project = Project(
            id=uuid4(),
            user_id=user.id,
            title="Website promo",
            pending_brief=website_pending().model_dump(mode="json"),
        )
        conversation = Conversation(id=uuid4(), user_id=user.id, project_id=project.id)
        db.add(user)
        await db.flush()
        db.add(project)
        await db.flush()
        add_website_snapshot(db, user.id, project.id)
        db.add(conversation)
        await db.flush()
        await db.commit()
        project_id = project.id
    _, question_id, payload = await ask_group(database, monkeypatch, user, project, conversation)

    async def no_model_follow_up(*args, **kwargs):
        assert not kwargs.get("creative_choice_submitted")
        assert args[4].message == "给官网做一支宣传片"
        assert [item.name for item in args[4].attachments] == ["logo.png"]
        return None, None

    monkeypatch.setattr("app.chat.service._plan_turn", no_model_follow_up)
    from app.models.schemas import BailAnswerRequest

    async with full_api_client(database, user) as client, database() as db:
        response = await client.post(f"/api/v1/chat/messages/{question_id}/answer", json=BailAnswerRequest(
            kind="bail", group_digest=payload.group_digest, answers=answers).model_dump(mode="json"))
        assert response.status_code == 200, response.text
        answered = await db.get(Message, question_id)
        stored = ProjectBrief.model_validate((await db.get(Project, project_id)).pending_brief)
    return answered, stored


@pytest.mark.asyncio
async def test_group_bail_leaves_unanswered_fields_empty(database, monkeypatch):
    answered, stored = await _answer_group_bail(database, monkeypatch, [])
    assert answered.answer["kind"] == "bail"
    assert answered.answer["answers"] == []
    for slot in ("production_direction", "target_seconds", "narration_language", "subtitle_languages", "aspect", "tone"):
        assert getattr(stored.brief, slot).value is None
    assert stored.creative_state.brief.target_seconds.value is None


@pytest.mark.asyncio
async def test_group_bail_preserves_only_submitted_answers(database, monkeypatch):
    answered, stored = await _answer_group_bail(
        database,
        monkeypatch,
        [BriefAnswerItem(slot="target_seconds", kind="option", option_id="2")],
    )
    assert answered.answer["kind"] == "bail"
    assert len(answered.answer["answers"]) == 1
    from app.chat.turn_projection import question_pairs

    pairs = question_pairs(answered.question, answered.answer)
    assert sum(not p["muted"] for p in pairs) == 1
    assert stored.brief.target_seconds.value == 60
    assert stored.brief.target_seconds.source == BriefSlotSource.USER_STATED
    assert stored.brief.production_direction.value is None
    assert stored.brief.aspect.value is None


@pytest.mark.asyncio
async def test_midrun_music_choice_survives_refresh_review_and_two_revisions(database, monkeypatch, tmp_path):
    import json

    from app.chat.editor_recovery import recover_interrupted_edits
    from app.chat.intent import intent_router
    from app.config import settings
    from app.models.tables import CompositionVersion, Music
    from app.pipeline.music import GeneratedMusic, create_music_from_generation
    from app.skills import SKILL_REGISTRY
    from scripts.eval_chat_e2e import parse_sse_frames
    from test.chat_origin.test_permanent_audio_and_tts_shots import _wav_bytes
    from test.support.db_helpers import _project, _user

    owner = await _user(database, settings={"confirm_credits": "auto"})
    project = await _project(database, owner)
    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}")
    monkeypatch.setattr("app.providers.llm.turn_trace._trace_path", lambda: tmp_path / "wire.jsonl")
    async with database() as db:
        wav = _wav_bytes()
        music = await create_music_from_generation(
            db, prompt="Warm piano", generated=GeneratedMusic(audio_bytes=wav, ext="wav", duration_seconds=2,
                size_bytes=len(wav), model="fixture", generation_id="piano"), mood="warm", title="Warm piano",
            user_id=owner, is_public=True, scope="user", status="ready",
        )
        music_id = str(music.id)
        user = await db.get(User, owner)
    ask = tool("ask_user", {"inline": True, "slot": "soundtrack", "question": "要不要旁白，多久，怎么导出？",
        "options": [{"id": "piano", "label": "Warm piano", "value": music_id, "description": "Soft piano bed"},
                    {"id": "silent", "label": "无音乐", "description": "不用旁白，不导出，90 秒"}],
        "recommended_id": "piano", "default_path": "Warm piano"})
    checklist = [{"title": "Select music", "status": "in_progress"}, {"title": "Edit the film", "status": "pending"}]
    ask.tool_calls.extend(tool("update_steps", {"steps": checklist}).tool_calls)
    llm, frames = await scripted_chat(database, monkeypatch, owner, project, "Create a promo video and export it.", [
        tool("load_skill", {"skill_id": "minimalist-product-ad"}, call_id="method"),
        tool("search_music", {"mood": "warm"}, "开场先让钢琴落下，再切入产品画面。", call_id="library"),
        tool("prepare_video_materials", {"material_music_ids": [music_id]}, "这段钢琴的留白适合放第一句旁白。", call_id="materials"), ask,
    ])
    envelope = frames[-1][1]
    prompt = envelope["turn"]["active_dock"]
    assert envelope["turn"]["work"]["steps"] == checklist
    cid, opening_id = envelope["conversation_id"], envelope["turn_id"]
    rid = envelope["turn"]["run_id"]
    assert len([i for i in envelope["turn"]["work"]["items"] if i["kind"] == "note"]) == 2
    async with database() as db:
        persisted = list(await db.scalars(select(Message).where(
            Message.turn_id == UUID(opening_id), Message.intent["type"].astext == "interim_prose").order_by(Message.seq)))
        assert len(persisted) == 2
        assert not await recover_interrupted_edits(db, UUID(cid))
        assert (await db.get(Message, UUID(opening_id))).turn_state == "in_flight"
    original_system = llm.calls[-1]["messages"][0]
    continued = []
    replayed_observations = []

    async def choose_from_context(**kwargs):
        wire = kwargs["messages"]
        shared = json.loads(wire[-1]["content"])["working_context"]
        pick, = shared["user_decisions"]
        continued.append(shared)
        assert pick["value"] == music_id and pick["option_id"] == "piano"
        if len(continued) == 1:
            assert kwargs["tools"] == llm.calls[0]["tools"]
            assert wire[0] == original_system and "working_context" not in str(wire[0])
            replayed_observations.extend(m for m in wire if m["role"] == "tool")
            assert shared["active_goal"]["wants_delivery"]
            return tool("submit_proposal", {"awaiting_approval": True, "document": {
                "title": "Opening", "content": "0–3s. Product title over a soft piano bed. Hold the title through the chord."
            }})
        if len(continued) == 2:
            return bare_reply("Please review the opening script.")
        if len(continued) == 3:
            return tool("insert_audio", {"music_id":pick["value"],"start_seconds":0,"duration_seconds":3}, "开头留给钢琴，标题随后出现。")
        return bare_reply("The opening is saved.")

    monkeypatch.setattr(intent_router.client, "generate_with_tools", choose_from_context)
    async with full_api_client(database, user) as client:
        reply = await client.post(f"/api/v1/chat/messages/{prompt['id']}/answer", headers={"Accept": "text/event-stream"},
                                  json={"kind": "bail"})
        result = parse_sse_frames(reply.text)
        assert result[-1][0] == "turn.settled", str(result[-1])[:600]
        assert {"search_music", "prepare_video_materials", "load_skill"} <= {m["name"] for m in replayed_observations}
        assert any(music_id in m["content"] for m in replayed_observations if m["name"] == "search_music")
        replayed = next(m["content"] for m in replayed_observations if m["name"] == "load_skill")
        provenance, body = replayed.split("\n", 1)
        assert json.loads(provenance)["source_turn_id"] == opening_id
        restored = json.loads(body)
        pack = SKILL_REGISTRY["minimalist-product-ad"]
        assert restored["source"] == "builtin" and restored["skill_id"] == pack.name
        assert restored["version"] == pack.metadata["version"] and restored["instructions"] == pack.body
        final = result[-1][1]["turn"]
        assert final["run_id"] == rid and final["turn_id"] == opening_id
        answered, = [i for i in final["work"]["items"] if i["kind"] == "inline_ask"]
        assert answered["status"] == "skipped" and answered["answer_summary"] == "Warm piano"
        assert not final["active_dock"]
        async with database() as db:
            assert await db.scalar(select(CompositionVersion.id)) is None
        approval = await client.post("/api/v1/chat", json={"project_id": str(project),
            "conversation_id": cid, "message": "Looks good"})
        assert approval.status_code == 201 and continued[-1]["active_goal"]["wants_delivery"]
        async with database() as db:
            assert (await db.get(Music, UUID(music_id))).use_count >= 1
            version = await db.scalar(select(CompositionVersion).order_by(CompositionVersion.version.desc()))
            assert any(t["role"] == "music" for t in version.timeline["tracks"])
            from app.chat.creative_review import read_review_basis
            basis = await read_review_basis(db, owner_id=owner, project_id=project, version_id=version.id)
            choice, = basis["commitments"]["user_history"][0]["qa"]
            assert choice["answer"] == "Warm piano" and choice["muted"]
        for text, wants_delivery in [("先只改第 3 幕不导出", False), ("先聊聊方案", False)]:
            response = await client.post("/api/v1/chat", json={"project_id": str(project),
                "conversation_id": cid, "message": text})
            assert response.status_code == 201, response.text[:600]
            assert continued[-1]["active_goal"]["wants_delivery"] is wants_delivery
            assert continued[-1]["user_decisions"][0]["value"] == music_id
    records = [json.loads(line) for line in (tmp_path / "turns" / cid / f"{opening_id}.jsonl").read_text().splitlines()]
    assert [r["phase"] for r in records if r["event"] == "mid_run_ask"] == ["suspend", "resume"]
    assert all(r["context_sources"]["working_context"] > 0 for r in records if r["event"] == "prompt_assembly")


@pytest.mark.asyncio
async def test_stop_or_paid_action_after_creative_question(database, monkeypatch, tmp_path):
    from app.config import settings
    from app.models.tables import CreditTransaction, MediaJob
    from test.support.db_helpers import _project, _user

    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}")
    owner = await _user(database, settings={"confirm_execution": "auto", "confirm_credits": "auto"})
    project = await _project(database, owner)
    async with database() as db:
        user = await db.get(User, owner)
    for stop in (True, False):
        llm, frames = await scripted_chat(database, monkeypatch, owner, project, "Let's discuss visual directions.", [
            tool("ask_user", {"inline": True, "question": "Which look?", "options": [{"id": "amber", "label": "Amber"}]}),
            tool("generate_image", {"shots": [{"subject": "An amber circle", "style": "graphic", "framing": "wide", "lighting": "soft", "material": "paper", "camera": "locked"}]}),
            bare_reply("Amber selected."),
        ])
        result = frames[-1][1]
        question = result["turn"]["active_dock"]
        path = f"/api/v1/chat/messages/{question['id']}/answer"
        async with full_api_client(database, user) as client, database() as db:
            if stop:
                resp = await client.post(f"/api/v1/chat/turns/{result['turn_id']}/stop", json={})
                assert resp.json()["turn"]["status"] == "stopped"
                saved = await db.get(Message, UUID(question["id"]))
                assert saved.answer["kind"] == "bail" and saved.answer["text"] == "Stopped"
                inline_ask, = [item for item in resp.json()["turn"]["work"]["items"] if item["kind"] == "inline_ask"]
                assert inline_ask["id"] == question["id"] and inline_ask["status"] == "skipped"
            else:
                response = await client.post(path, json={"kind": "option", "option_id": "amber"})
                assert response.status_code == 200, response.text[:400]
                assert not response.json()["turn"]["active_dock"]
                assert not await db.scalar(select(MediaJob.id))
                # A separately requested image has its own fee decision.
                user.settings = {"confirm_execution": "ask", "confirm_credits": "ask"}
                db.add(user)
                await db.commit()
                words = "Generate one amber circle image."
                _, media = await scripted_chat(database, monkeypatch, owner, project, words, [
                    tool("record_creative_decision", {"kind": "operation", "operation": "generate_image", "quote": words}),
                    tool("generate_image", {"shots": [{"subject": "An amber circle", "style": "graphic", "framing": "wide", "lighting": "soft", "material": "paper", "camera": "locked"}]}),
                ])
                permission = media[-1][1]["turn"]["active_dock"]
                assert permission["approval"] and permission["inline"]
                assert "media_permission" in (await db.get(Message, UUID(permission["id"]))).intent
                assert await db.scalar(select(func.count()).select_from(MediaJob)) == 0
                assert await db.scalar(select(func.count()).select_from(CreditTransaction).where(
                    CreditTransaction.kind.in_(["hold", "capture"]))) == 0


@pytest.mark.parametrize("inline", [False, True])
@pytest.mark.asyncio
async def test_typed_dock_choice_and_json_turn_match_history(database, monkeypatch, inline):
    from test.support.db_helpers import _user, _project

    owner = await _user(database)
    project = await _project(database, owner)
    options = [{"id": "warm", "label": "Warm"}, {"id": "cool", "label": "Cool"}]
    args = {"inline": inline, "question": "Which lighting?", "options": options}
    attempts = [tool("ask_user", args, call_id="first")]
    if not inline:
        attempts.append(tool("ask_user", args, "Warm lighting will soften the shadows."))
    llm, frames = await scripted_chat(database, monkeypatch, owner, project, "Choose the lighting.", attempts)
    if not inline:
        retry = llm.calls[1]["messages"]
        rejected, = [m for m in retry if m.get("tool_call_id") == "first"]
        assert rejected["role"] == "tool" and "message content" in rejected["content"]
        assert not any(m.get("name") == "tool_feedback" for m in retry)
    opening = frames[-1][1]
    llm._generations.extend([tool("load_skill", {"skill_id": "kinetic-typography-craft"}), bare_reply("Lights ready.")])
    async with database() as db:
        user = await db.get(User, owner)
    async with full_api_client(database, user) as client:
        result = await client.post("/api/v1/chat", json={"project_id": str(project),
                                  "conversation_id": opening["conversation_id"], "message": "1"})
        assert result.status_code == 201, result.text
        view = result.json()["turn"]
        history = (await client.get("/api/v1/chat/conversations/" + opening["conversation_id"])).json()["turns"]
    assert view == history[-1] and len(history) == (1 if inline else 2)
    assert (view["turn_id"] == opening["turn_id"]) == inline
    assert view["final_reply"]["text"] == "Lights ready."
    assert any(call.get("tool_name") == "load_skill" for item in view["work"]["items"] for call in item.get("calls", []))
    if inline:
        assert "qa" not in view["user"]
        ask, = [item for item in view["work"]["items"] if item["kind"] == "inline_ask"]
        assert ask["status"] == "answered" and ask["answer_summary"] == "Warm"
    else:
        assert view["user"]["qa"] == [{"question": "Which lighting?", "answer": "Warm", "muted": False}]
