/** The Matrix: every Mode a row (RF, PRI, PW), every operational mode a
 * column (under the one at the top it's in), a cell filled where the Mode is
 * in it. A click links or unlinks; a dashed + is a Mode that fits that one's
 * plan and isn't in it (auto-add's suggestion). */
import { useMemo, useState } from "react";
import type { Mode } from "../../types/domain";
import { flatten, modeParams, type TreeNode } from "./opTree";
import type { PlanCoverage } from "./planCoverage";
import { linkKey, type AutoAddLink } from "./autoAdd";
import { opsOf } from "./links";

const bare = (v: string) => v.replace(/ (MHz|µs)(?= ±|$)/, "");

export function OpMatrix({
  roots,
  modes,
  coverage,
  suggestions,
  canEdit,
  editTitle,
  busy,
  onToggle,
  onAcceptAll,
  onOpen,
}: {
  roots: TreeNode[];
  modes: Mode[];
  coverage: Map<string, PlanCoverage>;
  suggestions: AutoAddLink[];
  canEdit: boolean;
  editTitle?: string;
  busy: boolean;
  /** Links the Mode to the operational mode (on), or takes it out (off). */
  onToggle: (mode: Mode, node: TreeNode, on: boolean) => void;
  onAcceptAll: (links: AutoAddLink[]) => void;
  /** Opens one in the navigator. */
  onOpen: (opId: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [onlyUnlinked, setOnlyUnlinked] = useState(false);
  const [showSuggestions, setShowSuggestions] = useState(true);
  const [hover, setHover] = useState<{ row: string; col: string } | null>(null);
  const cols = useMemo(() => flatten(roots), [roots]);
  const suggested = useMemo(() => new Map(suggestions.map((s) => [linkKey(s), s])), [suggestions]);
  const q = query.trim().toLowerCase();
  const rows = [...modes]
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
    .filter((m) => (!q || m.name.toLowerCase().includes(q)) && (!onlyUnlinked || !opsOf(m).length));
  const accept = suggestions.filter((s) => !s.onlyAbove);

  return (
    <div className="opmx">
      <div className="opmx-bar">
        <input
          type="search"
          className="opnav-search"
          placeholder="Filter Modes…"
          aria-label="Filter Modes"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <label className="inline-check">
          <input type="checkbox" checked={onlyUnlinked} onChange={(e) => setOnlyUnlinked(e.target.checked)} />
          Only Modes in none
        </label>
        <label className="inline-check">
          <input type="checkbox" checked={showSuggestions} onChange={(e) => setShowSuggestions(e.target.checked)} />
          Show what fits a plan
        </label>
        <span className="opd-grow" />
        {canEdit && showSuggestions && accept.length > 0 && (
          <button type="button" className="button secondary small" disabled={busy} title={editTitle} onClick={() => onAcceptAll(accept)}>
            Add all that fit ({accept.length})
          </button>
        )}
      </div>
      <div className="table-scroll opmx-scroll">
        <table className="data-table opmx-table">
          <thead>
            <tr>
              <th rowSpan={2} className="opmx-mode">
                Mode
              </th>
              <th rowSpan={2} className="num">
                RF <span className="op-unit">MHz</span>
              </th>
              <th rowSpan={2} className="num">
                PRI <span className="op-unit">µs</span>
              </th>
              <th rowSpan={2} className="num">
                PW <span className="op-unit">µs</span>
              </th>
              {roots.map((r) => (
                <th key={r.op.id} colSpan={flatten([r]).length} className="opmx-group">
                  {r.op.name}
                </th>
              ))}
            </tr>
            <tr>
              {cols.map((c) => {
                const cov = coverage.get(c.op.id);
                return (
                  <th key={c.op.id} className={`opmx-col${c.depth === 0 ? " g0" : ""}${hover?.col === c.op.id ? " hl" : ""}`}>
                    <button type="button" className="link-button opmx-colname" title={`${c.path} — open it`} onClick={() => onOpen(c.op.id)}>
                      {c.depth === 0 ? (c.children.length ? "itself" : c.op.name) : c.op.name}
                    </button>
                    <span className={`opmx-cov ${cov ? (cov.uncovered ? "warn" : "ok") : ""}`}>
                      {cov ? `${cov.combos.length - cov.uncovered}/${cov.combos.length} ${cov.uncovered ? "⚠" : "✓"}` : "no plan"}
                    </span>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map((m) => {
              const p = modeParams(m);
              const mine = new Set(opsOf(m));
              return (
                <tr key={m.id} className={hover?.row === m.id ? "hl" : undefined}>
                  <td className="opmx-mode">
                    <strong>{m.name}</strong>
                    {!mine.size && <span className="hint-text"> · in none</span>}
                  </td>
                  <td className="num mono">{bare(p.rf)}</td>
                  <td className="num mono">{bare(p.pri)}</td>
                  <td className="num mono">{bare(p.pw)}</td>
                  {cols.map((c) => {
                    const linked = mine.has(c.op.id);
                    const through = !linked && c.allModes.some((x) => x.id === m.id);
                    const s = showSuggestions && !linked ? suggested.get(`${c.op.id}:${m.id}`) : undefined;
                    const label = linked
                      ? `Take ${m.name} out of ${c.path}`
                      : `Add ${m.name} to ${c.path}${s ? " — it fits the plan" : ""}`;
                    return (
                      <td
                        key={c.op.id}
                        className={`opmx-cell${c.depth === 0 ? " g0" : ""}${hover?.col === c.op.id && hover.row === m.id ? " hl" : ""}`}
                        onMouseEnter={() => setHover({ row: m.id, col: c.op.id })}
                        onMouseLeave={() => setHover(null)}
                      >
                        <button
                          type="button"
                          className={`opmx-btn${linked ? " on" : s ? (s.onlyAbove ? " fit weak" : " fit") : through ? " through" : ""}`}
                          aria-label={label}
                          aria-pressed={linked}
                          title={through ? `In it through one under it — ${label}` : s ? `${label} (covers ${s.combos.length})` : label}
                          disabled={!canEdit || busy}
                          onClick={() => onToggle(m, c, !linked)}
                        >
                          {linked ? "" : s ? "+" : through ? "" : "·"}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              );
            })}
            {!rows.length && (
              <tr>
                <td colSpan={4 + cols.length} className="hint-text">
                  No Mode matches.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="opmx-legend">
        <span>
          <span className="opmx-btn on" aria-hidden /> in it
        </span>
        <span>
          <span className="opmx-btn fit" aria-hidden>
            +
          </span>{" "}
          fits its plan — click to add
        </span>
        <span>
          <span className="opmx-btn through" aria-hidden /> in one under it
        </span>
        <span className="opd-grow" />
        <span className="hint-text">Click a column&apos;s name to open it.</span>
      </div>
    </div>
  );
}
