"""dwell strategy priorities: how the planner prioritises the Emitters (all equal, the library's threat
priority, or set for the strategy) and what each priority requires. App-only: not in versions or dwell files.

Revision ID: d6e8f0a2b4c7
Revises: b4c6d8e0f2a3
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "d6e8f0a2b4c7"
down_revision = "b4c6d8e0f2a3"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("dwell_strategies", sa.Column("priorities", JSONB(), nullable=True))


def downgrade() -> None:
    op.drop_column("dwell_strategies", "priorities")
