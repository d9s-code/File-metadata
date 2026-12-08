"""An Emitter's synopsis by the AI: written on request (in the background), edited section by section, put back as the
AI wrote it, or back to the one before the last rewrite. Viewers read; editors write and edit. App-only: not in the
Emitter's versions or its export."""

from datetime import UTC, datetime
from uuid import UUID

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.csrf import verify_csrf
from app.core.enums import AuditAction, AuditEntityType, Role
from app.database import get_db
from app.deps import require_role
from app.models.emitter import Emitter
from app.models.emitter_synopsis import EmitterSynopsis
from app.models.user import User
from app.services import llm_client, synopsis_service
from app.services.ai_chat_service import answer_links
from app.services.audit_service import record_audit

router = APIRouter(prefix="/emitters/{emitter_id}/synopsis", tags=["synopsis"])


class SectionOut(BaseModel):
    key: str
    title: str
    text: str
    # What the AI wrote, when an analyst has edited it since — and what in it is in nothing the AI read.
    written_text: str | None = None
    written_flagged: list[str] = []
    flagged: list[str] = []
    links: list[dict] = []
    edited_by_name: str | None = None
    edited_at: datetime | None = None
    # A rewrite kept the analyst's version and wrote a new one of its own, not looked at yet.
    new_ai_version: bool = False


class SynopsisOut(BaseModel):
    emitter_id: UUID
    # none (never written), running, done, failed
    status: str
    progress: dict | None = None
    error: str | None = None
    sections: list[SectionOut] = []
    read_counts: dict | None = None
    changed_since: list[str] = []
    meta: dict | None = None
    written_at: datetime | None = None
    written_by_name: str | None = None
    previous_written_at: datetime | None = None
    ai_enabled: bool


class SectionEdit(BaseModel):
    text: str = Field(max_length=40_000)


def _emitter(db: Session, emitter_id: UUID) -> Emitter:
    e = db.get(Emitter, emitter_id)
    if e is None or e.is_deleted:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Emitter not found")
    return e


def _row(db: Session, emitter_id: UUID) -> EmitterSynopsis | None:
    return db.execute(select(EmitterSynopsis).where(EmitterSynopsis.emitter_id == emitter_id)).scalars().first()


def _name(db: Session, user_id) -> str | None:
    u = db.get(User, user_id) if user_id else None
    return u.username if u else None


def _out(db: Session, emitter_id: UUID, syn: EmitterSynopsis | None) -> SynopsisOut:
    enabled = llm_client.enabled()
    if syn is None:
        return SynopsisOut(emitter_id=emitter_id, status="none", ai_enabled=enabled)
    state = syn.status
    error = syn.error
    if state == "running" and not synopsis_service.running(syn):
        state, error = "failed", "It was cut short — the server may have restarted. Write it again."
    if state == "idle":
        state = "none" if not syn.sections else "done"
    sections = []
    for s in syn.sections or []:
        sections.append(SectionOut(
            key=s["key"],
            title=s.get("title") or synopsis_service.TITLES.get(s["key"], s["key"]),
            text=s.get("text") or "",
            written_text=s.get("written_text") if s.get("edited_by") else None,
            written_flagged=(s.get("written_flagged") or []) if s.get("edited_by") else [],
            flagged=s.get("flagged") or [],
            links=s.get("links") or [],
            edited_by_name=s.get("edited_by_name"),
            edited_at=s.get("edited_at"),
            new_ai_version=bool(s.get("new_ai_version")) and bool(s.get("edited_by")),
        ))
    prev = (syn.previous or {}).get("written_at")
    return SynopsisOut(
        emitter_id=emitter_id,
        status=state,
        progress=syn.progress if state == "running" else None,
        error=error if state == "failed" else None,
        sections=sections,
        read_counts=syn.read_counts,
        changed_since=synopsis_service.changed_since(db, syn) if syn.sections and state != "running" else [],
        meta=syn.meta,
        written_at=syn.written_at,
        written_by_name=_name(db, syn.written_by),
        previous_written_at=datetime.fromisoformat(prev) if prev else None,
        ai_enabled=enabled,
    )


def _not_running(syn: EmitterSynopsis | None) -> None:
    if syn is not None and synopsis_service.running(syn):
        raise HTTPException(status.HTTP_409_CONFLICT, "The synopsis is being written — wait for it to finish")


@router.get("", response_model=SynopsisOut)
def get_synopsis(emitter_id: UUID, db: Session = Depends(get_db), _=Depends(require_role(Role.viewer))) -> SynopsisOut:
    _emitter(db, emitter_id)
    return _out(db, emitter_id, _row(db, emitter_id))


@router.post("/write", response_model=SynopsisOut, status_code=status.HTTP_202_ACCEPTED, dependencies=[Depends(verify_csrf)])
def write_synopsis(
    emitter_id: UUID, background: BackgroundTasks, db: Session = Depends(get_db), user=Depends(require_role(Role.editor))
) -> SynopsisOut:
    e = _emitter(db, emitter_id)
    if not llm_client.enabled():
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "No language model is set up (LLM_BASE_URL)")
    syn = _row(db, emitter_id)
    _not_running(syn)
    if syn is None:
        syn = EmitterSynopsis(emitter_id=e.id)
        db.add(syn)
    rewrite = bool(syn.sections)
    syn.status = "running"
    syn.error = None
    syn.progress = {"step": 0, "total": 0, "label": "Starting"}
    syn.started_at = datetime.now(UTC)
    syn.updated_at = syn.started_at
    db.flush()
    record_audit(
        db,
        actor_id=user.id,
        action=AuditAction.update if rewrite else AuditAction.create,
        entity_type=AuditEntityType.emitter_synopsis.value,
        entity_id=syn.id,
        summary=f"Had the AI {'rewrite' if rewrite else 'write'} the synopsis of Emitter '{e.name}'",
        emitter_id=e.id,
    )
    db.commit()
    background.add_task(synopsis_service.write, syn.id, user.id)
    return _out(db, emitter_id, syn)


def _section(syn: EmitterSynopsis | None, key: str) -> tuple[list[dict], dict]:
    if syn is None or not syn.sections:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "There's no synopsis yet")
    sections = [dict(s) for s in syn.sections]
    for s in sections:
        if s["key"] == key:
            return sections, s
    raise HTTPException(status.HTTP_404_NOT_FOUND, "No such section")


@router.patch("/sections/{key}", response_model=SynopsisOut, dependencies=[Depends(verify_csrf)])
def edit_section(
    emitter_id: UUID, key: str, payload: SectionEdit, db: Session = Depends(get_db), user=Depends(require_role(Role.editor))
) -> SynopsisOut:
    e = _emitter(db, emitter_id)
    syn = _row(db, emitter_id)
    _not_running(syn)
    sections, s = _section(syn, key)
    text = payload.text.strip()
    if text == s.get("text"):
        return _out(db, emitter_id, syn)
    record_audit(
        db,
        actor_id=user.id,
        action=AuditAction.update,
        entity_type=AuditEntityType.emitter_synopsis.value,
        entity_id=syn.id,
        summary=f"Edited '{s.get('title', key)}' in the synopsis of Emitter '{e.name}'",
        changes={key: {"old": s.get("text"), "new": text}},
        emitter_id=e.id,
    )
    back_to_ai = text == s.get("written_text")
    s.update(
        text=text,
        # The analyst's own words aren't checked against what the AI read.
        flagged=s.get("written_flagged", []) if back_to_ai else [],
        links=answer_links(db, synopsis_service.link_scope(db, e.id), text),
        edited_by=None if back_to_ai else str(user.id),
        edited_by_name=None if back_to_ai else user.username,
        edited_at=None if back_to_ai else datetime.now(UTC).isoformat(),
        new_ai_version=False,
    )
    syn.sections = sections
    db.commit()
    return _out(db, emitter_id, syn)


@router.post("/sections/{key}/revert", response_model=SynopsisOut, dependencies=[Depends(verify_csrf)])
def revert_section(
    emitter_id: UUID, key: str, db: Session = Depends(get_db), user=Depends(require_role(Role.editor))
) -> SynopsisOut:
    """Back to what the AI wrote (after a rewrite: its new version)."""
    e = _emitter(db, emitter_id)
    syn = _row(db, emitter_id)
    _not_running(syn)
    sections, s = _section(syn, key)
    if not s.get("edited_by"):
        return _out(db, emitter_id, syn)
    record_audit(
        db,
        actor_id=user.id,
        action=AuditAction.update,
        entity_type=AuditEntityType.emitter_synopsis.value,
        entity_id=syn.id,
        summary=f"Put '{s.get('title', key)}' back as the AI wrote it, in the synopsis of Emitter '{e.name}'",
        changes={key: {"old": s.get("text"), "new": s.get("written_text")}},
        emitter_id=e.id,
    )
    text = s.get("written_text") or ""
    s.update(
        text=text,
        flagged=s.get("written_flagged", []),
        links=answer_links(db, synopsis_service.link_scope(db, e.id), text),
        edited_by=None,
        edited_by_name=None,
        edited_at=None,
        new_ai_version=False,
    )
    syn.sections = sections
    db.commit()
    return _out(db, emitter_id, syn)


@router.post("/sections/{key}/keep", response_model=SynopsisOut, dependencies=[Depends(verify_csrf)])
def keep_edit(emitter_id: UUID, key: str, db: Session = Depends(get_db), user=Depends(require_role(Role.editor))) -> SynopsisOut:
    """After a rewrite: the analyst's version stays, and the AI's new one is set aside."""
    e = _emitter(db, emitter_id)
    syn = _row(db, emitter_id)
    _not_running(syn)
    sections, s = _section(syn, key)
    if s.get("new_ai_version"):
        s["new_ai_version"] = False
        record_audit(
            db,
            actor_id=user.id,
            action=AuditAction.update,
            entity_type=AuditEntityType.emitter_synopsis.value,
            entity_id=syn.id,
            summary=f"Kept their own '{s.get('title', key)}' over the AI's rewrite, in the synopsis of Emitter '{e.name}'",
            emitter_id=e.id,
        )
        syn.sections = sections
        db.commit()
    return _out(db, emitter_id, syn)


@router.post("/restore", response_model=SynopsisOut, dependencies=[Depends(verify_csrf)])
def restore_previous(emitter_id: UUID, db: Session = Depends(get_db), user=Depends(require_role(Role.editor))) -> SynopsisOut:
    """The one before the last rewrite back — and this one kept in its place, to come back to."""
    e = _emitter(db, emitter_id)
    syn = _row(db, emitter_id)
    _not_running(syn)
    if syn is None or not syn.previous:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "There's no earlier synopsis")
    prev = syn.previous
    current = {
        "sections": syn.sections,
        "read_counts": syn.read_counts,
        "fingerprint": syn.fingerprint,
        "meta": syn.meta,
        "written_at": syn.written_at.isoformat() if syn.written_at else None,
        "written_by": str(syn.written_by) if syn.written_by else None,
    }
    syn.sections = prev.get("sections")
    syn.read_counts = prev.get("read_counts")
    syn.fingerprint = prev.get("fingerprint")
    syn.meta = prev.get("meta")
    syn.written_at = datetime.fromisoformat(prev["written_at"]) if prev.get("written_at") else None
    syn.written_by = UUID(prev["written_by"]) if prev.get("written_by") else None
    syn.previous = current
    syn.status = "done"
    syn.error = None
    record_audit(
        db,
        actor_id=user.id,
        action=AuditAction.update,
        entity_type=AuditEntityType.emitter_synopsis.value,
        entity_id=syn.id,
        summary=f"Went back to the earlier synopsis of Emitter '{e.name}'",
        emitter_id=e.id,
    )
    db.commit()
    return _out(db, emitter_id, syn)
