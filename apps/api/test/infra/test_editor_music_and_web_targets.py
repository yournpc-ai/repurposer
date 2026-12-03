"""Music placement and captured web targets."""
from __future__ import annotations

from uuid import UUID

import pytest
import pytest_asyncio

from app.chat.editor import InsertAudioArgs, edit_clip
from app.editing.store import content_of
from app.models.tables import (
    CompositionVersion,
    Conversation,
    Message,
    Project,
    SourceSnapshot,
)
from app.tools.video.preparation import canonical_resource
from test.support.db_helpers import _create, _project, _snapshots, _user

pytestmark = pytest.mark.infra


@pytest_asyncio.fixture
async def editor(database):
    owner = await _user(database)
    pid = await _project(database, owner)
    await _snapshots(database, owner)
    comp, ver, _ = await _create(database, owner, pid)
    async with database() as db:
        chat = Conversation(user_id=owner, project_id=pid)
        db.add(chat)
        await db.flush()
        opening = Message(conversation_id=chat.id, role="user", content="Edit", turn_state="in_flight")
        db.add(opening)
        await db.flush()

        async def insert(tool, args):
            result = await edit_clip(
                db, name=tool, project=await db.get(Project, pid), opening_id=opening.id,
                conversation_id=chat.id, call_id="insert", args=args,
                base={"composition_id": str(comp.id), "composition_version_id": str(ver.id),
                      "content_digest": ver.content_digest},
            )
            return content_of(await db.get(CompositionVersion, UUID(result["version_id"])))

        yield db, owner, pid, insert


@pytest.mark.asyncio
async def test_web_target_resolves_only_in_selected_view(editor):
    db, owner, pid, insert = editor
    view = {"view_id": "workflow", "width": 1600, "height": 900, "storage_key": "workflow.png",
            "digest": "b" * 64, "elements": [{"id": "row", "x": 0.53, "y": 0.7, "w": 0.24, "h": 0.03}]}
    home = {**view, "view_id": "home", "elements": [{"id": "hero"}]}
    web = SourceSnapshot(owner_id=owner, origin_project_id=pid, kind="web", storage_key="web.json", digest="a" * 64,
                         meta={"views": [home, view]})
    db.add(web)
    await db.flush()
    targets = canonical_resource(web)["views"]
    assert "box" not in targets[0]["targets"][0]
    box = targets[1]["targets"][0]["box"]
    assert box == [0.41, 0.685, 0.24, 0.03]


@pytest.mark.asyncio
async def test_insert_short_music_covers_requested_window_and_fades_at_ends(editor):
    db, owner, pid, insert = editor
    audio = SourceSnapshot(owner_id=owner, origin_project_id=pid, kind="audio", storage_key="music.mp3",
                           digest="b" * 64, duration_ticks=90000, meta={"origin": {"kind": "library_music"}})
    db.add(audio)
    await db.flush()
    content = await insert("insert_audio", InsertAudioArgs(source_id=audio.id, start_seconds=1,
                           duration_seconds=2.001, gain_db=-25, fade_in_seconds=0.2, fade_out_seconds=0.3))
    clips = next(t.clips for t in content.timeline.tracks if t.track_id == "trk_editor_music")
    assert [(c.range.start, c.range.end) for c in clips] == [(90000, 180000), (180000, 267000), (267000, 270090)]
    assert [(c.source.source_range.start, c.source.source_range.end) for c in clips] == [(0, 90000), (0, 87000), (0, 3090)]
    assert [c.object.gain_db for c in clips] == [-25] * 3
    assert not clips[1].animations
    for clip, endpoints in [(clips[0], (0, 1)), (clips[-1], (1, 0))]:
        animation, = clip.animations
        assert animation.property == "audio.gain"
        assert (animation.keyframes[0].value, animation.keyframes[-1].value) == endpoints


@pytest.mark.asyncio
async def test_explicit_uploaded_music_bed_fills_remaining_timeline(editor):
    db, owner, pid, insert = editor
    audio = SourceSnapshot(owner_id=owner, origin_project_id=pid, kind="audio", storage_key="uploaded.m4a",
                           digest="e" * 64, duration_ticks=90000, meta={"media": {"sample_rate": 48000}})
    db.add(audio)
    await db.flush()
    content = await insert("insert_audio", InsertAudioArgs(source_id=audio.id, start_seconds=1, role="music"))
    bed = next(t.clips for t in content.timeline.tracks if t.track_id == "trk_editor_music")
    assert bed[0].range.start == 90000 and bed[-1].range.end == max(s.range.end for s in content.scenes)
    assert len(bed) > 1
    assert all(c.source.snapshot_id == audio.id for c in bed)
    assert bed[0].animations[0].keyframes[0].value == bed[-1].animations[0].keyframes[-1].value == 0
