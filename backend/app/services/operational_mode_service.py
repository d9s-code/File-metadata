"""Linking a Mode to its Emitter's operational modes (one or several), a Mode
to one of its scans, an operational mode to its scans (one or several)."""

from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from app.models.emitter_scan import EmitterScan
from app.models.operational_mode import OperationalMode
from app.services.links import id_list


def check_operational_mode(db: Session, emitter_id: UUID, operational_mode_id: UUID | None) -> None:
    """Raises unless it's one of this Emitter's operational modes (None — no link — is fine)."""
    if operational_mode_id is None:
        return
    row = db.get(OperationalMode, operational_mode_id)
    if row is None or row.emitter_id != emitter_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "That operational mode isn't one of this Emitter's")


def check_scan(db: Session, emitter_id: UUID, scan_id: UUID | None) -> None:
    """Raises unless it's one of this Emitter's scans (None — none of its own — is fine)."""
    if scan_id is None:
        return
    row = db.get(EmitterScan, scan_id)
    if row is None or row.emitter_id != emitter_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "That scan isn't one of this Emitter's")


def check_operational_modes(db: Session, emitter_id: UUID, ids) -> None:
    for i in ids or []:
        check_operational_mode(db, emitter_id, UUID(str(i)))


def check_scans(db: Session, emitter_id: UUID, ids) -> None:
    for i in ids or []:
        check_scan(db, emitter_id, UUID(str(i)))


def listed(data: dict, single: str, plural: str) -> dict:
    """A request's link(s) as both fields: `plural` (the list, as given — or the
    single one, when only that is) and `single` (its first). Neither given:
    nothing changes."""
    if plural in data and data[plural] is not None:
        ids = id_list(data.pop(plural))
        data.pop(single, None)
    elif single in data:
        data.pop(plural, None)
        ids = id_list([data.pop(single)])
    else:
        data.pop(plural, None)
        return data
    data[plural] = ids
    data[single] = UUID(ids[0]) if ids else None
    return data


def name_the_change(db: Session, changes: dict) -> dict:
    """An audit diff's operational modes and scans as their names ("TRACK, SEARCH")."""
    for single, plural, model, label in (
        ("operational_mode_id", "operational_mode_ids", OperationalMode, "operational_mode"),
        ("scan_id", "scan_ids", EmitterScan, "scan"),
    ):
        one = changes.pop(single, None)
        many = changes.pop(plural, None)
        change = many or one
        if change is None:
            continue

        def names(raw, model=model) -> str | None:
            ids = raw if isinstance(raw, list) else [raw] if raw else []
            rows = [db.get(model, UUID(str(i))) for i in ids]
            text = ", ".join(r.name for r in rows if r)
            return text or None

        changes[label] = {"old": names(change.get("old")), "new": names(change.get("new"))}
    return changes
