"""Discard: put an MDF or a Platform back as its latest saved version had it —
the changes "Not saved" lists, undone, as an Emitter's Discard does.

An MDF: its Platform pins (each at the version it pinned) and its dwell files
(each at the version it pinned). A Platform: its Emitter pins and the fields
of its own that go into its export (affiliation, base, speed). Anything
deleted since (a Platform, an Emitter, a dwell file or its version) can't be
put back and is said so. Audited, with what changed."""

import uuid

from sqlalchemy.orm import Session

from app.core.enums import AuditAction, AuditEntityType
from app.models.dwell import DwellFile, DwellFileVersion, MdfDwellLink
from app.models.emitter import Emitter
from app.models.emitter_version import EmitterVersion
from app.models.mdf import Mdf, MdfPlatformLink, MdfVersion
from app.models.platform import Platform, PlatformEmitterLink, PlatformVersion
from app.services.audit_service import record_audit
from app.services.pinned_changes import mdf_unsaved, platform_unsaved


class NothingToDiscard(ValueError):
    pass


def _latest(db: Session, model, owner_col, owner_id):
    return db.query(model).filter(owner_col == owner_id).order_by(model.version_number.desc()).first()


def _said(entries: list[dict]) -> list[str]:
    return [f"{e['scope']} {e['label'].lower()}" for e in entries]


def _sync(db: Session, rows: dict[str, object], wanted: dict[str, str], version_attr: str, make) -> None:
    """Rows by item id put to `wanted` ({item id: version id}): extra ones
    removed, changed ones repinned, missing ones made with `make`."""
    for item_id, row in rows.items():
        if item_id not in wanted:
            db.delete(row)
        elif str(getattr(row, version_attr)) != wanted[item_id]:
            setattr(row, version_attr, uuid.UUID(wanted[item_id]))
    for item_id, version_id in wanted.items():
        if item_id not in rows:
            db.add(make(item_id, version_id))


def discard_mdf(db: Session, mdf: Mdf, user_id) -> dict:
    latest = _latest(db, MdfVersion, MdfVersion.mdf_id, mdf.id)
    if latest is None:
        raise NothingToDiscard("Nothing saved to go back to yet — save a version first")
    undone = mdf_unsaved(db, mdf)["entries"]
    if not undone:
        raise NothingToDiscard(f"Nothing to discard — it's as v{latest.version_number} has it")
    snap = latest.snapshot
    skipped: list[str] = []

    wanted: dict[str, str] = {}
    for link in snap.get("links", []):
        if db.get(Platform, uuid.UUID(link["platform_id"])) and db.get(PlatformVersion, uuid.UUID(link["platform_version_id"])):
            wanted[link["platform_id"]] = link["platform_version_id"]
        else:
            skipped.append(f"Platform '{link['platform_name']}' (deleted since)")
    rows = {str(r.platform_id): r for r in db.query(MdfPlatformLink).filter(MdfPlatformLink.mdf_id == mdf.id)}
    _sync(
        db, rows, wanted, "platform_version_id",
        lambda pid, vid: MdfPlatformLink(mdf_id=mdf.id, platform_id=uuid.UUID(pid), platform_version_id=uuid.UUID(vid)),
    )  # fmt: skip

    if "dwell_files" in snap:
        wanted_d: dict[str, str] = {}
        for d in snap["dwell_files"]:
            if db.get(DwellFile, uuid.UUID(d["dwell_file_id"])) and db.get(DwellFileVersion, uuid.UUID(d["version_id"])):
                wanted_d[d["dwell_file_id"]] = d["version_id"]
            else:
                skipped.append(f"Dwell file '{d['name']}' (deleted since)")
        rows_d = {str(r.dwell_file_id): r for r in db.query(MdfDwellLink).filter(MdfDwellLink.mdf_id == mdf.id)}
        _sync(
            db, rows_d, wanted_d, "dwell_file_version_id",
            lambda fid, vid: MdfDwellLink(mdf_id=mdf.id, dwell_file_id=uuid.UUID(fid), dwell_file_version_id=uuid.UUID(vid)),
        )  # fmt: skip

    said = _said(undone)
    record_audit(
        db,
        actor_id=user_id,
        action=AuditAction.update,
        entity_type=AuditEntityType.mdf_link.value,
        entity_id=mdf.id,
        summary=f"Discarded unsaved changes in MDF '{mdf.name}' — back to v{latest.version_number}: " + "; ".join(said),
        changes={"discarded": said, "back_to_version": latest.version_number, "not_put_back": skipped},
    )
    db.commit()
    return {"back_to_version": latest.version_number, "discarded": said, "not_put_back": skipped}


_DEFAULTS = {"hostility": "UNKNOWN", "base": "UNKNOWN", "speed_min": None, "speed_max": None, "speed_unit": "kmh"}
_LEGACY_ALLEGIANCE = {"hostile": "HOSTILE", "neutral": "NEUTRAL", "friendly": "FRIEND"}


def discard_platform(db: Session, platform: Platform, user_id) -> dict:
    latest = _latest(db, PlatformVersion, PlatformVersion.platform_id, platform.id)
    if latest is None:
        raise NothingToDiscard("Nothing saved to go back to yet — save a version first")
    undone = platform_unsaved(db, platform)["entries"]
    if not undone:
        raise NothingToDiscard(f"Nothing to discard — it's as v{latest.version_label} has it")
    snap = latest.snapshot
    skipped: list[str] = []

    wanted: dict[str, str] = {}
    for link in snap.get("links", []):
        if db.get(Emitter, uuid.UUID(link["emitter_id"])) and db.get(EmitterVersion, uuid.UUID(link["emitter_version_id"])):
            wanted[link["emitter_id"]] = link["emitter_version_id"]
        else:
            skipped.append(f"Emitter '{link['emitter_name']}' (deleted since)")
    rows = {str(r.emitter_id): r for r in db.query(PlatformEmitterLink).filter(PlatformEmitterLink.platform_id == platform.id)}
    _sync(
        db, rows, wanted, "emitter_version_id",
        lambda eid, vid: PlatformEmitterLink(platform_id=platform.id, emitter_id=uuid.UUID(eid), emitter_version_id=uuid.UUID(vid)),
    )  # fmt: skip

    # Its own exported fields, as saved (a version from before them: their defaults).
    for field, default in _DEFAULTS.items():
        value = snap.get(field, default)
        if field == "hostility" and field not in snap:
            value = _LEGACY_ALLEGIANCE.get(snap.get("allegiance") or "", default)
        setattr(platform, field, value)

    said = _said(undone)
    record_audit(
        db,
        actor_id=user_id,
        action=AuditAction.update,
        entity_type=AuditEntityType.platform_link.value,
        entity_id=platform.id,
        summary=f"Discarded unsaved changes in Platform '{platform.name}' — back to v{latest.version_label}: " + "; ".join(said),
        changes={"discarded": said, "back_to_version": latest.version_number, "not_put_back": skipped},
    )
    db.commit()
    return {"back_to_version": latest.version_number, "discarded": said, "not_put_back": skipped}
