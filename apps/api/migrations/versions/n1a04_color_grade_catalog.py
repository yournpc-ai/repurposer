"""Allow color_grade asset_kind in visual_presets check constraint.

Revision ID: n1a04_color_grade_catalog
Revises: n1a03_title_user_edited
Create Date: 2026-11-30

Reuses the existing visual_presets catalog table for the Top 10 parameterized
color-grade presets (zero new SQL tables).
"""

from alembic import op

revision = "n1a04_color_grade_catalog"
down_revision = "n1a03_title_user_edited"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.drop_constraint("ck_visual_presets_asset_kind", "visual_presets", type_="check")
    op.create_check_constraint(
        "ck_visual_presets_asset_kind",
        "visual_presets",
        "asset_kind IN ('block', 'text_preset', 'transition', 'color_grade')",
    )


def downgrade() -> None:
    op.execute("DELETE FROM visual_presets WHERE asset_kind = 'color_grade'")
    op.drop_constraint("ck_visual_presets_asset_kind", "visual_presets", type_="check")
    op.create_check_constraint(
        "ck_visual_presets_asset_kind",
        "visual_presets",
        "asset_kind IN ('block', 'text_preset', 'transition')",
    )
