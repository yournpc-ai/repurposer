"""Published showcase template admission, immutable source binding and revocation."""
from io import BytesIO

import pytest
from PIL import Image
from sqlalchemy import select

from app.config import settings
from app.catalog.showcase import DEFAULT_SHOWCASE_DEMOS
from app.models.tables import Asset, Composition, CompositionVersion, ShowcaseDemo, SkillVersion, User, UserSkill
from app.providers import storage
from app.skills.blueprint import BLUEPRINT_CAPABILITY, BLUEPRINT_PATH, SkillBlueprintV1
from test.support.db_helpers import _project, _user, bind_test_database, full_api_client


pytestmark = pytest.mark.chat_origin


@pytest.mark.asyncio
async def test_cross_owner_home_template_preview_fill_and_unpublish(database, monkeypatch, tmp_path):
    bind_test_database(monkeypatch, database)
    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}")
    curator, editor = await _user(database), await _user(database)
    project = await _project(database, editor)
    other = await _project(database, editor)
    pixels = BytesIO()
    Image.new("RGB", (16, 9), "red").save(pixels, format="PNG")
    await storage.save("upload.png", pixels.getvalue(), content_type="image/png")
    bp = SkillBlueprintV1(canvas={}, acts=[dict(act_id="opening", block_id="product_showcase", role="product",
                                                target_duration_s=4, min_duration_s=1)])
    async with database() as db:
        owner = await db.get(User, editor)
        skill = UserSkill(owner_id=curator, name="Brand reel", description="Studio template")
        db.add(skill)
        await db.flush()
        version = SkillVersion(skill_id=skill.id, owner_id=curator, version=1, instructions="private",
                               references=[{"path": BLUEPRINT_PATH, "text": bp.model_dump_json()}],
                               source_hash="c"*64, capability_report={"supported": [BLUEPRINT_CAPABILITY]})
        db.add(version)
        await db.flush()
        ref = {"kind": "external", "skill_version_id": str(version.id)}
        demo = ShowcaseDemo(**{**DEFAULT_SHOWCASE_DEMOS[0], "template_reference": ref})
        image = Asset(user_id=editor, project_id=project, type="image", file_url="upload.png")
        foreign = Asset(user_id=editor, project_id=other, type="image", file_url="upload.png")
        db.add_all([demo, image, foreign])
        await db.commit()

    url = f"/api/v1/skills/{version.id}/slot-preview"
    async with full_api_client(database, owner) as client:
        preview = await client.get(url)
        assert preview.status_code == 200, preview.text
        assert [(s["code"], s["kind"]) for s in preview.json()["slots"]] == [("[01]", "image"), ("[02]", "text")]
        assert (await client.post(url + "/export", json={"locale": "en"})).status_code == 404
        slots = {"[01]": {"asset_id": str(image.id)}, "[02]": {"text": "rookie.example"}}
        body = dict(project_id=str(project), first_message=True, message="Apply Brand reel", skill=ref)
        for invalid in ({"[02]": slots["[02]"]}, {**slots, "[03]": {"text": "extra"}},
                        {**slots, "[01]": {"text": "wrong kind"}},
                        {**slots, "[01]": {"asset_id": str(foreign.id)}}):
            response = await client.post("/api/v1/chat", json={**body, "template_slots": invalid})
            assert response.status_code == 422, response.text
        assert (await client.post("/api/v1/chat", json=body)).status_code == 404
        response = await client.post("/api/v1/chat", json={**body, "template_slots": slots})
        assert response.status_code == 201, response.text
        async with database() as db:
            comp = await db.scalar(select(Composition).where(Composition.origin_project_id == project))
            saved = await db.get(CompositionVersion, comp.current_version_id)
            tracks = saved.timeline["tracks"]
            shot = next(t for t in tracks if t["role"] == "main")["clips"][0]["object"]
            assert shot["props"]["url_bar"] == "rookie.example"
            assert len(shot["resources"]) == 1
            row = await db.get(ShowcaseDemo, demo.id)
            row.published = False
            await db.commit()
        assert (await client.get(url)).status_code == 404
        assert (await client.post("/api/v1/chat", json={**body, "project_id": str(other), "template_slots": slots})).status_code == 404
