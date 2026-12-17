"""Fixed-byte audio measurements through preparation, clip inspection and replay."""
import hashlib
import json
from pathlib import Path

import pytest

from app.config import settings
from app.editing.schemas import CompositionContent
from app.editing.store import apply_composition_edits
from app.models.schemas import AssetType
from app.models.tables import Asset, User
from app.pipeline.asset_processing import ProcessResult, _audio_profile_processor
from app.providers import storage
from app.tools.video.preparation import canonical_resource, snapshot_audio_asset, snapshot_video_asset
from test.support.chat_http import bare_reply, scripted_chat, tool
from test.support.db_helpers import _project, _user, full_api_client

MEDIA = Path(__file__).resolve().parents[1] / "fixtures/video_project/media"


@pytest.mark.parametrize(("filename", "kind", "prepare"), [
    ("pricing-talk-source.mp4", AssetType.VIDEO, snapshot_video_asset),
    ("music-corporate-16s.wav", AssetType.AUDIO, snapshot_audio_asset),
])
async def test_fixed_source_matches_worker_and_reuses_measured_bytes(database, monkeypatch, tmp_path, filename, kind, prepare):
    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}")
    calls = []
    def transcribe(path):
        calls.append(path)
        return {"words": [{"word": "hello", "start": 0., "end": .5}], "language": "en", "transcript": "hello"}
    monkeypatch.setattr("app.providers.asr.transcribe", transcribe)
    owner = await _user(database)
    project = await _project(database, owner)
    path = MEDIA / filename
    if kind == AssetType.VIDEO:
        import av
        path = tmp_path / "short.mp4"
        with av.open(str(MEDIA / filename)) as source, av.open(str(path), "w") as output:
            streams = {s.index: output.add_stream_from_template(s) for s in source.streams}
            for packet in source.demux():
                if packet.dts is None:
                    continue
                if packet.dts * packet.time_base >= 3:
                    break
                packet.stream = streams[packet.stream.index]
                output.mux(packet)
    data = path.read_bytes()
    key = f"{owner}/projects/{project}/{filename}"
    await storage.save(key, data, content_type="video/mp4" if kind == AssetType.VIDEO else "audio/wav")
    async with database() as db:
        asset = Asset(user_id=owner, project_id=project, type=kind, file_url=key)
        db.add(asset)
        await db.flush()
        measured = await _audio_profile_processor(asset, ProcessResult(local_path=path))
        snapshot = await prepare(db, asset, owner_id=owner)
        assert measured.meta["audio_profile"] == asset.meta["audio_profile"] == snapshot.meta["audio_profile"]
        assert snapshot.digest == hashlib.sha256(await storage.read(snapshot.storage_key)).hexdigest()
        assert canonical_resource(snapshot)["audio_profile"]["onsets"]
        assert "envelope" not in canonical_resource(snapshot)["audio_profile"]
        aid, sid = asset.id, snapshot.id
        await db.commit()
    async with database() as db:
        asset = await db.get(Asset, aid)
        again = await prepare(db, asset, owner_id=owner)
        assert again.id == sid
        if kind == AssetType.VIDEO:
            assert len(calls) == 1 and again.meta["words"] == asset.meta["words"]


async def test_inspect_clip_and_reload_project_pinned_profile(database, monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}")
    owner = await _user(database)
    project = await _project(database, owner)
    key = f"{owner}/projects/{project}/bed.wav"
    await storage.save(key, (MEDIA / "music-corporate-16s.wav").read_bytes(), content_type="audio/wav")
    async with database() as db:
        asset = Asset(user_id=owner, project_id=project, type=AssetType.AUDIO, file_url=key)
        db.add(asset)
        await db.flush()
        snap = await snapshot_audio_asset(db, asset, owner_id=owner)
        binding = {"snapshot_id": snap.id, "snapshot_digest": snap.digest}
        content = CompositionContent(settings={"width": 640, "height": 360}, sources=[binding],
            scenes=[{"scene_id": "opening", "range": {"start": 0, "end": 360000}}],
            timeline={"tracks": [{"track_id": "music", "kind": "audio", "role": "music", "order": 0,
                "clips": [{"clip_id": "bed", "range": {"start": 0, "end": 360000},
                           "source": {**binding, "source_range": {"start": 180000, "end": 540000}},
                           "object": {"kind": "audio", "object_id": "song"}}]}]})
        _, version, _ = await apply_composition_edits(db, owner_id=owner, origin_project_id=project, content=content)
        await db.commit()
        user = await db.get(User, owner)
    llm, frames = await scripted_chat(database, monkeypatch, owner, project, "Inspect the rhythm of this clip.", [
        tool("inspect_clip", {"clip_id": "bed", "audio_start_s": 1, "audio_end_s": 4}),
        bare_reply("Inspected the music."),
    ])
    obs = next(json.loads(m["content"]) for m in llm.calls[-1]["messages"] if m.get("name") == "inspect_clip")
    summary = obs["audio_profile"]
    assert summary["source_window"] == [2, 4] and "envelope" not in summary
    assert summary["onsets"] and all(2 <= p["t"] < 4 for p in summary["onsets"])
    assert all(p == {**snap.meta["audio_profile"]["onsets"][p["idx"]], "idx": p["idx"]} for p in summary["onsets"])
    complete = frames[-1][1]
    async with full_api_client(database, user) as client:
        url = f"/api/v1/chat/video/versions/{version.id}/storyboard"
        read = (await client.get(url, params={"include_waveforms": "true"})).json()
        assert read["waveforms"][str(snap.id)] == snap.meta["audio_profile"]["envelope"]
        assert "waveforms" not in (await client.get(url)).json()
        history = f"/api/v1/chat/conversations/{complete['conversation_id']}"
        items = (await client.get(history)).json()["turns"]
        assert items == (await client.get(history)).json()["turns"]
        assert len({m["turn_id"] for m in items}) == len(items)
        assert all(str(snap.id) not in (m.get("final_reply") or {}).get("text", "") for m in items)


@pytest.mark.parametrize("request_read", [False, True])
async def test_upload_worker_profiles_dormant_media_once_and_preserves_concurrent_read(database, monkeypatch, request_read):
    import asyncio
    from unittest.mock import AsyncMock

    from app.tools.video.design import request_asset_processing
    from app.models.schemas import AssetStatus
    from app.pipeline import asset_processing as worker

    owner = await _user(database)
    project = await _project(database, owner)
    waiting, release = asyncio.Event(), asyncio.Event()
    async def cached_file(key):
        waiting.set()
        await release.wait()
        return MEDIA / "music-corporate-16s.wav"

    monkeypatch.setattr(worker, "AsyncSessionLocal", database)
    monkeypatch.setattr("app.tools.video.design.AsyncSessionLocal", database)
    monkeypatch.setattr(worker, "download_to_cache", cached_file)
    activity = AsyncMock()
    monkeypatch.setattr(worker, "_record_reading_activity", activity)
    async with database() as db:
        row = Asset(user_id=owner, project_id=project, type=AssetType.AUDIO, file_url="upload.wav")
        db.add(row)
        await db.commit()
        first = await worker.claim_pending_asset(db)
        assert first[0] == row.id
        processing = asyncio.create_task(worker.process_asset(*first))
        try:
            await asyncio.wait_for(waiting.wait(), 5)
            assert await worker.claim_pending_asset(db) is None
            if request_read:
                await request_asset_processing(owner, {row.id})
        finally:
            release.set()
            await processing
        await db.refresh(row)
        assert row.meta["audio_profile"]["onsets"]
        assert (row.processing_requested_at is not None) == request_read
        assert row.processing_status == AssetStatus.PENDING and row.transcript is None
        activity.assert_not_awaited()
        second = await worker.claim_pending_asset(db)
        if not request_read:
            assert second is None
            return
        assert second[0] == first[0] and second[1] != first[1]
        await worker.process_asset(*first)
        await db.refresh(row)
        assert row.claim_token == second[1]
