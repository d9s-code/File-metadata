"""Validate-then-commit engine behind batch-editing many Modes at once (see
app.routers.emitters::batch_edit_modes). All-or-nothing: `plan_batch_edit`
never writes anything, it only computes what *would* change and validates
each resulting line; the caller only proceeds to `apply_batch_edit` if the
error list comes back empty.
"""

from dataclasses import dataclass
from typing import Any
from uuid import UUID

from fastapi import HTTPException, status
from pydantic import ValidationError
from sqlalchemy.orm import Session

from app.core.enums import (
    AuditAction,
    AuditEntityType,
    PriType,
    TestRecordModeLinkType,
    TestScopeType,
)
from app.dsl.exceptions import DslSyntaxError
from app.dsl.renderer import render_mode_line
from app.models.ew_group import EwGroup
from app.models.intercept import InterceptEntry, InterceptEntryMode
from app.models.mode import Mode
from app.models.source import Source
from app.models.test_record import TestRecord, TestRecordMode
from app.schemas.mode import (
    BatchModeFieldEdit,
    ModeBatchEditError,
    ModeLineFields,
    validate_pri_type_fields,
)
from app.services.audit_service import apply_and_diff, record_audit
from app.services.mode_sources import add_mode_sources, set_mode_sources, sources_label
from app.services.links import id_list, operational_modes_of
from app.services.operational_mode_service import (
    check_operational_mode,
    check_operational_modes,
    check_scan,
    name_the_change,
)

# ModeLineFields columns that aren't part of the rendered DSL line text —
# kept in sync with the same set in app/routers/modes.py.
_NON_DSL_LINE_FIELDS = {
    "type_data",
    "rf_delta",
    "pw_delta",
    "pri_delta",
    "jitter_delta",
    "frame_time_delta_us",
    "explicit_frame_time_us",
    "rf_range_matching",
    "pw_range_matching",
    "pri_range_matching",
}

_LINE_FIELD_KEYS = {
    "rf_range_matching",
    "pw_range_matching",
    "pri_range_matching",
    "rf_delta",
    "pw_delta",
    "pri_delta",
    "frame_time_delta_us",
}
# source_id and add_source_id go through set_mode_sources, not setattr.
_METADATA_FIELD_KEYS = {
    "ew_group_id",
    "notes",
    "confirmation_quality",
    "confirmation_quantity",
    "operational_mode_id",
    "scan_id",
}

# Each *_shift field is applied to exactly one bound, independently of its
# pair — e.g. rf_min_shift never touches rf_max_mhz. A shift on a bound the
# Mode doesn't currently have (e.g. pri_min_shift on a Stagger-PRI Mode,
# where pri_min_us is null) is a silent no-op — there's nothing to shift.
_SHIFT_TARGET_FIELDS = {
    "rf_min_shift": "rf_min_mhz",
    "rf_max_shift": "rf_max_mhz",
    "pw_min_shift": "pw_min_us",
    "pw_max_shift": "pw_max_us",
    "pri_min_shift": "pri_min_us",
    "pri_max_shift": "pri_max_us",
}
# Set on Fixed Modes only — no other PRI type has a jitter.
_JITTER_KEYS = {"jitter_min_us", "jitter_max_us", "jitter_delta"}


@dataclass
class PlannedModeEdit:
    mode: Mode
    metadata_changes: dict[str, Any]
    line_fields: ModeLineFields
    source_id: UUID | None = None
    add_source_id: UUID | None = None


def _current_line_values(mode: Mode) -> dict[str, Any]:
    line = mode.line
    return {
        "rf_min_mhz": float(line.rf_min_mhz),
        "rf_max_mhz": float(line.rf_max_mhz),
        "pw_min_us": float(line.pw_min_us),
        "pw_max_us": float(line.pw_max_us),
        "rf_range_matching": line.rf_range_matching,
        "pw_range_matching": line.pw_range_matching,
        "pri_range_matching": line.pri_range_matching,
        "rf_delta": float(line.rf_delta) if line.rf_delta is not None else None,
        "pw_delta": float(line.pw_delta) if line.pw_delta is not None else None,
        "pri_delta": float(line.pri_delta) if line.pri_delta is not None else None,
        "pri_min_us": float(line.pri_min_us) if line.pri_min_us is not None else None,
        "pri_max_us": float(line.pri_max_us) if line.pri_max_us is not None else None,
        "jitter_min_us": float(line.jitter_min_us) if line.jitter_min_us is not None else None,
        "jitter_max_us": float(line.jitter_max_us) if line.jitter_max_us is not None else None,
        "jitter_delta": float(line.jitter_delta) if line.jitter_delta is not None else None,
        "pri_stagger_values_us": [float(v) for v in line.pri_stagger_values_us] if line.pri_stagger_values_us else None,
        "frame_time_delta_us": float(line.frame_time_delta_us) if line.frame_time_delta_us is not None else None,
        "explicit_frame_time_us": (
            float(line.explicit_frame_time_us) if line.explicit_frame_time_us is not None else None
        ),
        "type_data": line.type_data,
    }


def plan_batch_edit(
    db: Session,
    *,
    emitter_id: UUID,
    mode_ids: list[UUID],
    fields: BatchModeFieldEdit,
    line_values: dict[str, Any] | None = None,
) -> tuple[list[PlannedModeEdit], list[ModeBatchEditError]]:
    """`line_values`: line fields set to these values on every Mode (an
    operational mode's shared values, set on all the Modes under it) — a PRI
    range or jitter only on Fixed ones, any other Mode an error."""
    modes = (
        db.query(Mode)
        .join(EwGroup, Mode.ew_group_id == EwGroup.id)
        .filter(Mode.id.in_(mode_ids), EwGroup.emitter_id == emitter_id)
        .all()
    )
    found_ids = {m.id for m in modes}
    missing = set(mode_ids) - found_ids
    if missing:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Mode id(s) not found in this Emitter: {missing}")

    field_data = fields.model_dump(exclude_unset=True)

    if "ew_group_id" in field_data:
        target = db.get(EwGroup, field_data["ew_group_id"])
        if target is None or target.emitter_id != emitter_id:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Target EW Group not found in this Emitter")

    if "operational_mode_id" in field_data:
        check_operational_mode(db, emitter_id, field_data["operational_mode_id"])
    for key in ("add_operational_mode_id", "remove_operational_mode_id"):
        if field_data.get(key) is not None:
            check_operational_mode(db, emitter_id, field_data[key])
    if field_data.get("operational_mode_ids") is not None:
        check_operational_modes(db, emitter_id, field_data["operational_mode_ids"])
    if "scan_id" in field_data:
        check_scan(db, emitter_id, field_data["scan_id"])

    for key in ("source_id", "add_source_id"):
        if field_data.get(key) is not None:
            target_source = db.get(Source, field_data[key])
            if target_source is None or target_source.emitter_id != emitter_id:
                raise HTTPException(status.HTTP_404_NOT_FOUND, "Target Source not found in this Emitter")


    planned: list[PlannedModeEdit] = []
    errors: list[ModeBatchEditError] = []

    for mode in modes:
        try:
            values = _current_line_values(mode)
            if line_values:
                fixed_only = [k for k in line_values if k.startswith(("pri_min", "pri_max", "jitter_"))]
                if fixed_only and mode.pri_type != PriType.fixed:
                    raise ValueError(f"its PRI is {mode.pri_type.value}, so it has no PRI range or jitter to set")
                stagger_only = [k for k in line_values if k in ("pri_stagger_values_us", "frame_time_delta_us")]
                if stagger_only and mode.pri_type != PriType.stagger:
                    raise ValueError(f"its PRI is {mode.pri_type.value}, so it has no stagger steps to set")
                values.update(line_values)
            for key, value in field_data.items():
                if key in _LINE_FIELD_KEYS:
                    values[key] = value
                elif key in _JITTER_KEYS and value is not None and mode.pri_type == PriType.fixed:
                    values[key] = value
                elif key in _SHIFT_TARGET_FIELDS and value is not None:
                    target = _SHIFT_TARGET_FIELDS[key]
                    if values.get(target) is not None:
                        values[target] = values[target] + value

            new_line = ModeLineFields(**values)
            validate_pri_type_fields(mode.pri_type, new_line)

            metadata_changes = {k: v for k, v in field_data.items() if k in _METADATA_FIELD_KEYS and k != "operational_mode_id"}
            # Its operational modes: all replaced, or one added or taken off, keeping the rest.
            ops = operational_modes_of(mode)
            if field_data.get("operational_mode_ids") is not None:
                ops = id_list(field_data["operational_mode_ids"])
            elif "operational_mode_id" in field_data:
                ops = id_list([field_data["operational_mode_id"]])
            if field_data.get("add_operational_mode_id") is not None:
                ops = id_list([*ops, field_data["add_operational_mode_id"]])
            if field_data.get("remove_operational_mode_id") is not None:
                ops = [o for o in ops if o != str(field_data["remove_operational_mode_id"])]
            if ops != operational_modes_of(mode):
                metadata_changes["operational_mode_ids"] = ops
                metadata_changes["operational_mode_id"] = UUID(ops[0]) if ops else None
            planned.append(
                PlannedModeEdit(
                    mode=mode,
                    metadata_changes=metadata_changes,
                    line_fields=new_line,
                    source_id=field_data.get("source_id"),
                    add_source_id=field_data.get("add_source_id"),
                )
            )
        except (ValidationError, ValueError) as exc:
            errors.append(ModeBatchEditError(mode_id=mode.id, mode_name=mode.name, error=str(exc)))

    return planned, errors


def _own_runs(db: Session, ids: list[UUID], emitter_id: UUID) -> list[TestRecord]:
    """These test runs, oldest first — each one of this Emitter's own (only
    its own runs can explain its Modes' values)."""
    if not ids:
        return []
    wanted = list(dict.fromkeys(ids))
    runs = db.query(TestRecord).filter(TestRecord.id.in_(wanted)).order_by(TestRecord.test_date).all()
    missing = set(wanted) - {r.id for r in runs}
    if missing:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Unknown test record id(s): {missing}")
    foreign = [r.title for r in runs if r.scope_type != TestScopeType.emitter or r.scope_id != emitter_id]
    if foreign:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            f"Not a test run of this Emitter: {', '.join(repr(t) for t in foreign)}",
        )
    return runs


def apply_batch_edit(
    db: Session,
    *,
    planned: list[PlannedModeEdit],
    derived_from_test_record_ids: list[UUID],
    derived_from_intercept_entry_ids: list[UUID] = [],
    remove_derived_from_test_record_ids: list[UUID] = [],
    actor_id: UUID | None,
    emitter_id: UUID,
    shift_reason: str | None = None,
) -> list[UUID]:
    derived_runs = _own_runs(db, derived_from_test_record_ids, emitter_id)
    removed_runs = _own_runs(db, remove_derived_from_test_record_ids, emitter_id)
    if derived_from_intercept_entry_ids:
        found_ids = {
            e.id
            for e in db.query(InterceptEntry.id).filter(InterceptEntry.id.in_(derived_from_intercept_entry_ids)).all()
        }
        missing = set(derived_from_intercept_entry_ids) - found_ids
        if missing:
            raise HTTPException(status.HTTP_404_NOT_FOUND, f"Unknown intercept entry id(s): {missing}")

    updated_ids: list[UUID] = []
    for item in planned:
        mode = item.mode
        changes = name_the_change(db, apply_and_diff(mode, item.metadata_changes))
        old_names = mode.source_names
        if item.source_id is not None:
            set_mode_sources(mode, [db.get(Source, item.source_id)])
        if item.add_source_id is not None:
            add_mode_sources(mode, [db.get(Source, item.add_source_id)])
        if mode.source_names != old_names:
            changes["sources"] = {"old": sources_label(old_names), "new": sources_label(mode.source_names)}
        line_fields = item.line_fields.model_dump()
        changes.update(apply_and_diff(mode.line, line_fields))
        try:
            mode.line.dsl_text = render_mode_line(
                pri_type=mode.pri_type, **{k: v for k, v in line_fields.items() if k not in _NON_DSL_LINE_FIELDS}
            )
        except DslSyntaxError:
            mode.line.dsl_text = None

        # Test-derived: linked to each run it isn't linked to already.
        already = {
            r.test_record_id
            for r in db.query(TestRecordMode.test_record_id).filter(
                TestRecordMode.mode_id == mode.id, TestRecordMode.link_type == TestRecordModeLinkType.derived
            )
        }
        linked = [r for r in derived_runs if r.id not in already]
        for run in linked:
            db.add(
                TestRecordMode(
                    test_record_id=run.id, mode_id=mode.id, mode_name=mode.name, link_type=TestRecordModeLinkType.derived
                )
            )
        if linked:
            changes["derived_from_tests"] = {"old": None, "new": ", ".join(r.title for r in linked)}
        # No longer test-derived from these runs: their links go.
        unlinked = [r for r in removed_runs if r.id in already]
        if unlinked:
            db.query(TestRecordMode).filter(
                TestRecordMode.mode_id == mode.id,
                TestRecordMode.link_type == TestRecordModeLinkType.derived,
                TestRecordMode.test_record_id.in_([r.id for r in unlinked]),
            ).delete(synchronize_session=False)
            changes["derived_from_tests_removed"] = {"old": ", ".join(r.title for r in unlinked), "new": None}
        for intercept_entry_id in derived_from_intercept_entry_ids:
            db.add(InterceptEntryMode(intercept_entry_id=intercept_entry_id, mode_id=mode.id))

        summary = f"Batch-updated Mode '{mode.name}'"
        if linked:
            summary += f" (test-derived: {', '.join(repr(r.title) for r in linked)})"
        if unlinked:
            summary += f" (no longer test-derived: {', '.join(repr(r.title) for r in unlinked)})"
        if shift_reason:
            summary += f" — {shift_reason}"
        record_audit(
            db,
            actor_id=actor_id,
            action=AuditAction.update,
            entity_type=AuditEntityType.mode.value,
            entity_id=mode.id,
            summary=summary,
            changes=changes,
            emitter_id=emitter_id,
        )
        updated_ids.append(mode.id)

    return updated_ids
