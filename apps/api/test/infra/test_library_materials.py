"""Permanent asset ownership, immutable cross-project playback and export."""

import asyncio
import io
import json
from uuid import UUID, uuid4

import pytest
from PIL import Image

from app.chat.service import prepare_chat_turn
from app.config import settings
from app.editing.store import apply_composition_edits
from app.models.schemas import ChatRequest
from app.models.tables import Asset, Message, Project, User
from app.providers import storage
from app.tools.video.export import fixed_export_spec
from app.tools.video.preparation import snapshot_image_asset
from test.support.db_helpers import _project, _user, full_api_client

pytestmark = [pytest.mark.infra, pytest.mark.asyncio]
MATERIALS = "/api/v1/assets/library/materials"


async def test_library_ownership_and_pinned_bytes_after_project_deletion(database, tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}")
    owner, outsider = await _user(database), await _user(database)
    origin, target = await _project(database, owner), await _project(database, owner)
    outsider_project = await _project(database, outsider)
    async with database() as db:
        user, stranger = await db.get(User, owner), await db.get(User, outsider)

    buf = io.BytesIO()
    Image.new("RGB", (12, 8), "red").save(buf, "PNG")
    png = buf.getvalue()
    upload = {"file": ("cover.png", png, "image/png")}
    async with full_api_client(database, user) as client:
        created = await client.post(MATERIALS, files=upload, data={"type": "image"})
        assert created.status_code == 201, created.text
        direct = created.json()
        assert direct["file_url"] == f"{owner}/library/{direct['id']}/cover.png"
        staged = await storage.get_staging_upload_path(owner, str(uuid4()), "cover.png")
        await storage.save(staged, png)
        created = await client.post(f"/api/v1/projects/{origin}/assets/from-staging",
                                    json={"key": staged, "title": "cover.png", "type": "image"})
        assert created.status_code == 201, created.text
        source = created.json()
        assert source["file_url"].startswith(f"{owner}/projects/{origin}/uploads/")
        await storage.delete(staged)
        retried = await client.post(f"/api/v1/projects/{origin}/assets/from-staging",
                                    json={"key": staged, "title": "cover.png", "type": "image"})
        assert retried.json()["id"] == source["id"]
        saved = (await client.post(f"{MATERIALS}/{source['id']}")).json()
        assert saved["project_id"] is None and saved["persona_id"] is None
        assert saved["file_url"].startswith(f"{owner}/library/{saved['id']}/")
        assert (await client.post(f"{MATERIALS}/{source['id']}")).json()["id"] == saved["id"]
        assert {a["id"] for a in (await client.get(MATERIALS)).json()} == {direct["id"], saved["id"]}

    mention = {"type": "asset", "id": saved["id"], "label": "cover.png"}
    async with full_api_client(database, stranger) as client:
        assert (await client.get(MATERIALS)).json() == []
        assert (await client.post(f"{MATERIALS}/{source['id']}")).status_code == 404
        assert (await client.get(f"/api/v1/assets/{saved['id']}/download")).status_code == 404
        response = await client.post("/api/v1/chat", json={
            "project_id": str(outsider_project), "message": "@cover.png", "mentions": [mention],
        })
        assert response.status_code == 404, response.text

    async def freeze(asset_id):
        async with database.begin() as db:
            asset = await db.get(Asset, UUID(asset_id))
            return await snapshot_image_asset(db, asset, owner_id=owner)

    library, replay, local = await asyncio.gather(freeze(saved["id"]), freeze(saved["id"]), freeze(source["id"]))
    assert library.id == replay.id and library.digest == local.digest
    assert library.storage_key != local.storage_key
    async with database() as db:
        admitted = await prepare_chat_turn(db, owner, ChatRequest(
            project_id=target, message="Use @cover.png", mentions=[mention],
        ))
        opening_id = admitted.user_message.id
        # Both placements have identical pixels but distinct permanent provenance.
        content = {"settings": {"width": 320, "height": 180},
                   "scenes": [{"scene_id": "opening", "range": {"start": 0, "end": 90000}}],
                   "timeline": {"tracks": [{"track_id": "visual", "kind": "visual", "role": "main",
                       "order": 0, "clips": [
                           {"clip_id": f"clip_{i}", "scene_id": "opening",
                            "range": {"start": i * 45000, "end": (i + 1) * 45000},
                            "source": {"snapshot_id": str(snap.id), "snapshot_digest": snap.digest},
                            "object": {"kind": "image", "object_id": f"image_{i}",
                                       "layout": {"x": 0, "y": 0, "width": 320, "height": 180}}}
                           for i, snap in enumerate((library, local))
                       ]}]}}
        work, version, _ = await apply_composition_edits(
            db, owner_id=owner, origin_project_id=target, content=content, name="Reuse"
        )

    origin_export = f"exports/{owner}/{origin}/{uuid4()}.mp4"
    target_export = f"exports/{owner}/{target}/{uuid4()}.mp4"
    await storage.save(origin_export, b"origin")
    await storage.save(target_export, b"target")
    async with full_api_client(database, user) as client:
        assert (await client.delete(f"/api/v1/projects/{origin}")).status_code == 204
        for snap in (library, local):
            response = await client.get(f"/api/v1/projects/{target}/image/{snap.id}/preview")
            assert response.status_code == 200 and response.json()["digest"] == snap.digest
            assert await storage.read(snap.storage_key) == png
        assert await storage.read(saved["file_url"]) == png
        assert not await storage.exists(source["file_url"]) and not await storage.exists(origin_export)
        assert await storage.exists(target_export)
    async with database() as db:
        assert (await db.get(Message, opening_id)).mentions == [ChatRequest(
            project_id=target, message="x", mentions=[mention]
        ).mentions[0].model_dump(mode="json")]
        spec, missing = await fixed_export_spec(db, await db.get(Project, target), work, version)
        assert not missing
        for snap in (library, local):
            assert snap.storage_key in json.dumps(spec)
