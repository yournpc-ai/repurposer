"""Exercise the owner and public-rights boundaries through the mounted HTTP API."""

import hashlib
import io
import json
import wave
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select

from app.config import settings
from app.editing.schemas import CompositionContent
from app.editing.store import apply_composition_edits, snapshot_facts
from app.editing.video_spec import compile_video_spec
from app.models.schemas import RenderStatus
from app.models.tables import Asset, Output, SkillVersion, SourceSnapshot, User
from app.providers import storage
from test.support.db_helpers import _project, _user, full_api_client

ROUTE = "/api/v1/skills/templatize"


async def _seed_version(database, *, voice=False):
    owner_id = await _user(database)
    project_id = await _project(database, owner_id)
    layout = {"x": 0, "y": 0, "width": 320, "height": 180}
    window = {"start": 0, "end": 18001}  # One tick after the six-frame boundary.
    fixture = Path(__file__).parents[1] / "fixtures/video_project/media/pricing-talk-source.mp4"
    objects = [("footage", "video", "main", fixture.read_bytes())]
    if voice:
        recording = io.BytesIO()
        with wave.open(recording, "wb") as wav:
            wav.setparams((1, 2, 48000, 0, "NONE", ""))
            wav.writeframes(bytes(19200))
        objects.append(("voice", "audio", "dialogue", recording.getvalue()))

    tracks, sources = [], []
    async with database() as db:
        for clip_id, kind, role, data in objects:
            key = f"{owner_id}/uploads/projects/{project_id}/{clip_id}"
            asset = Asset(user_id=owner_id, project_id=project_id, type=kind, file_url=key)
            db.add(asset)
            await db.flush()
            digest = hashlib.sha256(data).hexdigest()
            snap = SourceSnapshot(
                id=uuid4(),
                asset_id=asset.id,
                owner_id=owner_id,
                origin_project_id=project_id,
                kind=kind,
                storage_key=key,
                digest=digest,
                duration_ticks=90000,
                meta={
                    "width": 320,
                    "height": 180,
                    "content_type": "video/mp4" if kind == "video" else "audio/wav",
                },
            )
            db.add(snap)
            await storage.save(key, data, content_type=snap.meta["content_type"])
            binding = {"snapshot_id": snap.id, "snapshot_digest": digest}
            sources.append(binding)
            tracks.append(
                {
                    "track_id": "trk_" + clip_id,
                    "role": role,
                    "order": 0,
                    "kind": "visual" if kind == "video" else "audio",
                    "clips": [
                        {
                            "clip_id": clip_id,
                            "range": window,
                            "scene_id": "scene",
                            "source": {**binding, "source_range": window},
                            "object": {
                                "object_id": "obj_" + clip_id,
                                "kind": kind,
                                **({"layout": layout} if kind == "video" else {}),
                            },
                        }
                    ],
                }
            )
        await db.flush()
        content = CompositionContent(
            settings={"width": 320, "height": 180},
            sources=sources,
            scenes=[{"scene_id": "scene", "range": window, "intent": "confidential client brief"}],
            timeline={"tracks": tracks},
        )
        comp, version, _ = await apply_composition_edits(
            db,
            owner_id=owner_id,
            origin_project_id=project_id,
            name="private source",
            content=content.model_dump(mode="json"),
        )
        if not voice:
            # These exact-version render fields exist in Zod before the Python authoring schema.
            spec = compile_video_spec(
                content,
                await snapshot_facts(db, {s["snapshot_id"] for s in sources}),
                composition_id=comp.id,
                version_id=version.id,
                content_digest=version.content_digest,
            )
            spec["tracks"][0]["clips"][0]["source_time_curve"] = [
                {"out_frame": 0, "source_ticks": 0, "easing": "ease_in"},
                {"out_frame": 6, "source_ticks": 18000},
            ]
            db.add(
                Output(
                    project_id=project_id,
                    type="video",
                    work_id=comp.id,
                    composition_id=comp.id,
                    composition_version_id=version.id,
                    payload={"composition_digest": version.content_digest},
                    render_status=RenderStatus.COMPLETED,
                    files={"video": "test/completed.mp4"},
                    render_spec=spec,
                )
            )
            await db.commit()
        return await db.get(User, owner_id), version.id, asset.id


@pytest.fixture(autouse=True)
def local_media(monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}")
    monkeypatch.setattr(settings, "s3_public_url", "http://media.test")


@pytest.mark.asyncio
async def test_save_owner_isolation_and_immutable_readback(database):
    owner, version_id, _ = await _seed_version(database)
    foreign_id = await _user(database)
    async with database() as db:
        other = await db.get(User, foreign_id)
    body = {"composition_version_id": str(version_id), "save": True, "publish_ready_check": True}
    async with full_api_client(database, other) as client:
        assert (await client.post(ROUTE, json=body)).status_code == 404
    async with full_api_client(database, owner) as client:
        response = await client.post(ROUTE, json=body)
        assert response.status_code == 200, response.text
        result = response.json()
        assert result["public_eligible"] and result["blocking_issues"] == []
        assert result["blueprint"]["slots"][0]["kind"] == "video"
        timing = result["blueprint"]["edit_timing"]
        expected_range = {"start": 0, "end": 18001}
        assert timing["scenes"] == [{"scene_id": "scene", "range": expected_range}]
        timing_clip = timing["tracks"][0]["clips"][0]
        assert timing_clip["range"] == timing_clip["source_range"] == expected_range
        clip = result["demo_video_spec"]["tracks"][0]["clips"][0]
        assert clip["object"]["muted"] and clip["source_time_curve"][0]["easing"] == "ease_in"
        assert (
            "confidential client brief" not in response.text
            and "/uploads/projects/" not in response.text
        )
        repeat = await client.post(ROUTE, json=body)
        assert (
            repeat.status_code == 200
            and repeat.json()["skill_version_id"] == result["skill_version_id"]
        )

    async with database() as db:
        saved = await db.get(SkillVersion, UUID(result["skill_version_id"]))
        refs = {ref["path"]: json.loads(ref["text"]) for ref in saved.references}
        assert refs["references/blueprint.json"] == result["blueprint"]
        pinned = refs["references/demo_video_spec.json"]["tracks"][0]["clips"][0]
        assert pinned["source_time_curve"] == clip["source_time_curve"]
        assert pinned["source"]["digest"] == clip["source"]["digest"]
        for asset in result["assets"]:
            data = await storage.read(asset["storage_key"])
            assert len(data) == asset["byte_size"]
            assert hashlib.sha256(data).hexdigest() == asset["sha256"]
        assert saved.owner_id == owner.id
        assert await db.scalar(select(func.count()).select_from(SkillVersion)) == 1


@pytest.mark.asyncio
async def test_private_voice_blocks_publish_before_saving(database):
    owner, version_id, asset_id = await _seed_version(database, voice=True)
    async with full_api_client(database, owner) as client:
        body = {"composition_version_id": str(version_id), "save": True}
        response = await client.post(ROUTE, json=body)
        assert response.status_code == 422, response.text
        detail = response.json()["detail"]
        assert detail["public_eligible"] is False
        issue = next(item for item in detail["blocking_issues"] if item["clip_id"] == "voice")
        assert issue["asset_id"] == str(asset_id) and issue["category"] and issue["reason"]
        bypass = await client.post(ROUTE, json={**body, "publish_ready_check": False})
        assert bypass.status_code == 422 and bypass.json()["detail"] == detail
        report = await client.post(
            ROUTE, json={**body, "publish_ready_check": False, "save": False}
        )
        assert report.status_code == 200 and not report.json()["public_eligible"]
        assert report.json()["blocking_issues"] == detail["blocking_issues"]
    async with database() as db:
        assert await db.scalar(select(func.count()).select_from(SkillVersion)) == 0
