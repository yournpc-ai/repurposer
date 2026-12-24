"""Contract tests for the DB-backed showcase_demos catalog."""

from __future__ import annotations

from pathlib import Path
from uuid import UUID, uuid4

import pytest
from alembic import command
from alembic.config import Config
from httpx import ASGITransport, AsyncClient
from sqlalchemy import create_engine, func, inspect, select, text, update
from sqlalchemy.exc import IntegrityError

from app.catalog.showcase import (
    DEFAULT_SHOWCASE_DEMOS,
    SHOWCASE_PRESENTATION,
    list_showcase_demos,
    showcase_seed_row,
)
from app.config import settings
from app.dependencies import get_db
from app.main import app
from app.models.tables import Asset, Project, ShowcaseDemo, SourceSnapshot, User
from app.providers import storage
from app.tools.project_context import source_context
from app.tools.video.reference_probe import probe_reference_video
from scripts.produce_flagship_showcase import FLAGSHIP_ROWS
from test.support.db_helpers import _project, _user, disposable_postgres, full_api_client
from test.support.media_helpers import encode_mp4


def test_default_showcase_demos_feature_brand_films_and_keep_square_kaggle_walkthrough():
    assert len(DEFAULT_SHOWCASE_DEMOS) >= 10
    featured = sorted((r for r in DEFAULT_SHOWCASE_DEMOS if r["featured"]), key=lambda r: r["sort_order"])
    assert featured[0]["slug"] == "explainers-entropy-coffee"
    assert featured[0]["section"] == "concepts"
    assert featured[0]["sort_order"] < featured[1]["sort_order"]
    kaggle = next(r for r in DEFAULT_SHOWCASE_DEMOS if r["slug"] == "product-promo-kaggle-editorial")
    assert kaggle["aspect"] == "1:1"
    assert kaggle["section"] == "walkthrough"
    assert kaggle["featured"] is False
    for film in (featured[0], kaggle):
        assert film["video_url"].startswith("https://")
        assert (film["poster_url"] or "").startswith("https://")


@pytest.mark.asyncio
@pytest.mark.parametrize("field", ["prompt", "prompt_zh"])
@pytest.mark.parametrize("invalid", [None, "", " \t ", "Edit [slot]", "text]", "line\nbreak", "line\rbreak"])
async def test_showcase_rejects_missing_or_invalid_prompts(database, field, invalid):
    row = showcase_seed_row(DEFAULT_SHOWCASE_DEMOS[0])
    row[field] = invalid
    async with database() as db:
        db.add(ShowcaseDemo(**row))
        with pytest.raises(IntegrityError) as error:
            await db.flush()
        if invalid is None:
            assert error.value.orig.sqlstate == "23502"  # NOT NULL
        else:
            assert "ck_showcase_demos_prompts" in str(error.value.orig)


def _showcase_schema(engine):
    inspector = inspect(engine)
    nullable = {c["name"]: c["nullable"] for c in inspector.get_columns("showcase_demos")}
    checks = {c["name"] for c in inspector.get_check_constraints("showcase_demos")}
    return nullable, checks


def test_showcase_prompt_migration_backfills_known_slugs_and_preserves_valid_custom_rows(monkeypatch):
    from migrations.versions.n1a15_recent_showcase_demos import NEW_DEMO_SLUGS

    config = Config(str(Path(__file__).resolve().parents[2] / "alembic.ini"))
    previous = "n1a13_mcp_project_keys"
    post_n1a14 = set(NEW_DEMO_SLUGS)
    expected = {r["slug"]: (r["prompt"], r["prompt_zh"]) for r in DEFAULT_SHOWCASE_DEMOS}
    expected.update({slug: row[-2:] for slug, row in FLAGSHIP_ROWS.items()})
    for product in ("product-promo-legitevi", "product-promo-oxvalue-swiss"):
        expected[product] = ("Make a similar video for ", "参考这支片子，帮我给这个产品做一支同款：")
    assert expected.keys() == SHOWCASE_PRESENTATION.keys()
    old = {slug: ("Old brief", "原有文案") for slug in expected if slug not in post_n1a14}
    old["custom"] = expected["custom"] = ("My own request ", "我的要求：")
    for slug, pair in {
        "missing": ("Edit ", None), "blank": (" \t", "制作："), "slot": ("[URL]", "制作："),
        "bracket": ("Edit ", "素材]"), "newline": ("a\nb", "制作："), "return": ("Edit ", "甲\r乙"),
    }.items():
        old[slug] = pair
        expected[slug] = ("Make a similar video for ", "参考这支片子，帮我做一支同款：")

    with disposable_postgres() as (async_url, sync_url):
        monkeypatch.setattr(settings, "database_url", async_url)
        command.upgrade(config, previous)
        engine = create_engine(sync_url)
        try:
            previous_schema = _showcase_schema(engine)
            with engine.begin() as conn:
                conn.execute(text("""
                    INSERT INTO showcase_demos (id, slug, section, video_url, title, style_tag, style_tag_zh, prompt, prompt_zh)
                    VALUES (:id, :slug, 'travel', 'travel.mp4', 'Travel', 'Film', '短片', :en, :zh)
                    ON CONFLICT (slug) DO UPDATE SET prompt = excluded.prompt, prompt_zh = excluded.prompt_zh
                """), [{"id": uuid4(), "slug": slug, "en": en, "zh": zh} for slug, (en, zh) in old.items()])
            command.upgrade(config, "n1a14_showcase_starter_prompts")
            with engine.connect() as conn:
                rows = conn.execute(text("SELECT slug, prompt, prompt_zh FROM showcase_demos"))
                assert {slug: (en, zh) for slug, en, zh in rows} == expected
            nullable, checks = _showcase_schema(engine)
            assert nullable == {c.name: c.nullable for c in ShowcaseDemo.__table__.columns}
            assert not nullable["prompt"] and not nullable["prompt_zh"]
            assert "ck_showcase_demos_prompts" in checks
            command.downgrade(config, previous)
            nullable, checks = _showcase_schema(engine)
            assert (nullable, checks) == previous_schema
            assert nullable["prompt_zh"]
            assert "ck_showcase_demos_prompts" not in checks
        finally:
            engine.dispose()


@pytest.mark.asyncio
async def test_showcase_demos_api_respects_db_sort_order_and_published_flag(database):
    async with database() as db:
        items = await list_showcase_demos(db)
        assert next(item["slug"] for item in items if item["featured"]) == "explainers-entropy-coffee"
        assert [item["sort_order"] for item in items] == sorted(r["sort_order"] for r in DEFAULT_SHOWCASE_DEMOS)
        prompts = {r["slug"]: (r["prompt"], r["prompt_zh"]) for r in DEFAULT_SHOWCASE_DEMOS}
        for item in items:
            assert (item["prompt"], item["prompt_zh"]) == prompts[item["slug"]]

        # Put two films ahead of the tied sort orders in the curated catalog.
        await db.execute(
            update(ShowcaseDemo)
            .where(ShowcaseDemo.slug == "product-promo-shaders-launch")
            .values(sort_order=0)
        )
        await db.execute(
            update(ShowcaseDemo)
            .where(ShowcaseDemo.slug == "explainers-sky-blue")
            .values(published=False)
        )
        template = {"kind": "external", "skill_version_id": "af416bfb-2cce-4256-a9e6-c25ff913ce2c"}
        await db.execute(update(ShowcaseDemo).where(ShowcaseDemo.slug == "product-promo-kaggle-editorial")
                         .values(sort_order=-1, template_reference=template))
        await db.commit()

    async def _override_db():
        async with database() as session:
            yield session

    app.dependency_overrides[get_db] = _override_db
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            url = "/api/v1/catalog/showcase-demos"
            res = await client.get(url)
            detail = await client.get(f"{url}/product-promo-kaggle-editorial")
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
    assert slugs[0] == "product-promo-kaggle-editorial"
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
            ShowcaseDemo(slug="sample", title="Film", title_zh="影片", section="travel",
                         prompt="Cut my trip to ", prompt_zh="我的旅行目的地是：",
                         style_tag="Travel vlog", style_tag_zh="旅行记录", video_url=key, published=True),
            ShowcaseDemo(slug="offsite", title="Offsite", section="travel",
                         prompt="Cut my trip to ", prompt_zh="我的旅行目的地是：",
                         style_tag="Travel vlog", style_tag_zh="旅行记录", video_url="https://example.test/video.mp4", published=True),
            ShowcaseDemo(slug="hidden", title="Hidden", section="travel",
                         prompt="Cut my trip to ", prompt_zh="我的旅行目的地是：",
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
