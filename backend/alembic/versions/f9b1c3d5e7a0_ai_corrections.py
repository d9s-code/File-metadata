"""ai corrections: what analysts told the AI chat it got wrong about an Emitter. App-only.

Revision ID: f9b1c3d5e7a0
Revises: e7f9a1b3c5d8
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

revision = "f9b1c3d5e7a0"
down_revision = "e7f9a1b3c5d8"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "ai_corrections",
        sa.Column("id", UUID(as_uuid=True), primary_key=True),
        sa.Column("emitter_id", UUID(as_uuid=True), sa.ForeignKey("emitters.id", ondelete="CASCADE"), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("author_id", UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index("ix_ai_corrections_emitter_id", "ai_corrections", ["emitter_id"])


def downgrade() -> None:
    op.drop_index("ix_ai_corrections_emitter_id", table_name="ai_corrections")
    op.drop_table("ai_corrections")
