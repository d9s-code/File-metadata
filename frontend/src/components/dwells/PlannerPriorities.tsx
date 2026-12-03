/** The planner's Priorities tab: how the Emitters are prioritised (all equal, the library's threat priority, or set
 * for this strategy), what each priority needs — the legend, editable — and each Emitter's priority. Changes show in
 * the planner at once; Save keeps them on the strategy (not in its versions or its dwell files). */
import { useState } from "react";
import { durText, HORIZONS } from "./plannerFormat";
import {
  DEFAULT_REQUIREMENTS,
  MAX_PRIORITY,
  MIN_PRIORITY,
  PRIORITISE_BY,
  rowRange,
  type PriorityRequirement,
  type StrategyPriorities,
} from "./priorities";

export interface PriorityEmitter {
  id: string;
  name: string;
  modes: number;
  /** Its library threat priority (the highest of its EW Groups'); null: none set. */
  library: number | null;
}

/** What's wrong with the requirement rows, if anything. */
export function requirementsProblem(rows: PriorityRequirement[]): string | null {
  if (!rows.length) return "Keep at least one row.";
  for (const r of rows) {
    if (!(r.from_priority >= MIN_PRIORITY && r.from_priority <= MAX_PRIORITY) || !Number.isInteger(r.from_priority))
      return `A row starts at ${r.from_priority}: priorities are whole numbers from ${MIN_PRIORITY} to ${MAX_PRIORITY}.`;
    if (!(r.poi > 0 && r.poi <= 1)) return "The POI needed is from 1% to 100%.";
  }
  if (new Set(rows.map((r) => r.from_priority)).size !== rows.length) return "Two rows start at the same priority.";
  return null;
}

export function PlannerPriorities({
  value,
  saved,
  emitters,
  horizonS,
  canEdit,
  saving,
  onChange,
  onSave,
}: {
  value: StrategyPriorities;
  /** As saved on the strategy: to tell what's changed. */
  saved: StrategyPriorities;
  emitters: PriorityEmitter[];
  /** The planner's own time allowed: what "All equal" uses. */
  horizonS: number;
  canEdit: boolean;
  saving: boolean;
  onChange: (p: StrategyPriorities) => void;
  onSave: () => void;
}) {
  const [query, setQuery] = useState("");
  const rows = [...value.requirements].sort((a, b) => b.from_priority - a.from_priority);
  const problem = value.by === "equal" ? null : requirementsProblem(rows);
  const dirty = JSON.stringify(value) !== JSON.stringify(saved);
  const setRow = (i: number, patch: Partial<PriorityRequirement>) => onChange({ ...value, requirements: rows.map((r, k) => (k === i ? { ...r, ...patch } : r)) });
  const effective = (e: PriorityEmitter) => (value.by === "manual" ? value.manual[e.id] : undefined) ?? e.library ?? MIN_PRIORITY;
  const q = query.trim().toLowerCase();
  const listed = emitters.filter((e) => !q || e.name.toLowerCase().includes(q)).sort((a, b) => effective(b) - effective(a) || a.name.localeCompare(b.name));

  return (
    <div className="planner-priorities">
      <fieldset className="planner-prioritise-by">
        <legend>Prioritise by</legend>
        {PRIORITISE_BY.map((o) => (
          <label key={o.value} className={`planner-by-option${value.by === o.value ? " on" : ""}`}>
            <input type="radio" name="prioritise-by" value={o.value} checked={value.by === o.value} disabled={!canEdit} onChange={() => onChange({ ...value, by: o.value })} />
            <span>
              <strong>{o.label}</strong>
              <span className="hint-text">{o.hint}</span>
            </span>
          </label>
        ))}
      </fieldset>

      <section className="planner-legend" aria-label="What each priority needs">
        <h4>What each priority needs</h4>
        {value.by === "equal" ? (
          <>
            <table className="data-table planner-legend-table">
              <thead>
                <tr>
                  <th>Priority</th>
                  <th>A track within</th>
                  <th className="num">POI needed</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>All</td>
                  <td>{durText(horizonS)}</td>
                  <td className="num">90%</td>
                </tr>
              </tbody>
            </table>
            <p className="hint-text">Every Emitter the same: the time allowed is set under Settings. Choose a way to prioritise above to give each priority its own.</p>
          </>
        ) : (
          <>
            <p className="hint-text">
              Priorities run from {MIN_PRIORITY} to {MAX_PRIORITY}, {MAX_PRIORITY} the highest. A Mode of a priority needs a track within its row&apos;s time, from
              at least its share of the moments it could start (its POI). Higher priorities come first everywhere: the Emitters, the bands, and what the
              planner suggests — never trading a higher priority for any number lower down.
            </p>
            <table className="data-table planner-legend-table">
              <thead>
                <tr>
                  <th>Priority</th>
                  <th>From</th>
                  <th>A track within</th>
                  <th className="num">POI needed</th>
                  {canEdit && <th aria-label="Remove" />}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i}>
                    <td className="mono">{rowRange(rows, i)}</td>
                    <td>
                      {canEdit ? (
                        <input
                          type="number"
                          min={MIN_PRIORITY}
                          max={MAX_PRIORITY}
                          step={1}
                          className="planner-num"
                          aria-label={`Row ${i + 1} from priority`}
                          value={r.from_priority}
                          onChange={(e) => setRow(i, { from_priority: Math.round(Number(e.target.value)) })}
                        />
                      ) : (
                        r.from_priority
                      )}
                    </td>
                    <td>
                      {canEdit ? (
                        <select aria-label={`Row ${i + 1} time allowed`} value={r.within_s} onChange={(e) => setRow(i, { within_s: Number(e.target.value) })}>
                          {[...new Set([...HORIZONS, r.within_s])]
                            .sort((a, b) => a - b)
                            .map((v) => (
                              <option key={v} value={v}>
                                {durText(v)}
                              </option>
                            ))}
                        </select>
                      ) : (
                        durText(r.within_s)
                      )}
                    </td>
                    <td className="num">
                      {canEdit ? (
                        <>
                          <input
                            type="number"
                            min={1}
                            max={100}
                            step={1}
                            className="planner-num"
                            aria-label={`Row ${i + 1} POI needed`}
                            value={Math.round(r.poi * 100)}
                            onChange={(e) => setRow(i, { poi: Number(e.target.value) / 100 })}
                          />
                          %
                        </>
                      ) : (
                        `${Math.round(r.poi * 100)}%`
                      )}
                    </td>
                    {canEdit && (
                      <td>
                        <button
                          type="button"
                          className="link-button"
                          disabled={rows.length <= 1}
                          aria-label={`Remove row ${rowRange(rows, i)}`}
                          onClick={() => onChange({ ...value, requirements: rows.filter((_, k) => k !== i) })}
                        >
                          ✕
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
            {canEdit && (
              <div className="planner-legend-actions">
                <button
                  type="button"
                  className="button secondary small"
                  disabled={rows.length >= 10}
                  onClick={() => {
                    const used = new Set(rows.map((r) => r.from_priority));
                    let from = 50;
                    while (used.has(from) && from < MAX_PRIORITY) from++;
                    onChange({ ...value, requirements: [...rows, { from_priority: from, within_s: 10, poi: 0.9 }] });
                  }}
                >
                  + Row
                </button>
                <button type="button" className="link-button" onClick={() => onChange({ ...value, requirements: DEFAULT_REQUIREMENTS })}>
                  Back to the defaults
                </button>
              </div>
            )}
            {problem && (
              <p className="error-text" role="alert">
                {problem}
              </p>
            )}
          </>
        )}
      </section>

      {value.by !== "equal" && (
        <section className="planner-emitter-prios" aria-label="Each Emitter's priority">
          <h4>Each Emitter&apos;s priority</h4>
          <p className="hint-text">
            {value.by === "library"
              ? "From the library: the highest threat priority of its EW Groups (each Mode is judged by its own EW Group's). One with none counts as the lowest."
              : "Set here for this strategy, for all its Modes. Leave one blank to take the library's; one with neither counts as the lowest."}
          </p>
          {emitters.length > 8 && (
            <input type="search" className="planner-prio-search" placeholder="Find an Emitter…" aria-label="Find an Emitter's priority" value={query} onChange={(e) => setQuery(e.target.value)} />
          )}
          <table className="data-table planner-prio-table">
            <thead>
              <tr>
                <th>Emitter</th>
                <th className="num">Modes</th>
                <th className="num">Library</th>
                {value.by === "manual" && <th>Here</th>}
                <th className="num">Counts as</th>
              </tr>
            </thead>
            <tbody>
              {listed.map((e) => {
                const own = value.manual[e.id];
                return (
                  <tr key={e.id}>
                    <td>{e.name}</td>
                    <td className="num">{e.modes}</td>
                    <td className="num">{e.library ?? <span className="hint-text">none</span>}</td>
                    {value.by === "manual" && (
                      <td>
                        {canEdit ? (
                          <span className="planner-prio-edit">
                            <input
                              type="number"
                              min={MIN_PRIORITY}
                              max={MAX_PRIORITY}
                              step={1}
                              className="planner-num"
                              aria-label={`${e.name}'s priority here`}
                              placeholder={e.library != null ? String(e.library) : "—"}
                              value={own ?? ""}
                              onChange={(ev) => {
                                const manual = { ...value.manual };
                                const v = Number(ev.target.value);
                                if (ev.target.value === "" || !Number.isFinite(v)) delete manual[e.id];
                                else manual[e.id] = Math.min(MAX_PRIORITY, Math.max(MIN_PRIORITY, Math.round(v)));
                                onChange({ ...value, manual });
                              }}
                            />
                            {own != null && (
                              <button
                                type="button"
                                className="link-button"
                                title="Take the library's again"
                                onClick={() => {
                                  const manual = { ...value.manual };
                                  delete manual[e.id];
                                  onChange({ ...value, manual });
                                }}
                              >
                                Reset
                              </button>
                            )}
                          </span>
                        ) : (
                          (own ?? <span className="hint-text">—</span>)
                        )}
                      </td>
                    )}
                    <td className="num">
                      <strong>{effective(e)}</strong>
                      {value.by === "manual" && own != null ? (
                        <span className="hint-text"> set here</span>
                      ) : e.library == null ? (
                        <span className="hint-text"> none set</span>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      )}

      {canEdit && (
        <div className="planner-prio-save">
          <button type="button" className="button primary small" disabled={!dirty || !!problem || saving} onClick={onSave}>
            {saving ? "Saving…" : "Save priorities"}
          </button>
          {dirty && (
            <>
              <button type="button" className="button secondary small" disabled={saving} onClick={() => onChange(saved)}>
                Discard
              </button>
              <span className="hint-text">Shown in the planner already; saved for everyone with this strategy (not part of its versions or dwell files).</span>
            </>
          )}
        </div>
      )}
    </div>
  );
}
