"""annotation_concurrency

Revision ID: 0002_annotation_concurrency
Revises: 0001_initial_schema
Create Date: 2026-12-15 02:20:00.000000
"""

from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision = "0002_annotation_concurrency"
down_revision = "0001_initial_schema"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("datasets", schema=None) as batch_op:
        batch_op.add_column(sa.Column("classes_version", sa.Integer(), nullable=False, server_default="1"))

    with op.batch_alter_table("dataset_items", schema=None) as batch_op:
        batch_op.add_column(sa.Column("lock_session_id", sa.String(length=64), nullable=False, server_default=""))
        batch_op.add_column(sa.Column("annotation_version", sa.Integer(), nullable=False, server_default="0"))

    with op.batch_alter_table("annotations", schema=None) as batch_op:
        batch_op.create_unique_constraint("uq_annotation_item_version", ["item_id", "version"])

    op.execute(
        """
        UPDATE dataset_items
        SET annotation_version = COALESCE(
            (SELECT annotations.version FROM annotations WHERE annotations.id = dataset_items.current_annotation_id),
            0
        )
        """
    )


def downgrade() -> None:
    with op.batch_alter_table("annotations", schema=None) as batch_op:
        batch_op.drop_constraint("uq_annotation_item_version", type_="unique")

    with op.batch_alter_table("dataset_items", schema=None) as batch_op:
        batch_op.drop_column("annotation_version")
        batch_op.drop_column("lock_session_id")

    with op.batch_alter_table("datasets", schema=None) as batch_op:
        batch_op.drop_column("classes_version")
