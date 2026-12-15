"""Paid shot revisions, per-shot wallet settlement and replay through the Chat API."""
import asyncio
from uuid import UUID

import pytest
from sqlalchemy import func, select

from app.config import settings
from app.models.tables import Asset, CreditTransaction, MediaJob, Message, SourceSnapshot, User
from app.pipeline import media_jobs
from app.providers.llm.minimax import minimax_client
from app.providers import storage
from test.support.media_helpers import encode_mp4
from test.support.chat_http import scripted_chat, tool
from test.support.db_helpers import _create, _project, _snapshots, _user, full_api_client

pytestmark = pytest.mark.chat_origin


def shot(subject, camera="Locked off"):
    return {"subject": subject, "style": "Travel documentary", "framing": "Wide street view",
            "lighting": "Overcast daylight", "material": "Rain on asphalt", "camera": camera}


@pytest.mark.asyncio
async def test_revise_then_authorize_two_shots_and_settle_each_once(database, monkeypatch, tmp_path):
    owner = await _user(database, settings={"confirm_execution": "ask", "confirm_credits": "ask"})
    project = await _project(database, owner, language="en")
    other_project = await _project(database, owner, language="en")
    monkeypatch.setattr(settings, "s3_endpoint_url", tmp_path.as_uri().replace("file:", "local:"))
    first = shot("Hong Kong waterfront")
    revised = shot("Hong Kong waterfront", "Slow push toward the ferry")
    second = shot("Presenter greets viewers")
    llm, frames = await scripted_chat(database, monkeypatch, owner, project, "Make two travel clips.", [
        tool("record_creative_decision", {"kind": "operation", "operation": "generate_video", "quote": "Make two travel clips."}),
        tool("generate_video", {"shots": [first, second]}),
        tool("generate_video", {"shots": [revised, second]}),
        tool("answer", {}, "The ferry shot is ready. The presenter shot failed."),
    ])
    question = frames[-1][1]["turn"]["active_dock"]
    assert "2 shots" in question["question"]["question"]
    assert question["question"]["allow_freeform"]
    async with database() as db:
        user = await db.get(User, owner)
        assert not await db.scalar(select(MediaJob.id))

    # Exercise the real worker and storage adapter with reproducible video bytes.
    video_file = encode_mp4(tmp_path / "clip.mp4", width=64, height=48, frames=10, fps=2)
    submitted = []

    async def submit(params, frames):
        submitted.append(params["prompt"])
        return "ferry" if params["direction"]["subject"] == revised["subject"] else "presenter"

    async def query(task_id):
        if task_id == "presenter":
            return {"id": task_id, "status": "failed"}
        return {"id": task_id, "model": settings.minimax_video_model, "resolution": "768P",
                "status": "succeeded", "usage": {"output_seconds": 5}, "content": {"url": "clip"}}

    async def download(url):
        assert url == "clip"
        return video_file.read_bytes()

    monkeypatch.setattr(minimax_client, "submit_video", submit)
    monkeypatch.setattr(minimax_client, "query_video", query)
    monkeypatch.setattr(minimax_client, "download_video", download)

    async def worker():
        async with asyncio.timeout(15):
            claims = []
            while len(claims) < 2:
                async with database() as db:
                    claim = await media_jobs.claim_media(db, "generate_video")
                if claim:
                    claims.append(claim)
                else:
                    await asyncio.sleep(.03)
            await asyncio.gather(*(media_jobs.execute_media(*claim) for claim in claims))

    async with full_api_client(database, user) as client:
        def path(row):
            return f"/api/v1/chat/messages/{row['id']}/answer"
        from app.chat.editor_recovery import editor_lock_key

        original_generate = llm.generate_with_tools

        async def check_revision_ownership(**kwargs):
            async with database() as recovering_worker:
                key = editor_lock_key(UUID(frames[-1][1]["turn_id"]))
                assert not await recovering_worker.scalar(select(func.pg_try_advisory_xact_lock(key)))
            return await original_generate(**kwargs)

        with monkeypatch.context() as patch:
            patch.setattr(llm, "generate_with_tools", check_revision_ownership)
            changed = await client.post(path(question), json={"kind": "freeform", "text": "Push toward the ferry."})
        assert changed.status_code == 200, changed.text
        replacement = changed.json()["turn"]["active_dock"]
        assert revised["camera"] in replacement["question"]["question"]
        assert "Push toward the ferry." in str(llm.calls[2]["messages"])
        assert not submitted
        async with database() as db:
            assert not await db.scalar(select(MediaJob.id))
            assert not await db.scalar(select(CreditTransaction.id).where(CreditTransaction.kind == "hold"))
        response, _ = await asyncio.gather(client.post(path(replacement), json={"kind": "option", "option_id": "approve"}), worker())
        assert response.status_code == 200, response.text
        again = await client.post(path(replacement), json={"kind": "option", "option_id": "approve"})
        assert again.status_code == 409
        assert len(submitted) == 2
        assert any(revised["camera"] in prompt for prompt in submitted)
        async with database() as db:
            asset = (await db.scalars(select(Asset))).one()
            assert asset.project_id is None and asset.user_id == owner
            assert asset.meta["camera"] == revised["camera"] and asset.meta["model"] == settings.minimax_video_model
            assert asset.file_url.startswith(f"{owner}/library/{asset.id}/")
            assert await storage.read(asset.file_url) == video_file.read_bytes()
            snapshot = (await db.scalars(select(SourceSnapshot).where(SourceSnapshot.asset_id == asset.id))).one()
            jobs = list(await db.scalars(select(MediaJob).order_by(MediaJob.created_at, MediaJob.id)))
            assert {job.status for job in jobs} == {"succeeded", "failed"}
            for job in jobs:
                facts = (await db.get(Message, job.receipt_id)).intent["media_result"]
                assert facts["reserved_credits"] == 0
                assert facts["charged_credits"] == (job.authorized_credits if job.status == "succeeded" else 0)
            assert await db.scalar(select(func.count()).select_from(CreditTransaction).where(CreditTransaction.kind == "capture")) == 1
            history = await client.get(f"/api/v1/chat/conversations/{frames[-1][1]['conversation_id']}")
            assert sum(entry["block"]["kind"] == "video_preview" for turn in history.json()["turns"] for entry in (turn.get("delivery") or {}).get("blocks", [])) == 1
        preview = await client.get(f"/api/v1/projects/{other_project}/video/{snapshot.id}/preview")
        assert preview.status_code == 200 and preview.json()["digest"] == snapshot.digest
        materials = await client.get("/api/v1/assets/library/materials")
        item = next(row for row in materials.json() if row["id"] == str(asset.id))
        assert (item["title"], item["type"], item["source_kind"]) == (asset.title, "video", "asset")
    # A new work starts through configure_timeline before insert_visual is available.
    from app.models.tables import Composition, CompositionVersion

    draft_project = await _project(database, owner, language="en")
    await scripted_chat(database, monkeypatch, owner, draft_project, "Insert this saved ferry clip.", [
        tool("record_creative_decision", {"kind": "operation", "operation": "insert_visual", "quote": "Insert this saved ferry clip."}),
        tool("prepare_video_materials", {"material_asset_ids": [str(asset.id)]}),
        tool("insert_visual", {"source_id": str(snapshot.id), "source_start_seconds":0,"source_end_seconds":5,
                               "start_seconds":0,"end_seconds":5,"layout_preset":"fullscreen"}),
        tool("answer", {}, "Saved the ferry draft."),
    ], mentions=[{"type": "asset", "id": str(asset.id), "label": asset.title}])
    async with database() as db:
        draft = await db.scalar(select(CompositionVersion).join(
            Composition, Composition.current_version_id == CompositionVersion.id,
        ).where(Composition.origin_project_id == draft_project))
        assert draft and any(source["snapshot_id"] == str(snapshot.id) for source in draft.sources)
    await _snapshots(database, owner)
    composition, original, _ = await _create(database, owner, other_project)
    llm, new_frames = await scripted_chat(database, monkeypatch, owner, other_project, "Insert the selected shot.", [
        tool("insert_visual", {"asset_id": str(asset.id), "start_seconds": 0, "end_seconds": 2,
                              "layout_preset": "fullscreen", "source_start_seconds": 0, "source_end_seconds": 2}),
        tool("answer", {}, "Inserted the ferry shot."),
    ], mentions=[{"type": "asset", "id": str(asset.id), "label": asset.title}])
    assert new_frames[-1][1]["conversation_id"] != frames[-1][1]["conversation_id"]
    assert revised["camera"] in str(llm.calls[0]["messages"])
    from app.editing.store import get_video_version

    async with database() as db:
        _, updated = await get_video_version(db, owner_id=owner, composition_id=composition.id)
        assert updated.base_version_id == original.id
        assert any(source["snapshot_id"] == str(snapshot.id) for source in updated.sources)
        assert await db.scalar(select(func.count()).select_from(MediaJob)) == 2


@pytest.mark.asyncio
async def test_first_message_can_cut_a_mounted_video_after_source_project_deletion(database, monkeypatch, tmp_path):
    from app.models.tables import Composition, CompositionVersion

    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}")
    owner = await _user(database)
    old = await _project(database, owner, language="en")
    new = await _project(database, owner, language="en")
    async with database() as db:
        user = await db.get(User, owner)
    mp4 = encode_mp4(tmp_path / "coast.mp4", width=320, height=180, fps=30, frames=90)
    async with full_api_client(database, user) as client:
        upload = await client.post(f"/api/v1/projects/{old}/assets/upload", data={"type": "video"},
                                   files={"file": ("coast.mp4", mp4.read_bytes(), "video/mp4")})
        assert upload.status_code == 201, upload.text
        mounted = await client.post(f"/api/v1/projects/{new}/assets/from-existing",
                                    json={"source_kind": "asset", "source_id": upload.json()["id"]})
        assert mounted.status_code == 201, mounted.text
        assert (await client.delete(f"/api/v1/projects/{old}")).status_code == 204
    asset_id = mounted.json()["id"]
    async with database() as db:
        snapshot_id = await db.scalar(select(SourceSnapshot.id).where(SourceSnapshot.asset_id == UUID(asset_id)))
    prompt = "Insert the first two seconds of @coast.mp4."
    llm, _ = await scripted_chat(database, monkeypatch, owner, new, prompt, [
        tool("record_creative_decision", {"kind": "operation", "operation": "insert_visual", "quote": prompt}),
        tool("prepare_video_materials", {"material_asset_ids": [asset_id]}),
        tool("insert_visual", {"source_id": str(snapshot_id), "source_start_seconds": 0, "source_end_seconds": 2,
                               "start_seconds": 0, "end_seconds": 2, "layout_preset": "fullscreen"}),
        tool("answer", {}, "Inserted the opening shot."),
    ], first_message=True, attachments=[{"type": "video", "id": asset_id, "name": "coast.mp4"}],
       mentions=[{"type": "asset", "id": asset_id, "label": "coast.mp4"}])
    assert asset_id in str(llm.calls[0]["messages"])
    async with database() as db:
        draft = await db.scalar(select(CompositionVersion).join(
            Composition, Composition.current_version_id == CompositionVersion.id,
        ).where(Composition.origin_project_id == new))
        assert draft and any(source["snapshot_id"] == str(snapshot_id) for source in draft.sources)


@pytest.mark.asyncio
async def test_reference_from_another_owner_rejected_before_quote(database, monkeypatch):
    owner, outsider = await _user(database), await _user(database)
    project = await _project(database, owner, language="en")
    async with database() as db:
        frame = SourceSnapshot(owner_id=outsider, kind="image", digest="b"*64, storage_key="private")
        db.add(frame)
        await db.commit()
    llm, _ = await scripted_chat(database, monkeypatch, owner, project, "Animate this first frame.", [
        tool("record_creative_decision", {"kind": "operation", "operation": "generate_video", "quote": "Animate this first frame."}),
        tool("generate_video", {"shots": [{**shot("Ferry"), "first_frame_id": str(frame.id)}]}),
        tool("answer", {}, "Please choose an image from your library."),
    ])
    assert "Select a reference image" in str(llm.calls[2]["messages"])
    async with database() as db:
        assert not await db.scalar(select(Message.id).where(Message.intent.has_key("media_permission")))
        assert not await db.scalar(select(MediaJob.id))
