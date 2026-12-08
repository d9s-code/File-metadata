"""imported comments: a Source note says which parameter it's about (rf, pri, pw, scan, sequence) and, for both Source
and Emitter notes, the document it was imported from.

Revision ID: a2c4e6f8b0d1
Revises: f9b1c3d5e7a0
"""

import sqlalchemy as sa
from alembic import op

revision = "a2c4e6f8b0d1"
down_revision = "f9b1c3d5e7a0"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("source_notes", sa.Column("parameter", sa.String(30), nullable=True))
    op.add_column("source_notes", sa.Column("imported_from", sa.String(255), nullable=True))
    op.add_column("emitter_notes", sa.Column("imported_from", sa.String(255), nullable=True))


def downgrade() -> None:
    op.drop_column("emitter_notes", "imported_from")
    op.drop_column("source_notes", "imported_from")
    op.drop_column("source_notes", "parameter")
