"""Native track arrays commit one editable, previewable version per call."""
import json
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from pydantic import ValidationError
from sqlalchemy import func, select

from app.chat.editor import EDITOR_TOOLS, MAX_TRACK_EDIT_ITEMS, WRITE_TOOLS, edit_clip
from app.chat.service import TurnStopped, _create_message
from app.config import settings
from app.editing.schemas import CompositionContent
from app.editing.store import RequestMismatch, StaleBase, apply_composition_edits, content_of, snapshot_facts
from app.editing.video_spec import compile_video_spec
from app.models.schemas import VideoRangeScrubTarget
from app.models.tables import Asset, CompositionVersion, Conversation, Message, Project, User
from app.providers import storage
from app.tools.video.preparation import snapshot_audio_asset, snapshot_video_asset
from app.tools.video.preview import compile_video_scrub
from test.support.chat_http import bare_reply, scripted_chat, tool
from test.support.db_helpers import _project, _user, full_api_client

MEDIA = Path(__file__).resolve().parents[1] / "fixtures/video_project/media"


@pytest.mark.parametrize(("name", "item"), [
    ("insert_visual", {"source_id": str(uuid4()), "start_seconds": 0, "end_seconds": 1}),
    ("insert_audio", {"source_id": str(uuid4()), "start_seconds": 0}),
    ("insert_text", {"text": "beat", "start_seconds": 0, "end_seconds": 1}),
    ("split_clip", {"clip_id": "opening", "time": 1}),
    ("insert_sfx", {"recipe_id": "deep_hit"}),
    ("insert_shape", {"start_seconds": 0, "end_seconds": 1, "geometry": {"shape": "rect"},
                      "layout": {"x": 0, "y": 0, "width": 80, "height": 40}}),
    ("set_layer_order", {"clip_id": "opening", "position": "to_back"}),
    ("edit_text", {"scope": "clip", "clip_id": "title", "color": "#FFCC00"}),
    ("update_visual", {"clip_id": "opening", "opacity": 0.5}),
    ("set_mask", {"clip_id": "opening", "shape": "circle"}),
    ("animate_object", {"clip_id": "opening", "property": "opacity", "mode": "clear"}),
])
def test_native_track_arrays_are_bounded_and_exclusive(name, item):
    model = next(tool.params_model for tool in EDITOR_TOOLS if tool.name == name)
    assert len(model.model_validate({"items": [item] * MAX_TRACK_EDIT_ITEMS}).items) == MAX_TRACK_EDIT_ITEMS
    for bad in ({"items": []}, {"items": [item] * (MAX_TRACK_EDIT_ITEMS + 1)}, {"items": [item], **item}, {"items": [item, {}]}):
        with pytest.raises(ValidationError):
            model.model_validate(bad)


@pytest.mark.parametrize(("dense", "fps"), [("insert_visual", 24), ("insert_text", 30), ("insert_audio", 60)])
async def test_dense_onset_edit_compiles_previews_and_replays(database, monkeypatch, tmp_path, dense, fps):
    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}")
    owner = await _user(database)
    pid = await _project(database, owner)
    async with database() as db:
        sources = {}
        for kind, filename, prepare, mime in (
            ("video", "pricing-talk-source.mp4", snapshot_video_asset, "video/mp4"),
            ("audio", "music-corporate-16s.wav", snapshot_audio_asset, "audio/wav"),
        ):
            key = f"{owner}/projects/{pid}/{filename}"
            await storage.save(key, (MEDIA / filename).read_bytes(), content_type=mime)
            asset = Asset(user_id=owner, project_id=pid, type=kind, file_url=key)
            db.add(asset)
            await db.flush()
            sources[kind] = await prepare(db, asset, owner_id=owner)
        bed = sources["audio"]
        binding = {"snapshot_id": bed.id, "snapshot_digest": bed.digest}
        content = CompositionContent(settings={"width": 320, "height": 180, "fps": {"num": fps, "den": 1}},
            sources=[binding], scenes=[{"scene_id": "opening", "range": {"start": 0, "end": 900000}}],
            timeline={"tracks": [{"track_id": "music", "kind": "audio", "role": "music", "order": 0,
                "clips": [{"clip_id": "bed", "range": {"start": 0, "end": 900000},
                           "source": {**binding, "source_range": {"start": 0, "end": 900000}},
                           "object": {"kind": "audio", "object_id": "song"}}]}]})
        comp, _, _ = await apply_composition_edits(db, owner_id=owner, origin_project_id=pid, content=content)

    from app.editing.timing import seconds_to_ticks, ticks_to_frames
    from app.tools.music.beats import audio_profile_summary

    profile = bed.meta["audio_profile"]
    points = audio_profile_summary(profile, 0, 10, limit=32)["onsets"]
    indices = [p["idx"] for p in points]
    accents = [ticks_to_frames(seconds_to_ticks(p["t"]), 90000, fps) for p in points]
    visuals, titles, effects = [], [], []
    for index, (first, last) in enumerate(zip(accents, [*accents[1:], 10 * fps])):
        window = {"audio_clip_id": "bed", "start_onset_index": indices[index]}
        if index + 1 < len(points):
            window["end_onset_index"] = indices[index + 1]
        else:
            window["end_seconds"] = 10
        if dense == "insert_visual" or index % 4 == 0:
            source_start = index * 3
            visuals.append({
                "source_id": str(sources["video"].id), **window,
                "layout_preset": "fullscreen", "source_start_seconds": source_start,
                "source_end_seconds": source_start + (last - first) / fps,
            })
        if dense == "insert_text" or index % 4 == 0:
            titles.append({"text": str(index), **window,
                           "color": "#FF6600" if index % 8 else "#FFFFFF"})
        if dense == "insert_audio" or index % 4 == 0:
            effects.append({"source_id": str(bed.id), "audio_clip_id": "bed", "start_onset_index": indices[index], "duration_seconds": 2 / fps})

    calls = [("insert_visual", visuals), ("insert_text", titles), ("insert_audio", effects)]
    llm, frames = await scripted_chat(database, monkeypatch, owner, pid, "Cut and caption this montage to the music.", [
        tool("inspect_clip", {"clip_id": "bed"}),
        *(tool(name, {"items": items}, call_id=name) for name, items in calls),
        bare_reply("Saved the beat cuts, titles and accents."),
    ])
    messages = llm.calls[-1]["messages"]
    for name, items in calls:
        observation = json.loads(next(m["content"] for m in messages if m.get("name") == name))
        assert observation["batch_summary"]["added_clips"] == len(items)
        assert "changed_clips" not in observation
    last = frames[-1][1]
    async with database() as db:
        user = await db.get(User, owner)
        project = await db.get(Project, pid)
        opening = await db.get(Message, UUID(last["turn_id"]))
        versions = list(await db.scalars(select(CompositionVersion).where(
            CompositionVersion.composition_id == comp.id).order_by(CompositionVersion.version)))
        assert len(versions) == 4
        head = versions[-1]
        saved = content_of(head)
        assert sum(len(t.clips) for t in saved.timeline.tracks) == 49
        facts = await snapshot_facts(db, {s.snapshot_id for s in saved.sources})
        ref = dict(composition_id=comp.id, version_id=head.id, content_digest=head.content_digest)
        spec = compile_video_spec(saved, facts, **ref)
        assert spec["duration_frames"] == 10 * fps
        assert sum(len(t["clips"]) for t in spec["tracks"]) == 49
        assert [c["start_frame"] for t in spec["tracks"] for c in t["clips"] if c["object"]["kind"] == "video"] == (accents if dense == "insert_visual" else accents[::4])
        preview = compile_video_scrub(saved, facts, **ref,
            target=VideoRangeScrubTarget(kind="range", start_seconds=1, end_seconds=5))
        assert preview["status"] == "ready" and preview["video_spec"]["duration_frames"] == 4 * fps
        assert len(saved.timeline.tracks) == 4
    async with full_api_client(database, user) as client:
        url = f"/api/v1/chat/conversations/{opening.conversation_id}"
        history = (await client.get(url)).json()["turns"]
        assert history == (await client.get(url)).json()["turns"]
        details = [call["detail"] for turn in history for item in turn["work"]["items"]
                   for call in item.get("calls", []) if call.get("tool_name") in dict(calls)]
        assert details == [{"kind": "track_edits", "count": n} for n in map(len, (visuals, titles, effects))]
    async def apply(name, items, call_id, version=head):
        async with database() as db:
            return await edit_clip(db, project=project, name=name, conversation_id=opening.conversation_id,
                opening_id=opening.id, call_id=call_id, args=WRITE_TOOLS[name].params_model.model_validate({"items": items}),
                base={"composition_id": str(comp.id), "composition_version_id": str(version.id),
                      "content_digest": version.content_digest})
    replay = await apply("insert_visual", visuals, "insert_visual")
    assert replay["replayed"] and replay["version_id"] == str(versions[1].id)
    with pytest.raises(RequestMismatch):
        await apply("insert_visual", visuals[:-1], "insert_visual")
    with pytest.raises(TurnStopped):
        await apply("insert_text", titles, "late")
    async with database() as db:
        assert await db.scalar(select(func.count()).select_from(CompositionVersion)) == 4
        # Split the anchor itself. Both indices must address the original recording.
        followup = await _create_message(db, opening.conversation_id, "user", "Split the music on both beats")
        followup.turn_state = "in_flight"
        await db.flush()
        result = await edit_clip(db, project=project, name="split_clip", conversation_id=opening.conversation_id,
            opening_id=followup.id, call_id="indexed-cuts",
            args=WRITE_TOOLS["split_clip"].params_model(items=[
                {"clip_id": "bed", "audio_clip_id": "bed", "onset_index": indices[i]} for i in (2, 4)]),
            base={"composition_id": str(comp.id), "composition_version_id": str(head.id),
                  "content_digest": head.content_digest})
        split = content_of(await db.get(CompositionVersion, UUID(result["version_id"])))
        music = next(t for t in split.timeline.tracks if t.track_id == "music")
        assert sorted(ticks_to_frames(c.range.start, 90000, fps) for c in music.clips) == [0, accents[2], accents[4]]


async def test_multicut_masks_keyframes_and_last_item_rollback(database, monkeypatch):
    monkeypatch.setattr("app.models.database.AsyncSessionLocal", database)
    owner = await _user(database)
    pid = await _project(database, owner)
    async with database() as db:
        project = await db.get(Project, pid)
        conversation = Conversation(user_id=owner, project_id=pid)
        db.add(conversation)
        await db.commit()
        opening = await _create_message(db, conversation.id, "user", "Cut and animate the graphic")
        opening.turn_state = "in_flight"
        comp, base, _ = await apply_composition_edits(db, owner_id=owner, origin_project_id=pid,
            content=CompositionContent(settings={"width": 320, "height": 180}, timeline={"tracks": [{
                "track_id": "art", "kind": "visual", "role": "main", "order": 0, "clips": [{
                    "clip_id": "card", "range": {"start": 0, "end": 900000},
                    "object": {"kind": "shape", "shape": "rect", "object_id": "box",
                               "layout": {"x": 0, "y": 0, "width": 320, "height": 180}},
                }]}]}))
    async def apply(name, call, items, version):
        async with database() as db:
            return await edit_clip(db, project=project, name=name, opening_id=opening.id,
                conversation_id=conversation.id, call_id=call, args=WRITE_TOOLS[name].params_model(items=items),
                base={"composition_id": str(comp.id), "composition_version_id": str(version.id),
                      "content_digest": version.content_digest})
    async def head():
        async with database() as db:
            return await db.scalar(select(CompositionVersion).where(CompositionVersion.composition_id == comp.id)
                                   .order_by(CompositionVersion.version.desc()).limit(1))
    with pytest.raises(ValueError, match=r"items\[1\].*one output frame"):
        await apply("insert_text", "short", [
            {"text": "Visible", "start_seconds": 0, "end_seconds": 1},
            {"text": "Too short", "start_seconds": 1, "end_seconds": 1.001},
        ], base)
    cuts = [{"clip_id": "card", "time": i / 4} for i in range(1, 33)]
    with pytest.raises(ValueError, match=r"items\[32\]"):
        await apply("split_clip", "bad", cuts + [cuts[0]], base)
    assert (await head()).id == base.id
    await apply("split_clip", "cut", cuts, base)
    split = await head()
    clips = sorted(content_of(split).timeline.tracks[0].clips, key=lambda c: c.range.start)
    assert [c.range.start for c in clips] == [i * 22500 for i in range(33)]
    masks = [{"clip_id": c.clip_id, "shape": "circle"} for c in clips]
    with pytest.raises(StaleBase):
        await apply("set_mask", "stale", masks[:1], base)
    with pytest.raises(ValueError, match=r"items\[33\]"):
        await apply("set_mask", "bad-mask", [*masks, {"clip_id": "missing", "shape": "circle"}], split)
    assert (await head()).id == split.id
    await apply("set_mask", "mask", masks, split)
    masked = await head()
    await apply("animate_object", "animate", [
        {"clip_id": c.clip_id, "property": "opacity", "keyframes": [
            {"at_seconds": 0, "value": 0}, {"at_seconds": 0.1, "value": 1}]} for c in clips
    ], masked)
    final = await head()
    assert final.version == base.version + 3
    assert all(c.object.mask.shape == "circle" and len(c.animations) == 1
               for c in content_of(final).timeline.tracks[0].clips)
    async with database() as db:
        persisted = await db.get(Message, opening.id)
        assert [r["tool"] for r in persisted.intent["editor_commits"]] == ["split_clip", "set_mask", "animate_object"]
