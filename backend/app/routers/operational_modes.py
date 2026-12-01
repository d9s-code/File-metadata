"""A radar's operational modes (volume search, track…), each Emitter's own,
in a tree: TRACK holds Track 1, 2, 3, and those can hold more. Its Modes are
linked to the one they're transmitted in and take its scan (or the nearest
one above it that has one) for the dwell planner; values set on
an operational mode are set on every Mode under it. Edited like EW Groups:
only by the editor holding the Emitter, saved with its versions."""

from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.core.csrf import verify_csrf
from app.core.enums import AuditAction, AuditEntityType, PriType, Role
from app.database import get_db
from app.deps import require_emitter_checkout, require_role
from app.models.emitter import Emitter
from app.models.ew_group import EwGroup
from app.models.mode import Mode
from app.models.operational_mode import OperationalMode
from app.schemas.mode import BatchModeFieldEdit, ModeBatchEditResult
from app.schemas.operational_mode import (
    Emission,
    GenerateFromPlan,
    OperationalModeCreate,
    OperationalModeOrder,
    OperationalModeOut,
    OperationalModeSetValues,
    OperationalModeUpdate,
    PlanParameterRename,
)
from app.services import plan_params
from app.services.audit_service import apply_and_diff, record_audit, snapshot
from app.services.mode_batch_service import apply_batch_edit, plan_batch_edit
from app.services.links import any_of, operational_modes_of, set_operational_modes
from app.services.operational_mode_service import check_scans, listed, name_the_change

router = APIRouter(prefix="/emitters/{emitter_id}/operational-modes", tags=["operational-modes"])

_FIELDS = ["name", "parent_id", "description", "scan_id", "scan_ids", "emission", "sort_order", "plan"]


def _next_place(db: Session, emitter_id: UUID, parent_id: UUID | None) -> int:
    """After its siblings."""
    top = (
        db.query(func.max(OperationalMode.sort_order))
        .filter(
            OperationalMode.emitter_id == emitter_id,
            OperationalMode.parent_id.is_(None) if parent_id is None else OperationalMode.parent_id == parent_id,
        )
        .scalar()
    )
    return 0 if top is None else top + 1


def _emitter_or_404(db: Session, emitter_id: UUID) -> Emitter:
    emitter = db.get(Emitter, emitter_id)
    if emitter is None or emitter.is_deleted:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Emitter not found")
    return emitter


def _get_or_404(db: Session, emitter_id: UUID, operational_mode_id: UUID) -> OperationalMode:
    row = db.get(OperationalMode, operational_mode_id)
    if row is None or row.emitter_id != emitter_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Operational mode not found")
    return row


def _with_count(db: Session, row: OperationalMode) -> OperationalMode:
    row.modes_count = db.query(func.count(Mode.id)).filter(any_of(Mode.operational_mode_ids, [row.id])).scalar() or 0
    return row


def _check_name(db: Session, emitter_id: UUID, name: str, parent_id: UUID | None, own_id: UUID | None = None) -> str:
    """Not blank, and not a sibling's name (the same name under another parent is fine)."""
    name = name.strip()
    if not name:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "An operational mode needs a name")
    clash = db.query(OperationalMode.id).filter(
        OperationalMode.emitter_id == emitter_id,
        OperationalMode.name == name,
        OperationalMode.parent_id.is_(None) if parent_id is None else OperationalMode.parent_id == parent_id,
    )
    if own_id is not None:
        clash = clash.filter(OperationalMode.id != own_id)
    if clash.first():
        where = "at the top" if parent_id is None else f"under '{db.get(OperationalMode, parent_id).name}'"
        raise HTTPException(status.HTTP_409_CONFLICT, f"There's already an operational mode called '{name}' {where}")
    return name


def _below(db: Session, emitter_id: UUID, root_id: UUID) -> list[UUID]:
    """It and every operational mode under it, at any depth."""
    children: dict[UUID | None, list[UUID]] = {}
    for row_id, parent_id in db.query(OperationalMode.id, OperationalMode.parent_id).filter(
        OperationalMode.emitter_id == emitter_id
    ):
        children.setdefault(parent_id, []).append(row_id)
    out, todo = [], [root_id]
    while todo:
        current = todo.pop()
        out.append(current)
        todo.extend(children.get(current, []))
    return out


def _check_parent(db: Session, emitter_id: UUID, parent_id: UUID | None, own_id: UUID | None = None) -> None:
    """One of this Emitter's, and — when moving one — not it or anything under it."""
    if parent_id is None:
        return
    parent = db.get(OperationalMode, parent_id)
    if parent is None or parent.emitter_id != emitter_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "That operational mode to put it under isn't one of this Emitter's")
    if own_id is not None and parent_id in _below(db, emitter_id, own_id):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "It can't go under itself or one of its own")


def _emission(db: Session, emitter_id: UUID, emission: Emission | None) -> dict | None:
    """As kept, once every Mode in its timeline is one of this Emitter's."""
    if emission is None:
        return None
    ids = set(emission.mode_ids())
    if ids:
        found = {
            m_id
            for (m_id,) in db.query(Mode.id).join(EwGroup, Mode.ew_group_id == EwGroup.id).filter(
                Mode.id.in_(ids), EwGroup.emitter_id == emitter_id
            )
        }
        if ids - found:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "A pulse group's Mode isn't one of this Emitter's")
    return emission.stored()


@router.get("", response_model=list[OperationalModeOut])
def list_operational_modes(
    emitter_id: UUID, db: Session = Depends(get_db), _=Depends(require_role(Role.viewer))
) -> list[OperationalMode]:
    _emitter_or_404(db, emitter_id)
    rows = (
        db.query(OperationalMode)
        .filter(OperationalMode.emitter_id == emitter_id)
        .order_by(OperationalMode.sort_order, OperationalMode.name)
        .all()
    )
    # Each Mode counts in every operational mode it's in.
    counts: dict[str, int] = {}
    if rows:
        for (ids,) in db.query(Mode.operational_mode_ids).filter(any_of(Mode.operational_mode_ids, [r.id for r in rows])):
            for i in ids or []:
                counts[i] = counts.get(i, 0) + 1
    for row in rows:
        row.modes_count = counts.get(str(row.id), 0)
    return rows


@router.post(
    "", response_model=OperationalModeOut, status_code=status.HTTP_201_CREATED, dependencies=[Depends(verify_csrf)]
)
def create_operational_mode(
    emitter_id: UUID,
    payload: OperationalModeCreate,
    db: Session = Depends(get_db),
    user=Depends(require_emitter_checkout()),
) -> OperationalMode:
    _emitter_or_404(db, emitter_id)
    data = payload.model_dump()
    data["plan"] = plan_params.split_diverged(db, emitter_id, None, payload.plan.stored() if payload.plan else None, [])
    data["emission"] = _emission(db, emitter_id, payload.emission)
    _check_parent(db, emitter_id, data["parent_id"])
    listed(data, "scan_id", "scan_ids")
    check_scans(db, emitter_id, data.get("scan_ids"))
    data["name"] = _check_name(db, emitter_id, data["name"], data["parent_id"])
    if data["sort_order"] is None:
        data["sort_order"] = _next_place(db, emitter_id, data["parent_id"])
    row = OperationalMode(emitter_id=emitter_id, **data)
    db.add(row)
    db.flush()
    record_audit(
        db,
        actor_id=user.id,
        action=AuditAction.create,
        entity_type=AuditEntityType.operational_mode.value,
        entity_id=row.id,
        summary=f"Created operational mode '{row.name}'",
        changes=payload.model_dump(mode="json"),
        emitter_id=emitter_id,
    )
    db.commit()
    db.refresh(row)
    return _with_count(db, row)


@router.patch("/{operational_mode_id}", response_model=OperationalModeOut, dependencies=[Depends(verify_csrf)])
def update_operational_mode(
    emitter_id: UUID,
    operational_mode_id: UUID,
    payload: OperationalModeUpdate,
    db: Session = Depends(get_db),
    user=Depends(require_emitter_checkout()),
) -> OperationalMode:
    row = _get_or_404(db, emitter_id, operational_mode_id)
    data = payload.model_dump(exclude_unset=True)
    sync_params = data.pop("sync_params", None) or []
    if "plan" in data:
        data["plan"] = plan_params.split_diverged(
            db, emitter_id, row.id, payload.plan.stored() if payload.plan else None, sync_params
        )
    if "emission" in data:
        data["emission"] = _emission(db, emitter_id, payload.emission)
    parent_id = data.get("parent_id", row.parent_id)
    if "parent_id" in data:
        _check_parent(db, emitter_id, parent_id, own_id=row.id)
    if "name" in data and data["name"] is None:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "An operational mode needs a name")
    if "name" in data or "parent_id" in data:
        data["name"] = _check_name(db, emitter_id, data.get("name", row.name), parent_id, own_id=row.id)
    if data.get("sort_order", 0) is None:
        data.pop("sort_order")
    if "parent_id" in data and data["parent_id"] != row.parent_id and "sort_order" not in data:
        data["sort_order"] = _next_place(db, emitter_id, data["parent_id"])
    listed(data, "scan_id", "scan_ids")
    if "scan_ids" in data:
        check_scans(db, emitter_id, data["scan_ids"])
    old_name = row.name
    changes = name_the_change(db, apply_and_diff(row, data))
    record_audit(
        db,
        actor_id=user.id,
        action=AuditAction.update,
        entity_type=AuditEntityType.operational_mode.value,
        entity_id=row.id,
        summary=(
            f"Renamed operational mode '{old_name}' to '{row.name}'"
            if row.name != old_name
            else f"Updated operational mode '{row.name}'"
        ),
        changes=changes,
        emitter_id=emitter_id,
    )
    if sync_params and "plan" in data:
        db.flush()
        try:
            plan_params.sync(db, emitter_id, row, sync_params, user.id)
        except HTTPException:
            db.rollback()  # all or nothing: not here either
            raise
    db.commit()
    db.refresh(row)
    return _with_count(db, row)


@router.patch("/parameters/{param_id}", response_model=list[OperationalModeOut], dependencies=[Depends(verify_csrf)])
def rename_plan_parameter(
    emitter_id: UUID,
    param_id: str,
    payload: PlanParameterRename,
    db: Session = Depends(get_db),
    user=Depends(require_emitter_checkout()),
) -> list[OperationalMode]:
    """Names a linked plan parameter (or takes its name off) in every plan that uses it."""
    _emitter_or_404(db, emitter_id)
    try:
        plan_params.rename(db, emitter_id, param_id, payload.name, user.id)
    except HTTPException:
        db.rollback()
        raise
    db.commit()
    return [_with_count(db, r) for r in db.query(OperationalMode).filter(OperationalMode.emitter_id == emitter_id)]


@router.delete("/{operational_mode_id}", status_code=status.HTTP_204_NO_CONTENT, dependencies=[Depends(verify_csrf)])
def delete_operational_mode(
    emitter_id: UUID,
    operational_mode_id: UUID,
    db: Session = Depends(get_db),
    user=Depends(require_emitter_checkout()),
) -> None:
    """What was under it — its Modes and the operational modes below it —
    moves up to its parent (to none / the top when it has none)."""
    row = _get_or_404(db, emitter_id, operational_mode_id)
    in_it = db.query(Mode).filter(any_of(Mode.operational_mode_ids, [row.id])).all()
    linked = len(in_it)
    children = db.query(OperationalMode).filter(OperationalMode.parent_id == row.id).all()
    for child in children:
        # A child whose name its new siblings already have can't move up.
        _check_name(db, emitter_id, child.name, row.parent_id, own_id=child.id)
    record_audit(
        db,
        actor_id=user.id,
        action=AuditAction.delete,
        entity_type=AuditEntityType.operational_mode.value,
        entity_id=row.id,
        summary=f"Deleted operational mode '{row.name}'"
        + (f" ({linked} Mode(s) and {len(children)} operational mode(s) moved up)" if linked or children else ""),
        changes=snapshot(row, _FIELDS),
        emitter_id=emitter_id,
    )
    # Its Modes move up: its place in each Mode's list goes to its parent (or, at the top, just goes).
    for mode in in_it:
        ids = operational_modes_of(mode)
        up = [str(row.parent_id)] if row.parent_id else []
        set_operational_modes(mode, [x for i in ids for x in (up if i == str(row.id) else [i])])
    for child in children:
        child.parent_id = row.parent_id
    db.flush()
    db.delete(row)
    db.commit()


@router.post("/order", response_model=list[OperationalModeOut], dependencies=[Depends(verify_csrf)])
def order_operational_modes(
    emitter_id: UUID,
    payload: OperationalModeOrder,
    db: Session = Depends(get_db),
    user=Depends(require_emitter_checkout()),
) -> list[OperationalMode]:
    """Puts one parent's operational modes in this order (each of them, once)."""
    _emitter_or_404(db, emitter_id)
    siblings = (
        db.query(OperationalMode)
        .filter(
            OperationalMode.emitter_id == emitter_id,
            OperationalMode.parent_id.is_(None) if payload.parent_id is None else OperationalMode.parent_id == payload.parent_id,
        )
        .all()
    )
    if sorted(map(str, payload.ids)) != sorted(str(s.id) for s in siblings):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "Give every one of them under that parent, each once — they changed since?"
        )
    by_id = {s.id: s for s in siblings}
    before = [s.name for s in sorted(siblings, key=lambda s: (s.sort_order, s.name))]
    for place, op_id in enumerate(payload.ids):
        by_id[op_id].sort_order = place
    after = [by_id[i].name for i in payload.ids]
    if before != after:
        parent = db.get(OperationalMode, payload.parent_id) if payload.parent_id else None
        record_audit(
            db,
            actor_id=user.id,
            action=AuditAction.update,
            entity_type=AuditEntityType.operational_mode.value,
            entity_id=parent.id if parent else None,
            summary=f"Reordered the operational modes {f'under {parent.name!r}' if parent else 'at the top'}",
            changes={"order": {"old": ", ".join(before), "new": ", ".join(after)}},
            emitter_id=emitter_id,
        )
    db.commit()
    return [_with_count(db, by_id[i]) for i in payload.ids]


@router.post(
    "/{operational_mode_id}/set-values", response_model=ModeBatchEditResult, dependencies=[Depends(verify_csrf)]
)
def set_values_below(
    emitter_id: UUID,
    operational_mode_id: UUID,
    payload: OperationalModeSetValues,
    db: Session = Depends(get_db),
    user=Depends(require_emitter_checkout()),
) -> ModeBatchEditResult:
    """Sets these values on every Mode under it — it and the operational
    modes below it — all or nothing: one Mode the values don't suit (a
    stagger given a PRI range, a min above its max) refuses them all, each
    listed. Audited on each Mode."""
    row = _get_or_404(db, emitter_id, operational_mode_id)
    values = payload.given()
    if not values:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Nothing to set")
    below = _below(db, emitter_id, row.id)
    mode_ids = [m for (m,) in db.query(Mode.id).filter(any_of(Mode.operational_mode_ids, below))]
    if not mode_ids:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, f"No Modes are under '{row.name}' yet")
    planned, errors = plan_batch_edit(
        db, emitter_id=emitter_id, mode_ids=mode_ids, fields=BatchModeFieldEdit(), line_values=values
    )
    if errors:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, detail=[e.model_dump(mode="json") for e in errors])
    updated = apply_batch_edit(
        db,
        planned=planned,
        derived_from_test_record_ids=[],
        actor_id=user.id,
        emitter_id=emitter_id,
        shift_reason=f"set on operational mode '{row.name}'",
    )
    db.commit()
    return ModeBatchEditResult(updated_mode_ids=updated, count=len(updated))


@router.post(
    "/{operational_mode_id}/generate",
    response_model=ModeBatchEditResult,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(verify_csrf)],
)
def generate_from_plan(
    emitter_id: UUID,
    operational_mode_id: UUID,
    payload: GenerateFromPlan,
    db: Session = Depends(get_db),
    user=Depends(require_emitter_checkout()),
) -> ModeBatchEditResult:
    """A Mode for each combination given (Fixed, or Stagger for a stagger's steps) — the cartesian product of the
    values set on an operational mode — linked to it, named "<prefix> n"
    (skipping names its EW Group has), all or nothing, in one generation batch
    deletable together. The admin's Mode defaults give the deltas and
    confirmation."""
    from app.models.mode import ModeGenerationBatch
    from app.models.source import Source
    from app.routers.modes import create_mode_record
    from app.schemas.mode import ModeCreate, ModeLineFields, validate_pri_type_fields
    from app.services import app_settings

    row = _get_or_404(db, emitter_id, operational_mode_id)
    group = db.get(EwGroup, payload.ew_group_id)
    source = db.get(Source, payload.source_id)
    if group is None or group.emitter_id != emitter_id or source is None or source.emitter_id != emitter_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Pick an EW Group and a Source of this Emitter")
    if payload.jitter_max_us < payload.jitter_min_us:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "The jitter max is below its min")
    defaults = app_settings.mode_defaults(db)
    lines = []
    for i, c in enumerate(payload.combinations, start=1):
        stagger = bool(c.pri_stagger_values_us)
        try:
            if c.rf_max_mhz < c.rf_min_mhz or c.pw_max_us < c.pw_min_us or (not stagger and c.pri_max_us < c.pri_min_us):
                raise ValueError("a max is below its min")
            common = {
                "rf_min_mhz": c.rf_min_mhz,
                "rf_max_mhz": c.rf_max_mhz,
                "pw_min_us": c.pw_min_us,
                "pw_max_us": c.pw_max_us,
                "rf_delta": float(defaults["rf_delta"]),
                "pw_delta": float(defaults["pw_delta"]),
                "rf_range_matching": False,
                "pw_range_matching": False,
                "pri_range_matching": False,
            }
            if stagger:
                fields = ModeLineFields(
                    **common,
                    pri_stagger_values_us=c.pri_stagger_values_us,
                    frame_time_delta_us=(
                        c.frame_time_delta_us if c.frame_time_delta_us is not None else float(defaults["frame_time_delta_us"])
                    ),
                )
            else:
                fields = ModeLineFields(
                    **common,
                    pri_min_us=c.pri_min_us,
                    pri_max_us=c.pri_max_us,
                    jitter_min_us=payload.jitter_min_us,
                    jitter_max_us=payload.jitter_max_us,
                    pri_delta=float(defaults["pri_delta"]),
                    jitter_delta=float(defaults["jitter_delta"]) or None,
                )
            validate_pri_type_fields(PriType.stagger if stagger else PriType.fixed, fields)
        except ValueError as exc:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, f"Combination {i} can't be a Mode: {exc}")
        lines.append((PriType.stagger if stagger else PriType.fixed, fields))
    batch = ModeGenerationBatch(
        ew_group_id=group.id, source_id=source.id, name_prefix=payload.name_prefix.strip(), created_by=user.id
    )
    db.add(batch)
    db.flush()
    used = {name for (name,) in db.query(Mode.name).filter(Mode.ew_group_id == group.id)}
    counter = 1
    created = []
    for pri_type, fields in lines:
        while f"{batch.name_prefix} {counter}" in used:
            counter += 1
        name = f"{batch.name_prefix} {counter}"
        used.add(name)
        counter += 1
        mode = create_mode_record(
            db,
            group,
            ModeCreate(source_id=source.id, name=name, pri_type=pri_type, line=fields, operational_mode_id=row.id),
            user.id,
            generation_batch_id=batch.id,
            note=f"from the plan of operational mode '{row.name}'",
        )
        created.append(mode.id)
    db.commit()
    return ModeBatchEditResult(updated_mode_ids=created, count=len(created))
