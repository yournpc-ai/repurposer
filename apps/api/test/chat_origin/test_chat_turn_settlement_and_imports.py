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
    from app.chat.editor_create import CreateVideoArgs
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
        opening = await db.get(Message, UUID(frames[-1][1]["user_message"]["id"]))
        assert not (opening.intent or {}).get("skill")
        declared = {t["function"]["name"] for t in llm.calls[0]["tools"]}
        assert next(t for t in intent_router.tools if t.name == "create_video").params_model is CreateVideoArgs
        assert "create_video" in declared
        assert not declared & {"list_skill_shots", "read_skill_reference", "read_skill_demo", "get_skill_preview"}
