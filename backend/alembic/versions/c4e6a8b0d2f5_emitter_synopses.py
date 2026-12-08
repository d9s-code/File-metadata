"""emitter synopses: the AI's synopsis of an Emitter, edited and corrected by analysts. App-only.

Revision ID: c4e6a8b0d2f5
Revises: a2c4e6f8b0d1
"""

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB, UUID

from alembic import op

revision = "c4e6a8b0d2f5"
down_revision = "a2c4e6f8b0d1"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "emitter_synopses",
        sa.Column("id", UUID(as_uuid=True), primary_key=True),
        sa.Column("emitter_id", UUID(as_uuid=True), sa.ForeignKey("emitters.id", ondelete="CASCADE"), nullable=False, unique=True),
        sa.Column("status", sa.String(20), nullable=False, server_default="idle"),
        sa.Column("progress", JSONB, nullable=True),
        sa.Column("error", sa.Text(), nullable=True),
        sa.Column("sections", JSONB, nullable=True),
        sa.Column("previous", JSONB, nullable=True),
        sa.Column("read_counts", JSONB, nullable=True),
        sa.Column("fingerprint", JSONB, nullable=True),
        sa.Column("meta", JSONB, nullable=True),
        sa.Column("written_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("written_by", UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("emitter_synopses")
