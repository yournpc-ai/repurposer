"""Add showcase_demos table for database-driven Home gallery curation.

Revision ID: n1a06_showcase_demos
Revises: n1a05_catalog_music_origin
Create Date: 2026-11-30
"""

from uuid import uuid4

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "n1a06_showcase_demos"
down_revision = "n1a05_catalog_music_origin"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "showcase_demos",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("slug", sa.String(length=120), nullable=False),
        sa.Column("section", sa.String(length=64), nullable=False),
        sa.Column("aspect", sa.String(length=16), nullable=False, server_default="16:9"),
        sa.Column("video_url", sa.String(length=512), nullable=False),
        sa.Column("poster_url", sa.String(length=512), nullable=True),
        sa.Column("title", sa.String(length=160), nullable=False),
        sa.Column("title_zh", sa.String(length=160), nullable=True),
        sa.Column("prompt", sa.Text(), nullable=False),
        sa.Column("prompt_zh", sa.Text(), nullable=True),
        sa.Column("featured", sa.Boolean(), nullable=False, server_default="true"),
        sa.Column("sort_order", sa.Integer(), nullable=False, server_default="100"),
        sa.Column("published", sa.Boolean(), nullable=False, server_default="true"),
        sa.Column("template_reference", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint("aspect IN ('16:9', '9:16', '1:1', '4:5')", name="ck_showcase_demos_aspect"),
        sa.UniqueConstraint("slug", name="uq_showcase_demos_slug"),
    )
    op.create_index("ix_showcase_demos_section", "showcase_demos", ["section"], unique=False)
    op.create_index("ix_showcase_demos_published_order", "showcase_demos", ["published", "sort_order"], unique=False)

    # Seed initial curated showcase demos idempotently.
    from app.catalog.showcase import DEFAULT_SHOWCASE_DEMOS

    table = sa.table(
        "showcase_demos",
        sa.column("id", postgresql.UUID(as_uuid=True)),
        sa.column("slug", sa.String()),
        sa.column("section", sa.String()),
        sa.column("aspect", sa.String()),
        sa.column("video_url", sa.String()),
        sa.column("poster_url", sa.String()),
        sa.column("title", sa.String()),
        sa.column("title_zh", sa.String()),
        sa.column("prompt", sa.Text()),
        sa.column("prompt_zh", sa.Text()),
        sa.column("featured", sa.Boolean()),
        sa.column("sort_order", sa.Integer()),
        sa.column("published", sa.Boolean()),
        sa.column("template_reference", postgresql.JSONB(astext_type=sa.Text())),
    )
    rows = [{"id": uuid4(), **row} for row in DEFAULT_SHOWCASE_DEMOS]
    op.execute(postgresql.insert(table).values(rows).on_conflict_do_nothing(index_elements=["slug"]))


def downgrade() -> None:
    op.drop_index("ix_showcase_demos_published_order", table_name="showcase_demos")
    op.drop_index("ix_showcase_demos_section", table_name="showcase_demos")
    op.drop_table("showcase_demos")
