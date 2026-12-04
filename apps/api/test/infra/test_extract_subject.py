"""Project authorization, immutable library publication, and media-job replay."""

import asyncio
import hashlib
import io
from types import SimpleNamespace
from uuid import UUID

import pytest
from PIL import Image
from sqlalchemy import func, select

from app.chat import editor_media, service
from app.chat.editor import ExtractSubjectArgs, InsertVisualArgs, edit_clip
from app.config import settings
from app.editing.store import content_of
from app.chat.turn_projection import conversation_turns
from app.models.tables import (
    Asset,
    CompositionVersion,
    Conversation,
    CreditTransaction,
    MediaJob,
    Message,
    Project,
    SourceSnapshot,
)
from app.pipeline import media_jobs, subject_matting
from app.providers import storage
from test.support.db_helpers import _create, _project, _snapshots, _user


async def test_foreground_job_admission_publication_stop_and_replay(
    database, monkeypatch, tmp_path
):
    monkeypatch.setattr(editor_media, "AsyncSessionLocal", database)
    monkeypatch.setattr(media_jobs, "AsyncSessionLocal", database)
    monkeypatch.setattr("app.models.database.AsyncSessionLocal", database)
    monkeypatch.setattr(settings, "s3_endpoint_url", tmp_path.as_uri().replace("file:", "local:"))
    monkeypatch.setattr(storage, "SOURCE_CACHE_DIR", tmp_path / "cache")
    owner = await _user(database)
    project_id = await _project(database, owner)
    await _snapshots(database, owner)
    other_owner = await _user(database)
    foreign_project = await _project(database, other_owner)
    comp, version, _ = await _create(database, owner, project_id)
    buf = io.BytesIO()
    Image.new("RGB", (32, 32), "red").save(buf, "PNG")
    source = buf.getvalue()
    key = f"{owner}/projects/{project_id}/portrait.png"
    await storage.save(key, source, "image/png")
    async with database() as db:
        project = await db.get(Project, project_id)
        convo = Conversation(user_id=owner, project_id=project_id)
        parent = SourceSnapshot(
            owner_id=owner,
            origin_project_id=project_id,
            kind="image",
            storage_key=key,
            digest=hashlib.sha256(source).hexdigest(),
            meta={},
        )
        foreign = SourceSnapshot(
            owner_id=other_owner,
            origin_project_id=foreign_project,
            kind="image",
            storage_key=key,
            digest=parent.digest,
        )
        db.add_all([convo, parent, foreign])
        await db.commit()
        opening = await service._create_message(db, convo.id, "user", "Extract the speaker")
        opening.turn_state = "in_flight"
        await db.commit()
    base = dict(
        composition_id=str(comp.id),
        composition_version_id=str(version.id),
        content_digest=version.content_digest,
    )
    turn = SimpleNamespace(
        project=project,
        user_id=owner,
        turn_id=opening.id,
        conversation_id=convo.id,
        _video_base_ref=base,
    )

    def submit(args, call):
        return editor_media.submit_editor_media(turn, "extract_subject", args, comp, version, call)

    with pytest.raises(ValueError, match="exactly one"):
        ExtractSubjectArgs(source_id=parent.id, clip_id="clp_bg")
    with pytest.raises(ValueError, match="accessible"):
        await submit(ExtractSubjectArgs(source_id=foreign.id), "unavailable")
    with pytest.raises(ValueError, match="saved image or video"):
        await submit(ExtractSubjectArgs(clip_id="clp_title"), "nonvisual")

    args = ExtractSubjectArgs(source_id=parent.id)
    first, replay = await asyncio.gather(submit(args, "portrait"), submit(args, "portrait"))
    assert first.id == replay.id
    async with database() as db:
        job_id, token = await media_jobs.claim_media(db, "extract_subject")

    def render(source_file, output, model, stopped):
        assert source_file.read_bytes() == source and not stopped()
        Image.new("RGBA", (32, 32), (255, 0, 0, 128)).save(output)
        return 32, 32, None

    monkeypatch.setattr(subject_matting, "render_foreground", render)
    await media_jobs.execute_media(job_id, token)
    await media_jobs.execute_media(job_id, token)
    receipt = await submit(args, "portrait")
    facts = receipt.intent["media_result"]
    assert facts["status"] == "available", facts
    assert facts["charged_credits"] == facts["reserved_credits"] == 0
    async with database() as db:
        view, = await conversation_turns(db, convo.id)
    call = next(call for item in view["work"]["items"] for call in item["calls"] if call["id"] == str(receipt.id))
    assert call["receipt"] == {"status": "available", "role": "foreground", "charged_credits": 0, "reserved_credits": 0}
    assert not facts["added_to_composition"]
    async with database() as db:
        fixed = await db.get(SourceSnapshot, UUID(facts["snapshot_id"]))
        asset = await db.get(Asset, fixed.asset_id)
        assert asset.project_id is None and asset.file_url == fixed.storage_key
        assert fixed.storage_key.startswith(storage.library_dir(owner, asset.id) + "/")
        assert fixed.meta["origin"]["parent_snapshot_id"] == str(parent.id)
        assert fixed.digest == hashlib.sha256(await storage.read(asset.file_url)).hexdigest()
        placed = await edit_clip(
            db,
            project=project,
            opening_id=opening.id,
            conversation_id=convo.id,
            name="insert_visual",
            args=InsertVisualArgs(source_id=fixed.id, start_seconds=0, end_seconds=1),
            call_id="layer",
            base=base,
            inspected_version=str(version.id),
        )
        assert placed["version_id"] != str(version.id)
        current = await db.get(CompositionVersion, UUID(placed["version_id"]))
        clip = next(
            c
            for t in content_of(current).timeline.tracks
            for c in t.clips
            if c.source and c.source.snapshot_id == fixed.id
        )
    turn._video_base_ref = {**base, "content_digest": current.content_digest}
    stopped = await editor_media.submit_editor_media(
        turn, "extract_subject", ExtractSubjectArgs(clip_id=clip.clip_id), comp, current, "stop"
    )
    async with database() as db:
        stopped_id, stale = await media_jobs.claim_media(db, "extract_subject")
        assert (await db.get(MediaJob, stopped_id)).request == {
            "parent_snapshot_id": str(fixed.id),
            "digest": fixed.digest,
        }
        await media_jobs.cancel_media(db, project, stopped_id)
        await db.commit()
    await media_jobs.execute_media(stopped_id, stale)
    async with database() as db:
        assert (await db.get(Message, stopped.id)).intent["media_result"]["status"] == "cancelled"
        assert await db.scalar(select(func.count()).select_from(Asset)) == 1
        assert await db.scalar(select(func.count()).select_from(MediaJob)) == 2
        assert not await db.scalar(
            select(CreditTransaction.id).where(
                CreditTransaction.kind.in_(("hold", "capture", "release"))
            )
        )
