"""Plan parameter ids: every value planned on an operational mode gets a
param_id, so it can be linked from other plans (a parameter used by several).
Data only; each value stays as it was, and a plan reads as before.

Revision ID: b4c6d8e0f2a3
Revises: a3b5c7d9e1f2
"""

import json
import uuid

import sqlalchemy as sa
from alembic import op

revision = "b4c6d8e0f2a3"
down_revision = "a3b5c7d9e1f2"
branch_labels = None
depends_on = None

LISTS = ("rf", "pri", "pw", "pri_stagger", "pri_jittered")


def upgrade() -> None:
    conn = op.get_bind()
    rows = conn.execute(sa.text("SELECT id, plan FROM operational_modes WHERE plan IS NOT NULL")).fetchall()
    for row_id, plan in rows:
        if isinstance(plan, str):
            plan = json.loads(plan)
        if not isinstance(plan, dict):
            continue  # a JSON null: nothing planned
        changed = False
        for key in LISTS:
            for item in plan.get(key) or []:
                if not item.get("param_id"):
                    item["param_id"] = uuid.uuid4().hex[:12]
                    changed = True
        if changed:
            conn.execute(
                sa.text("UPDATE operational_modes SET plan = CAST(:plan AS JSONB) WHERE id = :id"),
                {"plan": json.dumps(plan), "id": row_id},
            )


def downgrade() -> None:
    # The ids are harmless where they are: nothing reads them but the app.
    pass
