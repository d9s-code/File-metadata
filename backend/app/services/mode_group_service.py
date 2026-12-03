"""Merging Modes that are one Mode across several RF ranges and PW values.

An Emitter often has the same Mode written out once per RF band (and per PW
value): 6 RF ranges × the same PRI, scan and so on become 6 Modes, and a few
of those make hundreds. Merging ties them together (Mode.merge_group_id) so
the editor and the dwell planner show them as one Mode with several RF
ranges / PW values. Nothing else about them changes: each member keeps its
row and line, so the export, intercept matching and the ambiguity check still
see every band — unlike the ambiguity check's merge (mode_merge_service),
which widens one Mode to the union of two and deletes the other.

Only Modes that are the same but for their RF and PW (and their name, notes
and Sources) can be merged: the dwell planner then plays the merged Mode once,
across every member's RF range, and one PRI, scan and confirmation is true of
all of them. Like any edit, it needs the Emitter checked out.
"""

import json
import uuid
from collections import defaultdict

from sqlalchemy.orm import Session

from app.core.enums import AuditAction, AuditEntityType
from app.models.ew_group import EwGroup
from app.models.mode import Mode
from app.services.audit_service import record_audit
from app.services.snapshots import _mode_dict

# What may differ between the Modes of a merged one: their RF and PW (with
# their ± margins and range matching), and what only names or files them.
_MAY_DIFFER = frozenset(
    {
        "id",
        "name",
        "notes",
        "sort_order",
        "source_id",
        "source_name",
        "extra_source_ids",
        "source_names",
        "generation_batch_id",
        "merge_group_id",
        "line",
    }
)
_LINE_MAY_DIFFER = frozenset(
    {"rf_min_mhz", "rf_max_mhz", "rf_delta", "rf_range_matching", "pw_min_us", "pw_max_us", "pw_delta", "pw_range_matching", "dsl_text"}
)

# How a difference is named to the person.
_LABELS = {
    "ew_group_id": "EW Group",
    "pri_type": "PRI type",
    "confirmation_quality": "confirmation quality",
    "confirmation_quantity": "confirmation quantity",
    "scan_id": "scan",
    "group_pulses": "pulse groups",
    "group_off_ms": "pulse groups",
    "signal": "signal behaviour",
    "operational_mode_id": "operational mode",
    "operational_mode_ids": "operational mode",
    "pri_min_us": "PRI",
    "pri_max_us": "PRI",
    "pri_delta": "PRI Δ",
    "jitter_min_us": "jitter",
    "jitter_max_us": "jitter",
    "jitter_delta": "jitter Δ",
    "pri_stagger_values_us": "stagger steps",
    "frame_time_delta_us": "frame time Δ",
    "explicit_frame_time_us": "frame time",
    "pri_range_matching": "PRI range matching",
    "type_data": "PRI values",
}


class MergeGroupProblem(Exception):
    """These Modes can't be merged — the message says why."""


def merge_key(mode: Mode) -> dict:
    """What has to be the same for Modes to be merged: everything but their RF and PW (and names, notes, Sources)."""
    d = _mode_dict(mode)
    key = {k: v for k, v in d.items() if k not in _MAY_DIFFER}
    key["ew_group_id"] = str(mode.ew_group_id)
    key["line"] = {k: v for k, v in (d.get("line") or {}).items() if k not in _LINE_MAY_DIFFER}
    return key


def _differences(a: dict, b: dict) -> list[str]:
    out: list[str] = []
    for k in sorted(set(a) | set(b)):
        if k == "line":
            out += _differences(a.get("line") or {}, b.get("line") or {})
        elif a.get(k) != b.get(k):
            label = _LABELS.get(k, k.replace("_", " "))
            if label not in out:
                out.append(label)
    return out


def _emitter_modes(db: Session, emitter_id: uuid.UUID) -> list[Mode]:
    return (
        db.query(Mode)
        .join(EwGroup, Mode.ew_group_id == EwGroup.id)
        .filter(EwGroup.emitter_id == emitter_id)
        .order_by(Mode.sort_order, Mode.name)
        .all()
    )


def _hashable(key: dict) -> str:
    return json.dumps(key, sort_keys=True, default=str)


def suggestions(db: Session, emitter_id: uuid.UUID) -> list[dict]:
    """The Emitter's Modes that could be merged, each set of the same Mode
    across RF / PW that isn't merged already (or only in part) — biggest first."""
    by_key: dict[str, list[Mode]] = defaultdict(list)
    for m in _emitter_modes(db, emitter_id):
        if m.line is None:
            continue
        by_key[_hashable(merge_key(m))].append(m)
    out = []
    for modes in by_key.values():
        if len(modes) < 2:
            continue
        groups = {m.merge_group_id for m in modes}
        if len(groups) == 1 and None not in groups:
            continue  # already one merged Mode
        line = lambda m: m.line  # noqa: E731
        out.append(
            {
                "mode_ids": [m.id for m in modes],
                "names": [m.name for m in modes],
                "rf_count": len({(float(line(m).rf_min_mhz), float(line(m).rf_max_mhz)) for m in modes}),
                "pw_count": len({(float(line(m).pw_min_us), float(line(m).pw_max_us)) for m in modes}),
            }
        )
    out.sort(key=lambda s: (-len(s["mode_ids"]), s["names"][0]))
    return out


def merge(db: Session, emitter_id: uuid.UUID, groups: list[list[uuid.UUID]], actor_id: uuid.UUID | None) -> list[Mode]:
    """Each list of Modes becomes one merged Mode, all or none: the Modes they're
    merged with already come too. Refused, with why, when any can't be merged."""
    own = {m.id: m for m in _emitter_modes(db, emitter_id)}
    planned: list[list[Mode]] = []
    taken: set[uuid.UUID] = set()
    for ids in groups:
        ids = list(dict.fromkeys(ids))
        missing = [i for i in ids if i not in own]
        if missing:
            raise MergeGroupProblem(f"{len(missing)} of the Modes aren't this Emitter's")
        members = [own[i] for i in ids]
        # Those they're merged with already come with them.
        joined = {m.merge_group_id for m in members if m.merge_group_id}
        members += [m for m in own.values() if m.merge_group_id in joined and m.id not in ids]
        if len(members) < 2:
            raise MergeGroupProblem("Pick two or more Modes to merge")
        if taken & {m.id for m in members}:
            raise MergeGroupProblem("A Mode is in two of the merges — merge each Mode once")
        taken |= {m.id for m in members}
        no_line = [m.name for m in members if m.line is None]
        if no_line:
            raise MergeGroupProblem(f'"{no_line[0]}" has no values yet')
        first = merge_key(members[0])
        for m in members[1:]:
            diff = _differences(first, merge_key(m))
            if diff:
                raise MergeGroupProblem(
                    f'"{members[0].name}" and "{m.name}" differ in more than RF and PW ({", ".join(diff)}) — '
                    "only the same Mode across RF ranges and PW values can be merged"
                )
        planned.append(members)

    changed: list[Mode] = []
    for members in planned:
        group_id = uuid.uuid4()
        names = ", ".join(m.name for m in members[:3]) + (f" and {len(members) - 3} more" if len(members) > 3 else "")
        for m in members:
            old = m.merge_group_id
            m.merge_group_id = group_id
            record_audit(
                db,
                actor_id=actor_id,
                action=AuditAction.update,
                entity_type=AuditEntityType.mode.value,
                entity_id=m.id,
                summary=f'Merged Mode "{m.name}" into one Mode with {len(members) - 1} other(s): {names}',
                changes={"merge_group_id": {"old": str(old) if old else None, "new": str(group_id)}},
                emitter_id=emitter_id,
            )
            changed.append(m)
    return changed


def unmerge(db: Session, emitter_id: uuid.UUID, mode_ids: list[uuid.UUID], actor_id: uuid.UUID | None) -> list[Mode]:
    """Takes these Modes out of the Mode they're merged into: each is its own Mode
    again. One left on its own in a merged Mode is taken out too."""
    own = {m.id: m for m in _emitter_modes(db, emitter_id)}
    missing = [i for i in mode_ids if i not in own]
    if missing:
        raise MergeGroupProblem(f"{len(missing)} of the Modes aren't this Emitter's")
    out = [own[i] for i in dict.fromkeys(mode_ids) if own[i].merge_group_id]
    touched = {m.merge_group_id for m in out}
    out_ids = {m.id for m in out}
    for gid in touched:
        left = [m for m in own.values() if m.merge_group_id == gid and m.id not in out_ids]
        if len(left) < 2:
            out += left
            out_ids |= {m.id for m in left}
    for m in out:
        old = m.merge_group_id
        m.merge_group_id = None
        record_audit(
            db,
            actor_id=actor_id,
            action=AuditAction.update,
            entity_type=AuditEntityType.mode.value,
            entity_id=m.id,
            summary=f'Took Mode "{m.name}" out of the Mode it was merged into',
            changes={"merge_group_id": {"old": str(old), "new": None}},
            emitter_id=emitter_id,
        )
    return out
