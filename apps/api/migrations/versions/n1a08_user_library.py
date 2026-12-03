"""Allow permanent owner-scoped library assets."""

from alembic import op
from sqlalchemy.dialects.postgresql import JSON, JSONB

revision = "n1a08_user_library"
down_revision = "n1a07_showcase_styles"
branch_labels = None
depends_on = None


def upgrade():
    op.alter_column("assets", "meta", type_=JSONB(), postgresql_using="meta::jsonb")
    op.drop_constraint("ck_asset_owner_set", "assets", type_="check")


def downgrade():
    op.alter_column("assets", "meta", type_=JSON(), postgresql_using="meta::json")
    op.create_check_constraint(
        "ck_asset_owner_set", "assets", "project_id IS NOT NULL OR persona_id IS NOT NULL"
    )
