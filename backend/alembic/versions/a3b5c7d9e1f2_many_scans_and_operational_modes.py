"""An operational mode can have several scans, and a Mode can be in several
operational modes: scan_ids on operational_modes and operational_mode_ids on
modes (JSON lists of ids, in order), filled from scan_id and
operational_mode_id — which stay, as the first of each.

Revision ID: a3b5c7d9e1f2
Revises: f1c3e5a7b9d2
Create Date: 2026-11-30
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "a3b5c7d9e1f2"
down_revision = "f1c3e5a7b9d2"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("operational_modes", sa.Column("scan_ids", JSONB, nullable=False, server_default=sa.text("'[]'::jsonb")))
    op.add_column("modes", sa.Column("operational_mode_ids", JSONB, nullable=False, server_default=sa.text("'[]'::jsonb")))
    op.execute("UPDATE operational_modes SET scan_ids = jsonb_build_array(scan_id::text) WHERE scan_id IS NOT NULL")
    op.execute("UPDATE modes SET operational_mode_ids = jsonb_build_array(operational_mode_id::text) WHERE operational_mode_id IS NOT NULL")
    op.create_index("ix_modes_operational_mode_ids", "modes", ["operational_mode_ids"], postgresql_using="gin")
    op.create_index("ix_operational_modes_scan_ids", "operational_modes", ["scan_ids"], postgresql_using="gin")


def downgrade() -> None:
    op.drop_index("ix_operational_modes_scan_ids", table_name="operational_modes")
    op.drop_index("ix_modes_operational_mode_ids", table_name="modes")
    op.drop_column("modes", "operational_mode_ids")
    op.drop_column("operational_modes", "scan_ids")
