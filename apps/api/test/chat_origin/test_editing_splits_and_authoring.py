"""Editing splits and authoring — chat origin contracts."""
from __future__ import annotations

from uuid import UUID, uuid4

import pytest

from app.models.tables import MessageSeqCounter, Project, User
from app.skills.resolution import get_builtin_skill_option
from test.support.chat_http import scripted_chat, tool
from test.support.db_helpers import _create, _project, _snapshots, _user

pytestmark = pytest.mark.chat_origin


@pytest.mark.asyncio
async def test_new_opening_does_not_inherit_historical_skill(database, monkeypatch, installed_promo):
    from app.models.tables import Conversation, Message

    monkeypatch.setattr("app.models.database.AsyncSessionLocal", database)
    owner = await _user(database)
    project = await _project(database, owner)
    skill = get_builtin_skill_option("promo-video").reference
    async with database() as db:
        conversation = Conversation(
            user_id=owner,
            project_id=project,
        )
        db.add(conversation)
        await db.flush()
        clarification = uuid4()
        db.add_all([
            Message(
                conversation_id=conversation.id,
                role="user",
                content="first",
                turn_state="settled",
                seq=1,
                intent={"skill": skill.model_dump(mode="json")},
            ),
            Message(
                conversation_id=conversation.id,
                role="user",
                id=clarification,
                content="clarify",
                turn_state="settled",
                seq=2,
                intent={
                    "skill": skill.model_dump(mode="json"),
                    "skill_binding": "inherited",
                },
            ),
            Message(conversation_id=conversation.id, role="assistant", content="Which title?",
                    turn_id=clarification, seq=3, question={"kind": "question", "question": "Which title?"}),
        ])
        db.add(MessageSeqCounter(conversation_id=conversation.id, last_seq=3))
        await db.commit()
        llm, frames = await scripted_chat(database, monkeypatch, owner, project, "save the draft",
                                          [tool("answer", {}, "Ready.")], conversation_id=str(conversation.id))
        opening = await db.get(Message, UUID(frames[-1][1]["user_message"]["id"]))
        assert not (opening.intent or {}).get("skill")
        assert "read_skill_reference" not in {t["function"]["name"] for t in llm.calls[0]["tools"]}


async def test_split_then_trim_the_saved_clip(database, monkeypatch):
    from app.models.tables import Composition, CompositionVersion
    from test.support.chat_http import tool_result

    owner = await _user(database)
    project = await _project(database, owner)
    await _snapshots(database, owner)
    work, base, _ = await _create(database, owner, project)
    split, frames = await tool_result(
        database, monkeypatch, owner, project, "Split the background at two seconds.",
        "split_clip", {"clip_id": "clp_bg", "time": 2}, operation="app.chat.editor.edit_clip",
    )
    right = split["right_clip_id"]
    trimmed, _ = await tool_result(
        database, monkeypatch, owner, project, "Trim the second half of the background.",
        "trim_clip", {"clip_id": right, "start": 0.4, "end": 1.4}, operation="app.chat.editor.edit_clip",
        conversation_id=frames[-1][1]["conversation_id"],
    )
    async with database() as db:
        head = await db.get(CompositionVersion, (await db.get(Composition, work.id)).current_version_id)
        assert str(head.id) == trimmed["version_id"]
        assert str(head.base_version_id) == split["version_id"]
        assert (await db.get(CompositionVersion, head.base_version_id)).base_version_id == base.id
        clip = next(c for track in head.timeline["tracks"] for c in track["clips"] if c["clip_id"] == right)
        assert clip["range"] == {"start": 216000, "end": 306000}


async def test_scene_ripple_removes_two_acts_in_one_version_and_moves_a_whole_scene(database, monkeypatch):
    from sqlalchemy import func, select

    from app.editing.schemas import Clip, Scene, TimeRange, Track, Transition, speech_text_digest
    from app.editing.store import apply_composition_edits, content_of
    from app.models.tables import CompositionVersion
    from test.support.chat_http import tool_result
    from test.support.composition_fixtures import valid_content

    owner = await _user(database)
    project = await _project(database, owner)
    await _snapshots(database, owner)
    content = valid_content()
    main, captions, music = content.timeline.tracks
    image_template, = main.clips
    text_template, = captions.clips
    main.clips, captions.clips, content.scenes = [], [], []
    captions.role = "caption"
    voice = Track(track_id="voice", kind="audio", role="dialogue", order=1)
    content.timeline.tracks.append(voice)
    act = content.settings.timebase // 2
    for i in range(1, 9):
        span = TimeRange(start=(i - 1) * act, end=i * act)
        scene = f"scene_{i}"
        speech_id = f"speech_{i}"
        content.scenes.append(Scene(scene_id=scene, range=span, speech_clip_ids=[speech_id]))
        main.clips.append(image_template.model_copy(update={
            "clip_id": f"visual_{i}", "scene_id": scene, "range": span,
            "object": image_template.object.model_copy(update={"object_id": f"image_{i}"})}))
        script = f"Act {i}"
        voice.clips.append(Clip(clip_id=speech_id, range=span, scene_id=scene, object={
            "kind": "speech", "object_id": f"voice_{i}", "text": script, "voice_id": "presenter_male", "language": "en"}))
        caption = text_template.object.model_dump()
        caption.update(object_id=f"text_{i}", text=script, caption={
            "speech_object_id": f"voice_{i}", "source_text_digest": speech_text_digest(script),
            "alignment": "minimax-t2a-v2-sentence-v1"})
        captions.clips.append(Clip(clip_id=f"caption_{i}", scene_id=scene, range=span, object=caption))
    content.timeline.transitions = [Transition(transition_id=f"cut_{i}", kind="crossfade", duration=act // 4,
                                               from_clip_id=f"visual_{i}", to_clip_id=f"visual_{i+1}") for i in (3, 5)]
    async with database() as db:
        work, base, _ = await apply_composition_edits(db, owner_id=owner, origin_project_id=project,
                                                      name="Eight acts", content=content.model_dump(mode="json"))
    import json

    llm, inspected = await scripted_chat(database, monkeypatch, owner, project, "Inspect the timeline.", [
        tool("inspect_timeline", {"offset": 24}), tool("answer", {}, "Eight acts."),
    ])
    summary = json.loads(next(m["content"] for m in llm.calls[-1]["messages"]
                              if m.get("role") == "tool" and m.get("name") == "inspect_timeline"))
    assert summary["scenes"] == [
        {"scene_id": f"scene_{i}", "scene_number": i, "start_seconds": (i-1)/2, "end_seconds": i/2}
        for i in range(1, 9)
    ]
    removed, frames = await tool_result(database, monkeypatch, owner, project, "Remove scenes four and seven.",
                                        "remove_clip", {"scene_ids": ["scene_4", "scene_7"], "ripple": "forward"},
                                        operation="app.chat.editor.edit_clip",
                                        conversation_id=inspected[-1][1]["conversation_id"])
    async with database() as db:
        assert await db.scalar(select(func.count()).select_from(CompositionVersion).where(
            CompositionVersion.composition_id == work.id)) == 2
        saved = await db.get(CompositionVersion, UUID(removed["version_id"]))
        assert saved.base_version_id == base.id
        film = content_of(saved)
        assert [s.scene_id for s in film.scenes] == [f"scene_{i}" for i in (1, 2, 3, 5, 6, 8)]
        for index, scene in enumerate(film.scenes):
            assert scene.range == TimeRange(start=index * act, end=(index + 1) * act)
            members = [c for t in film.timeline.tracks for c in t.clips if c.scene_id == scene.scene_id]
            assert len(members) == 3 and all(c.range == scene.range for c in members)
        assert set(removed["removed_clip_ids"]) == {f"{kind}_{i}" for kind in ("speech", "visual", "caption") for i in (4, 7)}
        assert film.timeline.transitions == [content.timeline.transitions[1]]
        bed, = next(t.clips for t in film.timeline.tracks if t.role == "music")
        assert bed.range == bed.source.source_range == TimeRange(start=0, end=6 * act)

    moved, _ = await tool_result(database, monkeypatch, owner, project, "Move the last scene to four seconds.",
                                 "move_clip", {"scene_id": "scene_8", "start_seconds": 4},
                                 operation="app.chat.editor.edit_clip", conversation_id=frames[-1][1]["conversation_id"])
    assert moved["base_version_id"] == removed["version_id"]
    assert len(moved["changed_clips"]) == 3
    assert all(c["scene_id"] == "scene_8" and c["start_seconds"] == 4 for c in moved["changed_clips"])
