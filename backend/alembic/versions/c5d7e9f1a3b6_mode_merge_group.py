"""mode merge group: Modes that are one Mode across several RF ranges / PW values

Revision ID: c5d7e9f1a3b6
Revises: b4c6d8e0f2a3
Create Date: 2026-12-03 09:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision: str = 'c5d7e9f1a3b6'
down_revision: Union[str, None] = 'b4c6d8e0f2a3'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('modes', sa.Column('merge_group_id', postgresql.UUID(as_uuid=True), nullable=True))
    op.create_index(op.f('ix_modes_merge_group_id'), 'modes', ['merge_group_id'], unique=False)


def downgrade() -> None:
    op.drop_index(op.f('ix_modes_merge_group_id'), table_name='modes')
    op.drop_column('modes', 'merge_group_id')
