"""Contract tests for the DB-backed showcase_demos catalog."""

from __future__ import annotations

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import update

from app.catalog.showcase import DEFAULT_SHOWCASE_DEMOS, list_showcase_demos
from app.dependencies import get_db
from app.main import app
from app.models.tables import ShowcaseDemo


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
            .where(ShowcaseDemo.slug == "talking-head")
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
            res = await client.get("/api/v1/catalog/showcase-demos")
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
    assert slugs[1] == "product-promo-kaggle-editorial"
    assert "talking-head" not in slugs
