"""sensor characterization: sensor profiles (what the sensor can tell apart, each value with its source) and the
characterization tests that measure them. App-only.

Revision ID: e7f9a1b3c5d8
Revises: d6e8f0a2b4c7
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB, UUID

revision = "e7f9a1b3c5d8"
down_revision = "d6e8f0a2b4c7"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "sensor_profiles",
        sa.Column("id", UUID(as_uuid=True), primary_key=True),
        sa.Column("name", sa.String(200), nullable=False, unique=True),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("is_default", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("values", JSONB(), nullable=False, server_default="{}"),
        sa.Column("created_by", UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_table(
        "characterization_tests",
        sa.Column("id", UUID(as_uuid=True), primary_key=True),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("profile_id", UUID(as_uuid=True), sa.ForeignKey("sensor_profiles.id", ondelete="SET NULL"), nullable=True),
        sa.Column("kind", sa.String(40), nullable=False),
        sa.Column("setup", JSONB(), nullable=False, server_default="{}"),
        sa.Column("results", JSONB(), nullable=False, server_default="[]"),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("created_by", UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index("ix_characterization_tests_profile_id", "characterization_tests", ["profile_id"])


def downgrade() -> None:
    op.drop_index("ix_characterization_tests_profile_id", table_name="characterization_tests")
    op.drop_table("characterization_tests")
    op.drop_table("sensor_profiles")
