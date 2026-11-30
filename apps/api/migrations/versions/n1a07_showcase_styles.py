"""Add localized showcase style labels and group historical shelves."""
import sqlalchemy as sa
from alembic import op

revision = "n1a07_showcase_styles"
down_revision = "n1a06_showcase_demos"
branch_labels = None
depends_on = None


def upgrade():
    import uuid
    from app.catalog.showcase import DEFAULT_SHOWCASE_DEMOS, showcase_seed_row

    op.add_column("showcase_demos", sa.Column("style_tag", sa.String(80)), if_not_exists=True)
    op.add_column("showcase_demos", sa.Column("style_tag_zh", sa.String(80)), if_not_exists=True)
    db = op.get_bind()
    has_rows = db.execute(sa.text("SELECT 1 FROM showcase_demos LIMIT 1")).first() is not None
    for original in DEFAULT_SHOWCASE_DEMOS:
        row = showcase_seed_row(original)
        db.execute(sa.text("""
            UPDATE showcase_demos SET style_tag=COALESCE(style_tag, :style_tag),
                style_tag_zh=COALESCE(style_tag_zh, :style_tag_zh),
                prompt=CASE WHEN prompt=:old_prompt THEN :prompt ELSE prompt END,
                prompt_zh=CASE WHEN prompt_zh=:old_prompt_zh THEN :prompt_zh ELSE prompt_zh END
            WHERE slug=:slug
        """), {**row, "old_prompt": original["prompt"], "old_prompt_zh": original["prompt_zh"]})
        if has_rows and row["slug"] in ("vlog-sojourn-japan", "visual-craft-swiss-grid"):
            db.execute(sa.text("""
                INSERT INTO showcase_demos (
                    id, slug, section, aspect, video_url, poster_url, title, title_zh,
                    style_tag, style_tag_zh, prompt, prompt_zh, featured, sort_order, published
                ) VALUES (
                    :id, :slug, :section, :aspect, :video_url, :poster_url, :title, :title_zh,
                    :style_tag, :style_tag_zh, :prompt, :prompt_zh, :featured, :sort_order, :published
                ) ON CONFLICT (slug) DO NOTHING
            """), {"id": str(uuid.uuid4()), **row})


def downgrade():
    op.drop_column("showcase_demos", "style_tag_zh")
    op.drop_column("showcase_demos", "style_tag")
