"""The sensor, characterized: its profiles (what it can tell apart, each value with where it comes from), the
characterization tests that measure them, and every operational mode's plan — what the app predicts the sensor's
reports from. Viewers read; editors change. App-only: nothing here reaches an Emitter, a version or an export."""

from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.core.csrf import verify_csrf
from app.core.enums import AuditAction, AuditEntityType, Role
from app.database import get_db
from app.deps import require_role
from app.models.emitter import Emitter
from app.models.operational_mode import OperationalMode
from app.models.sensor import CharacterizationTest, SensorProfile
from app.services.audit_service import apply_and_diff, record_audit, snapshot

router = APIRouter(prefix="/sensor", tags=["sensor"])

# What a profile can say, by key (the app names and explains them).
PROFILE_KEYS = (
    "pri_tol_us",
    "pri_tol_pct",
    "min_pulses",
    "min_frames",
    "max_positions",
    "max_elements",
    "window_ms",
    "jitter_fixed_pct",
    "rf_sep_mhz",
    "pw_sep_us",
    "rf_acc_mhz",
    "pri_acc_us",
    "pw_acc_us",
)
TEST_KINDS = (
    "rf_sep",
    "pw_sep",
    "pri_sep",
    "stagger_gap",
    "stagger_positions",
    "ds_pulses",
    "ds_gap",
    "ds_elements",
    "jitter_fixed",
    "rf_acc",
    "pri_acc",
    "pw_acc",
)


class ProfileValue(BaseModel):
    value: float | None = Field(default=None, ge=0, le=1e9)
    source: Literal["documented", "measured", "estimate"] = "estimate"
    note: str | None = Field(default=None, max_length=2000)
    # The test that measured it.
    test_id: UUID | None = None


def _check_values(v: dict[str, ProfileValue]) -> dict[str, ProfileValue]:
    unknown = set(v) - set(PROFILE_KEYS)
    if unknown:
        raise ValueError(f"unknown profile values: {', '.join(sorted(unknown))}")
    return v


class ProfileIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=4000)
    is_default: bool = False
    values: dict[str, ProfileValue] = Field(default_factory=dict)

    _values = field_validator("values")(classmethod(lambda cls, v: _check_values(v)))


class ProfileUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=4000)
    is_default: bool | None = None
    values: dict[str, ProfileValue] | None = None

    _values = field_validator("values")(classmethod(lambda cls, v: v if v is None else _check_values(v)))


class ProfileOut(BaseModel):
    id: UUID
    name: str
    description: str | None
    is_default: bool
    values: dict
    tests_count: int
    created_at: str
    updated_at: str


class StepResult(BaseModel):
    trials: int = Field(default=0, ge=0, le=100_000)
    # Trials where the sensor did it right (separated the two, reported the element, all positions…).
    ok: int = Field(default=0, ge=0, le=100_000)
    # What it reported each trial (accuracy tests): the values, as many as there are.
    reported: list[float] = Field(default_factory=list, max_length=10_000)


class TestIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    profile_id: UUID | None = None
    kind: Literal[TEST_KINDS]  # type: ignore[valid-type]
    setup: dict = Field(default_factory=dict)
    results: list[StepResult] = Field(default_factory=list, max_length=200)
    notes: str | None = Field(default=None, max_length=8000)


class TestUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    profile_id: UUID | None = None
    setup: dict | None = None
    results: list[StepResult] | None = Field(default=None, max_length=200)
    notes: str | None = Field(default=None, max_length=8000)


class TestOut(BaseModel):
    id: UUID
    name: str
    profile_id: UUID | None
    kind: str
    setup: dict
    results: list
    notes: str | None
    created_at: str
    updated_at: str


class LibraryOperationalMode(BaseModel):
    id: UUID
    emitter_id: UUID
    emitter_name: str
    designation: str | None
    parent_id: UUID | None
    name: str
    plan: dict | None
    sort_order: int


def _profile_out(db: Session, p: SensorProfile) -> ProfileOut:
    count = db.query(func.count(CharacterizationTest.id)).filter(CharacterizationTest.profile_id == p.id).scalar() or 0
    return ProfileOut(
        id=p.id,
        name=p.name,
        description=p.description,
        is_default=p.is_default,
        values=p.values or {},
        tests_count=count,
        created_at=p.created_at.isoformat(),
        updated_at=p.updated_at.isoformat(),
    )


def _test_out(t: CharacterizationTest) -> TestOut:
    return TestOut(
        id=t.id,
        name=t.name,
        profile_id=t.profile_id,
        kind=t.kind,
        setup=t.setup or {},
        results=t.results or [],
        notes=t.notes,
        created_at=t.created_at.isoformat(),
        updated_at=t.updated_at.isoformat(),
    )


def _profile_or_404(db: Session, profile_id: UUID) -> SensorProfile:
    p = db.get(SensorProfile, profile_id)
    if p is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Sensor profile not found")
    return p


def _test_or_404(db: Session, test_id: UUID) -> CharacterizationTest:
    t = db.get(CharacterizationTest, test_id)
    if t is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Characterization test not found")
    return t


def _name_free(db: Session, name: str, except_id: UUID | None = None) -> str:
    name = name.strip()
    q = db.query(SensorProfile).filter(func.lower(SensorProfile.name) == name.lower())
    if except_id:
        q = q.filter(SensorProfile.id != except_id)
    if q.first():
        raise HTTPException(status.HTTP_409_CONFLICT, f"A sensor profile is already called '{name}'")
    return name


def _only_default(db: Session, keep: SensorProfile) -> None:
    for other in db.query(SensorProfile).filter(SensorProfile.is_default.is_(True), SensorProfile.id != keep.id):
        other.is_default = False


def _values_json(values: dict[str, ProfileValue]) -> dict:
    return {k: v.model_dump(mode="json") for k, v in values.items()}


# Profiles


@router.get("/profiles", response_model=list[ProfileOut])
def list_profiles(db: Session = Depends(get_db), _=Depends(require_role(Role.viewer))) -> list[ProfileOut]:
    rows = db.query(SensorProfile).order_by(SensorProfile.is_default.desc(), func.lower(SensorProfile.name)).all()
    return [_profile_out(db, p) for p in rows]


@router.post("/profiles", response_model=ProfileOut, status_code=status.HTTP_201_CREATED, dependencies=[Depends(verify_csrf)])
def create_profile(payload: ProfileIn, db: Session = Depends(get_db), user=Depends(require_role(Role.editor))) -> ProfileOut:
    first = db.query(SensorProfile).count() == 0
    p = SensorProfile(
        name=_name_free(db, payload.name),
        description=(payload.description or "").strip() or None,
        # The first one is the default.
        is_default=payload.is_default or first,
        values=_values_json(payload.values),
        created_by=user.id,
    )
    db.add(p)
    db.flush()
    if p.is_default:
        _only_default(db, p)
    record_audit(
        db,
        actor_id=user.id,
        action=AuditAction.create,
        entity_type=AuditEntityType.sensor_profile.value,
        entity_id=p.id,
        summary=f"Added sensor profile '{p.name}'",
        changes=snapshot(p, ["name", "description", "is_default", "values"]),
    )
    db.commit()
    db.refresh(p)
    return _profile_out(db, p)


@router.patch("/profiles/{profile_id}", response_model=ProfileOut, dependencies=[Depends(verify_csrf)])
def update_profile(
    profile_id: UUID, payload: ProfileUpdate, db: Session = Depends(get_db), user=Depends(require_role(Role.editor))
) -> ProfileOut:
    p = _profile_or_404(db, profile_id)
    data = payload.model_dump(exclude_unset=True, exclude={"values"})
    if "name" in data:
        data["name"] = _name_free(db, data["name"], p.id)
    if "description" in data:
        data["description"] = (data["description"] or "").strip() or None
    if data.get("is_default") is False and p.is_default:
        # One stays the default: make another the default instead.
        del data["is_default"]
    if payload.values is not None:
        data["values"] = _values_json(payload.values)
    old_name = p.name
    changes = apply_and_diff(p, data)
    if p.is_default:
        _only_default(db, p)
    if changes:
        record_audit(
            db,
            actor_id=user.id,
            action=AuditAction.update,
            entity_type=AuditEntityType.sensor_profile.value,
            entity_id=p.id,
            summary=f"Updated sensor profile '{old_name}'",
            changes=changes,
        )
    db.commit()
    db.refresh(p)
    return _profile_out(db, p)


@router.delete("/profiles/{profile_id}", status_code=status.HTTP_204_NO_CONTENT, dependencies=[Depends(verify_csrf)])
def delete_profile(profile_id: UUID, db: Session = Depends(get_db), user=Depends(require_role(Role.editor))) -> None:
    """Its tests stay, on their own."""
    p = _profile_or_404(db, profile_id)
    was_default = p.is_default
    record_audit(
        db,
        actor_id=user.id,
        action=AuditAction.delete,
        entity_type=AuditEntityType.sensor_profile.value,
        entity_id=p.id,
        summary=f"Deleted sensor profile '{p.name}'",
        changes=snapshot(p, ["name", "description", "is_default", "values"]),
    )
    db.delete(p)
    db.flush()
    if was_default:
        nxt = db.query(SensorProfile).order_by(func.lower(SensorProfile.name)).first()
        if nxt:
            nxt.is_default = True
    db.commit()


# Characterization tests


@router.get("/tests", response_model=list[TestOut])
def list_tests(
    profile_id: UUID | None = None, db: Session = Depends(get_db), _=Depends(require_role(Role.viewer))
) -> list[TestOut]:
    q = db.query(CharacterizationTest)
    if profile_id:
        q = q.filter(CharacterizationTest.profile_id == profile_id)
    return [_test_out(t) for t in q.order_by(CharacterizationTest.created_at.desc()).all()]


@router.get("/tests/{test_id}", response_model=TestOut)
def get_test(test_id: UUID, db: Session = Depends(get_db), _=Depends(require_role(Role.viewer))) -> TestOut:
    return _test_out(_test_or_404(db, test_id))


def _check_results(results: list[StepResult]) -> list[dict]:
    for i, r in enumerate(results):
        if r.ok > r.trials:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, f"Step {i + 1}: more right than tried")
    return [r.model_dump() for r in results]


@router.post("/tests", response_model=TestOut, status_code=status.HTTP_201_CREATED, dependencies=[Depends(verify_csrf)])
def create_test(payload: TestIn, db: Session = Depends(get_db), user=Depends(require_role(Role.editor))) -> TestOut:
    if payload.profile_id:
        _profile_or_404(db, payload.profile_id)
    t = CharacterizationTest(
        name=payload.name.strip(),
        profile_id=payload.profile_id,
        kind=payload.kind,
        setup=payload.setup,
        results=_check_results(payload.results),
        notes=(payload.notes or "").strip() or None,
        created_by=user.id,
    )
    db.add(t)
    db.flush()
    record_audit(
        db,
        actor_id=user.id,
        action=AuditAction.create,
        entity_type=AuditEntityType.characterization_test.value,
        entity_id=t.id,
        summary=f"Added characterization test '{t.name}' ({t.kind})",
        changes=snapshot(t, ["name", "kind", "setup"]),
    )
    db.commit()
    db.refresh(t)
    return _test_out(t)


@router.patch("/tests/{test_id}", response_model=TestOut, dependencies=[Depends(verify_csrf)])
def update_test(
    test_id: UUID, payload: TestUpdate, db: Session = Depends(get_db), user=Depends(require_role(Role.editor))
) -> TestOut:
    t = _test_or_404(db, test_id)
    data = payload.model_dump(exclude_unset=True, exclude={"results"})
    if data.get("profile_id"):
        _profile_or_404(db, data["profile_id"])
    if "name" in data:
        data["name"] = data["name"].strip()
    if "notes" in data:
        data["notes"] = (data["notes"] or "").strip() or None
    if payload.results is not None:
        data["results"] = _check_results(payload.results)
    changes = apply_and_diff(t, data)
    if changes:
        record_audit(
            db,
            actor_id=user.id,
            action=AuditAction.update,
            entity_type=AuditEntityType.characterization_test.value,
            entity_id=t.id,
            summary=f"Updated characterization test '{t.name}'",
            # Results can be long: which fields changed is enough.
            changes={k: v for k, v in changes.items() if k != "results"} or {"results": {"old": "…", "new": "…"}},
        )
    db.commit()
    db.refresh(t)
    return _test_out(t)


@router.delete("/tests/{test_id}", status_code=status.HTTP_204_NO_CONTENT, dependencies=[Depends(verify_csrf)])
def delete_test(test_id: UUID, db: Session = Depends(get_db), user=Depends(require_role(Role.editor))) -> None:
    t = _test_or_404(db, test_id)
    record_audit(
        db,
        actor_id=user.id,
        action=AuditAction.delete,
        entity_type=AuditEntityType.characterization_test.value,
        entity_id=t.id,
        summary=f"Deleted characterization test '{t.name}' ({t.kind})",
        changes=snapshot(t, ["name", "kind", "setup"]),
    )
    db.delete(t)
    db.commit()


# Every operational mode's plan, to predict from


@router.get("/library", response_model=list[LibraryOperationalMode])
def library(db: Session = Depends(get_db), _=Depends(require_role(Role.viewer))) -> list[LibraryOperationalMode]:
    """Every operational mode of every Emitter (not deleted), with its plan and where it sits — the app works out its
    effective plan (from the ones above it) and what the sensor will report."""
    rows = (
        db.query(OperationalMode, Emitter)
        .join(Emitter, OperationalMode.emitter_id == Emitter.id)
        .filter(Emitter.is_deleted.is_(False))
        .order_by(func.lower(Emitter.name), OperationalMode.sort_order)
        .all()
    )
    return [
        LibraryOperationalMode(
            id=op.id,
            emitter_id=e.id,
            emitter_name=e.name,
            designation=e.designation,
            parent_id=op.parent_id,
            name=op.name,
            plan=op.plan,
            sort_order=op.sort_order,
        )
        for op, e in rows
    ]
