"""Require short, localized descriptions for gallery previews."""

from alembic import op

revision = "n1a09_showcase_style_tags"
down_revision = "n1a08_user_library"
branch_labels = None
depends_on = None


def upgrade():
    # Older custom entries may have only one translation, or neither.
    op.execute("""
        UPDATE showcase_demos SET
            style_tag = CASE
                WHEN style_tag ~ '[^[:space:]]' THEN style_tag
                WHEN section ~ '[^[:space:]]' THEN initcap(replace(section, '-', ' '))
                WHEN style_tag_zh ~ '[^[:space:]]' THEN style_tag_zh
                ELSE 'Video preview' END,
            style_tag_zh = CASE
                WHEN style_tag_zh ~ '[^[:space:]]' THEN style_tag_zh
                WHEN title_zh ~ '[^[:space:]]' THEN left(trim(title_zh), 80)
                WHEN style_tag ~ '[^[:space:]]' THEN style_tag
                ELSE '视频示例' END
        WHERE style_tag IS NULL OR style_tag_zh IS NULL
           OR style_tag !~ '[^[:space:]]' OR style_tag_zh !~ '[^[:space:]]'
    """)
    op.alter_column("showcase_demos", "style_tag", nullable=False)
    op.alter_column("showcase_demos", "style_tag_zh", nullable=False)
    op.create_check_constraint(
        "ck_showcase_demos_style_tags", "showcase_demos",
        "style_tag ~ '[^[:space:]]' AND style_tag_zh ~ '[^[:space:]]'",
    )


def downgrade():
    op.drop_constraint("ck_showcase_demos_style_tags", "showcase_demos", type_="check")
    op.alter_column("showcase_demos", "style_tag_zh", nullable=True)
    op.alter_column("showcase_demos", "style_tag", nullable=True)
