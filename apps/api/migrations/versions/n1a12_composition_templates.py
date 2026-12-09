"""Add first-class composition_templates table and showcase_demos.template_id FK."""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "n1a12_composition_templates"
down_revision = "n1a11_trim_featured_showcase"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "composition_templates",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("slug", sa.String(length=128), nullable=True, unique=True),
        sa.Column(
            "owner_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("source_composition_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("source_composition_version_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("name", sa.String(length=160), nullable=False),
        sa.Column("name_zh", sa.String(length=160), nullable=True),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("category", sa.String(length=64), nullable=True),
        sa.Column("aspect", sa.String(length=16), nullable=False, server_default="16:9"),
        sa.Column("duration_seconds", sa.Float(), nullable=False, server_default="0"),
        sa.Column("poster_url", sa.String(length=512), nullable=True),
        sa.Column("preview_video_url", sa.String(length=512), nullable=True),
        sa.Column("visibility", sa.String(length=16), nullable=False, server_default="private"),
        sa.Column("use_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("blueprint", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("demo_video_spec", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("template_composition", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("content_hash", sa.String(length=64), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint("visibility IN ('private', 'public')", name="ck_composition_templates_visibility"),
        sa.CheckConstraint("aspect IN ('16:9', '9:16', '1:1', '4:5')", name="ck_composition_templates_aspect"),
    )
    op.create_index("ix_composition_templates_owner_id", "composition_templates", ["owner_id"])
    op.create_index("ix_composition_templates_visibility_created", "composition_templates", ["visibility", "created_at"])
    op.add_column(
        "showcase_demos",
        sa.Column(
            "template_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("composition_templates.id", ondelete="SET NULL"),
            nullable=True,
        ),
    )


def downgrade() -> None:
    op.drop_column("showcase_demos", "template_id")
    op.drop_index("ix_composition_templates_visibility_created", table_name="composition_templates")
    op.drop_index("ix_composition_templates_owner_id", table_name="composition_templates")
    op.drop_table("composition_templates")
