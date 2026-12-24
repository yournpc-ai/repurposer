"""Publish 12 recent production showcase demos with curated categories, chips, and hover tags."""

from __future__ import annotations

from uuid import uuid4

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import insert as pg_insert

from app.catalog.showcase import DEFAULT_SHOWCASE_DEMOS, showcase_seed_row

revision = "n1a15_recent_showcase_demos"
down_revision = "n1a14_showcase_starter_prompts"
branch_labels = None
depends_on = None

NEW_DEMO_SLUGS = (
    "product-promo-raycast-launch",
    "explainers-entropy-coffee",
    "explainers-ai-video-benchmark",
    "product-promo-mira-launch",
    "explainers-ai-attention",
    "vlog-24-hours-montage",
    "explainers-lost-in-middle",
    "ads-creator-doomscrolling-talk",
    "explainers-diffusion-vs-text",
    "explainers-embeddings-map",
    "ads-creator-subtraction-talk",
    "ads-creator-ai-video-loop-talk",
)

UNFEATURE_FROM_DISCOVER_SLUGS = (
    "product-promo-starbucks-holiday",
    "visual-craft-3d-type-sculpture",
    "visual-craft-kinetic-type-showreel",
    "vlog-discover-uk-montage",
)

# (slug, new_sort_order, prev_sort_order)
REORDER_LEGACY_FEATURED = (
    ("product-promo-nothing-brand", 4, 3),
    ("ads-creator-kova-one-ad", 5, 2),
    ("product-promo-polymarket-walkthrough", 6, 4),
    ("ads-creator-fortitude-talking-head", 7, 8),
    ("product-promo-stripe-demo", 12, 6),
    ("product-promo-airbnb-brand", 13, 7),
    ("product-promo-starbucks-holiday", 11, 1),
)


def _showcase_table() -> sa.Table:
    return sa.table(
        "showcase_demos",
        sa.column("id", sa.UUID),
        sa.column("slug", sa.String),
        sa.column("section", sa.String),
        sa.column("style_tag", sa.String),
        sa.column("style_tag_zh", sa.String),
        sa.column("aspect", sa.String),
        sa.column("video_url", sa.String),
        sa.column("poster_url", sa.String),
        sa.column("title", sa.String),
        sa.column("title_zh", sa.String),
        sa.column("prompt", sa.Text),
        sa.column("prompt_zh", sa.Text),
        sa.column("featured", sa.Boolean),
        sa.column("sort_order", sa.Integer),
        sa.column("published", sa.Boolean),
    )


def upgrade() -> None:
    slug_set = set(NEW_DEMO_SLUGS)
    rows = []
    for raw in DEFAULT_SHOWCASE_DEMOS:
        if raw["slug"] not in slug_set:
            continue
        row = showcase_seed_row(raw)
        rows.append(
            {
                "id": uuid4(),
                "slug": row["slug"],
                "section": row["section"],
                "style_tag": row["style_tag"],
                "style_tag_zh": row["style_tag_zh"],
                "aspect": row["aspect"],
                "video_url": row["video_url"],
                "poster_url": row["poster_url"],
                "title": row["title"],
                "title_zh": row["title_zh"],
                "prompt": row["prompt"],
                "prompt_zh": row["prompt_zh"],
                "featured": row["featured"],
                "sort_order": row["sort_order"],
                "published": row["published"],
            }
        )
    table = _showcase_table()
    for values in rows:
        stmt = (
            pg_insert(table)
            .values(values)
            .on_conflict_do_update(
                index_elements=["slug"],
                set_={
                    "section": values["section"],
                    "style_tag": values["style_tag"],
                    "style_tag_zh": values["style_tag_zh"],
                    "aspect": values["aspect"],
                    "video_url": values["video_url"],
                    "poster_url": values["poster_url"],
                    "title": values["title"],
                    "title_zh": values["title_zh"],
                    "prompt": values["prompt"],
                    "prompt_zh": values["prompt_zh"],
                    "featured": values["featured"],
                    "sort_order": values["sort_order"],
                    "published": values["published"],
                },
            )
        )
        op.execute(stmt)
    op.execute(
        table.update()
        .where(table.c.slug.in_(UNFEATURE_FROM_DISCOVER_SLUGS))
        .values(featured=False)
    )
    for slug, new_order, _ in REORDER_LEGACY_FEATURED:
        op.execute(
            table.update().where(table.c.slug == slug).values(sort_order=new_order)
        )


def downgrade() -> None:
    table = _showcase_table()
    op.execute(table.delete().where(table.c.slug.in_(NEW_DEMO_SLUGS)))
    op.execute(
        table.update()
        .where(table.c.slug.in_(UNFEATURE_FROM_DISCOVER_SLUGS))
        .values(featured=True)
    )
    for slug, _, prev_order in REORDER_LEGACY_FEATURED:
        op.execute(
            table.update().where(table.c.slug == slug).values(sort_order=prev_order)
        )
