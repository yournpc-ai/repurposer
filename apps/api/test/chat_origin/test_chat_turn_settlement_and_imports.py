"""Chat turn settlement and imports — chat origin contracts."""
from __future__ import annotations

from uuid import UUID, uuid4

import pytest


from app.models.tables import (
    Message,
    Project,
    User,
    Wallet,
)

from test.support.chat_http import scripted_chat, tool

pytestmark = pytest.mark.chat_origin


async def owner(factory):
    async with factory() as db:
        user = User(email=f"{uuid4()}@example.test", name="test")
        db.add(user)
        await db.flush()
        db.add(Wallet(user_id=user.id, balance=1000))
        await db.commit()
        return user.id


async def test_unbound_opening_has_native_creation_without_skill_context(database, monkeypatch, installed_promo):
    monkeypatch.setattr("app.models.database.AsyncSessionLocal", database)
    from app.chat.editor import ConfigureTimelineArgs
    from app.chat.intent import intent_router
    from app.chat.service import (
        _create_message,
        _get_or_create_project_conversation,
    )
    from app.skills.resolution import get_builtin_skill_option

    uid = await owner(database)
    skill = get_builtin_skill_option("promo-video").reference
    async with database() as db:
        project = Project(user_id=uid, title="skill continuation")
        db.add(project)
        await db.flush()
        conversation = await _get_or_create_project_conversation(db, uid, project.id)
        first = await _create_message(
            db, conversation.id, "user", "Use promo-video",
            intent={"skill": skill.model_dump(mode="json")},
        )
        first.turn_state = "settled"
        await db.commit()
        llm, frames = await scripted_chat(database, monkeypatch, uid, project.id, "制作一个产品宣传片 promo-video",
                                          [tool("answer", {}, "Ready.")], conversation_id=str(conversation.id))
        opening = await db.get(Message, UUID(frames[-1][1]["turn_id"]))
        assert not (opening.intent or {}).get("skill")
        declared = {t["function"]["name"] for t in llm.calls[0]["tools"]}
        assert next(t for t in intent_router.tools if t.name == "configure_timeline").params_model is ConfigureTimelineArgs
        assert "configure_timeline" in declared
        assert not declared & {"list_skill_shots", "read_skill_reference", "read_skill_demo", "get_skill_preview"}


@pytest.mark.parametrize(("transport", "language"), [("sse", "en"), ("json", "zh")])
async def test_provider_refusal_after_tool_is_normal_prose_and_never_replayed(database, monkeypatch, transport, language):
    import json
    from sqlalchemy import select

    from app.chat.intent import intent_router
    from app.chat.service import settle_refused_chat_turn
    from app.pipeline.errors import user_line
    from app.providers.llm.base import LLMError
    from test.support.chat_http import calls_of, post_chat
    from test.support.db_helpers import ScriptedToolClient, _project, bind_test_database, full_api_client

    uid = await owner(database)
    pid = await _project(database, uid, "Music project")
    prompt = "Find a song for the amber storyboard."
    note = "Checking the amber storyboard soundtrack."
    call_id = "amber-music-search"
    llm = ScriptedToolClient([
        tool("search_music", {"mood": "warm"}, note, call_id=call_id),
        tool("answer", {}, "The next cut is ready."),
    ], streaming=True)
    generate = llm.generate_with_tools

    async def gated(**kwargs):
        if len(llm.calls) == 1:
            llm.calls.append(kwargs)
            raise LLMError("blocked fixture", user_key="provider_content_blocked")
        return await generate(**kwargs)

    bind_test_database(monkeypatch, database)
    monkeypatch.setattr(llm, "generate_with_tools", gated)
    monkeypatch.setattr(intent_router, "client", llm)
    monkeypatch.setattr("app.providers.llm.get_llm_client", lambda: llm)
    async with database() as db:
        user = await db.get(User, uid)
    async with full_api_client(database, user) as client:
        client.headers["Accept-Language"] = language
        if transport == "sse":
            frames = await post_chat(client, pid, prompt)
            envelope = frames[-1][1]
            assert all(f.get("status") != "failed" and not f.get("error") for _, f in frames)
        else:
            response = await client.post("/api/v1/chat", json={"project_id": str(pid), "message": prompt})
            assert response.status_code == 201, response.text
            envelope = response.json()
        turn = envelope["turn"]
        cid = envelope["conversation_id"]
        tid = UUID(turn["turn_id"])
        expected = user_line("provider_content_blocked", language)
        assert turn["status"] == "completed" and turn["work"]["collapsed"]
        assert turn["final_reply"]["role"] == "final" and turn["final_reply"]["text"] == expected
        assert "error_checkpoint" not in turn["final_reply"]
        assert any(c.get("tool_name") == "search_music" and c["status"] == "completed" for c in calls_of(turn))
        assert (await client.get(f"/api/v1/chat/conversations/{cid}")).json()["turns"][-1] == turn
        assert await settle_refused_chat_turn(tid, UUID(cid), expected) is None
        async with database() as db:
            opening = await db.get(Message, tid)
            assert opening.turn_state == "refused"
            rows = list(await db.scalars(select(Message).where(Message.turn_id == tid)))
            assert not any((r.intent or {}).get("type") in {"partial", "turn_failed"} for r in rows)
            reply, = [r for r in rows if r.content == expected]
            assert reply.role == "assistant" and reply.intent["turn_prose"] and reply.intent["reply_started_at"]
            assert "checkpoint" not in reply.intent

        next_prompt = "Explain the next cut."
        next_frames = await post_chat(client, pid, next_prompt, conversation_id=cid)
        assert next_frames[-1][1]["turn"]["final_reply"]["text"] == "The next cut is ready."
        assert len(llm.calls) == 3
        wire = json.dumps(llm.calls[-1]["messages"], ensure_ascii=False)
        assert next_prompt in wire
        for excluded in (prompt, note, call_id, str(tid), expected):
            assert excluded not in wire
