"""Chat turn settlement and imports — infra contracts."""
from __future__ import annotations

import asyncio
from types import SimpleNamespace
from uuid import uuid4

import pytest
from sqlalchemy import select

from app.models.tables import (
    Composition,
    CompositionVersion,
    Conversation,
    Message,
    Project,
    User,
    Wallet,
)
from app.platform import billing
from app.tools.video import sfx

pytestmark = pytest.mark.infra


@pytest.fixture(autouse=True)
def bind_turn_writers(database, monkeypatch):
    # Stop's terminal message allocates a sequence using its own short transaction.
    monkeypatch.setattr("app.models.database.AsyncSessionLocal", database)


async def owner(factory):
    async with factory() as db:
        user = User(email=f"{uuid4()}@example.test", name="test")
        db.add(user)
        await db.flush()
        db.add(Wallet(user_id=user.id, balance=1000))
        await db.commit()
        return user.id


async def pinned_video_version(db, project):
    composition = Composition(
        owner_id=project.user_id, origin_project_id=project.id, name="delivery fixture",
    )
    db.add(composition)
    await db.flush()
    version = CompositionVersion(
        composition_id=composition.id,
        version=1,
        settings={},
        sources=[],
        scenes=[],
        timeline={"tracks": []},
        content_digest="c" * 64,
    )
    db.add(version)
    await db.flush()
    composition.current_version_id = version.id
    await db.flush()
    provenance = {
        "composition_id": str(composition.id),
        "composition_version_id": str(version.id),
        "content_digest": version.content_digest,
    }
    return composition, version, provenance


async def _open_turn(database, uid):
    async with database() as db:
        project = Project(user_id=uid, title="turns", language="en")
        db.add(project)
        await db.flush()
        conversation = Conversation(user_id=uid, project_id=project.id)
        db.add(conversation)
        await db.flush()
        turn = Message(
            conversation_id=conversation.id,
            role="user",
            content="restore this draft",
            turn_state="in_flight",
        )
        db.add(turn)
        await db.flush()
        turn.turn_id = turn.id
        await db.commit()
        return conversation.id, turn.id, project.id


@pytest.mark.asyncio
async def test_stop_without_visible_content_retracts_and_fences_late_writes(database, monkeypatch):
    from app.chat.service import (
        TurnStopped,
        append_activity_row,
        persist_interim_prose,
        persist_partial_prose,
        settle_interrupted_turn,
        stop_turn_at_visible_frontier,
    )
    from app.models.schemas import ChatTurnStopRequest

    monkeypatch.setattr("app.models.database.AsyncSessionLocal", database)
    uid = await owner(database)
    conversation_id, turn_id, _ = await _open_turn(database, uid)
    async with database() as db:
        db.add_all([
            Message(
                conversation_id=conversation_id,
                role="assistant",
                content="persisted but never displayed",
                turn_id=turn_id,
                intent={"type": "interim_prose"},
            ),
            Message(
                conversation_id=conversation_id,
                role="assistant",
                content="buffered tail",
                turn_id=turn_id,
                intent={"type": "partial"},
            ),
            Message(
                conversation_id=conversation_id,
                role="assistant",
                content="",
                turn_id=turn_id,
                intent={"type": "activity", "frame": {"status": "active"}},
            ),
        ])
        await db.commit()

    async with database() as db:
        assert await stop_turn_at_visible_frontier(
            db, turn_id, ChatTurnStopRequest()
        ) == "retracted"
        assert list((await db.scalars(select(Message).where(
            Message.conversation_id == conversation_id
        ))).all()) == []

    # Disconnect is only cleanup: it cannot resurrect or reverse the Stop.
    assert await settle_interrupted_turn(turn_id, conversation_id) is None
    async with database() as db:
        with pytest.raises(TurnStopped):
            await persist_partial_prose(db, conversation_id, turn_id, "late")
        with pytest.raises(TurnStopped):
            await persist_interim_prose(db, conversation_id, turn_id, "late")
        with pytest.raises(TurnStopped):
            await append_activity_row(db, conversation_id, {
                "activity_id": "late", "kind": "read", "status": "active", "key": "read",
            }, turn_id=turn_id)


@pytest.mark.asyncio
async def test_stop_keeps_visible_prefix_and_facts_only(database, monkeypatch):
    from app.chat.service import (
        TurnStopped,
        _lock_turn_for_final_commit,
        settle_activity_row,
        settle_interrupted_turn,
        stop_turn_at_visible_frontier,
    )
    from app.models.schemas import ChatTurnStopRequest, VisibleProseFrontier

    monkeypatch.setattr("app.models.database.AsyncSessionLocal", database)
    uid = await owner(database)
    conversation_id, turn_id, _ = await _open_turn(database, uid)
    async with database() as db:
        partial = Message(
            conversation_id=conversation_id,
            role="assistant",
            content="ab😀def",
            turn_id=turn_id,
            intent={"type": "partial"},
        )
        visible_activity = Message(
            conversation_id=conversation_id,
            role="assistant",
            content="",
            turn_id=turn_id,
            intent={"type": "activity", "frame": {"status": "active"}},
        )
        db.add_all([
            partial,
            visible_activity,
            Message(
                conversation_id=conversation_id,
                role="assistant",
                content="unseen interim",
                turn_id=turn_id,
                intent={"type": "interim_prose"},
            ),
            Message(
                conversation_id=conversation_id,
                role="assistant",
                content="",
                turn_id=turn_id,
                intent={"type": "activity", "frame": {"status": "active"}},
            ),
        ])
        await db.commit()
        partial_id, activity_id = partial.id, visible_activity.id

    frontier = ChatTurnStopRequest(
        prose=[VisibleProseFrontier(message_id=partial_id, visible_chars=3)],
        activity_ids=[activity_id],
    )
    async with database() as db:
        assert await stop_turn_at_visible_frontier(db, turn_id, frontier) == "cancelled"

    async with database() as db:
        turn = await db.get(Message, turn_id)
        assert turn.turn_state == "cancelled"
        assert turn.intent["stop_visible"]["prose"][0]["visible_chars"] == 3
        rows = list((await db.scalars(select(Message).where(
            Message.conversation_id == conversation_id
        ))).all())
        stopped, = [row for row in rows if (row.intent or {}).get("type") == "turn_stopped"]
        assert stopped.content == "This turn has been stopped." and stopped.turn_id == turn_id
        assert {row.id for row in rows} == {turn_id, partial_id, activity_id, stopped.id}
        assert (await db.get(Message, partial_id)).content == "ab😀"
        activity = await db.get(Message, activity_id)
        assert activity.intent["frame"]["status"] == "cancelled"
        with pytest.raises(TurnStopped):
            await settle_activity_row(db, activity_id, {"status": "completed"})
        with pytest.raises(TurnStopped):
            await _lock_turn_for_final_commit(db, turn_id)
        await db.rollback()
    assert await settle_interrupted_turn(turn_id, conversation_id) == "cancelled"


@pytest.mark.asyncio
async def test_stop_clamps_prefix_and_keeps_only_visible_structure(database):
    from app.chat.service import stop_turn_at_visible_frontier
    from app.models.schemas import ChatTurnStopRequest, VisibleProseFrontier

    uid = await owner(database)
    conversation_id, turn_id, _ = await _open_turn(database, uid)
    async with database() as db:
        partial = Message(
            conversation_id=conversation_id,
            role="assistant",
            content="server-owned",
            turn_id=turn_id,
            intent={"type": "partial"},
        )
        structure = Message(
            conversation_id=conversation_id,
            role="assistant",
            content="",
            turn_id=turn_id,
            blocks=[{"type": "storyboard", "version": 3}],
        )
        outside = Message(
            conversation_id=conversation_id,
            role="assistant",
            content="not part of this Turn",
            intent={"type": "partial"},
        )
        db.add_all([partial, structure, outside])
        await db.commit()
        partial_id, structure_id, outside_id = partial.id, structure.id, outside.id

    async with database() as db:
        assert await stop_turn_at_visible_frontier(db, turn_id, ChatTurnStopRequest(
            prose=[
                # Overlong values clamp to the server's own text; a foreign row
                # id cannot inject its content or make the Turn cancellable.
                VisibleProseFrontier(message_id=partial_id, visible_chars=999),
                VisibleProseFrontier(message_id=outside_id, visible_chars=5),
            ],
            structure_ids=[structure_id],
        )) == "cancelled"

    async with database() as db:
        assert (await db.get(Message, partial_id)).content == "server-owned"
        assert (await db.get(Message, structure_id)).blocks == [
            {"type": "storyboard", "version": 3}
        ]
        assert (await db.get(Message, outside_id)).content == "not part of this Turn"


@pytest.mark.asyncio
async def test_final_fence_rereads_preloaded_opening_row(database):
    from app.chat.service import (
        TurnStopped,
        _lock_turn_for_final_commit,
        stop_turn_at_visible_frontier,
    )
    from app.models.schemas import ChatTurnStopRequest, VisibleProseFrontier

    uid = await owner(database)
    conversation_id, turn_id, _ = await _open_turn(database, uid)
    async with database() as db:
        partial = Message(
            conversation_id=conversation_id,
            role="assistant",
            content="visible",
            turn_id=turn_id,
            intent={"type": "partial"},
        )
        db.add(partial)
        await db.commit()
        partial_id = partial.id

    async with database() as main:
        opening = await main.get(Message, turn_id)
        assert opening.turn_state == "in_flight"
        async with database() as stop_db:
            assert await stop_turn_at_visible_frontier(
                stop_db,
                turn_id,
                ChatTurnStopRequest(
                    prose=[VisibleProseFrontier(message_id=partial_id, visible_chars=7)]
                ),
            ) == "cancelled"
        # The main session loaded in_flight before Stop committed. Its lock
        # must refresh that identity-map row instead of settling over cancelled.
        with pytest.raises(TurnStopped):
            await _lock_turn_for_final_commit(main, turn_id)
        await main.rollback()


@pytest.mark.asyncio
async def test_stop_rereads_preloaded_row_after_settlement(database):
    from app.chat.service import stop_turn_at_visible_frontier
    from app.models.schemas import ChatTurnStopRequest

    uid = await owner(database)
    conversation_id, turn_id, _ = await _open_turn(database, uid)
    async with database() as db:
        partial = Message(
            conversation_id=conversation_id,
            role="assistant",
            content="settled reply",
            turn_id=turn_id,
            intent={"type": "partial"},
        )
        db.add(partial)
        await db.commit()
        partial_id = partial.id

    async with database() as main:
        opening = await main.get(Message, turn_id)
        assert opening.turn_state == "in_flight"
        async with database() as settled_db:
            settled = await settled_db.get(Message, turn_id, with_for_update=True)
            settled.turn_state = "settled"
            await settled_db.commit()
        assert await stop_turn_at_visible_frontier(
            main, turn_id, ChatTurnStopRequest()
        ) == "settled"
        await main.rollback()

    async with database() as db:
        assert (await db.get(Message, turn_id)).turn_state == "settled"
        assert (await db.get(Message, partial_id)).content == "settled reply"


@pytest.mark.asyncio
async def test_stop_winning_final_commit_rolls_back_the_reservation(database):
    from app.chat.service import (
        TurnStopped,
        _lock_turn_for_final_commit,
        stop_turn_at_visible_frontier,
    )
    from app.models.schemas import ChatTurnStopRequest, VisibleProseFrontier

    uid = await owner(database)
    conversation_id, turn_id, project_id = await _open_turn(database, uid)
    async with database() as db:
        partial = Message(
            conversation_id=conversation_id,
            role="assistant",
            content="visible",
            turn_id=turn_id,
            intent={"type": "partial"},
        )
        db.add(partial)
        await db.commit()
        partial_id = partial.id
    async with database() as db:
        await stop_turn_at_visible_frontier(db, turn_id, ChatTurnStopRequest(
            prose=[VisibleProseFrontier(message_id=partial_id, visible_chars=7)]
        ))

    async with database() as db:
        await billing.hold_media(db, user_id=uid, job_id=uuid4(), credits=50)
        with pytest.raises(TurnStopped):
            await _lock_turn_for_final_commit(db, turn_id)
        await db.rollback()
    async with database() as db:
        assert await billing.held(db, uid) == 0


async def test_video_edit_read_returns_current_base_and_only_requested_clip(database):
    import json

    from app.chat.perception.executes import get_video_version
    from app.models.schemas import GetVideoVersionParams, canonical_json_hash
    from test.support.composition_fixtures import valid_content

    uid = await owner(database)
    async with database() as db:
        project = Project(user_id=uid, title="narrow edit read")
        db.add(project)
        await db.flush()
        composition, version, _ = await pinned_video_version(db, project)
        content = valid_content()
        version.settings = content.settings.model_dump(mode="json")
        version.sources = [source.model_dump(mode="json") for source in content.sources]
        version.scenes = [scene.model_dump(mode="json") for scene in content.scenes]
        version.timeline = content.timeline.model_dump(mode="json")
        version.content_digest = canonical_json_hash(content.model_dump(mode="json"))
        await db.commit()
        result = await get_video_version(db, project, GetVideoVersionParams(
            composition_id=composition.id, purpose="edit", clip_id="clp_title",
        ))
        payload = json.loads(result.text)
        assert payload["base_ref"] == {
            "composition_id": str(composition.id),
            "composition_version_id": str(version.id),
            "content_digest": version.content_digest,
        }
        assert [clip["clip_id"] for clip in payload["clips"]] == ["clp_title"]
        assert "storyboard" not in payload


async def test_home_opening_is_admitted_once_even_after_retraction(database, monkeypatch):
    from fastapi import HTTPException

    from app.chat.service import prepare_chat_turn, stop_turn_at_visible_frontier
    from app.models.schemas import ChatRequest, ChatTurnStopRequest

    monkeypatch.setattr("app.models.database.AsyncSessionLocal", database)
    uid = await owner(database)
    async with database() as db:
        project = Project(user_id=uid, title="Opening race")
        db.add(project)
        await db.commit()
        request = ChatRequest(project_id=project.id, message="Inspect my assets", first_message=True)

    async def admit():
        async with database() as db:
            try:
                return (await prepare_chat_turn(db, uid, request)).user_message.id
            except HTTPException as conflict:
                assert conflict.detail == {"code": "chat.already_opened"}
                return None

    winners = [opening for opening in await asyncio.gather(admit(), admit()) if opening]
    assert len(winners) == 1
    async with database() as db:
        assert await stop_turn_at_visible_frontier(db, winners[0], ChatTurnStopRequest()) == "retracted"
    assert await admit() is None


@pytest.mark.parametrize("save_version", [False, True])
async def test_native_create_stops_after_save_or_reports_failure(database, monkeypatch, save_version):
    import json

    from app.agents import tool_loop
    from app.chat.editor_create import CreateVideoArgs
    from app.chat.plan_turn import PlanTurn
    from app.models.schemas import ChatRequest
    from app.providers.llm.base import ProviderCapabilities, ToolCall, ToolGeneration

    monkeypatch.setattr("app.models.database.AsyncSessionLocal", database)

    class Client:
        capabilities = ProviderCapabilities(supports_native_tools=True)

        def __init__(self):
            self.rounds = 0

        async def generate_with_tools(self, **_kwargs):
            self.rounds += 1
            return ToolGeneration("", [ToolCall(
                id=f"call-{self.rounds}", name="create_video",
                arguments={"name": "Title", "shots": [{"headline": "Hello", "duration_seconds": 3}]},
            )])

    class Template:
        def render(self, **_kwargs):
            return "test"

    class Environment:
        def get_template(self, _name):
            return Template()

    monkeypatch.setattr(tool_loop, "jinja_env", Environment())
    agent = tool_loop.ToolLoopAgent(
        name=f"test-native-save-{save_version}-{uuid4().hex}",
        prompt="unused.j2", system="test", assemble=lambda **_kwargs: ({}, []),
        tools=[tool_loop.ChatTool(
            name="create_video", description="Create the first version",
            params_model=CreateVideoArgs, terminal=False,
        )], client=Client(), max_iterations=2,
    )

    async def execute(_name, _params, _speech):
        if save_version:
            return tool_loop.ToolObservation(
                json.dumps({"ok": True, "saved": True}), ok=True,
                version_saved=True, stop_after_observation=True,
            )
        return "Composition validation failed"

    result = await agent.call_loop(execute)
    assert result.exhausted is not save_version
    assert result.version_saved is save_version

    uid = await owner(database)
    conversation_id, _, project_id = await _open_turn(database, uid)
    async with database() as db:
        project = await db.get(Project, project_id)
        request = ChatRequest(project_id=project_id, message="制作产品宣传片")
        turn = PlanTurn(db, uid, SimpleNamespace(id=conversation_id), project, request)
        turn.text = request.message
        message, _ = await turn.finish(result)
        message_id = message.id
        await db.commit()

    async with database() as db:
        content = (await db.get(Message, message_id)).content
        if save_version:
            assert "最近保存的分镜版本" in content
            assert "做不了" not in content
        else:
            assert "尚未保存本轮修改" in content
            assert "作品版本已保存" not in content


async def test_concurrent_import_returns_one_verified_asset_and_snapshot(database, sfx_import_race):
    from test.support.sfx_import import assert_one_import

    race = sfx_import_race
    async def import_candidate():
        async with database() as db:
            return await sfx.import_sfx_candidate(db, project=race.project, args=race.arguments)

    async with asyncio.timeout(15):
        first, second = await asyncio.gather(import_candidate(), import_candidate())
    await assert_one_import(database, race, first, second)


@pytest.mark.asyncio
async def test_degrade_stamp_turn_metadata_does_not_deadlock_under_opening_lock(database, monkeypatch):
    from types import SimpleNamespace

    from app.chat.plan_turn import PlanTurn
    from app.chat.service import (
        _create_message,
        _lock_turn_for_final_commit,
        _lock_turn_for_transcript_write,
        stop_turn_at_visible_frontier,
    )
    from app.models.schemas import ChatRequest, ChatTurnStopRequest
    from app.models.tables import Project

    monkeypatch.setattr("app.models.database.AsyncSessionLocal", database)
    uid = await owner(database)
    conversation_id, turn_id, project_id = await _open_turn(database, uid)

    # Simulate an editor commit persisted on an independent session earlier in the turn.
    async with database() as commit_db:
        opening_row = await commit_db.get(Message, turn_id, with_for_update=True)
        opening_row.intent = {
            "editor_commits": [{"tool": "create_video", "request": "req-1"}],
            "steps": [{"title": "打磨转场与音画平衡", "status": "in_progress"}],
        }
        await commit_db.commit()

    async with database() as main:
        project = await main.get(Project, project_id)
        # Replicate PlanTurn.finish degrade path: outer session holds FOR NO KEY UPDATE on opening.
        await _lock_turn_for_transcript_write(main, turn_id)
        assistant = await _create_message(main, conversation_id, "assistant", "已保存最新草稿。", turn_id=turn_id)
        request = ChatRequest(project_id=project_id, message="制作宣传片")
        turn = PlanTurn(main, uid, SimpleNamespace(id=conversation_id), project, request, turn_id=turn_id)
        turn._latest_steps = [{"title": "打磨转场与音画平衡", "status": "in_progress"}]

        # Must finish without deadlocking against the opening lock held by `main`.
        async with asyncio.timeout(5):
            await turn._stamp_turn_metadata(assistant, completed=False)
        locked = await _lock_turn_for_final_commit(main, turn_id)
        locked.turn_state = "settled"
        await main.commit()

    async with database() as check_db:
        persisted = await check_db.get(Message, turn_id)
        assert persisted.turn_state == "settled"
        assert persisted.intent["steps"] == [{"title": "打磨转场与音画平衡", "status": "stopped"}]
        assert persisted.intent["editor_commits"] == [{"tool": "create_video", "request": "req-1"}]

    # Mid-turn _persist_live_steps must not clobber a cancelled turn's frozen steps.
    conversation_id2, turn_id2, project_id2 = await _open_turn(database, uid)
    async with database() as stop_db:
        opening2 = await stop_db.get(Message, turn_id2, with_for_update=True)
        opening2.intent = {"steps": [{"title": "步骤一", "status": "in_progress"}]}
        await stop_db.commit()
    async with database() as stop_db:
        assert await stop_turn_at_visible_frontier(
            stop_db, turn_id2, ChatTurnStopRequest(),
        ) == "retracted"
    async with database() as main2:
        project2 = await main2.get(Project, project_id2)
        turn2 = PlanTurn(
            main2, uid, SimpleNamespace(id=conversation_id2), project2,
            ChatRequest(project_id=project_id2, message="test"), turn_id=turn_id2,
        )
        await turn2._persist_live_steps([{"title": "步骤一", "status": "in_progress"}])
    async with database() as check_db:
        assert await check_db.get(Message, turn_id2) is None
