"""github_candidate_repo_role

Revision ID: 0004_github_candidate_repo_role
Revises: 0003_mcp_permissions
Create Date: 2026-12-15 09:50:00.000000
"""

from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision = "0004_github_candidate_repo_role"
down_revision = "0003_mcp_permissions"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("github_candidates", schema=None) as batch_op:
        batch_op.add_column(sa.Column("repo_role", sa.String(length=32), nullable=False, server_default=""))


def downgrade() -> None:
    with op.batch_alter_table("github_candidates", schema=None) as batch_op:
        batch_op.drop_column("repo_role")
