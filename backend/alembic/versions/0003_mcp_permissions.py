"""mcp_permissions

Revision ID: 0003_mcp_permissions
Revises: 0002_annotation_concurrency
Create Date: 2026-12-15 03:00:00.000000
"""

from __future__ import annotations

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

JSONBType = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")

revision = "0003_mcp_permissions"
down_revision = "0002_annotation_concurrency"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("mcp_tokens", schema=None) as batch_op:
        batch_op.add_column(sa.Column("allowed_datasets", JSONBType, nullable=False, server_default="[]"))
        batch_op.add_column(sa.Column("is_disabled", sa.Boolean(), nullable=False, server_default=sa.false()))
        batch_op.add_column(sa.Column("call_count", sa.Integer(), nullable=False, server_default="0"))
        batch_op.add_column(sa.Column("last_tool", sa.String(length=64), nullable=False, server_default=""))
        batch_op.add_column(sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("mcp_tokens", schema=None) as batch_op:
        batch_op.drop_column("expires_at")
        batch_op.drop_column("last_tool")
        batch_op.drop_column("call_count")
        batch_op.drop_column("is_disabled")
        batch_op.drop_column("allowed_datasets")
