"""The AI's synopsis of an Emitter. Written on request, in the background: it reads the Emitter (details, notes, EW
groups, scans, Modes), every Source — a few at a time when they don't all fit, taking notes as it goes — the
comments, the analysts' corrections and the operational modes, then writes the synopsis a section at a time.

Saved on the Emitter. Analysts edit a section (the AI's own text is kept, to go back to) and correct the AI (the
Emitter's corrections); a rewrite is given both, and the edited sections to keep. The one before the last rewrite is
kept too. What it read is fingerprinted by kind, so the tab can say what changed since."""

import hashlib
import json
import logging
import time
import uuid
from datetime import UTC, datetime, timedelta

from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import settings
from app.database import SessionLocal
from app.models.ai_correction import AiCorrection
from app.models.emitter import Emitter
from app.models.emitter_note import EmitterNote
from app.models.emitter_synopsis import EmitterSynopsis
from app.models.ew_group import EwGroup
from app.models.mode import Mode, ModeElement, ModeLine
from app.models.operational_mode import OperationalMode
from app.models.parameter_sequence import ParameterSequence
from app.models.source import Source
from app.models.source_note import SourceNote
from app.models.user import User
from app.services import app_settings, llm_client
from app.services.ai_chat_service import (
    CHARS_PER_TOKEN,
    ChatStep,
    _corrections,
    _source_lines,
    answer_links,
    get_emitter,
    get_operational_modes,
)
from app.services.ai_review_service import unverified_numbers
from app.services.dates import day_text

log = logging.getLogger(__name__)

# key, title, what to write
SECTIONS: list[tuple[str, str, str]] = [
    (
        "overview",
        "Overview",
        (
            "What the Emitter is and does — its role, the Platforms it's on, its variants — and how much the Sources "
            "say and how far they agree. A few short paragraphs."
        ),
    ),
    (
        "parameters",
        "Parameters",
        (
            "Each parameter in turn — RF, PRI (fixed, jittered, staggers with their steps, dwell & switch), PW, scan — "
            "under a **bold** name: the values the Sources agree on, and every disagreement: which Source says what, "
            "with its date. Include what the comments say about a parameter. Name the Sources."
        ),
    ),
    (
        "operational_modes",
        "Operational modes",
        (
            "Each operational mode the analysts defined, under its **bold** name: the Sources and values that back it, "
            "what it lacks or what doesn't fit it, and the Modes it would make (each with its RF, PRI and PW). If none "
            "are defined, the operational modes the Sources point to, and why."
        ),
    ),
    (
        "not_placed",
        "Not placed",
        (
            "The Sources, values and sequences that fit none of the operational modes, and why each doesn't. If "
            "everything fits, say so in one line."
        ),
    ),
    (
        "open_questions",
        "Open questions",
        (
            "The conflicts, gaps and doubts for the analyst to settle, most important first — each in a line or two, "
            "naming the Sources."
        ),
    ),
]
SECTION_KEYS = [k for k, _, _ in SECTIONS]
TITLES = {k: t for k, t, _ in SECTIONS}

KIND_LABELS = {
    "sources": "Sources",
    "comments": "comments and notes",
    "operational_modes": "operational modes",
    "modes": "Modes",
    "corrections": "corrections",
}
# A run with no progress for this long was cut short (the server restarted, say).
STALE_RUN = timedelta(minutes=15)
# Sources read in one go, at most, while taking notes.
SOURCES_PER_READ = 8
# How many rounds of condensing notes to fit, at most.
CONDENSE_ROUNDS = 3

SYSTEM = """You are helping analysts who maintain a library of emitters for a sensor. An Emitter has Sources \
(datasheets, reports, recordings: parameter values, sequences and comments), Modes (boxes in RF MHz × PRI µs × \
PW µs that the sensor matches) and operational modes (what the radar does, as the analysts planned it). You are \
writing a synopsis of one Emitter for them, from what you are given.

Rules:
- Only what you are given. Never add values, Sources or facts from memory; if something isn't there, say it isn't.
- Write numbers exactly as given, with their units (MHz, µs, s).
- Name the Sources a statement comes from, by name.
- "Corrections from the analysts" are what they told you that you, or the data, got wrong: follow them over \
anything else you read.
- Plain text: short paragraphs, "- " lists, **bold** names. No headings, no tables, no code blocks."""

READ_TASK = """Read these Sources of the Emitter and take notes on each, for the synopsis: the values it gives for \
each parameter (RF, PRI with any stagger steps, jitter or dwell & switch sequence, PW, scan) exactly as it gives \
them, what its comments and notes say, its date, and which of the operational modes it seems to describe. A few \
lines per Source; every number as written. Answer with JSON: {"sources": [{"name": <the Source's name>, \
"notes": <your notes>}]} — one entry per Source, in the order given."""

CONDENSE_TASK = """These are notes on some of an Emitter's Sources. Make them shorter, so more fit: keep every \
value, which Source gives it, and every disagreement; drop repetition. Answer with JSON: {"text": <the notes>}."""


class _SourceNotes(BaseModel):
    name: str
    notes: str


class _ReadBatch(BaseModel):
    sources: list[_SourceNotes] = Field(default_factory=list)


class _Text(BaseModel):
    text: str


class Stats:
    def __init__(self):
        self.calls = 0
        self.seconds = 0.0
        self.prompt_tokens = 0
        self.completion_tokens = 0
        self.model: str | None = None

    def ask(self, user: str, schema):
        reply, meta = llm_client.chat_json_messages(
            SYSTEM, [{"role": "user", "content": user}], schema, max_tokens=settings.llm_synopsis_max_tokens
        )
        self.calls += 1
        self.seconds += meta.seconds
        self.prompt_tokens += meta.prompt_tokens or 0
        self.completion_tokens += meta.completion_tokens or 0
        self.model = meta.model
        return reply


# ---- what it reads, and whether that changed ------------------------------------------------------------------


def _rows(db: Session, model, *where) -> list[str]:
    cols = list(model.__table__.columns)
    return sorted(json.dumps([str(v) for v in r]) for r in db.execute(select(*cols).where(*where)).all())


def fingerprint(db: Session, emitter_id: uuid.UUID) -> tuple[dict, dict]:
    """What an Emitter's synopsis reads, by kind: a hash of each (to tell what changed) and the counts (to show)."""
    src_ids = select(Source.id).where(Source.emitter_id == emitter_id)
    group_ids = select(EwGroup.id).where(EwGroup.emitter_id == emitter_id)
    mode_ids = select(Mode.id).where(Mode.ew_group_id.in_(group_ids))
    parts = {
        "sources": {
            "sources": _rows(db, Source, Source.emitter_id == emitter_id),
            "values": _rows(db, ModeElement, ModeElement.source_id.in_(src_ids)),
            "sequences": _rows(db, ParameterSequence, ParameterSequence.source_id.in_(src_ids)),
        },
        "comments": {
            "source_notes": _rows(db, SourceNote, SourceNote.source_id.in_(src_ids)),
            "emitter_notes": _rows(db, EmitterNote, EmitterNote.emitter_id == emitter_id),
        },
        "operational_modes": {"operational_modes": _rows(db, OperationalMode, OperationalMode.emitter_id == emitter_id)},
        "modes": {
            "modes": _rows(db, Mode, Mode.ew_group_id.in_(group_ids)),
            "lines": _rows(db, ModeLine, ModeLine.mode_id.in_(mode_ids)),
        },
        "corrections": {"corrections": _rows(db, AiCorrection, AiCorrection.emitter_id == emitter_id)},
    }
    hashes = {
        kind: hashlib.sha1(json.dumps(tables, sort_keys=True).encode()).hexdigest()[:16] for kind, tables in parts.items()
    }
    counts = {name: len(rows) for tables in parts.values() for name, rows in tables.items() if name != "lines"}
    return hashes, counts


def changed_since(db: Session, syn: EmitterSynopsis) -> list[str]:
    """The kinds of what it read that changed since it was written."""
    if not syn.fingerprint:
        return []
    now, _ = fingerprint(db, syn.emitter_id)
    return [KIND_LABELS[k] for k in KIND_LABELS if syn.fingerprint.get(k) != now.get(k)]


def running(syn: EmitterSynopsis) -> bool:
    """Being written now (not a run cut short)."""
    if syn.status != "running":
        return False
    return syn.updated_at is None or datetime.now(UTC) - syn.updated_at < STALE_RUN


def link_scope(db: Session, emitter_id: uuid.UUID) -> str:
    """The ids the synopsis's names are linked by: the Emitter's and its Sources'."""
    ids = [str(emitter_id), *(str(i) for i in db.execute(select(Source.id).where(Source.emitter_id == emitter_id)).scalars())]
    return " ".join(f"[{i}]" for i in ids)


# ---- writing it --------------------------------------------------------------------------------------------------


def _budget(db: Session) -> int:
    """Characters of material that fit in one call, with room for the instructions and the answer."""
    ctx = int(app_settings.get_setting(db, app_settings.AI_CHAT_MAX_CONTEXT))
    room = ctx - settings.llm_synopsis_max_tokens - 1_500
    return max(6_000, int(room * CHARS_PER_TOKEN * 0.85))


def _batches(blocks: list[tuple[str, str]], limit: int) -> list[list[tuple[str, str]]]:
    out: list[list[tuple[str, str]]] = []
    size = 0
    for name, text in blocks:
        text = text[:limit]
        if out and len(out[-1]) < SOURCES_PER_READ and size + len(text) <= limit:
            out[-1].append((name, text))
            size += len(text)
        else:
            out.append([(name, text)])
            size = len(text)
    return out


def _progress(db: Session, syn: EmitterSynopsis, step: int, total: int, label: str) -> None:
    syn.progress = {"step": step, "total": total, "label": label}
    syn.updated_at = datetime.now(UTC)
    db.commit()


def _edited_block(sections: list[dict] | None) -> str:
    edited = [s for s in sections or [] if s.get("edited_by")]
    if not edited:
        return ""
    return (
        "The analysts edited these sections of the last synopsis — what they wrote is right: keep it, add only what "
        "the material adds, and put anything the material now contradicts under Open questions:\n\n"
        + "\n\n".join(f"[{TITLES.get(s['key'], s['key'])}]\n{s['text']}" for s in edited)
    )


def write(synopsis_id: uuid.UUID, user_id: uuid.UUID | None) -> None:
    """Writes (or rewrites) a synopsis. Runs in the background with its own session."""
    db = SessionLocal()
    try:
        syn = db.get(EmitterSynopsis, synopsis_id)
        if syn is None:
            return
        try:
            _write(db, syn, user_id)
        except Exception as exc:  # kept on the synopsis for the analyst to see, not re-raised
            log.exception("The synopsis of Emitter %s failed", syn.emitter_id)
            db.rollback()
            syn = db.get(EmitterSynopsis, synopsis_id)
            syn.status = "failed"
            syn.error = str(exc) if isinstance(exc, llm_client.LlmError) else f"It stopped: {exc}"
            syn.progress = None
            db.commit()
    finally:
        db.close()


def _write(db: Session, syn: EmitterSynopsis, user_id: uuid.UUID | None) -> None:
    started = time.monotonic()
    emitter = db.get(Emitter, syn.emitter_id)
    target = str(emitter.id)
    hashes, counts = fingerprint(db, emitter.id)
    stats = Stats()
    budget = _budget(db)

    about = get_emitter(db, ChatStep(action="get_emitter", target=target))
    ops = get_operational_modes(db, ChatStep(action="get_operational_modes", target=target))
    fix = _corrections(db, emitter.id) or ""
    sources = db.execute(select(Source).where(Source.emitter_id == emitter.id).order_by(Source.source_date, Source.name)).scalars().all()
    blocks = [(s.name, "\n".join(_source_lines(db, s))) for s in sources]
    raw = "\n\n".join(text for _, text in blocks)
    edited = _edited_block(syn.sections)
    # The Emitter's own read and the operational modes go with every call; the Sources share what's left.
    fixed = len(about) + len(ops) + len(edited)
    room = max(4_000, budget - fixed)

    read = _batches(blocks, max(4_000, budget - len(ops) - len(fix) - 2_000)) if len(raw) > room else []
    total = len(read) + len(SECTIONS)
    condensed = False
    if read:
        notes: list[str] = []
        done = 0
        for i, batch in enumerate(read):
            first, last = done + 1, done + len(batch)
            label = f"Source {first} of {len(blocks)}" if first == last else f"Sources {first}–{last} of {len(blocks)}"
            _progress(db, syn, i, total, f"Reading {label}")
            material = "\n\n".join(text for _, text in batch)
            reply = stats.ask(
                "\n\n".join(x for x in (fix, f"The Emitter's operational modes:\n{ops}", f"The Sources:\n{material}", READ_TASK) if x),
                _ReadBatch,
            )
            got = {s.name.strip().lower(): s.notes.strip() for s in reply.sources if s.notes.strip()}
            for name, text in batch:
                # A Source it skipped is kept as it is, cut short, rather than lost.
                notes.append(f"Source {name}:\n{got.get(name.strip().lower()) or text[:1_500]}")
            done = last
        material = "\n\n".join(notes)
        rounds = 0
        while len(material) > room and rounds < CONDENSE_ROUNDS:
            rounds += 1
            condensed = True
            _progress(db, syn, len(read), total, "Condensing its notes to fit")
            chunks = _batches([("", n) for n in notes], max(4_000, budget // 2))
            notes = [stats.ask(f"{CONDENSE_TASK}\n\n" + "\n\n".join(t for _, t in chunk), _Text).text.strip() for chunk in chunks]
            material = "\n\n".join(notes)
        if len(material) > room:
            material = material[:room] + "\n(cut here to fit)"
        source_part = f"Notes taken on each of its {len(blocks)} Sources:\n{material}"
    else:
        source_part = f"Its {len(blocks)} Sources, in full:\n{raw}" if blocks else "It has no Sources."

    context = "\n\n".join(x for x in (about, f"Its operational modes:\n{ops}", source_part, edited) if x)
    scope = link_scope(db, emitter.id)
    old = {s["key"]: s for s in syn.sections or []}
    written: list[dict] = []
    for i, (key, title, task) in enumerate(SECTIONS):
        _progress(db, syn, len(read) + i, total, f"Writing: {title} ({i + 1} of {len(SECTIONS)})")
        so_far = "\n\n".join(f"[{s['title']}]\n{s['text']}" for s in written)
        ask = f'{context}\n\nWrite the section "{title}" of the synopsis: {task} Answer with JSON: {{"text": <the section>}}.'
        if so_far and len(ask) + len(so_far) < budget:
            ask = f"{context}\n\nThe sections you wrote so far:\n\n{so_far}\n\nNow write the section \"{title}\" of the synopsis: {task} Answer with JSON: {{\"text\": <the section>}}."
        text = stats.ask(ask, _Text).text.strip()
        flagged = unverified_numbers(text, context + "\n" + raw)
        prior = old.get(key) or {}
        if prior.get("edited_by"):
            # The analyst's version stays; the AI's new one is offered beside it, to compare and take or leave.
            written.append({**prior, "written_text": text, "written_flagged": flagged, "new_ai_version": True})
            continue
        written.append({
            "key": key,
            "title": title,
            "text": text,
            "written_text": text,
            "written_flagged": flagged,
            "flagged": flagged,
            "links": answer_links(db, scope, text),
            "edited_by": None,
            "edited_by_name": None,
            "edited_at": None,
            "new_ai_version": False,
        })

    if syn.sections:
        syn.previous = {
            "sections": syn.sections,
            "read_counts": syn.read_counts,
            "fingerprint": syn.fingerprint,
            "meta": syn.meta,
            "written_at": syn.written_at.isoformat() if syn.written_at else None,
            "written_by": str(syn.written_by) if syn.written_by else None,
        }
    syn.sections = written
    syn.read_counts = counts
    syn.fingerprint = hashes
    syn.meta = {
        "model": stats.model,
        "seconds": round(time.monotonic() - started, 1),
        "calls": stats.calls,
        "prompt_tokens": stats.prompt_tokens,
        "completion_tokens": stats.completion_tokens,
        "read_in": len(read),
        "condensed": condensed,
    }
    syn.written_at = datetime.now(UTC)
    syn.written_by = user_id
    syn.status = "done"
    syn.error = None
    syn.progress = None
    db.commit()


# ---- for the chat ------------------------------------------------------------------------------------------------


def as_text(db: Session, emitter: Emitter) -> str | None:
    """The saved synopsis, for the chat: when it was written, whether it's out of date, and each section."""
    syn = db.execute(select(EmitterSynopsis).where(EmitterSynopsis.emitter_id == emitter.id)).scalars().first()
    if syn is None or not syn.sections:
        return None
    changed = changed_since(db, syn)
    who = db.get(User, syn.written_by) if syn.written_by else None
    head = f"Synopsis of {emitter.name} [{emitter.id}], written {day_text(syn.written_at.date())}" + (f" for {who.username}" if who else "")
    head += f" — out of date: its {', '.join(changed)} changed since." if changed else " — up to date with its data."
    parts = [head]
    for s in syn.sections:
        mark = f" (edited by the analyst {s.get('edited_by_name') or ''})".replace(" )", ")") if s.get("edited_by") else ""
        parts.append(f"[{s['title']}{mark}]\n{s['text']}")
    return "\n\n".join(parts)
