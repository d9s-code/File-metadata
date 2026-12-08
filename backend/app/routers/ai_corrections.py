"""Corrections to the AI chat, per Emitter: what it got wrong or misunderstood, written by an analyst (from an answer's
"Correct this", or on the Emitter). The model is given them with everything it reads of that Emitter. Viewers read;
editors write. App-only: not in the Emitter's versions or its export."""

from datetime import datetime
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.core.csrf import verify_csrf
from app.core.enums import AuditAction, AuditEntityType, Role
from app.database import get_db
from app.deps import require_role
from app.models.ai_correction import AiCorrection
from app.models.emitter import Emitter
from app.services.audit_service import record_audit

router = APIRouter(prefix="/emitters/{emitter_id}/ai-corrections", tags=["ai-corrections"])


class CorrectionIn(BaseModel):
    body: str = Field(min_length=1, max_length=4000)


class CorrectionOut(BaseModel):
    id: UUID
    emitter_id: UUID
    body: str
    author_username: str | None
    created_at: datetime
    updated_at: datetime


def _out(c: AiCorrection) -> CorrectionOut:
    return CorrectionOut(
        id=c.id,
        emitter_id=c.emitter_id,
        body=c.body,
        author_username=c.author.username if c.author else None,
        created_at=c.created_at,
        updated_at=c.updated_at,
    )


def _emitter(db: Session, emitter_id: UUID) -> Emitter:
    e = db.get(Emitter, emitter_id)
    if e is None or e.is_deleted:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Emitter not found")
    return e


def _correction(db: Session, emitter_id: UUID, correction_id: UUID) -> AiCorrection:
    c = db.get(AiCorrection, correction_id)
    if c is None or c.emitter_id != emitter_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Correction not found")
    return c


@router.get("", response_model=list[CorrectionOut])
def list_corrections(emitter_id: UUID, db: Session = Depends(get_db), _=Depends(require_role(Role.viewer))) -> list[CorrectionOut]:
    _emitter(db, emitter_id)
    rows = db.query(AiCorrection).filter(AiCorrection.emitter_id == emitter_id).order_by(AiCorrection.created_at).all()
    return [_out(c) for c in rows]


@router.post("", response_model=CorrectionOut, status_code=status.HTTP_201_CREATED, dependencies=[Depends(verify_csrf)])
def add_correction(
    emitter_id: UUID, payload: CorrectionIn, db: Session = Depends(get_db), user=Depends(require_role(Role.editor))
) -> CorrectionOut:
    e = _emitter(db, emitter_id)
    body = payload.body.strip()
    if not body:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Write what it got wrong")
    c = AiCorrection(emitter_id=e.id, body=body, author_id=user.id)
    db.add(c)
    db.flush()
    record_audit(
        db,
        actor_id=user.id,
        action=AuditAction.create,
        entity_type=AuditEntityType.ai_correction.value,
        entity_id=c.id,
        summary=f"Corrected the AI chat on Emitter '{e.name}'",
        changes={"body": {"new": body}},
        emitter_id=e.id,
    )
    db.commit()
    db.refresh(c)
    return _out(c)


@router.patch("/{correction_id}", response_model=CorrectionOut, dependencies=[Depends(verify_csrf)])
def edit_correction(
    emitter_id: UUID, correction_id: UUID, payload: CorrectionIn, db: Session = Depends(get_db), user=Depends(require_role(Role.editor))
) -> CorrectionOut:
    e = _emitter(db, emitter_id)
    c = _correction(db, emitter_id, correction_id)
    body = payload.body.strip()
    if not body:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Write what it got wrong")
    if body != c.body:
        record_audit(
            db,
            actor_id=user.id,
            action=AuditAction.update,
            entity_type=AuditEntityType.ai_correction.value,
            entity_id=c.id,
            summary=f"Changed a correction to the AI chat on Emitter '{e.name}'",
            changes={"body": {"old": c.body, "new": body}},
            emitter_id=e.id,
        )
        c.body = body
        db.commit()
        db.refresh(c)
    return _out(c)


@router.delete("/{correction_id}", status_code=status.HTTP_204_NO_CONTENT, dependencies=[Depends(verify_csrf)])
def delete_correction(
    emitter_id: UUID, correction_id: UUID, db: Session = Depends(get_db), user=Depends(require_role(Role.editor))
) -> None:
    e = _emitter(db, emitter_id)
    c = _correction(db, emitter_id, correction_id)
    record_audit(
        db,
        actor_id=user.id,
        action=AuditAction.delete,
        entity_type=AuditEntityType.ai_correction.value,
        entity_id=c.id,
        summary=f"Removed a correction to the AI chat on Emitter '{e.name}'",
        changes={"body": {"old": c.body}},
        emitter_id=e.id,
    )
    db.delete(c)
    db.commit()
