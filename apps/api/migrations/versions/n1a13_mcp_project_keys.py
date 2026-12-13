"""Scope direct MCP keys to a single project."""

import sqlalchemy as sa
from alembic import op

revision = "n1a13_mcp_project_keys"
down_revision = "n1a12_composition_templates"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("api_keys", sa.Column("mcp_project_id", sa.Uuid()))
    op.create_foreign_key(
        "fk_api_keys_mcp_project",
        "api_keys",
        "projects",
        ["mcp_project_id"],
        ["id"],
        ondelete="CASCADE",
    )


def downgrade() -> None:
    # Old versions cannot enforce this scope. Never convert a restricted key to full access.
    op.execute(
        "UPDATE api_keys SET revoked_at = NOW() "
        "WHERE mcp_project_id IS NOT NULL AND revoked_at IS NULL"
    )
    op.drop_constraint("fk_api_keys_mcp_project", "api_keys", type_="foreignkey")
    op.drop_column("api_keys", "mcp_project_id")
