"""Clear project_id provenance mistakenly stamped onto catalog music snapshots.

Revision ID: n1a05_catalog_music_origin
Revises: n1a04_color_grade_catalog
Create Date: 2026-11-30

Asset-less Music library snapshots are catalog/owner-scoped and reusable across
projects; origin_project_id stays NULL for them.
"""

from alembic import op

revision = "n1a05_catalog_music_origin"
down_revision = "n1a04_color_grade_catalog"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        UPDATE source_snapshots
        SET origin_project_id = NULL
        WHERE asset_id IS NULL
          AND kind = 'audio'
          AND origin_project_id IS NOT NULL
          AND meta ? 'music'
        """
    )


def downgrade() -> None:
    pass
