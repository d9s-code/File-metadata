"""The sensor, characterized: profiles of what it can tell apart (how close two PRIs can be before they merge, how
many pulses it needs to accept a PRI…), each value with where it comes from, and the tests that measure them. Used to
predict how the sensor will report an operational mode's signal. App-only: not in any Emitter, version or export."""

import uuid

from sqlalchemy import Boolean, ForeignKey, String, Text, false
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base
from app.models.mixins import TimestampMixin, UUIDPkMixin


class SensorProfile(UUIDPkMixin, TimestampMixin, Base):
    """What the sensor can tell apart — for one sensor, or one version of its software. One is the default."""

    __tablename__ = "sensor_profiles"

    name: Mapped[str] = mapped_column(String(200), nullable=False, unique=True)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    is_default: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=false())
    # Each value by its key (pri_tol_us, min_pulses…): {"value", "source": documented|measured|estimate, "note", "run_id"}.
    values: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict, server_default="{}")
    created_by: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True)


class CharacterizationTest(UUIDPkMixin, TimestampMixin, Base):
    """One characterization test: a kind (RF separation, stagger step gap, dwell & switch pulses…), the base signal and
    the steps tried, how many times each — and what the sensor did at each step."""

    __tablename__ = "characterization_tests"

    name: Mapped[str] = mapped_column(String(200), nullable=False)
    # The profile it's for (its results can be put in it); none: on its own.
    profile_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("sensor_profiles.id", ondelete="SET NULL"), nullable=True, index=True
    )
    kind: Mapped[str] = mapped_column(String(40), nullable=False)
    # The base signal and the steps: {"base": {...}, "steps": [...], "repeats": n, "unit": "us"|"pct"|...}.
    setup: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict, server_default="{}")
    # Per step, in order: {"trials", "ok", "reported": [values]}.
    results: Mapped[list] = mapped_column(JSONB, nullable=False, default=list, server_default="[]")
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
