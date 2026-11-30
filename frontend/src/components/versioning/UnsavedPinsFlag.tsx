import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useUnsavedPins } from "../../state/hooks/useMdfPlan";
import { mdfPlanApi, type PinChange } from "../../api/mdfPlan";
import { ApiRequestError } from "../../api/client";
import { RequireRole } from "../../auth/RequireAuth";
import { useConfirmDialog } from "../common/ConfirmDialog";

const KIND_MARK: Record<PinChange["kind"], string> = { added: "+", removed: "−", changed: "~" };

/** For the page header, as an Emitter's "Editing · Changes ▾": when an MDF
 * (or Platform) has changes not in a saved version, "● Not saved · 2
 * changes since v3 · Changes ▾" beside Save version — opening the list in
 * a panel under the header. Nothing shows when everything is saved. */
export function UnsavedChangesChip({
  kind,
  id,
  signature,
  showing,
  onToggle,
}: {
  kind: "platform" | "mdf";
  id: string;
  signature: string;
  showing: boolean;
  onToggle: () => void;
}) {
  const { data } = useUnsavedPins(kind, id, signature);
  if (!data || data.entries.length === 0) return null;
  const n = data.entries.length;
  const since = data.saved_version ? `since v${data.saved_version}` : "nothing saved yet";
  return (
    <button
      type="button"
      className="editing-chip unsaved-chip"
      aria-expanded={showing}
      onClick={onToggle}
      title="Stored, but not in a saved version yet — so not in the export, the report, the release notes or a progress note. Save version includes them."
    >
      ● Not saved · {n} change{n === 1 ? "" : "s"} {since}
      <span className="editing-chip-part">Changes {showing ? "▴" : "▾"}</span>
    </button>
  );
}

/** The changes not in a saved version, listed under the header. */
export function UnsavedChangesPanel({ kind, id, signature }: { kind: "platform" | "mdf"; id: string; signature: string }) {
  const { data } = useUnsavedPins(kind, id, signature);
  if (!data || data.entries.length === 0) return null;
  const usedBy = kind === "platform" ? "MDFs pinning it and its export" : "its export, report, release notes and progress notes";
  return (
    <section className="card unsaved-panel" aria-label="Changes not saved">
      <h2 className="as-h4">
        Changes {data.saved_version ? `since v${data.saved_version}` : "so far"}, not saved
      </h2>
      <p className="hint-text">
        Stored, but not in a saved version yet — so not in {usedBy}. <strong>Save version</strong> includes them.
      </p>
      <ul>
        {data.entries.map((e, i) => (
          <li key={i} className={`unsaved-pin-${e.kind}`}>
            <span className="unsaved-pin-mark" aria-hidden>
              {KIND_MARK[e.kind]}
            </span>
            <span>
              <strong>{e.scope}</strong> {e.label.toLowerCase()}
              {e.old_value && e.new_value ? ` ${e.old_value} → ${e.new_value}` : e.new_value ? ` — ${e.new_value}` : e.old_value ? ` — ${e.old_value}` : ""}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Discard, as on an Emitter: back to the latest saved version — the changes
 * "Not saved" lists, undone, after a confirm. Only while there are some. */
export function DiscardUnsavedButton({ kind, id, signature }: { kind: "platform" | "mdf"; id: string; signature: string }) {
  const { data } = useUnsavedPins(kind, id, signature);
  const queryClient = useQueryClient();
  const { confirmDelete, dialog } = useConfirmDialog();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  if (!data || data.entries.length === 0 || !data.saved_version) return null;
  const n = data.entries.length;

  async function discard() {
    const what = kind === "mdf" ? "its Platform pins and dwell files" : "its Emitter pins, affiliation, base and speed";
    if (
      !(await confirmDelete(
        `Discard ${n} unsaved change${n === 1 ? "" : "s"} and go back to v${data!.saved_version}, the last save? This puts ${what} back as they were.`,
        { confirmLabel: "Discard", danger: true },
      ))
    )
      return;
    setBusy(true);
    setMessage(null);
    try {
      const r = await mdfPlanApi.discard(kind, id);
      await queryClient.invalidateQueries();
      if (r.not_put_back.length) setMessage(`Couldn't put back (deleted since): ${r.not_put_back.join(", ")}`);
    } catch (err) {
      setMessage(err instanceof ApiRequestError ? err.message : "Couldn't discard the changes");
    } finally {
      setBusy(false);
    }
  }

  return (
    <RequireRole minimum="editor">
      <button
        type="button"
        className="button danger-outline"
        disabled={busy}
        title={`Back to v${data.saved_version}, the last save`}
        onClick={() => void discard()}
      >
        Discard
      </button>
      {message && <span className="error-text">{message}</span>}
      {dialog}
    </RequireRole>
  );
}
