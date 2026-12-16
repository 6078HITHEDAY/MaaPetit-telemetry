"""annotation_mask_token

Revision ID: 0005_annotation_mask_token
Revises: 0004_github_candidate_repo_role
Create Date: 2026-12-15 11:10:00.000000
"""

from __future__ import annotations

from alembic import context, op
import hashlib
import sqlalchemy as sa

revision = "0005_annotation_mask_token"
down_revision = "0004_github_candidate_repo_role"
branch_labels = None
depends_on = None


def _mask_token(rel_path: str) -> str:
    return hashlib.sha256(rel_path.encode("utf-8")).hexdigest()[:22]


def upgrade() -> None:
    with op.batch_alter_table("annotations", schema=None) as batch_op:
        batch_op.add_column(sa.Column("mask_token", sa.String(length=22), nullable=False, server_default=""))
        batch_op.create_index(batch_op.f("ix_annotations_mask_token"), ["mask_token"], unique=False)

    if not context.is_offline_mode():
        bind = op.get_bind()
        rows = bind.execute(
            sa.text("SELECT id, mask_rel_path FROM annotations WHERE mask_rel_path != ''")
        ).fetchall()
        for ann_id, rel_path in rows:
            bind.execute(
                sa.text("UPDATE annotations SET mask_token = :tok WHERE id = :ann_id"),
                {"tok": _mask_token(str(rel_path)), "ann_id": ann_id},
            )


def downgrade() -> None:
    with op.batch_alter_table("annotations", schema=None) as batch_op:
        batch_op.drop_index(batch_op.f("ix_annotations_mask_token"))
        batch_op.drop_column("mask_token")
