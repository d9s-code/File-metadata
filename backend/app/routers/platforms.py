from datetime import datetime, timezone
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, joinedload

from app.core.csrf import verify_csrf
from app.core.downloads import attachment_disposition
from app.core.enums import AuditAction, AuditEntityType, Role
from app.database import get_db
from app.services import milestones, statuses
from app.deps import require_role
from app.models.emitter import Emitter
from app.models.emitter_version import EmitterVersion
from app.models.platform import Platform, PlatformEmitterLink, PlatformVersion
from app.models.platform_note import PlatformNote
from app.schemas.platform_note import PlatformNoteCreate, PlatformNoteOut
from app.schemas.emitter_version import CommitVersionRequest, DiffOut, StatusTransitionRequest
from app.schemas.platform import (
    PinCandidateOut,
    PlatformCreate,
    PlatformLinkCreate,
    PlatformLinkOut,
    PlatformListItem,
    PlatformOut,
    PlatformSummary,
    PlatformUpdate,
)
from app.schemas.platform_version import PlatformVersionDetailOut, PlatformVersionOut
from app.services.audit_service import apply_and_diff, record_audit, snapshot
from app.services.platform_coverage import platform_coverage
from app.services.pin_hygiene import latest_emitter_versions
from app.services.platform_summary import platform_summaries
from app.services.prs_export.packager import build_platform_export_zip
from app.services.rf_range import emitter_rf_range
from app.services.scenario_service import mode_names
from app.services.snapshots import build_platform_snapshot
from app.services.pinned_diff_service import compute_pinned_diff
from app.services.platform_minor import save_minor_version
from app.services.versioning_service import VersionSpec, commit_version, diff_versions, get_version, list_versions
from app.services.prs_export.serializer import sanitize_filename
from app.services.xml_export.xml_exporter_service import XMLExporterService
from fastapi import Response

router = APIRouter(prefix="/platforms", tags=["platforms"])

_VERSION_SPEC = VersionSpec(version_model=PlatformVersion, entity_fk_field="platform_id")


def _get_platform_or_404(db: Session, platform_id: UUID) -> Platform:
    platform = db.get(Platform, platform_id)
    if platform is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Platform not found")
    return platform


@router.get("", response_model=list[PlatformListItem])
def list_platforms(
    include_deleted: bool = False, db: Session = Depends(get_db), _=Depends(require_role(Role.viewer))
) -> list[PlatformListItem]:
    q = db.query(Platform)
    if not include_deleted:
        q = q.filter(Platform.is_deleted.is_(False))
    platforms = q.order_by(Platform.name).all()
    summaries = platform_summaries(db, platforms)
    return [
        PlatformListItem(
            **PlatformOut.model_validate(p).model_dump(), summary=PlatformSummary(**summaries[p.id])
        )
        for p in platforms
    ]


@router.get("/{platform_id}", response_model=PlatformOut)
def get_platform(
    platform_id: UUID, db: Session = Depends(get_db), _=Depends(require_role(Role.viewer))
) -> Platform:
    return _get_platform_or_404(db, platform_id)


@router.post("", response_model=PlatformOut, status_code=status.HTTP_201_CREATED, dependencies=[Depends(verify_csrf)])
def create_platform(
    payload: PlatformCreate, db: Session = Depends(get_db), user=Depends(require_role(Role.editor))
) -> Platform:
    if db.query(Platform).filter(Platform.name == payload.name, Platform.is_deleted.is_(False)).first() is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "Platform name already exists")
    platform = Platform(**payload.model_dump(), created_by=user.id)
    db.add(platform)
    db.flush()
    # No version yet — like an Emitter or an MDF, its first is saved once it
    # pins something (an empty v1 was only ever pinned by mistake).

    record_audit(
        db,
        actor_id=user.id,
        action=AuditAction.create,
        entity_type=AuditEntityType.platform.value,
        entity_id=platform.id,
        summary=f"Created Platform '{platform.name}'",
        changes=payload.model_dump(mode="json"),
    )
    db.commit()
    db.refresh(platform)
    return platform


@router.patch("/{platform_id}", response_model=PlatformOut, dependencies=[Depends(verify_csrf)])
def update_platform(
    platform_id: UUID,
    payload: PlatformUpdate,
    db: Session = Depends(get_db),
    user=Depends(require_role(Role.editor)),
) -> Platform:
    platform = _get_platform_or_404(db, platform_id)
    data = payload.model_dump(exclude_unset=True)
    for key in ("speed_unit", "hostility", "base"):
        if key in data and data[key] is None:
            del data[key]  # Always set: one of its values.
    lo = data.get("speed_min", platform.speed_min)
    hi = data.get("speed_max", platform.speed_max)
    if lo is not None and hi is not None and float(lo) > float(hi):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "The lowest speed can't be above the highest")
    changes = apply_and_diff(platform, data)
    record_audit(
        db,
        actor_id=user.id,
        action=AuditAction.update,
        entity_type=AuditEntityType.platform.value,
        entity_id=platform.id,
        summary=f"Updated Platform '{platform.name}'",
        changes=changes,
    )
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, "Platform name already exists") from exc
    db.refresh(platform)
    return platform


@router.delete("/{platform_id}", status_code=status.HTTP_204_NO_CONTENT, dependencies=[Depends(verify_csrf)])
def delete_platform(
    platform_id: UUID,
    hard: bool = False,
    db: Session = Depends(get_db),
    user=Depends(require_role(Role.editor)),
) -> None:
    platform = _get_platform_or_404(db, platform_id)
    if hard:
        if user.role != Role.admin:
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Hard delete requires admin role")
        record_audit(
            db,
            actor_id=user.id,
            action=AuditAction.delete,
            entity_type=AuditEntityType.platform.value,
            entity_id=platform.id,
            summary=f"Hard-deleted Platform '{platform.name}'",
            changes=snapshot(platform, ["name", "description"]),
        )
        db.delete(platform)
    else:
        platform.is_deleted = True
        platform.deleted_at = datetime.now(timezone.utc)
        record_audit(
            db,
            actor_id=user.id,
            action=AuditAction.delete,
            entity_type=AuditEntityType.platform.value,
            entity_id=platform.id,
            summary=f"Deleted Platform '{platform.name}'",
            changes=snapshot(platform, ["name", "description"]),
        )
    db.commit()


@router.post("/{platform_id}/restore", response_model=PlatformOut, dependencies=[Depends(verify_csrf)])
def restore_platform(
    platform_id: UUID,
    db: Session = Depends(get_db),
    user=Depends(require_role(Role.editor)),
) -> Platform:
    platform = _get_platform_or_404(db, platform_id)
    platform.is_deleted = False
    platform.deleted_at = None
    record_audit(
        db,
        actor_id=user.id,
        action=AuditAction.restore,
        entity_type=AuditEntityType.platform.value,
        entity_id=platform.id,
        summary=f"Restored Platform '{platform.name}'",
    )
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"An active Platform named '{platform.name}' already exists — rename it before restoring this one.",
        ) from exc
    db.refresh(platform)
    return platform


def with_version_numbers(db: Session, links: list[PlatformEmitterLink]) -> list[PlatformLinkOut]:
    """Each link with its pinned version's number and its Emitter's latest."""
    emitter_ids = {link.emitter_id for link in links}
    latest: dict = {}
    if emitter_ids:
        for emitter_id, number, version_id in (
            db.query(EmitterVersion.emitter_id, EmitterVersion.version_number, EmitterVersion.id)
            .filter(EmitterVersion.emitter_id.in_(emitter_ids))
            .all()
        ):
            if emitter_id not in latest or number > latest[emitter_id][0]:
                latest[emitter_id] = (number, version_id)
    pinned = {
        version_id: (number, emitter_rf_range(snapshot), list(mode_names(snapshot).values()))
        for version_id, number, snapshot in db.query(
            EmitterVersion.id, EmitterVersion.version_number, EmitterVersion.snapshot
        )
        .filter(EmitterVersion.id.in_([link.emitter_version_id for link in links]))
        .all()
    } if links else {}
    out = []
    for link in links:
        item = PlatformLinkOut.model_validate(link)
        number, (item.rf_min_mhz, item.rf_max_mhz), item.pinned_mode_names = pinned.get(
            link.emitter_version_id, (None, (None, None), [])
        )
        item.pinned_version_number = number
        if link.emitter_id in latest:
            item.latest_version_number, item.latest_version_id = latest[link.emitter_id]
        out.append(item)
    return out


@router.get("/{platform_id}/links", response_model=list[PlatformLinkOut])
def list_links(
    platform_id: UUID, db: Session = Depends(get_db), _=Depends(require_role(Role.viewer))
) -> list[PlatformLinkOut]:
    _get_platform_or_404(db, platform_id)
    links = db.query(PlatformEmitterLink).filter(PlatformEmitterLink.platform_id == platform_id).all()
    return with_version_numbers(db, links)


@router.get("/{platform_id}/pin-candidates", response_model=list[PinCandidateOut])
def pin_candidates(
    platform_id: UUID, db: Session = Depends(get_db), _=Depends(require_role(Role.viewer))
) -> list[PinCandidateOut]:
    """Every Emitter (not deleted), designation first, for the Pin Emitters list."""
    _get_platform_or_404(db, platform_id)
    emitters = db.query(Emitter).filter(Emitter.is_deleted.is_(False)).all()
    latest = latest_emitter_versions(db, [e.id for e in emitters])
    pinned = {
        link.emitter_id: link.emitter_version.version_number
        for link in db.query(PlatformEmitterLink).filter(PlatformEmitterLink.platform_id == platform_id)
    }
    out = [
        PinCandidateOut(
            emitter_id=e.id,
            name=e.name,
            designation=e.designation,
            status=e.status,
            latest_version_number=latest.get(e.id, (None, None))[0],
            pinned_version_number=pinned.get(e.id),
        )
        for e in emitters
    ]
    return sorted(out, key=lambda c: (c.designation is None, (c.designation or "").lower(), c.name.lower()))


@router.post(
    "/{platform_id}/links/repin-latest", response_model=list[PlatformLinkOut], dependencies=[Depends(verify_csrf)]
)
def repin_emitters_to_latest(
    platform_id: UUID, db: Session = Depends(get_db), user=Depends(require_role(Role.editor))
) -> list[PlatformLinkOut]:
    """Move every pinned Emitter with a newer saved version to that version."""
    platform = _get_platform_or_404(db, platform_id)
    links = db.query(PlatformEmitterLink).filter(PlatformEmitterLink.platform_id == platform_id).all()
    latest = latest_emitter_versions(db, [link.emitter_id for link in links])
    moved = []
    repinned: dict[str, EmitterVersion] = {}
    for link in links:
        number, version_id = latest.get(link.emitter_id, (None, None))
        if number is not None and number > link.emitter_version.version_number:
            moved.append(f"{link.emitter.name} v{link.emitter_version.version_number} → v{number}")
            link.emitter_version_id = version_id
            repinned[str(link.emitter_id)] = db.get(EmitterVersion, version_id)
    if moved:
        record_audit(
            db,
            actor_id=user.id,
            action=AuditAction.update,
            entity_type=AuditEntityType.platform_link.value,
            entity_id=platform.id,
            summary=f"Repinned {len(moved)} Emitter(s) in Platform '{platform.name}' to their latest version: "
            + ", ".join(moved),
        )
        # One minor version for them all (v3 → v3.1).
        save_minor_version(db, platform, user.id, repinned)
        db.commit()
    for link in links:
        db.refresh(link)
    return with_version_numbers(db, links)


@router.post(
    "/{platform_id}/links",
    response_model=PlatformLinkOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(verify_csrf)],
)
def pin_emitter(
    platform_id: UUID,
    payload: PlatformLinkCreate,
    db: Session = Depends(get_db),
    user=Depends(require_role(Role.editor)),
) -> PlatformEmitterLink:
    """Pins (or repins) a committed Emitter version into this Platform — the
    one given, or the Emitter's latest. Always requires an existing
    `emitter_versions` row — an Emitter with only uncommitted draft changes
    cannot be pinned.
    """
    platform = _get_platform_or_404(db, platform_id)
    if payload.emitter_version_id is None:
        _, latest_id = latest_emitter_versions(db, [payload.emitter_id]).get(payload.emitter_id, (None, None))
        if latest_id is None:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT, "That Emitter has no saved version yet — save one on the Emitter first"
            )
        payload.emitter_version_id = latest_id
    emitter_version = db.get(EmitterVersion, payload.emitter_version_id)
    if emitter_version is None or emitter_version.emitter_id != payload.emitter_id:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "emitter_version_id must be a committed version of emitter_id"
        )

    existing = (
        db.query(PlatformEmitterLink)
        .filter(PlatformEmitterLink.platform_id == platform_id, PlatformEmitterLink.emitter_id == payload.emitter_id)
        .first()
    )
    repinned = existing is not None and existing.emitter_version_id != payload.emitter_version_id
    if existing is not None:
        existing.emitter_version_id = payload.emitter_version_id
        link = existing
    else:
        link = PlatformEmitterLink(
            platform_id=platform_id, emitter_id=payload.emitter_id, emitter_version_id=payload.emitter_version_id
        )
        db.add(link)
    record_audit(
        db,
        actor_id=user.id,
        action=AuditAction.update,
        entity_type=AuditEntityType.platform_link.value,
        entity_id=platform.id,
        summary=f"Pinned Emitter '{emitter_version.emitter.name}' v{emitter_version.version_number} into Platform '{platform.name}'",
    )
    if repinned:
        # Another version of an Emitter in the saved version: the next minor version (v3 → v3.1).
        db.flush()
        save_minor_version(db, platform, user.id, {str(payload.emitter_id): emitter_version})
    db.commit()
    db.refresh(link)
    return link


@router.delete(
    "/{platform_id}/links/{emitter_id}", status_code=status.HTTP_204_NO_CONTENT, dependencies=[Depends(verify_csrf)]
)
def unpin_emitter(
    platform_id: UUID,
    emitter_id: UUID,
    db: Session = Depends(get_db),
    user=Depends(require_role(Role.editor)),
) -> None:
    platform = _get_platform_or_404(db, platform_id)
    link = (
        db.query(PlatformEmitterLink)
        .filter(PlatformEmitterLink.platform_id == platform_id, PlatformEmitterLink.emitter_id == emitter_id)
        .first()
    )
    if link is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Link not found")
    record_audit(
        db,
        actor_id=user.id,
        action=AuditAction.update,
        entity_type=AuditEntityType.platform_link.value,
        entity_id=platform.id,
        summary=f"Unpinned Emitter '{link.emitter.name}' from Platform '{platform.name}'",
        changes=snapshot(link, ["emitter_id", "emitter_version_id"]),
    )
    db.delete(link)
    db.commit()


@router.post(
    "/{platform_id}/versions",
    response_model=PlatformVersionOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(verify_csrf)],
)
def commit_platform_version(
    platform_id: UUID,
    payload: CommitVersionRequest,
    db: Session = Depends(get_db),
    user=Depends(require_role(Role.editor)),
) -> PlatformVersion:
    platform = _get_platform_or_404(db, platform_id)
    snapshot = build_platform_snapshot(platform)
    version = commit_version(
        db,
        spec=_VERSION_SPEC,
        entity_id=platform.id,
        snapshot=snapshot,
        change_summary=payload.change_summary,
        created_by=user.id,
        commit=False,
    )
    record_audit(
        db,
        actor_id=user.id,
        action=AuditAction.commit,
        entity_type=AuditEntityType.platform.value,
        entity_id=platform.id,
        summary=f"Saved Platform '{platform.name}' v{version.version_label}"
        + (f" — {payload.change_summary}" if payload.change_summary else ""),
    )
    db.commit()
    db.refresh(version)
    return version


@router.post("/{platform_id}/status", response_model=PlatformOut, dependencies=[Depends(verify_csrf)])
def transition_platform_status(
    platform_id: UUID,
    payload: StatusTransitionRequest,
    db: Session = Depends(get_db),
    user=Depends(require_role(Role.editor)),
) -> Platform:
    """Move the Platform along its lifecycle. Status is where it stands, not
    part of its content: no version is saved for it (the Audit Log has it,
    and the next saved version records it), as for an Emitter."""
    platform = db.query(Platform).filter(Platform.id == platform_id).with_for_update().first()
    if platform is None or platform.is_deleted:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Platform not found")
    target, open_ones = milestones.check_status_move(
        db, "platform", platform.id, platform.status, payload.new_status, payload.note, payload.confirm_unmet
    )
    old_status = platform.status
    platform.status = target.key
    db.flush()

    summary = f"Status: {statuses.label(db, 'platform', old_status)} → {target.label}"
    if payload.note:
        summary += f" — {payload.note}"
    summary += milestones.unmet_suffix(open_ones)
    record_audit(
        db,
        actor_id=user.id,
        action=AuditAction.status_change,
        entity_type=AuditEntityType.platform.value,
        entity_id=platform.id,
        summary=f"Platform '{platform.name}': {summary}",
        changes={"status": {"old": old_status, "new": target.key}, "milestones_not_met": open_ones or None},
    )
    # Where it stands, not part of its content: no version for it (the next
    # saved version records it).
    db.commit()
    db.refresh(platform)
    return platform


@router.get("/{platform_id}/versions", response_model=list[PlatformVersionOut])
def list_platform_versions(
    platform_id: UUID, db: Session = Depends(get_db), _=Depends(require_role(Role.viewer))
) -> list[PlatformVersion]:
    _get_platform_or_404(db, platform_id)
    return list_versions(db, spec=_VERSION_SPEC, entity_id=platform_id)


@router.get("/{platform_id}/versions/{version_number}", response_model=PlatformVersionDetailOut)
def get_platform_version(
    platform_id: UUID,
    version_number: int,
    db: Session = Depends(get_db),
    _=Depends(require_role(Role.viewer)),
) -> PlatformVersion:
    _get_platform_or_404(db, platform_id)
    version = get_version(db, spec=_VERSION_SPEC, entity_id=platform_id, version_number=version_number)
    if version is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Version not found")
    return version


@router.get("/{platform_id}/versions/{version_number}/diff", response_model=DiffOut)
def diff_platform_version(
    platform_id: UUID,
    version_number: int,
    against: int | None = None,
    db: Session = Depends(get_db),
    _=Depends(require_role(Role.viewer)),
) -> DiffOut:
    _get_platform_or_404(db, platform_id)
    from_version = against if against is not None else version_number - 1
    if from_version < 1:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "No prior version to diff against")
    try:
        result = diff_versions(
            db, spec=_VERSION_SPEC, entity_id=platform_id, from_version=from_version, to_version=version_number
        )
    except ValueError as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    old = get_version(db, spec=_VERSION_SPEC, entity_id=platform_id, version_number=from_version)
    new = get_version(db, spec=_VERSION_SPEC, entity_id=platform_id, version_number=version_number)
    entries = compute_pinned_diff(
        old.snapshot, new.snapshot, own="Platform", child="emitter", status_labels=statuses.labels(db, "platform")
    )
    return DiffOut(**result, entries=entries)


@router.post("/{platform_id}/export/xml")
def export_platform_xml(
    platform_id: UUID,
    db: Session = Depends(get_db),
    _=Depends(require_role(Role.viewer)),
) -> Response:
    """Exports the platform and its components to an XML-compatible ZIP archive."""
    platform = _get_platform_or_404(db, platform_id)
    exporter = XMLExporterService(db)
    
    zip_buffer = exporter.export_platform_to_zip(platform_id)
    
    return Response(
        content=zip_buffer.getvalue(),
        media_type="application/zip",
        headers={
            "Content-Disposition": attachment_disposition(f"{sanitize_filename(platform.name)}_xml_export.zip")
        }
    )


@router.get("/{platform_id}/versions/{version_number}/export/prs")
def export_platform_version_prs(
    platform_id: UUID,
    version_number: int,
    db: Session = Depends(get_db),
    _=Depends(require_role(Role.viewer)),
) -> Response:
    """Exports a committed Platform version, standalone, to a PRS-format ZIP
    package (platforms/, emitters/, plus a synthetic library-root file using
    this Platform's own id/name in place of a real MDF). See
    docs/XML_IMPORT_BRIEF.md for the format reference and known gaps.
    """
    platform = _get_platform_or_404(db, platform_id)
    version = get_version(db, spec=_VERSION_SPEC, entity_id=platform_id, version_number=version_number)
    if version is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Version not found")

    zip_bytes = build_platform_export_zip(version.snapshot, platform_id=str(platform.id))
    filename = f"platform_{platform.id}_v{version_number}_prs.zip"
    return Response(
        content=zip_bytes,
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get("/{platform_id}/notes", response_model=list[PlatformNoteOut])
def list_platform_notes(
    platform_id: UUID, db: Session = Depends(get_db), _=Depends(require_role(Role.viewer))
) -> list[PlatformNote]:
    """Newest-first analyst commentary log — see PlatformNote."""
    _get_platform_or_404(db, platform_id)
    return (
        db.query(PlatformNote)
        .options(joinedload(PlatformNote.author))
        .filter(PlatformNote.platform_id == platform_id)
        .order_by(PlatformNote.created_at.desc())
        .all()
    )


@router.post(
    "/{platform_id}/notes",
    response_model=PlatformNoteOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(verify_csrf)],
)
def create_platform_note(
    platform_id: UUID,
    payload: PlatformNoteCreate,
    db: Session = Depends(get_db),
    user=Depends(require_role(Role.editor)),
) -> PlatformNote:
    platform = _get_platform_or_404(db, platform_id)
    note = PlatformNote(platform_id=platform_id, author_id=user.id, body=payload.body)
    db.add(note)
    db.flush()
    record_audit(
        db,
        actor_id=user.id,
        action=AuditAction.create,
        entity_type=AuditEntityType.platform_note.value,
        entity_id=note.id,
        summary=f"Added a note to Platform '{platform.name}'",
    )
    db.commit()
    db.refresh(note)
    return note


@router.delete(
    "/{platform_id}/notes/{note_id}", status_code=status.HTTP_204_NO_CONTENT, dependencies=[Depends(verify_csrf)]
)
def delete_platform_note(
    platform_id: UUID,
    note_id: UUID,
    db: Session = Depends(get_db),
    user=Depends(require_role(Role.editor)),
) -> None:
    platform = _get_platform_or_404(db, platform_id)
    note = db.get(PlatformNote, note_id)
    if note is None or note.platform_id != platform_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Note not found")
    record_audit(
        db,
        actor_id=user.id,
        action=AuditAction.delete,
        entity_type=AuditEntityType.platform_note.value,
        entity_id=note.id,
        summary=f"Deleted a note from Platform '{platform.name}'",
        changes=snapshot(note, ["body"]),
    )
    db.delete(note)
    db.commit()


@router.get("/{platform_id}/unsaved")
def platform_unsaved_changes(
    platform_id: UUID, db: Session = Depends(get_db), _=Depends(require_role(Role.viewer))
) -> dict:
    """The Emitter pins changed since the latest saved version — stored, but
    not in any version until one is saved (so not in an MDF that pins it)."""
    from app.services.pinned_changes import platform_unsaved

    return platform_unsaved(db, _get_platform_or_404(db, platform_id))


@router.post("/{platform_id}/discard", dependencies=[Depends(verify_csrf)])
def discard_platform_changes(platform_id: UUID, db: Session = Depends(get_db), user=Depends(require_role(Role.editor))) -> dict:
    """Puts its Emitter pins, affiliation, base and speed back as its latest
    saved version had them — the changes not saved, undone. Audited."""
    from app.services.discard_service import NothingToDiscard, discard_platform

    platform = _get_platform_or_404(db, platform_id)
    if platform.is_deleted:
        raise HTTPException(status.HTTP_409_CONFLICT, "This Platform is in the Trash — restore it first")
    try:
        return discard_platform(db, platform, user.id)
    except NothingToDiscard as err:
        raise HTTPException(status.HTTP_409_CONFLICT, str(err)) from err


@router.get("/{platform_id}/coverage")
def get_platform_coverage(
    platform_id: UUID, db: Session = Depends(get_db), _=Depends(require_role(Role.viewer))
) -> list[dict]:
    """What each pinned Emitter version covers: its Modes' RF, PRI and PW
    ranges (raw and engineered), for the Platform's charts."""
    _get_platform_or_404(db, platform_id)
    return platform_coverage(db, platform_id)
