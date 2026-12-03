import { useMemo, useState } from "react";
import { Modal } from "../common/Modal";
import { ApiRequestError } from "../../api/client";
import { useMergeModes, useModeMergeSuggestions } from "../../state/hooks/useModes";
import { mergedName } from "./modeFormat";

/** Finds the Emitter's Modes that are the same Mode across several RF ranges
 * and PW values (everything else the same) and merges each set into one —
 * those ticked. Each Mode keeps its own values, so the export and matching
 * are unchanged; the editor and the dwell planner show one Mode. */
export function MergeModesDialog({ emitterId, onClose }: { emitterId: string; onClose: () => void }) {
  const { data: suggestions, isLoading, error: loadError } = useModeMergeSuggestions(emitterId, true);
  const merge = useMergeModes(emitterId);
  // Ticked by default: the ones left out (by their first Mode's id).
  const [skipped, setSkipped] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ sets: number; modes: number } | null>(null);
  const picked = useMemo(() => (suggestions ?? []).filter((s) => !skipped.has(s.mode_ids[0])), [suggestions, skipped]);
  const total = (suggestions ?? []).reduce((n, s) => n + s.mode_ids.length, 0);
  const pickedModes = picked.reduce((n, s) => n + s.mode_ids.length, 0);

  async function submit() {
    setError(null);
    try {
      await merge.mutateAsync({ merge: picked.map((s) => s.mode_ids) });
      setDone({ sets: picked.length, modes: pickedModes });
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : "Couldn't merge the Modes");
    }
  }

  function toggle(id: string) {
    setSkipped((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <Modal title="Merge Modes across RF and PW" onClose={onClose} wide>
      {done ? (
        <>
          <p>
            {done.modes} Modes are now {done.sets} merged Mode{done.sets === 1 ? "" : "s"}. Each still has its own RF and PW, so the export is
            unchanged; the Modes list and the dwell planner show one Mode across its ranges. Unmerge any from its row&apos;s ⋯ menu.
          </p>
          <div className="modal-actions">
            <button type="button" onClick={onClose}>
              Done
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="hint-text">
            Modes that are the same but for their RF range and PW (same EW Group, PRI, scan, operational mode, signal and confirmation) are
            one Mode across several RF ranges / PW values. Merged, they show as one Mode — each keeps its own values, so the export,
            intercept matching and the ambiguity check see every band as before, and the dwell planner checks every RF range is covered.
          </p>
          {isLoading ? (
            <p className="hint-text">Looking for Modes to merge…</p>
          ) : loadError ? (
            <p className="error-text">Couldn&apos;t look for Modes to merge</p>
          ) : !suggestions?.length ? (
            <p>No Modes to merge: none are the same Mode across RF or PW, or they&apos;re merged already.</p>
          ) : (
            <>
              <p>
                <strong>
                  {total} Modes could be {suggestions.length} merged Mode{suggestions.length === 1 ? "" : "s"}.
                </strong>
              </p>
              <div className="merge-suggestions">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th></th>
                      <th>Merged Mode</th>
                      <th className="num">Modes</th>
                      <th className="num">RF ranges</th>
                      <th className="num">PW values</th>
                      <th>Its Modes</th>
                    </tr>
                  </thead>
                  <tbody>
                    {suggestions.map((s) => {
                      const id = s.mode_ids[0];
                      const name = mergedName(s.names);
                      return (
                        <tr key={id}>
                          <td>
                            <input type="checkbox" checked={!skipped.has(id)} onChange={() => toggle(id)} aria-label={`Merge ${name}`} />
                          </td>
                          <td>{name}</td>
                          <td className="num">{s.mode_ids.length}</td>
                          <td className="num">{s.rf_count}</td>
                          <td className="num">{s.pw_count}</td>
                          <td className="hint-text" title={s.names.join(", ")}>
                            {s.names.slice(0, 4).join(", ")}
                            {s.names.length > 4 ? ` and ${s.names.length - 4} more` : ""}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
          {error && (
            <p className="error-text" role="alert">
              {error}
            </p>
          )}
          <div className="modal-actions">
            <button type="button" className="button secondary" onClick={onClose}>
              Cancel
            </button>
            <button type="button" disabled={!picked.length || merge.isPending} onClick={() => void submit()}>
              {merge.isPending ? "Merging…" : picked.length ? `Merge ${pickedModes} Modes into ${picked.length}` : "Merge"}
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}
