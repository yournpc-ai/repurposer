"""Contract tests for the DB-backed showcase_demos catalog."""

from __future__ import annotations

from uuid import UUID

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import func, select, update

from app.catalog.showcase import DEFAULT_SHOWCASE_DEMOS, list_showcase_demos
from app.config import settings
from app.dependencies import get_db
from app.main import app
from app.models.tables import Asset, Project, ShowcaseDemo, SourceSnapshot, User
from app.providers import storage
from app.tools.project_context import source_context
from app.tools.video.reference_probe import probe_reference_video
from test.support.db_helpers import _project, _user, full_api_client
from test.support.media_helpers import encode_mp4


def test_default_showcase_demos_lead_with_square_kaggle_film():
    assert len(DEFAULT_SHOWCASE_DEMOS) >= 10
    first = DEFAULT_SHOWCASE_DEMOS[0]
    assert first["slug"] == "product-promo-kaggle-editorial"
    assert first["aspect"] == "1:1"
    assert first["section"] == "website"
    assert first["featured"] is True
    assert first["sort_order"] < DEFAULT_SHOWCASE_DEMOS[1]["sort_order"]
    assert first["video_url"].startswith("https://")
    assert (first["poster_url"] or "").startswith("https://")


@pytest.mark.asyncio
async def test_showcase_demos_api_respects_db_sort_order_and_published_flag(database):
    async with database() as db:
        items = await list_showcase_demos(db)
        assert items[0]["slug"] == "product-promo-kaggle-editorial"

        # Operator reorders LegitEvi ahead of Kaggle and hides Talking Head in DB.
        await db.execute(
            update(ShowcaseDemo)
            .where(ShowcaseDemo.slug == "product-promo-legitevi")
            .values(sort_order=1)
        )
        await db.execute(
            update(ShowcaseDemo)
            .where(ShowcaseDemo.slug == "explainers-sky-blue")
            .values(published=False)
        )
        template = {"kind": "external", "skill_version_id": "af416bfb-2cce-4256-a9e6-c25ff913ce2c"}
        await db.execute(update(ShowcaseDemo).where(ShowcaseDemo.slug == "product-promo-legitevi")
                         .values(template_reference=template))
        await db.commit()

    async def _override_db():
        async with database() as session:
            yield session

    app.dependency_overrides[get_db] = _override_db
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            url = "/api/v1/catalog/showcase-demos"
            res = await client.get(url)
            detail = await client.get(f"{url}/product-promo-legitevi")
            assert detail.status_code == 200 and detail.json() == res.json()["items"][0]
            for slug in ("explainers-sky-blue", "missing"):
                assert (await client.get(f"{url}/{slug}")).status_code == 404
            assert (await client.post("/api/v1/projects/00000000-0000-0000-0000-000000000001/assets/from-showcase",
                                      json={"slug": "explainers-sky-blue"})).status_code == 401
    finally:
        app.dependency_overrides.pop(get_db, None)
    assert res.status_code == 200
    assert res.headers.get("cache-control") == "no-cache"
    first = res.json()["items"][0]
    assert first["category"] == "product-promo"
    assert first["style_tag"] and first["style_tag_zh"]
    assert first["template_reference"] == template
    slugs = [item["slug"] for item in res.json()["items"]]
    assert slugs[0] == "product-promo-legitevi"
    assert slugs[1] == "product-promo-shaders-launch"
    assert "explainers-sky-blue" not in slugs

@pytest.mark.asyncio
async def test_attach_published_showcase_as_immediately_readable_video(database, tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}/objects")
    data = encode_mp4(tmp_path / "clip.mp4", width=160, height=90, fps=10, frames=20).read_bytes()
    key = "demo/test.mp4"
    await storage.save(key, data, content_type="video/mp4")
    owner = await _user(database)
    project_id = await _project(database, owner)
    other_project = await _project(database, await _user(database))
    async with database() as db:
        user = await db.get(User, owner)
        db.add_all([
            ShowcaseDemo(slug="sample", title="Film", title_zh="影片", section="travel", prompt="",
                         style_tag="Travel vlog", style_tag_zh="旅行记录", video_url=key, published=True),
            ShowcaseDemo(slug="offsite", title="Offsite", section="travel", prompt="",
                         style_tag="Travel vlog", style_tag_zh="旅行记录", video_url="https://example.test/video.mp4", published=True),
            ShowcaseDemo(slug="hidden", title="Hidden", section="travel", prompt="",
                         style_tag="Travel vlog", style_tag_zh="旅行记录", video_url=storage.public_url(key), published=False),
        ])
        await db.commit()
    url = f"/api/v1/projects/{project_id}/assets/from-showcase"
    async with full_api_client(database, user) as client:
        detail = await client.get("/api/v1/catalog/showcase-demos/sample")
        assert detail.json()["video_url"] == storage.public_url(key)
        for slug, code in (("hidden", 404), ("missing", 404), ("offsite", 502), ("https://example.com/a.mp4", 422)):
            assert (await client.post(url, json={"slug": slug})).status_code == code
        assert (await client.post(f"/api/v1/projects/{other_project}/assets/from-showcase",
                                  json={"slug": "sample"})).status_code == 404
        res = await client.post(url, json={"slug": "sample"})
        assert res.status_code == 201, res.text
        item = res.json()
        assert item["title"] == "影片" and item["processing_status"] == "completed"
    async with database() as db:
        assert await db.scalar(select(func.count()).select_from(Asset)) == 1
        snap = await db.get(SourceSnapshot, UUID(item["snapshot_id"]))
        assert snap.asset_id == UUID(item["id"]) and snap.origin_project_id == project_id
        assert source_context(snap)["reference_role"] == "showcase_reference"
        assert snap.kind == "video" and snap.duration_ticks > 0
        assert await storage.read(item["file_url"]) == await storage.read(snap.storage_key) == data
        report, images = await probe_reference_video(db, project=await db.get(Project, project_id), snapshot_id=snap.id)
        assert report["duration_seconds"] == 2 and report["width"] == 160 and images
