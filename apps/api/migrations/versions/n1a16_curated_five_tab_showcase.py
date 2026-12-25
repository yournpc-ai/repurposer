"""Prune obsolete & holiday showcase demos and migrate catalog to 3 flat content families."""

from __future__ import annotations

from uuid import uuid4

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import insert as pg_insert

from app.catalog.showcase import DEFAULT_SHOWCASE_DEMOS, SECTION_ALIASES, showcase_seed_row

revision = "n1a16_curated_five_tab_showcase"
down_revision = "n1a15_recent_showcase_demos"
branch_labels = None
depends_on = None

RETIRED_DEMO_SLUGS = (
    # Retired holiday & seasonal demos
    "holiday-2026-story-journal",
    "holiday-2026-cinema-montage",
    "holiday-champagne-gold-gala",
    "holiday-crimson-velvet-garland",
    "product-promo-starbucks-holiday",
    # Retired legacy V1 promos & unpublished rows
    "product-promo-pulseflow-launch",
    "product-promo-linear-launch",
    "product-promo-shaders-launch",
    "product-promo-kaggle-editorial",
    "product-promo-airbnb-brand",
    "product-promo-stripe-demo",
    "product-promo-legitevi",
    "product-promo-oxvalue-swiss",
    # Retired legacy vlogs & travel fillers
    "vlog-sojourn-japan",
    "vlog-discover-uk-montage",
    # Retired legacy kinetic / visual-craft / duplicate explainers
    "visual-craft-swiss-90-type",
    "visual-craft-zh-kinetic-manifesto",
    "visual-craft-kinetic-type-showreel",
    "visual-craft-neo-ink-poster",
    "visual-craft-swiss-grid",
    "explainers-sky-blue",
    "explainers-diffusion-vs-text",
    "explainers-embeddings-map",
    # Retired earlier talking-head cuts (to be replaced by next-gen Story x Emotion demos)
    "ads-creator-creator-cut-zh",
    "ads-creator-subtraction-talk",
    "ads-creator-ai-video-loop-talk",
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
    table = _showcase_table()
    # 1. Remove obsolete, holiday, and superseded catalog rows cleanly.
    op.execute(table.delete().where(table.c.slug.in_(RETIRED_DEMO_SLUGS)))

    # 2. Upsert the 13 curated flagship demos onto the 3 canonical flat sections
    #    (preserving any bound template_id / template_reference on existing rows).
    for raw in DEFAULT_SHOWCASE_DEMOS:
        row = showcase_seed_row(raw)
        values = {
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
        stmt = (
            pg_insert(table)
            .values(values)
            .on_conflict_do_update(
                index_elements=["slug"],
                set_={
                    "section": values["section"],
                    "style_tag": values["style_tag"],
                    "style_tag_zh": values["style_tag_zh"],
                    "featured": values["featured"],
                    "sort_order": values["sort_order"],
                    "published": values["published"],
                },
            )
        )
        op.execute(stmt)

    # 3. Normalize any remaining custom operator rows carrying legacy section names.
    for old_section, canonical in SECTION_ALIASES.items():
        op.execute(
            table.update()
            .where(table.c.section == old_section)
            .values(section=canonical)
        )


def downgrade() -> None:
    table = _showcase_table()
    prior_sections = {
        "explainers-entropy-coffee": ("concepts", 1, True),
        "product-promo-raycast-launch": ("beat-launch", 2, True),
        "explainers-ai-video-benchmark": ("data-stories", 3, True),
        "ads-creator-fortitude-talking-head": ("visual-talks", 7, True),
        "product-promo-nothing-brand": ("brand-story", 4, True),
        "ads-creator-kova-one-ad": ("performance-ads", 5, True),
        "product-promo-polymarket-walkthrough": ("walkthrough", 6, True),
        "ads-creator-doomscrolling-talk": ("visual-talks", 10, True),
        "product-promo-mira-launch": ("beat-launch", 9, True),
        "explainers-lost-in-middle": ("concepts", 8, True),
        "vlog-24-hours-montage": ("everyday", 7, False),
        "explainers-ai-attention": ("concepts", 11, True),
        "visual-craft-3d-type-sculpture": ("motion-design", 5, False),
    }
    for slug, (section, order, featured) in prior_sections.items():
        op.execute(
            table.update()
            .where(table.c.slug == slug)
            .values(section=section, sort_order=order, featured=featured)
        )
