"""A native scene-program call uses the draft CAS and replays its audit receipt."""
import hashlib
from uuid import UUID

import pytest

from app.chat.editor import edit_clip
from app.editing.store import RequestMismatch, StaleBase
from app.models.tables import CompositionVersion, Conversation, Message, Project
from app.tools.video.programs import SceneProgramArgs
from test.support.db_helpers import _create, _project, _snapshots, _user


@pytest.fixture
def renderer_audit(monkeypatch):
    async def audit(args):
        return {"scene_id": args.scene_id, "module": "authored-" + args.kind,
                "params": {"source": args.source}, "sha256": hashlib.sha256(args.source.encode()).hexdigest()}

    monkeypatch.setattr("app.chat.editor.audited_program", audit)


@pytest.mark.infra
@pytest.mark.asyncio
async def test_scene_graphics_edits_are_pinned_and_replay_once(database, renderer_audit):
    owner = await _user(database)
    pid = await _project(database, owner)
    await _snapshots(database, owner)
    comp, version, _ = await _create(database, owner, pid)
    source = """import { speedGraph } from "@rookie/motion-math";
export function render({root, frame, width, height}) {
  const t = speedGraph(frame % 60 / 59,0.2,0,0.8,1);
  const dot = document.createElementNS(root.namespaceURI, "circle");
  dot.setAttribute("cx",width*t);
  dot.setAttribute("cy",height/2);
  dot.setAttribute("r",12);
  dot.setAttribute("fill","#ffaa00");
  root.append(dot);
}"""
    args = SceneProgramArgs(scene_id="scn_open", kind="svg", source=source)
    async with database() as db:
        chat = Conversation(user_id=owner, project_id=pid)
        db.add(chat)
        await db.flush()
        opening = Message(conversation_id=chat.id, role="user", content="Animate distance", turn_state="in_flight")
        db.add(opening)
        await db.flush()
        project = await db.get(Project, pid)

        async def edit(name, call, base, arguments):
            return await edit_clip(db, name=name, project=project, opening_id=opening.id, conversation_id=chat.id,
                                   call_id=call, args=arguments, base={"composition_id": str(comp.id),
                                   "composition_version_id": str(base.id), "content_digest": base.content_digest})

        with pytest.raises(ValueError, match="accessible to this project"):
            await edit("insert_scene_program", "missing-asset", version, args.model_copy(update={"asset_ids": [UUID(int=1)]}))
        saved = await edit("insert_scene_program", "insert", version, args)
        first = await db.get(CompositionVersion, UUID(saved["version_id"]))
        assert first.timeline["scene_programs"][0]["sha256"] == hashlib.sha256(source.encode()).hexdigest()
        assert first.timeline["tracks"] == version.timeline["tracks"]
        replay = await edit("insert_scene_program", "insert", first, args)
        assert replay["replayed"] and replay["version_id"] == saved["version_id"]
        changed = args.model_copy(update={"source": source.replace("#ffaa00", "#00bbff")})
        with pytest.raises(RequestMismatch):
            await edit("insert_scene_program", "insert", first, changed)
        with pytest.raises(ValueError, match="existing program"):
            await edit("insert_scene_program", "again", first, args)
        revised = await edit("update_scene_program", "update", first, changed)
        second = await db.get(CompositionVersion, UUID(revised["version_id"]))
        assert second.timeline["scene_programs"][0]["params"] == {"source": changed.source}
        with pytest.raises(StaleBase):
            await edit("update_scene_program", "stale", first, args)



@pytest.mark.infra
@pytest.mark.asyncio
async def test_programs_can_start_an_empty_timeline_in_one_atomic_batch(database, renderer_audit):
    from types import SimpleNamespace
    from app.editing.store import content_of, project_timeline
    from test.support.db_helpers import timeline_edit

    owner = await _user(database)
    pid = await _project(database, owner)
    async with database() as db:
        project = await db.get(Project, pid)
        work, version = await project_timeline(db, project)
        chat = Conversation(user_id=owner, project_id=pid)
        db.add(chat)
        await db.flush()
        opening = Message(conversation_id=chat.id, role="user", content="Draw two scenes", turn_state="in_flight")
        db.add(opening)
        await db.commit()
        turn = SimpleNamespace(project=project, conversation_id=chat.id, turn_id=opening.id)
        base = {"composition_id": str(work.id), "composition_version_id": str(version.id), "content_digest": version.content_digest}
        args = {"items": [{"kind": "svg", "source": "export function render({root}){root.replaceChildren()}",
                           "start_seconds": i, "end_seconds": i + 1} for i in range(2)]}
        first = await timeline_edit(db, turn, "insert_scene_program", args, base=base)
        repeated = await timeline_edit(db, turn, "insert_scene_program", args, base=base)
        assert repeated["replayed"] and first["scene_programs"] == repeated["scene_programs"]
        saved = content_of(await db.get(CompositionVersion, UUID(first["version_id"])))
        assert [s.scene_id for s in saved.scenes] == [p["scene_id"] for p in saved.timeline.scene_programs]
        assert [p["window_seconds"] for p in first["scene_programs"]] == [[0, 1], [1, 2]]

        # Later footage can span both drawings without erasing the second program.
        from app.editing.schemas import Track
        from app.editing.scenes import derive_scenes

        surface, = saved.timeline.tracks
        picture = surface.clips[0].model_copy(deep=True)
        picture.clip_id = "continuous-picture"
        picture.range.end = saved.scenes[-1].range.end
        surface.order = 1
        saved.timeline.tracks.append(Track(track_id="picture", kind="visual", role="main", order=0, clips=[picture]))
        derive_scenes(saved)
        assert [p["scene_id"] for p in saved.timeline.scene_programs] == [s["scene_id"] for s in first["scene_programs"]]
