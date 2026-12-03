import uuid
from datetime import datetime

from sqlalchemy import ARRAY, Boolean, DateTime, ForeignKey, Integer, Numeric, String, Text, func
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.enums import ElementType, ElementVariant, PriType
from app.database import Base
from app.models.mixins import TimestampMixin, UUIDPkMixin

DEFAULT_CONFIRMATION_QUALITY = 100
DEFAULT_CONFIRMATION_QUANTITY = 2


class Mode(UUIDPkMixin, TimestampMixin, Base):
    __tablename__ = "modes"

    ew_group_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("ew_groups.id", ondelete="CASCADE"), nullable=False, index=True
    )
    source_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("sources.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    pri_type: Mapped[PriType] = mapped_column(nullable=False)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    # Exported as the Mode's PRS ConfirmationQuality (percent, 0-100) and
    # ConfirmationQuantity (count).
    confirmation_quality: Mapped[int] = mapped_column(
        Integer, nullable=False, default=DEFAULT_CONFIRMATION_QUALITY, server_default=str(DEFAULT_CONFIRMATION_QUALITY)
    )
    confirmation_quantity: Mapped[int] = mapped_column(
        Integer, nullable=False, default=DEFAULT_CONFIRMATION_QUANTITY, server_default=str(DEFAULT_CONFIRMATION_QUANTITY)
    )
    # Its own scan (one of its Emitter's), ahead of its operational mode's —
    # for the dwell planner only, not exported.
    scan_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("emitter_scans.id", ondelete="SET NULL"), nullable=True, index=True
    )
    # How its signal behaves beyond its ranges — RF, PRI and PW behaviour, the
    # modulation inside a pulse, polarisation (schemas.mode_signal.ModeSignal).
    # For analysis and the dwell planner only: never exported.
    signal: Mapped[dict | None] = mapped_column(JSONB, nullable=True)
    # Sent in pulse groups: this many pulses, then off for group_off_ms, again
    # and again (both or neither) — for the dwell planner only, not exported.
    group_pulses: Mapped[int | None] = mapped_column(Integer, nullable=True)
    group_off_ms: Mapped[float | None] = mapped_column(Numeric(12, 4), nullable=True)
    # The radar's operational modes it's transmitted in (its Emitter's), in
    # order — its scans come from there unless it has its own. Not exported.
    # operational_mode_id is the first of them (kept for what reads one).
    operational_mode_ids: Mapped[list] = mapped_column(JSONB, nullable=False, default=list, server_default="[]")
    operational_mode_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("operational_modes.id", ondelete="SET NULL"), nullable=True, index=True
    )
    # Merged with the Emitter's other Modes that share this id: one Mode in
    # the editor and the dwell planner, across each member's RF range and PW
    # (the same Mode repeated over several RF bands / PW values). Each member
    # keeps its own row and line, so the export, intercept matching and the
    # ambiguity check see every band as before. A group of one means nothing.
    # Not a foreign key: just a label the members share.
    merge_group_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True, index=True)
    # Which cartesian-product run (if any) generated this Mode. Nullable — modes created
    # manually or via a typed DSL line have no batch. SET NULL on batch delete since the
    # batch-delete endpoint removes the Modes explicitly rather than relying on cascade.
    generation_batch_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("mode_generation_batches.id", ondelete="SET NULL"), nullable=True, index=True
    )

    ew_group: Mapped["EwGroup"] = relationship(back_populates="modes")  # noqa: F821
    source: Mapped["Source"] = relationship(back_populates="modes")  # noqa: F821
    line: Mapped["ModeLine | None"] = relationship(
        back_populates="mode", cascade="all, delete-orphan", uselist=False
    )
    generation_batch: Mapped["ModeGenerationBatch | None"] = relationship(back_populates="modes")
    operational_mode: Mapped["OperationalMode | None"] = relationship(viewonly=True)  # noqa: F821
    # A Mode can come from more than one Source: source_id is the first, these
    # are the rest, in order. Use source_ids / set_mode_sources, not these rows.
    extra_source_links: Mapped[list["ModeExtraSource"]] = relationship(
        back_populates="mode", cascade="all, delete-orphan", order_by="ModeExtraSource.sort_order"
    )

    @property
    def sources(self) -> list["Source"]:  # noqa: F821
        return [self.source, *(link.source for link in self.extra_source_links)]

    @property
    def source_ids(self) -> list[uuid.UUID]:
        return [self.source_id, *(link.source_id for link in self.extra_source_links)]

    @property
    def source_names(self) -> list[str]:
        return [s.name for s in self.sources]


class ModeExtraSource(Base):
    """A Source a Mode comes from besides its first (Mode.source_id)."""

    __tablename__ = "mode_extra_sources"

    mode_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("modes.id", ondelete="CASCADE"), primary_key=True
    )
    # Deleting the Source just drops it from the Mode's list (the Source's
    # delete moves a Mode's first Source to the next one first).
    source_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("sources.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0)

    mode: Mapped["Mode"] = relationship(back_populates="extra_source_links")
    source: Mapped["Source"] = relationship(lazy="joined")  # noqa: F821


class ModeLine(UUIDPkMixin, Base):
    """The single generated/typed parameter row for a Mode (v1: one mode = one line)."""

    __tablename__ = "mode_lines"
    __table_args__ = ()

    mode_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("modes.id", ondelete="CASCADE"), nullable=False, unique=True, index=True
    )
    rf_min_mhz: Mapped[float] = mapped_column(Numeric(14, 4), nullable=False)
    rf_max_mhz: Mapped[float] = mapped_column(Numeric(14, 4), nullable=False)
    pw_min_us: Mapped[float] = mapped_column(Numeric(14, 4), nullable=False)
    pw_max_us: Mapped[float] = mapped_column(Numeric(14, 4), nullable=False)

    # Set per parameter, not per Mode — governed the same as any other line
    # field: an instant PATCH, gated only by the Emitter's checkout lock
    # (see ModeUpdate/update_mode).
    rf_range_matching: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    pw_range_matching: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    pri_range_matching: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)

    # Symmetric +/- tolerance margin per parameter, applied to the raw min/max above to
    # derive the engineered value — same raw-vs-engineered pattern as ModeElement.delta
    # and EwGroup.scan_delta. Required for manually-authored lines (see ModeCreate);
    # left null for DSL-parsed/cartesian-generated lines, which carry no raw value since
    # the cartesian path already bakes each element's delta into rf_min_mhz/etc.
    rf_delta: Mapped[float | None] = mapped_column(Numeric(14, 4), nullable=True)
    pw_delta: Mapped[float | None] = mapped_column(Numeric(14, 4), nullable=True)
    pri_delta: Mapped[float | None] = mapped_column(Numeric(14, 4), nullable=True)

    # Fixed only
    pri_min_us: Mapped[float | None] = mapped_column(Numeric(14, 4), nullable=True)
    pri_max_us: Mapped[float | None] = mapped_column(Numeric(14, 4), nullable=True)
    jitter_min_us: Mapped[float | None] = mapped_column(Numeric(14, 4), nullable=True)
    jitter_max_us: Mapped[float | None] = mapped_column(Numeric(14, 4), nullable=True)
    # ± on the jitter range, like pri_delta on the PRI (never below 0 µs once applied).
    jitter_delta: Mapped[float | None] = mapped_column(Numeric(14, 4), nullable=True)

    # Stagger only (ordered)
    pri_stagger_values_us: Mapped[list[float] | None] = mapped_column(ARRAY(Numeric(14, 4)), nullable=True)
    # Symmetric +/- tolerance margin applied to the computed frame time (sum of
    # pri_stagger_values_us) to derive its engineered min/max — same raw-vs-engineered
    # pattern as rf_delta/pw_delta/pri_delta. Required for stagger PRI, forbidden otherwise.
    frame_time_delta_us: Mapped[float | None] = mapped_column(Numeric(14, 4), nullable=True)
    # Stagger only: a frame time written in by hand, used instead of the sum
    # of pri_stagger_values_us when set. Null means "use the sum".
    explicit_frame_time_us: Mapped[float | None] = mapped_column(Numeric(14, 4), nullable=True)

    # Xlet + future PRI-type fields
    type_data: Mapped[dict | None] = mapped_column(JSONB, nullable=True)

    dsl_text: Mapped[str | None] = mapped_column(Text, nullable=True)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    mode: Mapped["Mode"] = relationship(back_populates="line")


class ModeElement(UUIDPkMixin, Base):
    """Working pool of RF/PW/PRI/Scan building blocks, scoped to a Source, used
    by the cartesian-product and frametime tools to generate batches of Modes.
    """

    __tablename__ = "mode_elements"

    source_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("sources.id", ondelete="CASCADE"), nullable=False, index=True
    )
    element_type: Mapped[ElementType] = mapped_column(nullable=False)
    # Which measurement basis this row represents (typical/discrete/most_probable/
    # extreme) — set on imported Elements, left null for manually-entered ones.
    variant: Mapped[ElementVariant | None] = mapped_column(nullable=True)
    value_min: Mapped[float | None] = mapped_column(Numeric(14, 4), nullable=True)
    value_max: Mapped[float | None] = mapped_column(Numeric(14, 4), nullable=True)
    stagger_values: Mapped[list[float] | None] = mapped_column(ARRAY(Numeric(14, 4)), nullable=True)
    jitter_min: Mapped[float | None] = mapped_column(Numeric(14, 4), nullable=True)
    jitter_max: Mapped[float | None] = mapped_column(Numeric(14, 4), nullable=True)
    # Symmetric +/- tolerance margin applied to value_min/value_max to derive the
    # engineered value used downstream; value_min/value_max stay the raw, as-typed
    # source value. Not applicable to stagger PRI elements.
    delta: Mapped[float | None] = mapped_column(Numeric(14, 4), nullable=True)
    label: Mapped[str | None] = mapped_column(String(200), nullable=True)
    details: Mapped[str | None] = mapped_column(Text, nullable=True)
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0)

    source: Mapped["Source"] = relationship(back_populates="elements")  # noqa: F821


class ModeGenerationBatch(UUIDPkMixin, Base):
    """One cartesian-product run. Every Mode it created is tagged with this id, so the
    batch stays identifiable/filterable/bulk-deletable even after individual Modes are
    renamed — the only thing tying a run together before this was the shared name prefix.
    """

    __tablename__ = "mode_generation_batches"

    # Not a foreign key: kept when the EW Group or Source goes (deleted, or a revert to a
    # version without it) and shown again when a revert or discard brings it
    # back with its id.
    ew_group_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False, index=True)
    source_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False, index=True)
    name_prefix: Mapped[str] = mapped_column(String(200), nullable=False)
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    modes: Mapped[list["Mode"]] = relationship(back_populates="generation_batch")
    ew_group: Mapped["EwGroup | None"] = relationship(  # noqa: F821
        primaryjoin="foreign(ModeGenerationBatch.ew_group_id) == EwGroup.id", viewonly=True
    )
