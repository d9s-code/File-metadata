/** Corrections to the AI chat, per Emitter: "Correct this" under an answer, and the Emitter's list to change or remove
 * them. The chat is given an Emitter's corrections whenever it reads that Emitter. */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { aiCorrectionsApi } from "../../api/aiCorrections";
import { useHasRole } from "../../auth/RequireAuth";

const key = (emitterId: string) => ["ai-corrections", emitterId];

/** Under an answer (or a section of the synopsis): what it got wrong, for one of the Emitters it read. `after` is
 * what to do to see it taken in; `onSaved` runs once it's saved. */
export function CorrectThis({
  emitters,
  after = "Ask again to see.",
  onSaved,
}: {
  emitters: { id: string; name: string }[];
  after?: string;
  onSaved?: () => void;
}) {
  const canEdit = useHasRole("editor");
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [emitterId, setEmitterId] = useState(emitters[0]?.id ?? "");
  const [body, setBody] = useState("");
  const [done, setDone] = useState<string | null>(null);
  const add = useMutation({
    mutationFn: () => aiCorrectionsApi.add(emitterId, body.trim()),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: key(emitterId) });
      setDone(emitters.find((e) => e.id === emitterId)?.name ?? "it");
      setBody("");
      setOpen(false);
      onSaved?.();
    },
  });
  if (!canEdit || !emitters.length) return null;
  if (!open)
    return (
      <span className="chat-correct">
        <button type="button" className="link-button" onClick={() => setOpen(true)}>
          Correct this
        </button>
        {done && (
          <span className="hint-text" role="status">
            {" "}
            Saved — it&apos;s given this whenever it reads {done}. {after}
          </span>
        )}
      </span>
    );
  return (
    <form
      className="chat-correct-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (body.trim() && emitterId) add.mutate();
      }}
    >
      {emitters.length > 1 ? (
        <label>
          About
          <select value={emitterId} onChange={(e) => setEmitterId(e.target.value)} aria-label="The Emitter it's about">
            {emitters.map((e) => (
              <option key={e.id} value={e.id}>
                {e.name}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <span className="hint-text">About {emitters[0].name}</span>
      )}
      <textarea
        rows={3}
        aria-label="What it got wrong"
        placeholder={'What it got wrong, as you\'d tell a colleague — e.g. "In these Sources pd-value is the PW", "The 1200 µs element belongs to the export variant".'}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        autoFocus
      />
      <div className="chat-correct-actions">
        <button type="submit" className="button primary small" disabled={!body.trim() || add.isPending}>
          {add.isPending ? "Saving…" : "Save correction"}
        </button>
        <button type="button" className="button secondary small" onClick={() => setOpen(false)}>
          Cancel
        </button>
        <span className="hint-text">Kept on the Emitter; the chat is given it whenever it reads that Emitter.</span>
      </div>
      {add.isError && (
        <p className="error-text" role="alert">
          {add.error instanceof Error ? add.error.message : "Couldn't save it."}
        </p>
      )}
    </form>
  );
}

/** An Emitter's corrections to the AI chat: each with who wrote it and when, to change or remove. */
export function EmitterAiCorrections({ emitterId }: { emitterId: string }) {
  const canEdit = useHasRole("editor");
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: key(emitterId), queryFn: () => aiCorrectionsApi.list(emitterId) });
  const [editing, setEditing] = useState<{ id: string; body: string } | null>(null);
  const [adding, setAdding] = useState("");
  const done = () => qc.invalidateQueries({ queryKey: key(emitterId) });
  const edit = useMutation({ mutationFn: ({ id, body }: { id: string; body: string }) => aiCorrectionsApi.edit(emitterId, id, body), onSuccess: () => (setEditing(null), done()) });
  const remove = useMutation({ mutationFn: (id: string) => aiCorrectionsApi.remove(emitterId, id), onSuccess: done });
  const add = useMutation({ mutationFn: (body: string) => aiCorrectionsApi.add(emitterId, body), onSuccess: () => (setAdding(""), done()) });
  if (!data) return null;
  if (!data.length && !canEdit) return null;
  return (
    <section className="card ai-corrections" aria-label="Corrections to the AI chat">
      <h3 className="as-h4">Corrections to the AI chat</h3>
      <p className="hint-text">
        What the ✦ Ask AI chat got wrong or misunderstood about this Emitter. It&apos;s given these whenever it reads this Emitter — its details, Sources or
        operational modes — and told to follow them. Not part of the Emitter&apos;s versions or export.
      </p>
      {data.length > 0 ? (
        <ul className="ai-corrections-list">
          {data.map((c) => (
            <li key={c.id}>
              {editing?.id === c.id ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (editing.body.trim()) edit.mutate(editing);
                  }}
                >
                  <textarea rows={2} aria-label="Correction" value={editing.body} onChange={(e) => setEditing({ ...editing, body: e.target.value })} />
                  <button type="submit" className="button primary small" disabled={!editing.body.trim() || edit.isPending}>
                    Save
                  </button>{" "}
                  <button type="button" className="button secondary small" onClick={() => setEditing(null)}>
                    Cancel
                  </button>
                </form>
              ) : (
                <>
                  <span className="ai-correction-body">{c.body}</span>
                  <span className="hint-text">
                    {" "}
                    — {c.author_username ?? "someone"}, {new Date(c.updated_at).toLocaleDateString()}
                  </span>
                  {canEdit && (
                    <span className="ai-correction-actions">
                      <button type="button" className="link-button" onClick={() => setEditing({ id: c.id, body: c.body })}>
                        Change
                      </button>
                      <button
                        type="button"
                        className="link-button"
                        onClick={() => {
                          if (window.confirm("Remove this correction? The chat won't be given it any more.")) remove.mutate(c.id);
                        }}
                      >
                        Remove
                      </button>
                    </span>
                  )}
                </>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="hint-text">None yet — use Correct this under an answer, or add one here.</p>
      )}
      {canEdit && (
        <form
          className="ai-correction-add"
          onSubmit={(e) => {
            e.preventDefault();
            if (adding.trim()) add.mutate(adding.trim());
          }}
        >
          <textarea rows={2} aria-label="New correction" placeholder="What it should know or gets wrong about this Emitter…" value={adding} onChange={(e) => setAdding(e.target.value)} />
          <button type="submit" className="button secondary small" disabled={!adding.trim() || add.isPending}>
            + Correction
          </button>
        </form>
      )}
    </section>
  );
}
