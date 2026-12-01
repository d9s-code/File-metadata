"""Linked plan parameters: a value planned in one operational mode can be
used by others — the same param_id in each plan. Each plan keeps its own copy
(so a plan reads, compares and exports as it did); changing a parameter "in
all" sets its value, and its name, in every plan of the Emitter that has it.

What's shared is the value itself: an RF, PRI or PW value's min–max, a
stagger's steps and frame-time delta, a jittered PRI's range, jitter ranges
and check — and the parameter's name. What's the plan's own stays with it: a
note, a dwell & switch's dwell, a PRI's paired PW."""

import copy
import uuid
from uuid import UUID

from fastapi import HTTPException, status
from pydantic import ValidationError
from sqlalchemy.orm import Session

from app.core.enums import AuditAction, AuditEntityType
from app.models.operational_mode import OperationalMode
from app.schemas.operational_mode import OperationalModePlan
from app.services.audit_service import record_audit

# A plan's lists, and the kind of parameter each holds.
LISTS = {"rf": "rf", "pri": "pri", "pw": "pw", "pri_stagger": "stagger", "pri_jittered": "jittered"}
CORE = {
    "rf": ("min", "max"),
    "pri": ("min", "max"),
    "pw": ("min", "max"),
    "stagger": ("steps", "frame_time_delta_us"),
    "jittered": ("min", "max", "jitter", "check"),
}


def new_id() -> str:
    return uuid.uuid4().hex[:12]


def with_ids(plan: dict | None) -> dict | None:
    """The plan with a param_id on every value that has none (a new value is a parameter of its own)."""
    if not plan:
        return plan
    out = copy.deepcopy(plan)
    for key in LISTS:
        for item in out.get(key) or []:
            if not item.get("param_id"):
                item["param_id"] = new_id()
    return out


def find(plan: dict | None, param_id: str) -> tuple[str, dict] | None:
    """The kind and value of a parameter in a plan, if it has it."""
    for key, kind in LISTS.items():
        for item in (plan or {}).get(key) or []:
            if item.get("param_id") == param_id:
                return kind, item
    return None


def _set(item: dict, kind: str, source: dict) -> bool:
    before = copy.deepcopy(item)
    for field in CORE[kind]:
        if source.get(field) is None:
            item.pop(field, None)
        else:
            item[field] = copy.deepcopy(source[field])
    if source.get("param_name"):
        item["param_name"] = source["param_name"]
    else:
        item.pop("param_name", None)
    return item != before


def _apply(db: Session, rows: list[OperationalMode], param_id: str, kind: str, source: dict, user_id, emitter_id, why: str) -> list[str]:
    """Sets the parameter in each plan that has it; validated, audited. Its names."""
    changed: list[str] = []
    for row in rows:
        plan = copy.deepcopy(row.plan) if row.plan else None
        hit = False
        for key, k in LISTS.items():
            if k != kind:
                continue
            for item in (plan or {}).get(key) or []:
                if item.get("param_id") == param_id and _set(item, kind, source):
                    hit = True
        if not hit:
            continue
        try:
            stored = OperationalModePlan.model_validate(plan).stored()
        except ValidationError as e:
            detail = "; ".join(err["msg"].removeprefix("Value error, ") for err in e.errors())
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT, f"Can't change it in '{row.name}' too: {detail}"
            ) from None
        row.plan = stored
        record_audit(
            db,
            actor_id=user_id,
            action=AuditAction.update,
            entity_type=AuditEntityType.operational_mode.value,
            entity_id=row.id,
            summary=f"Updated operational mode '{row.name}' — linked parameter {why}",
            changes={"plan": {"param_id": param_id, "set_to": {f: source.get(f) for f in CORE[kind]}, "name": source.get("param_name")}},
            emitter_id=emitter_id,
        )
        changed.append(row.name)
    return changed


def sync(db: Session, emitter_id: UUID, source_row: OperationalMode, param_ids: list[str], user_id) -> list[str]:
    """Sets each of these parameters, as the source plan now has it, in every other plan of the Emitter that has it."""
    others = (
        db.query(OperationalMode)
        .filter(OperationalMode.emitter_id == emitter_id, OperationalMode.id != source_row.id)
        .all()
    )
    changed: list[str] = []
    for pid in dict.fromkeys(param_ids):
        found = find(source_row.plan, pid)
        if found is None:
            continue  # not in its plan (any more): nothing to set
        kind, item = found
        changed += _apply(db, others, pid, kind, item, user_id, emitter_id, f"set from '{source_row.name}'")
    return changed


def rename(db: Session, emitter_id: UUID, param_id: str, name: str | None, user_id) -> list[str]:
    """Names a parameter (or takes its name off) in every plan that has it."""
    rows = db.query(OperationalMode).filter(OperationalMode.emitter_id == emitter_id).all()
    for row in rows:
        found = find(row.plan, param_id)
        if found:
            kind, item = found
            source = {**item, "param_name": (name or "").strip() or None}
            return _apply(db, rows, param_id, kind, source, user_id, emitter_id, f"named '{name}'" if name else "name taken off")
    raise HTTPException(status.HTTP_404_NOT_FOUND, "No plan has that parameter")


def split_diverged(db: Session, emitter_id: UUID, own_id: UUID | None, plan: dict | None, keep: list[str]) -> dict | None:
    """A plan about to be saved: a linked value changed here but not "in all"
    (not in `keep`) is now a parameter of its own — a new id — so a param_id
    always means one value. New values get ids too."""
    plan = with_ids(plan)
    if not plan:
        return plan
    others = db.query(OperationalMode).filter(OperationalMode.emitter_id == emitter_id)
    if own_id is not None:
        others = others.filter(OperationalMode.id != own_id)
    elsewhere: dict[str, tuple[str, dict]] = {}
    for row in others:
        for key, kind in LISTS.items():
            for item in (row.plan or {}).get(key) or []:
                if item.get("param_id"):
                    elsewhere.setdefault(item["param_id"], (kind, item))
    for key, kind in LISTS.items():
        for item in plan.get(key) or []:
            pid = item["param_id"]
            if pid in keep or pid not in elsewhere:
                continue
            other_kind, other = elsewhere[pid]
            same = other_kind == kind and all(item.get(f) == other.get(f) for f in CORE[kind])
            if not same:
                item["param_id"] = new_id()
                # Its own now: the link's name stays with the link.
                if other.get("param_name") == item.get("param_name"):
                    item.pop("param_name", None)
            elif item.get("param_name") != other.get("param_name"):
                # Same value, the name changed here only: the name goes with the link — keep the link's.
                if other.get("param_name"):
                    item["param_name"] = other["param_name"]
                else:
                    item.pop("param_name", None)
    return plan
