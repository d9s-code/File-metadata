/** The Synopsis tab of an Emitter: the AI's review of everything the Emitter has — every Source with its values,
 * sequences and comments, the notes, the operational modes, the Modes and the corrections — written when asked,
 * section by section. Analysts edit a section, put it back as the AI wrote it, correct the AI and rewrite; the one
 * before the last rewrite is kept to go back to. App-only: not in the Emitter's versions or export. */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { synopsisApi, type Synopsis, type SynopsisSection } from "../../api/synopsis";
import { ApiRequestError } from "../../api/client";
import { useHasRole } from "../../auth/RequireAuth";
import { formatDate, formatDateTime } from "../common/dates";
import { Icon } from "../common/Icon";
import { CorrectThis } from "./AiCorrections";
import { Formatted } from "./AiText";

const key = (emitterId: string) => ["synopsis", emitterId];

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "read 6 Sources (40 values, 2 sequences), 9 comments and notes, 3 operational modes, 12 Modes, 2 corrections". */
export function readSummary(counts: Record<string, number> | null): string {
  if (!counts) return "";
  const c = (k: string) => counts[k] ?? 0;
  const inSources = [c("values") && plural(c("values"), "value"), c("sequences") && plural(c("sequences"), "sequence")].filter(Boolean);
  return [
    plural(c("sources"), "Source") + (inSources.length ? ` (${inSources.join(", ")})` : ""),
    plural(c("source_notes") + c("emitter_notes"), "comment or note", "comments and notes"),
    plural(c("operational_modes"), "operational mode"),
    plural(c("modes"), "Mode"),
    plural(c("corrections"), "correction"),
  ].join(", ");
}

/** "its Sources and corrections". */
export function changedText(kinds: string[]): string {
  if (kinds.length <= 1) return `its ${kinds[0] ?? ""}`;
  return `its ${kinds.slice(0, -1).join(", ")} and ${kinds[kinds.length - 1]}`;
}

function errorText(err: unknown, fallback: string) {
  return err instanceof ApiRequestError || err instanceof Error ? err.message : fallback;
}

export function EmitterSynopsis({ emitterId, emitterName }: { emitterId: string; emitterName: string }) {
  const canEdit = useHasRole("editor");
  const qc = useQueryClient();
  const { data, isLoading, isError, error } = useQuery({
    queryKey: key(emitterId),
    queryFn: () => synopsisApi.get(emitterId),
    // While it's being written: how far it got.
    refetchInterval: (q) => (q.state.data?.status === "running" ? 2000 : false),
  });
  const set = (s: Synopsis) => qc.setQueryData(key(emitterId), s);
  const write = useMutation({ mutationFn: () => synopsisApi.write(emitterId), onSuccess: set });
  const restore = useMutation({ mutationFn: () => synopsisApi.restore(emitterId), onSuccess: set });
  if (isError)
    return (
      <p className="card error-text" role="alert">
        {errorText(error, "The synopsis couldn't be loaded.")}
      </p>
    );
  if (isLoading || !data) return <div className="card">Loading the synopsis…</div>;

  const running = data.status === "running";
  const has = data.sections.length > 0;
  const edited = data.sections.filter((s) => s.edited_by_name).length;
  const busy = running || write.isPending || restore.isPending;
  return (
    <div className="synopsis">
      <section className="card synopsis-head" aria-label="About the synopsis">
        <div className="synopsis-head-row">
          <div>
            <h2 className="as-h3">Synopsis</h2>
            <p className="hint-text synopsis-what">
              The AI reads everything this Emitter has — every Source with its values, sequences and comments, the notes, your operational modes,
              its Modes and the corrections to the AI — and writes what it makes of it: what the Sources agree and disagree on, how they fit your
              operational modes, what fits none, and what&apos;s left to settle. Edit any section; where it misread something, correct it and
              rewrite. Not part of the Emitter&apos;s versions or export.
            </p>
          </div>
          {canEdit && data.ai_enabled && (
            <div className="synopsis-actions">
              <button type="button" className="button primary" disabled={busy} onClick={() => write.mutate()}>
                ✦ {has ? "Rewrite" : "Write synopsis"}
              </button>
              {data.previous_written_at && !running && (
                <button type="button" className="button secondary" disabled={busy} onClick={() => restore.mutate()}>
                  Back to the one from {formatDate(data.previous_written_at)}
                </button>
              )}
            </div>
          )}
        </div>
        {canEdit && has && !running && edited > 0 && (
          <p className="hint-text">
            A rewrite is given your corrections and your {plural(edited, "edited section")}, and never overwrites an edit — it offers its new
            version beside yours. This one stays, to go back to.
          </p>
        )}
        {!data.ai_enabled && <p className="hint-text">No language model is set up for this app (LLM_BASE_URL), so the AI can&apos;t write one.</p>}
        {write.isError && (
          <p className="error-text" role="alert">
            {errorText(write.error, "It couldn't be started.")}
          </p>
        )}
        {running && <Progress synopsis={data} />}
        {data.status === "failed" && (
          <p className="ai-draft-warning" role="alert">
            <Icon name="alert" /> The last {has ? "rewrite" : "try"} failed: {data.error}
            {has && " The synopsis below is the one before it."}
          </p>
        )}
        {has && (
          <p className="synopsis-meta">
            Written {formatDateTime(data.written_at)}
            {data.written_by_name ? ` for ${data.written_by_name}` : ""} — read {readSummary(data.read_counts)}.
            {data.meta && (
              <span className="hint-text">
                {" "}
                {data.meta.model} · {plural(data.meta.calls, "call")} · {Math.round(data.meta.seconds)} s
                {data.meta.read_in > 0 ? ` · its Sources read in ${data.meta.read_in} parts, taking notes` : ""}
                {data.meta.condensed ? " · its notes condensed to fit" : ""}
              </span>
            )}
          </p>
        )}
        {has && !running && data.changed_since.length > 0 && (
          <p className="synopsis-stale" role="status">
            <Icon name="alert" /> Out of date: {changedText(data.changed_since)} changed since it was written.
            {canEdit && data.ai_enabled ? " Rewrite to take them in." : ""}
          </p>
        )}
      </section>

      {!has && !running && data.status !== "failed" && (
        <div className="card synopsis-empty">
          <p>No synopsis yet.</p>
          {canEdit && data.ai_enabled && (
            <p className="hint-text">
              Press Write synopsis. A large Emitter takes a few minutes — its Sources are read a few at a time; you can leave the page meanwhile.
            </p>
          )}
        </div>
      )}

      {data.sections.map((s) => (
        <SynopsisCard
          key={s.key}
          emitterId={emitterId}
          emitterName={emitterName}
          section={s}
          canEdit={canEdit && !busy}
          onChange={set}
        />
      ))}
    </div>
  );
}

function Progress({ synopsis }: { synopsis: Synopsis }) {
  const p = synopsis.progress;
  const pct = p && p.total ? Math.round((100 * p.step) / p.total) : 0;
  return (
    <div className="synopsis-progress" role="status" aria-live="polite">
      <div className="progress-bar-track" aria-hidden="true">
        <div className="progress-bar-fill synopsis-progress-fill" style={{ width: `${Math.max(pct, 3)}%` }} />
      </div>
      <span>
        {p?.label ?? "Starting"}…
      </span>
      <span className="hint-text">It keeps going if you leave the page.</span>
    </div>
  );
}

function SynopsisCard({
  emitterId,
  emitterName,
  section,
  canEdit,
  onChange,
}: {
  emitterId: string;
  emitterName: string;
  section: SynopsisSection;
  canEdit: boolean;
  onChange: (s: Synopsis) => void;
}) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (text: string) => synopsisApi.edit(emitterId, section.key, text),
    onSuccess: (s) => {
      onChange(s);
      setDraft(null);
    },
  });
  const revert = useMutation({ mutationFn: () => synopsisApi.revert(emitterId, section.key), onSuccess: onChange });
  const keep = useMutation({ mutationFn: () => synopsisApi.keep(emitterId, section.key), onSuccess: onChange });
  const editing = draft !== null;
  return (
    <section className={section.edited_by_name ? "card synopsis-section edited" : "card synopsis-section"} aria-label={section.title}>
      <header className="synopsis-section-head">
        <h3 className="as-h4">{section.title}</h3>
        {section.edited_by_name && (
          <span className="synopsis-edited" title={section.edited_at ? formatDateTime(section.edited_at) : undefined}>
            Edited by {section.edited_by_name}
          </span>
        )}
        {canEdit && !editing && (
          <span className="synopsis-section-actions">
            <button type="button" className="link-button" onClick={() => setDraft(section.text)}>
              Edit
            </button>
            {section.edited_by_name && !section.new_ai_version && (
              <button type="button" className="link-button" disabled={revert.isPending} onClick={() => revert.mutate()}>
                Back to what the AI wrote
              </button>
            )}
          </span>
        )}
      </header>
      {section.flagged.length > 0 && !editing && (
        <p className="ai-draft-warning" role="note">
          <Icon name="alert" /> Not in anything it read — check: <strong>{section.flagged.join(", ")}</strong>
        </p>
      )}
      {editing ? (
        <form
          className="synopsis-edit"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(draft);
          }}
        >
          <textarea
            aria-label={`${section.title} — your version`}
            rows={Math.min(30, Math.max(6, draft.split("\n").length + 2))}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            autoFocus
          />
          <div className="synopsis-edit-actions">
            <button type="submit" className="button primary small" disabled={save.isPending}>
              {save.isPending ? "Saving…" : "Save"}
            </button>
            <button type="button" className="button secondary small" onClick={() => setDraft(null)}>
              Cancel
            </button>
            <span className="hint-text">&quot;- &quot; starts a list item, **bold** for names, a blank line between paragraphs. Your version is kept as yours: a rewrite keeps it.</span>
          </div>
          {save.isError && (
            <p className="error-text" role="alert">
              {errorText(save.error, "Couldn't save it.")}
            </p>
          )}
        </form>
      ) : (
        <div className="synopsis-text">
          {section.text.trim() ? <Formatted text={section.text} links={section.links} /> : <p className="hint-text">Empty.</p>}
        </div>
      )}
      {section.new_ai_version && section.written_text !== null && !editing && (
        <div className="synopsis-new-version" role="note">
          <p>
            <strong>The rewrite wrote a new version of this section.</strong> Yours is kept, above; the AI&apos;s is here to compare.
          </p>
          {canEdit && (
            <div className="synopsis-edit-actions">
              <button type="button" className="button primary small" disabled={revert.isPending} onClick={() => revert.mutate()}>
                Use the AI&apos;s new version
              </button>
              <button type="button" className="button secondary small" disabled={keep.isPending} onClick={() => keep.mutate()}>
                Keep mine
              </button>
            </div>
          )}
          <AiVersion text={section.written_text} flagged={section.written_flagged} links={section.links} open />
        </div>
      )}
      {section.edited_by_name && !section.new_ai_version && section.written_text !== null && !editing && (
        <AiVersion text={section.written_text} flagged={section.written_flagged} links={section.links} />
      )}
      {canEdit && !editing && (
        <CorrectThis
          emitters={[{ id: emitterId, name: emitterName }]}
          after="Rewrite the synopsis to take it in."
          onSaved={() => void qc.invalidateQueries({ queryKey: key(emitterId) })}
        />
      )}
    </section>
  );
}

/** What the AI wrote of a section an analyst has edited — to compare. */
function AiVersion({ text, flagged, links, open = false }: { text: string; flagged: string[]; links: SynopsisSection["links"]; open?: boolean }) {
  return (
    <details className="synopsis-ai-version" open={open}>
      <summary>What the AI wrote</summary>
      {flagged.length > 0 && (
        <p className="ai-draft-warning" role="note">
          <Icon name="alert" /> Not in anything it read — check: <strong>{flagged.join(", ")}</strong>
        </p>
      )}
      <div className="synopsis-text">{text.trim() ? <Formatted text={text} links={links} /> : <p className="hint-text">Empty.</p>}</div>
    </details>
  );
}
