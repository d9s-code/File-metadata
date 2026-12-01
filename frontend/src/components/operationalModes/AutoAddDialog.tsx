/** Auto-add: a preview of the Modes that match each operational mode's plan,
 * to tick or untick, and what would still miss a Mode — then the links made. */
import { useMemo, useState } from "react";
import { Modal } from "../common/Modal";
import { ApiRequestError } from "../../api/client";
import type { Mode } from "../../types/domain";
import { useBatchEditModes } from "../../state/hooks/useModes";
import { flatten, modeParams, type TreeNode } from "./opTree";
import { comboText, planCoverage } from "./planCoverage";
import { autoAddLinks, linkKey, stillMissing, type AutoAddLink } from "./autoAdd";

const SHOWN_COMBOS = 6;

export function AutoAddDialog({
  emitterId,
  roots,
  byId,
  modes,
  tol,
  onClose,
}: {
  emitterId: string;
  roots: TreeNode[];
  byId: Map<string, TreeNode>;
  modes: Mode[];
  /** The stagger step tolerance, µs (the ambiguity check's). */
  tol: number;
  onClose: () => void;
}) {
  const batch = useBatchEditModes(emitterId);
  // Worked out once, as the dialog opens: what's added changes the tree under it.
  const [links] = useState<AutoAddLink[]>(() => autoAddLinks(roots, byId, modes, tol));
  const [chosen, setChosen] = useState<Set<string>>(() => new Set(links.filter((l) => !l.onlyAbove).map(linkKey)));
  const [openMissing, setOpenMissing] = useState<Set<string>>(new Set());
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const groups = useMemo(() => {
    const out = new Map<string, { node: TreeNode; links: AutoAddLink[] }>();
    for (const l of links) {
      const g = out.get(l.node.op.id) ?? { node: l.node, links: [] };
      g.links.push(l);
      out.set(l.node.op.id, g);
    }
    return [...out.values()];
  }, [links]);
  const missing = useMemo(() => stillMissing(roots, byId, links, chosen, tol), [roots, byId, links, chosen, tol]);
  const plannedCount = useMemo(() => flatten(roots).filter((n) => planCoverage(n, byId, tol)).length, [roots, byId, tol]);
  // No plan of its own and nothing in it, even after this: nothing to match a Mode against.
  const empty = useMemo(() => {
    const getting = new Set(links.filter((l) => chosen.has(linkKey(l))).map((l) => l.node.op.id));
    return flatten(roots).filter(
      (n) => !planCoverage(n, byId, tol) && !n.allModes.length && !flatten([n]).some((x) => getting.has(x.op.id)),
    );
  }, [roots, byId, links, chosen, tol]);
  const modesAdded = new Set(links.filter((l) => chosen.has(linkKey(l))).map((l) => l.mode.id)).size;

  const toggle = (keys: string[], on: boolean) =>
    setChosen((s) => {
      const next = new Set(s);
      for (const k of keys) {
        if (on) next.add(k);
        else next.delete(k);
      }
      return next;
    });

  async function apply() {
    setError(null);
    const todo = groups
      .map((g) => ({ node: g.node, ids: g.links.filter((l) => chosen.has(linkKey(l))).map((l) => l.mode.id) }))
      .filter((g) => g.ids.length);
    try {
      for (const [i, g] of todo.entries()) {
        setProgress(`Adding to ${g.node.path} (${i + 1} of ${todo.length})…`);
        await batch.mutateAsync({ mode_ids: g.ids, fields: { add_operational_mode_id: g.node.op.id } });
      }
      onClose();
    } catch (err) {
      setError(`${err instanceof ApiRequestError ? err.message : "Couldn't add them"} — the ones before it were added.`);
    } finally {
      setProgress(null);
    }
  }

  const params = (m: Mode) => {
    const p = modeParams(m);
    return [`RF ${p.rf}`, `PRI ${p.pri}`, `PW ${p.pw}`].join(" · ");
  };

  return (
    <Modal title="Auto-add matching Modes" onClose={onClose} wide className="auto-add-dialog">
      <p className="hint-text">
        Each Mode goes in the operational modes whose plan it matches — it covers one of the plan&apos;s combinations, as the Plan
        column ticks them (RF, PRI and PW with their deltas; PRI by the ambiguity check&apos;s rules). A Mode can go in several; it goes
        in the deepest that match, and nowhere it&apos;s already counted. Nothing is taken out of anywhere. Untick what shouldn&apos;t go.
      </p>
      {plannedCount === 0 ? (
        <p className="auto-add-none">No operational mode has a plan yet — plan RF, PRI and PW under Edit… first; that&apos;s what Modes are matched against.</p>
      ) : links.length === 0 ? (
        <p className="auto-add-none">Nothing to add — every Mode that matches a plan is in it already.</p>
      ) : (
        <div className="auto-add-groups" role="group" aria-label="Modes to add">
          {groups.map(({ node, links: ls }) => {
            const keys = ls.map(linkKey);
            const on = keys.filter((k) => chosen.has(k)).length;
            return (
              <section key={node.op.id} className="auto-add-group" aria-label={`Add to ${node.path}`}>
                <label className="auto-add-head">
                  <input
                    type="checkbox"
                    checked={on === keys.length}
                    ref={(el) => {
                      if (el) el.indeterminate = on > 0 && on < keys.length;
                    }}
                    onChange={(e) => toggle(keys, e.target.checked)}
                  />
                  <strong>{node.path}</strong>
                  <span className="hint-text">
                    {on} of {ls.length} Mode{ls.length === 1 ? "" : "s"}
                  </span>
                </label>
                <ul className="auto-add-list">
                  {ls.map((l) => (
                    <li key={linkKey(l)} className={l.onlyAbove ? "only-above" : undefined}>
                      <label>
                        <input
                          type="checkbox"
                          aria-label={`Add ${l.mode.name} to ${node.path}`}
                          checked={chosen.has(linkKey(l))}
                          onChange={(e) => toggle([linkKey(l)], e.target.checked)}
                        />
                        <span className="auto-add-mode">{l.mode.name}</span>
                        <span className="auto-add-params">{params(l.mode)}</span>
                      </label>
                      <span className="auto-add-why" title={l.combos.map(comboText).join("\n")}>
                        {l.onlyAbove ? "only this one's plan, none under it · " : ""}covers {l.combos.length} combination{l.combos.length === 1 ? "" : "s"}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      )}
      {plannedCount > 0 && (
        <section className="auto-add-missing" aria-label="Still missing a Mode">
          <h3 className="as-h5">
            {missing.length
              ? `Still missing a Mode afterwards — ${missing.length} of ${plannedCount} planned operational mode${plannedCount === 1 ? "" : "s"}`
              : `Afterwards every planned operational mode has its Modes (${plannedCount})`}
          </h3>
          {missing.length > 0 && (
            <ul className="auto-add-missing-list">
              {missing.map((x) => {
                const open = openMissing.has(x.node.op.id);
                return (
                  <li key={x.node.op.id}>
                    <button
                      type="button"
                      className="link-button"
                      aria-expanded={open}
                      onClick={() =>
                        setOpenMissing((s) => {
                          const n = new Set(s);
                          if (n.has(x.node.op.id)) n.delete(x.node.op.id);
                          else n.add(x.node.op.id);
                          return n;
                        })
                      }
                    >
                      {open ? "▾" : "▸"} {x.node.path}
                    </button>{" "}
                    <span className="auto-add-gap">
                      {x.combos.length} of {x.total} combination{x.total === 1 ? "" : "s"} without a Mode
                    </span>
                    {open && (
                      <ul className="op-combos">
                        {x.combos.slice(0, SHOWN_COMBOS).map((c, i) => (
                          <li key={i} className="uncovered">
                            ⚠ {comboText(c)}
                          </li>
                        ))}
                        {x.combos.length > SHOWN_COMBOS && <li className="hint-text">…and {x.combos.length - SHOWN_COMBOS} more</li>}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {empty.length > 0 && (
            <p className="hint-text">
              No plan of their own and no Modes: {empty.map((n) => n.path).join(", ")} — give them a plan to match Modes to them.
            </p>
          )}
        </section>
      )}
      {error && <p className="error-text">{error}</p>}
      <div className="modal-actions">
        {progress && <span className="hint-text">{progress}</span>}
        <button type="button" className="button secondary" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="button primary" disabled={!chosen.size || batch.isPending} onClick={() => void apply()}>
          {chosen.size ? `Add ${chosen.size} link${chosen.size === 1 ? "" : "s"} (${modesAdded} Mode${modesAdded === 1 ? "" : "s"})` : "Add"}
        </button>
      </div>
    </Modal>
  );
}
