"""Replace showcase editing briefs with single-line, localized prompts."""

import sqlalchemy as sa
from alembic import op

revision = "n1a14_showcase_starter_prompts"
down_revision = "n1a13_mcp_project_keys"
branch_labels = None
depends_on = None


# Snapshot the curated slugs, including separately published flagships. Other
# entries are operator-managed and only need a fallback if they fail the check.
_PROMPTS = (
    (
        (
            "visual-craft-3d-type-sculpture",
            "visual-craft-kinetic-type-showreel",
            "visual-craft-motion-showreel",
            "visual-craft-neo-ink-poster",
            "visual-craft-swiss-90-type",
            "visual-craft-zh-kinetic-manifesto",
        ),
        "Make a similar kinetic film with these words: ",
        "用这几句话做一支同款动态文字短片：",
    ),
    (
        (
            "product-promo-airbnb-brand",
            "product-promo-flagship-launch",
            "product-promo-kaggle-editorial",
            "product-promo-legitevi",
            "product-promo-linear-launch",
            "product-promo-nothing-brand",
            "product-promo-oxvalue-swiss",
            "product-promo-polymarket-walkthrough",
            "product-promo-pulseflow-launch",
            "product-promo-shaders-launch",
            "product-promo-starbucks-holiday",
            "product-promo-stripe-demo",
        ),
        "Make a similar video for ",
        "参考这支片子，帮我给这个产品做一支同款：",
    ),
    (
        (
            "holiday-2026-cinema-montage",
            "holiday-2026-story-journal",
            "vlog-cafe-split",
            "vlog-discover-uk-montage",
            "vlog-sojourn-japan",
        ),
        "Turn my uploaded photos and clips into a similar cut for ",
        "用我上传的照片和素材剪一支同款，主题是：",
    ),
    (
        ("explainers-sky-blue",),
        "Explain in this hand-drawn style: ",
        "用这种手绘风格讲清楚：",
    ),
    (
        (
            "ads-creator-kova-one-ad",
            "visual-craft-split-match",
            "visual-craft-swiss-grid",
        ),
        "Cut my uploaded clips into a similar video for ",
        "用我上传的实拍素材剪一支同款，产品或主题是：",
    ),
    (
        (
            "ads-creator-creator-cut-zh",
            "ads-creator-fortitude-talking-head",
            "explainers-visual-talk",
        ),
        "Edit my talking-head clip in this style about ",
        "按这支片子的风格帮我精剪口播，主题是：",
    ),
    (
        (
            "holiday-champagne-gold-gala",
            "holiday-crimson-velvet-garland",
        ),
        "Make a similar holiday card video for ",
        "帮我做一支同款节日贺卡短片，写给：",
    ),
)
_VALID = (
    "prompt ~ '[^[:space:]]' AND prompt_zh ~ '[^[:space:]]' "
    r"AND prompt !~ '[\[\]\r\n]' AND prompt_zh !~ '[\[\]\r\n]'"
)


def upgrade() -> None:
    demos = sa.table(
        "showcase_demos",
        sa.column("slug", sa.String),
        sa.column("prompt", sa.Text),
        sa.column("prompt_zh", sa.Text),
    )
    for slugs, prompt, prompt_zh in _PROMPTS:
        op.execute(
            demos.update().where(demos.c.slug.in_(slugs)).values(prompt=prompt, prompt_zh=prompt_zh)
        )

    op.execute(
        demos.update()
        .where(sa.text(f"({_VALID}) IS NOT TRUE"))
        .values(prompt="Make a similar video for ", prompt_zh="参考这支片子，帮我做一支同款：")
    )
    op.alter_column("showcase_demos", "prompt_zh", nullable=False)
    op.create_check_constraint("ck_showcase_demos_prompts", "showcase_demos", _VALID)


def downgrade() -> None:
    op.drop_constraint("ck_showcase_demos_prompts", "showcase_demos", type_="check")
    op.alter_column("showcase_demos", "prompt_zh", nullable=True)
