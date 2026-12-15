"""Permanent asset ownership, immutable cross-project playback and export."""

import asyncio
import io
import json
import wave
from uuid import UUID, uuid4

import pytest
from PIL import Image
from sqlalchemy import select

from app.chat.service import prepare_chat_turn
from app.config import settings
from app.editing.store import apply_composition_edits
from app.models.schemas import AssetType, ChatRequest, RenderStatus
from app.models.tables import Asset, Message, Output, Persona, Project, SourceSnapshot, User
from app.providers import storage
from app.tools.video.export import fixed_export_spec
from app.tools.video.preparation import snapshot_image_asset
from test.support.db_helpers import _create, _project, _snapshots, _user, full_api_client
from test.support.media_helpers import encode_mp4

pytestmark = [pytest.mark.infra, pytest.mark.asyncio]
MATERIALS = "/api/v1/assets/library/materials"


async def test_from_existing_owned_media_and_delivered_mp4_survive_source_deletion(database, tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}")
    owner, outsider = await _user(database), await _user(database)
    origin, target = await _project(database, owner, "Original"), await _project(database, owner)
    foreign = await _project(database, outsider)
    await _snapshots(database, owner, origin)
    work, version, _ = await _create(database, owner, origin)
    ref = {"composition_id": str(work.id), "composition_version_id": str(version.id),
           "content_digest": version.content_digest}
    oid = uuid4()
    video = encode_mp4(tmp_path / "cut.mp4", width=64, height=48, frames=30, fps=30).read_bytes()
    export_key = f"{storage.export_root()}{owner}/{origin}/{oid}.mp4"
    await storage.save(export_key, video)
    poster = f"{owner}/projects/{origin}/outputs/poster.jpg"
    buf = io.BytesIO()
    Image.new("RGB", (20, 12), "blue").save(buf, "PNG")
    image_key = await storage.get_upload_path(origin, owner, "photo.png")
    await storage.save(image_key, buf.getvalue())
    async with database.begin() as db:
        user, stranger = await db.get(User, owner), await db.get(User, outsider)
        source = Asset(user_id=owner, project_id=origin, type=AssetType.IMAGE, title="Scene",
                       file_url=image_key, meta={"origin": {"kind": "web_capture"}, "old_path": image_key})
        output = Output(id=oid, project_id=origin, type="video", composition_id=work.id,
                        composition_version_id=version.id, render_status=RenderStatus.COMPLETED,
                        payload={"composition_digest": version.content_digest, "duration_seconds": 1},
                        render_spec={"family": "video", "provenance": ref},
                        files={"video": export_key, "poster": poster})
        db.add_all([source, output])
        for meta in ({"reference_role": "showcase_reference"},
                     *({"origin": {"kind": kind}} for kind in ("extract_subject", "proposal_frame", "extract_frame"))):
            db.add(Asset(user_id=owner, project_id=origin, type=AssetType.IMAGE, file_url=image_key, meta=meta))

    url = f"/api/v1/projects/{target}/assets/from-existing"
    other_url = f"/api/v1/projects/{foreign}/assets/from-existing"
    sources = [{"source_kind": "asset", "source_id": str(source.id)}, {"source_kind": "output", "source_id": str(oid)}]
    async with full_api_client(database, stranger) as client:
        for data in sources:
            assert (await client.post(other_url, json=data)).status_code == 404
        assert (await client.get(MATERIALS)).json() == []
    async with full_api_client(database, user) as client:
        assert (await client.post(other_url, json=sources[0])).status_code == 404
        gallery = (await client.get("/api/v1/assets/library")).json()
        assert [row["id"] for row in gallery["uploads"]] == [str(source.id)]
        assert gallery["uploads"][0]["thumbnail_url"] == storage.public_url(image_key)
        assert gallery["exports"][0]["poster_url"] == storage.public_url(poster)
        candidates = (await client.get(MATERIALS)).json()
        assert len(candidates) == 2 and all(row["project_title"] == "Original" for row in candidates)
        assert {row["source_kind"]: row["thumbnail_url"] for row in candidates} == {
            "asset": storage.public_url(image_key), "output": storage.public_url(poster),
        }
        assert next(row for row in candidates if row["source_kind"] == "output")["duration_seconds"] == 1
        attached = []
        for data, dims in zip(sources, [(20, 12), (64, 48)], strict=True):
            response, retry = await asyncio.gather(client.post(url, json=data), client.post(url, json=data))
            assert response.status_code == retry.status_code == 201, response.text
            item = response.json()
            assert item["id"] == retry.json()["id"] != data["source_id"]
            assert (item["width"], item["height"]) == dims
            assert item["file_url"].startswith(f"{owner}/projects/{target}/uploads/")
            same = await client.post(url, json={"source_kind": "asset", "source_id": item["id"]})
            assert same.status_code == 201 and same.json()["id"] == item["id"]
            attached.append(item)
        assert {row["id"] for row in (await client.get(MATERIALS)).json()} == {str(source.id), str(oid)}
        assert (await client.delete(f"/api/v1/projects/{origin}")).status_code == 204
        assert not await storage.exists(export_key) and not await storage.exists(image_key)
        assert {row["id"] for row in (await client.get(MATERIALS)).json()} == {a["id"] for a in attached}
    async with database() as db:
        for item, media in zip(attached, [buf.getvalue(), video], strict=True):
            asset = await db.get(Asset, UUID(item["id"]))
            assert asset.project_id == target and "old_path" not in asset.meta
            snap = (await db.scalars(select(SourceSnapshot).where(SourceSnapshot.asset_id == asset.id))).one()
            assert snap.origin_project_id == target and snap.kind == item["type"]
            assert snap.storage_key.startswith(f"{owner}/projects/{target}/snapshots/")
            assert await storage.read(asset.file_url) == await storage.read(snap.storage_key) == media
        opening = await prepare_chat_turn(db, owner, ChatRequest(
            project_id=target, message="Cut these together",
            attachments=[{"id": item["id"], "type": item["type"], "name": item["title"]} for item in attached],
            mentions=[{"type": "asset", "id": attached[1]["id"], "label": "Original"}],
        ))
        assert opening.user_message.mentions[0]["id"] == attached[1]["id"]


async def test_from_existing_rejects_forged_keys_and_unreadable_media(database, tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}")
    owner, other = await _user(database), await _user(database)
    old, new = await _project(database, owner), await _project(database, owner)
    other_key = storage.library_key(other, uuid4(), "private.png")
    bad_key = await storage.get_upload_path(old, owner, "bad.png")
    await storage.save(other_key, b"private")
    await storage.save(bad_key, b"not a PNG")
    async with database.begin() as db:
        user = await db.get(User, owner)
        invalid = [Asset(user_id=owner, project_id=old, type=AssetType.IMAGE, file_url=key)
                   for key in (other_key, " ", f"{owner}/projects/{old}/uploads/missing.png", bad_key)]
        db.add_all(invalid)
    async with full_api_client(database, user) as client:
        url = f"/api/v1/projects/{new}/assets/from-existing"
        for row, status in zip(invalid, (404, 404, 404, 422), strict=True):
            response = await client.post(url, json={"source_kind": "asset", "source_id": str(row.id)})
            assert response.status_code == status, response.text
    async with database() as db:
        assert not await db.scalar(select(Asset.id).where(Asset.project_id == new))
    assert await storage.read(other_key) == b"private"
    assert not list((tmp_path / storage.get_project_upload_dir(new, owner)).glob("*"))


async def test_library_explicit_save_promotes_an_internal_frame(database, tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}")
    owner = await _user(database)
    project = await _project(database, owner)
    key = await storage.get_upload_path(project, owner, "frame.png")
    await storage.save(key, b"frame")
    async with database.begin() as db:
        user = await db.get(User, owner)
        frame = Asset(user_id=owner, project_id=project, type=AssetType.IMAGE, file_url=key,
                      meta={"origin": {"kind": "extract_frame"}})
        db.add(frame)
    async with full_api_client(database, user) as client:
        assert (await client.get(MATERIALS)).json() == []
        saved = (await client.post(f"{MATERIALS}/{frame.id}")).json()
        assert [row["id"] for row in (await client.get(MATERIALS)).json()] == [saved["id"]]
        assert [row["id"] for row in (await client.get("/api/v1/assets/library")).json()["uploads"]] == [saved["id"]]


async def test_library_delete_excludes_other_owners_projects_and_personas(database, tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}")
    owner, outsider = await _user(database), await _user(database)
    project = await _project(database, owner)
    async with database.begin() as db:
        user, stranger = await db.get(User, owner), await db.get(User, outsider)
        persona = Persona(user_id=owner, name="Voice")
        db.add(persona)
        await db.flush()
        personal = Asset(user_id=owner, persona_id=persona.id, type=AssetType.VOICE_SAMPLE)
        local = Asset(user_id=owner, project_id=project, type=AssetType.AUDIO)
        db.add_all([personal, local])
    buf = io.BytesIO()
    with wave.open(buf, "wb") as audio:
        audio.setparams((1, 2, 16000, 16000, "NONE", ""))
        audio.writeframes(b"\0\0" * 16000)
    async with full_api_client(database, user) as client:
        upload = await client.post(MATERIALS, files={"file": ("tone.wav", buf.getvalue(), "audio/wav")},
                                   data={"type": "audio"})
        item = upload.json()
        path = f"{MATERIALS}/{item['id']}"
        assert (await client.delete(f"{MATERIALS}/{personal.id}")).status_code == 404
        assert (await client.delete(f"{MATERIALS}/{local.id}")).status_code == 404
    async with full_api_client(database, stranger) as client:
        assert (await client.delete(path)).status_code == 404
        assert await storage.exists(item["file_url"])
    async with full_api_client(database, user) as client:
        imported = await client.post(f"/api/v1/projects/{project}/assets/from-existing",
                                     json={"source_kind": "asset", "source_id": item["id"]})
        assert imported.status_code == 201, imported.text
        assert imported.json()["duration_seconds"] == 1
        assert (await client.delete(path)).status_code == 204
        assert not await storage.exists(item["file_url"])
        assert await storage.read(imported.json()["file_url"]) == buf.getvalue()
        assert (await client.delete(path)).status_code == 404
    async with database() as db:
        assert await db.get(Asset, UUID(item["id"])) is None
        assert await db.get(Asset, local.id) and await db.get(Asset, personal.id)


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
