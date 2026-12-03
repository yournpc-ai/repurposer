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
export function draw(pen,frame,width,height) {
  const t = speedGraph(frame % 60 / 59,0.2,0,0.8,1);
  pen.line(0,height/2,width,height/2,2,"#ffffff");
  pen.circle(width*t,height/2,12,"#ffaa00");
  pen.text(20,30,18,"Distance over time","#ffffff");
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
