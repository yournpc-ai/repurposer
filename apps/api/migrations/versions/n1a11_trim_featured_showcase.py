"""Curate Home Featured showcase items and interleave vertical 9:16 pieces into the front."""

from alembic import op

revision = "n1a11_trim_featured_showcase"
down_revision = "n1a10_api_keys"
branch_labels = None
depends_on = None

_UNFEATURE_SLUGS = (
    "holiday-2026-story-journal",
    "holiday-2026-cinema-montage",
    "holiday-champagne-gold-gala",
    "holiday-crimson-velvet-garland",
    "product-promo-shaders-launch",
    "product-promo-linear-launch",
    "product-promo-pulseflow-launch",
    "product-promo-kaggle-editorial",
    "explainers-sky-blue",
    "vlog-sojourn-japan",
    "visual-craft-swiss-90-type",
    "visual-craft-neo-ink-poster",
    "visual-craft-zh-kinetic-manifesto",
    "visual-craft-swiss-grid",
    "ads-creator-creator-cut-zh",
)

# (slug, new_sort_order, prev_sort_order)
_REORDER = (
    ("product-promo-starbucks-holiday", 1, 2),
    ("ads-creator-kova-one-ad", 2, 18),
    ("product-promo-nothing-brand", 3, 3),
    ("product-promo-polymarket-walkthrough", 4, 4),
    ("visual-craft-3d-type-sculpture", 5, 5),
    ("product-promo-stripe-demo", 6, 6),
    ("product-promo-airbnb-brand", 7, 8),
    ("ads-creator-fortitude-talking-head", 8, 19),
    ("vlog-discover-uk-montage", 9, 14),
    ("visual-craft-kinetic-type-showreel", 10, 16),
    ("product-promo-shaders-launch", 11, 1),
    ("visual-craft-swiss-90-type", 16, 9),
)


def upgrade():
    slugs_sql = ", ".join(f"'{s}'" for s in _UNFEATURE_SLUGS)
    op.execute(f"UPDATE showcase_demos SET featured = FALSE WHERE slug IN ({slugs_sql})")
    for slug, new_order, _ in _REORDER:
        op.execute(f"UPDATE showcase_demos SET sort_order = {new_order} WHERE slug = '{slug}'")


def downgrade():
    slugs_sql = ", ".join(f"'{s}'" for s in _UNFEATURE_SLUGS)
    op.execute(f"UPDATE showcase_demos SET featured = TRUE WHERE slug IN ({slugs_sql})")
    for slug, _, prev_order in _REORDER:
        op.execute(f"UPDATE showcase_demos SET sort_order = {prev_order} WHERE slug = '{slug}'")
