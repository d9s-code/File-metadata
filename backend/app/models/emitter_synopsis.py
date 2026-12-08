"""The AI's synopsis of one Emitter: written after reading every Source, comment, correction and operational mode, saved
on the Emitter, edited and corrected by analysts. App-only: not in the Emitter's versions or its export.

`sections` is the synopsis as it stands — [{key, title, text, flagged, links, edited_by, edited_at}]; `previous` the one
before the last rewrite, to go back to. `fingerprint` is what it read, by kind, to tell when it's out of date."""

import uuid
from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, String, Text, func
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base
from app.models.mixins import UUIDPkMixin


class EmitterSynopsis(UUIDPkMixin, Base):
    __tablename__ = "emitter_synopses"

    emitter_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("emitters.id", ondelete="CASCADE"), nullable=False, unique=True
    )
    # idle (nothing written yet), running, done, failed
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="idle")
    # While running: {"step": n, "total": n, "label": "Reading Sources 1–4 of 120"}
    progress: Mapped[dict | None] = mapped_column(JSONB, nullable=True)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    sections: Mapped[list | None] = mapped_column(JSONB, nullable=True)
    previous: Mapped[dict | None] = mapped_column(JSONB, nullable=True)
    # What it read: counts to show, and a hash per kind to compare with now.
    read_counts: Mapped[dict | None] = mapped_column(JSONB, nullable=True)
    fingerprint: Mapped[dict | None] = mapped_column(JSONB, nullable=True)
    # {"model", "seconds", "calls", "prompt_tokens", "completion_tokens", "condensed"}
    meta: Mapped[dict | None] = mapped_column(JSONB, nullable=True)
    written_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    written_by: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False)
