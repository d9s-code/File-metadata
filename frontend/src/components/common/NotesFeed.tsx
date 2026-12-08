import { useLayoutEffect, useRef, useState } from "react";
import { formatDateTime } from "./dates";
import type { EmitterNote, SourceNote } from "../../types/domain";
import { useHasRole } from "../../auth/RequireAuth";
import { useConfirmDialog } from "./ConfirmDialog";
import { ApiRequestError } from "../../api/client";

/** A note's parameter tag (an imported parameter comment). */
const PARAM_LABEL: Record<string, string> = { rf: "RF", pri: "PRI", pw: "PW", scan: "Scan", sequence: "Sequence" };

type NoteEntry = EmitterNote | SourceNote | { id: string; author_id: string | null; author_username: string | null; body: string; created_at: string };

/** A note's text, cut to a few lines (see .notes-feed-body) with a Show more
 * toggle when it's longer than that — so one long note can't push the rest
 * of the page down. */
function NoteBody({ body }: { body: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || expanded) return;
    const measure = () => setOverflows(el.scrollHeight > el.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [body, expanded]);

  return (
    <>
      <p ref={ref} className={expanded ? "notes-feed-body" : "notes-feed-body clamped"}>
        {body}
      </p>
      {(overflows || expanded) && (
        <button type="button" className="link-button" onClick={() => setExpanded((v) => !v)}>
          {expanded ? "Show less" : "Show more"}
        </button>
      )}
    </>
  );
}

/** An unsent note kept in this browser (see NotesFeed's draftKey). */
export function readDraft(key: string): string {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

function writeDraft(key: string, value: string) {
  try {
    if (value.trim()) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    // Storage unavailable — the draft just won't outlive the page.
  }
}

/** Append-only analyst-commentary feed, shared by the Emitter and Source
 * editor views. Newest entry first; adding never touches an earlier entry —
 * this is the replacement for the old single free-text `notes` field, which
 * a later save silently overwrote. */
export function NotesFeed({
  notes,
  isLoading,
  placeholder,
  onAdd,
  isAdding,
  onDelete,
  canAdd,
  canDelete,
  inDrawer = false,
  draftKey,
}: {
  notes: NoteEntry[] | undefined;
  isLoading: boolean;
  placeholder: string;
  onAdd: (body: string) => Promise<unknown>;
  isAdding: boolean;
  onDelete: (noteId: string) => Promise<unknown>;
  /** Who may add or delete notes; editors when not given. */
  canAdd?: boolean;
  canDelete?: (note: NoteEntry) => boolean;
  /** In the Analyst notes panel: every note listed, and the box to add one first. */
  inDrawer?: boolean;
  /** Keeps what's typed but not yet added in this browser under this key, so
   * closing the panel, leaving the page or a stray click doesn't lose it. */
  draftKey?: string;
}) {
  const isEditor = useHasRole("editor");
  const mayAdd = canAdd ?? isEditor;
  const mayDelete = canDelete ?? (() => isEditor);
  const [draft, setDraftState] = useState(() => (draftKey ? readDraft(draftKey) : ""));
  function setDraft(value: string) {
    setDraftState(value);
    if (draftKey) writeDraft(draftKey, value);
  }
  const [error, setError] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const { confirmDelete, dialog } = useConfirmDialog();

  const hiddenCount = notes ? Math.max(notes.length - 1, 0) : 0;
  const visibleNotes = showAll || inDrawer ? notes : notes?.slice(0, 1);

  async function handleAdd() {
    if (!draft.trim()) return;
    setError(null);
    try {
      await onAdd(draft.trim());
      setDraft("");
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : "Failed to save note");
    }
  }

  async function handleDelete(noteId: string) {
    if (!(await confirmDelete("Delete this note? This cannot be undone."))) return;
    try {
      await onDelete(noteId);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : "Failed to delete note");
    }
  }

  const composer = mayAdd && (
    <div className="notes-feed-add">
      <textarea
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        placeholder={placeholder}
        rows={inDrawer ? 3 : 2}
        style={{ width: "100%" }}
      />
      {draftKey && draft.trim() && (
        <span className="hint-text notes-draft-hint">Not added yet — kept in this browser until you add it.</span>
      )}
      <button
        type="button"
        className="button secondary small"
        onClick={() => void handleAdd()}
        disabled={isAdding || !draft.trim()}
      >
        {isAdding ? "Adding…" : "Add note"}
      </button>
    </div>
  );

  return (
    <div className={inDrawer ? "notes-feed in-drawer" : "notes-feed"}>
      {inDrawer && composer}
      {isLoading ? (
        <p className="hint-text">Loading notes…</p>
      ) : !notes || notes.length === 0 ? (
        <p className="hint-text">No notes yet.</p>
      ) : (
        <>
          <ul className={showAll ? "notes-feed-list all" : "notes-feed-list"}>
            {(visibleNotes ?? []).map((n) => (
              <li key={n.id} className="notes-feed-entry">
                <div className="notes-feed-meta">
                  {"parameter" in n && n.parameter && <span className="note-param">{PARAM_LABEL[n.parameter] ?? n.parameter}</span>}
                  <span>{n.author_username ?? "system"}</span>
                  <span className="hint-text">{formatDateTime(n.created_at)}</span>
                  {"imported_from" in n && n.imported_from && <span className="hint-text">· comment imported from {n.imported_from}</span>}
                  {mayDelete(n) && (
                    <button type="button" className="link-button link-button-danger" onClick={() => void handleDelete(n.id)}>
                      Delete
                    </button>
                  )}
                </div>
                <NoteBody body={n.body} />
              </li>
            ))}
          </ul>
          {hiddenCount > 0 && !inDrawer && (
            <button type="button" className="link-button" onClick={() => setShowAll((v) => !v)}>
              {showAll ? "Show only the most recent" : `Show ${hiddenCount} earlier note${hiddenCount === 1 ? "" : "s"}`}
            </button>
          )}
        </>
      )}
      {!inDrawer && composer}
      {error && <div className="error-text">{error}</div>}
      {dialog}
    </div>
  );
}
