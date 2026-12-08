/** The right of the Operational modes tab: one operational mode in full —
 * its plan (each value ✓ or ⚠, 🔗 where other plans use it too, a value from
 * another plan added in one pick), its scan and emission, its Modes (RF, PRI,
 * PW; the rest on a click), the Modes that fit its plan but aren't in it, and
 * what no Mode covers yet. */
import { Fragment, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { MenuButton } from "../common/MenuButton";
import { RequireRole } from "../../auth/RequireAuth";
import type { EmitterScan } from "../../api/scans";
import type { Mode } from "../../types/domain";
import { alsoIn, modeParams, type TreeNode } from "./opTree";
import { combinations, comboText, coversAll, effectivePlan, behaviourText, type PlanCoverage, type PlanParam } from "./planCoverage";
import { KIND_LABEL, itemText, paramLabel, planItems, type ParamKind, type PlanListKey, type PlanParameter } from "./planParams";
import { linkKey, type AutoAddLink } from "./autoAdd";
import { scansOf } from "./links";
import { emissionSummary, scanLine } from "./opText";
import { MODE_DRAG } from "./OpNavigator";
import { SensorView } from "../sensor/SensorView";

const CHIP_KEY: Record<PlanListKey, string> = { rf: "rf", pri: "pri", pw: "pw", pri_stagger: "st", pri_jittered: "jit" };
const LINE_OF: Record<ParamKind, PlanParam> = { rf: "rf", pri: "pri", stagger: "pri", jittered: "pri", pw: "pw" };
const bare = (v: string) => v.replace(/ (MHz|µs)(?= ±|$)/, "");
const SHOWN_GAPS = 6;

/** "9400–9450 MHz": the number large, the unit small after it. */
function ValueText({ text }: { text: string }) {
  const m = text.match(/^(.*?)( (?:MHz|µs))$/);
  return (
    <span className="opd-value">
      <span className="opd-num">{m ? m[1] : text}</span>
      {m && <span className="opd-unit">{m[2]}</span>}
    </span>
  );
}

export interface DetailActions {
  onEdit: () => void;
  onSetOnModes: () => void;
  onAddUnder: () => void;
  onMove: (by: -1 | 1) => void;
  onDelete: () => void;
  onComments: () => void;
  onAddModes: (modeIds: string[]) => void;
  onRemoveMode: (modeId: string) => void;
  /** A parameter from another plan added to this one's plan (linked). */
  onAddParam: (p: PlanParameter) => void;
  /** A value taken off this one's plan. */
  onRemoveItem: (key: PlanListKey, index: number) => void;
}

export function OpDetail({
  node,
  byId,
  cov,
  library,
  suggestions,
  modes,
  scanById,
  scanOf,
  canEdit,
  editTitle,
  stepTol,
  comments,
  canMoveUp,
  canMoveDown,
  actions,
}: {
  node: TreeNode;
  byId: Map<string, TreeNode>;
  cov: PlanCoverage | null;
  library: PlanParameter[];
  /** Modes that fit its plan and aren't in it (from auto-add). */
  suggestions: AutoAddLink[];
  modes: Mode[];
  scanById: Map<string, EmitterScan>;
  scanOf: (m: Mode) => string | null;
  canEdit: boolean;
  editTitle?: string;
  stepTol: number;
  comments: { total: number; open: number };
  canMoveUp: boolean;
  canMoveDown: boolean;
  actions: DetailActions;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const [showBelow, setShowBelow] = useState(false);
  const [showAllGaps, setShowAllGaps] = useState(false);
  const op = node.op;
  const plan = useMemo(() => effectivePlan(node, byId), [node, byId]);
  const combos = useMemo(() => combinations(plan), [plan]);
  const libById = useMemo(() => new Map(library.map((p) => [p.id, p])), [library]);
  const parentPath = node.path.includes(" › ") ? node.path.slice(0, node.path.lastIndexOf(" › ")) : null;
  const nodeScans = node.scanIds.map((id) => scanById.get(id)).filter((x) => !!x);
  const ownScan = scansOf(op).length > 0;
  const below = node.allModes.filter((m) => !node.modes.some((x) => x.id === m.id));
  const gaps = cov?.combos.filter((c) => !c.mode) ?? [];
  const inIt = new Set(node.modes.map((m) => m.id));

  // The plan, a line per parameter: its own values (✓/⚠, 🔗, ×), else what it takes from above.
  const own = planItems(op.plan);
  const indexIn = (key: PlanListKey, item: unknown) => ((op.plan as Record<string, unknown[]> | null)?.[key] ?? []).indexOf(item);
  const lines: { param: PlanParam; label: string }[] = [
    { param: "rf", label: "RF" },
    { param: "pri", label: "PRI" },
    { param: "pw", label: "PW" },
  ];
  // What can be picked from other plans into this one, by line.
  const pickable = (param: PlanParam) => {
    const p = op.plan;
    const has = new Set(own.map((x) => x.item.param_id));
    const kinds: ParamKind[] =
      param === "rf"
        ? ["rf"]
        : param === "pw"
          ? p?.pri_pw_paired
            ? []
            : ["pw"]
          : p?.pri_pw_paired
            ? []
            : p?.pri_stagger?.length
              ? ["stagger"]
              : p?.pri_jittered?.length
                ? ["jittered"]
                : p?.pri?.length
                  ? ["pri"]
                  : ["pri", "stagger", "jittered"];
    return library.filter((x) => kinds.includes(x.kind) && !has.has(x.id) && x.usedBy.some((o) => o.id !== op.id));
  };

  const coversHere = (m: Mode) => combos.filter((c) => coversAll(m, c, stepTol)).length;
  const addable = modes
    .filter((m) => !inIt.has(m.id))
    .map((m) => ({ m, fits: combos.length ? coversHere(m) : 0 }))
    .sort((a, b) => b.fits - a.fits || a.m.name.localeCompare(b.m.name, undefined, { numeric: true }));
  const chosenSuggestions = suggestions.filter((s) => !s.onlyAbove);

  const menu = [
    { label: "Edit…", disabled: !canEdit, title: editTitle, onSelect: actions.onEdit },
    {
      label: node.allModes.length ? `Set on its ${node.allModes.length} Mode${node.allModes.length === 1 ? "" : "s"}…` : "Make Modes from values…",
      disabled: !canEdit,
      title: editTitle,
      onSelect: actions.onSetOnModes,
    },
    { label: "Add under it…", disabled: !canEdit, title: editTitle, onSelect: actions.onAddUnder },
    { label: "Move up", disabled: !canEdit || !canMoveUp, title: editTitle, onSelect: () => actions.onMove(-1) },
    { label: "Move down", disabled: !canEdit || !canMoveDown, title: editTitle, onSelect: () => actions.onMove(1) },
    { label: "Delete…", danger: true, disabled: !canEdit, title: editTitle, onSelect: actions.onDelete },
  ];

  return (
    <section className="opd" aria-label={`Operational mode ${node.path}`}>
      <div className="opd-head">
        {parentPath && <span className="opd-crumb">{parentPath} ›</span>}
        <h3>{op.name}</h3>
        {cov &&
          (cov.uncovered ? (
            <span className="opd-pill warn">
              {cov.uncovered} of {cov.combos.length} combination{cov.combos.length === 1 ? "" : "s"} without a Mode ⚠
            </span>
          ) : (
            <span className="opd-pill ok">
              {cov.combos.length} combination{cov.combos.length === 1 ? "" : "s"} · all covered ✓
            </span>
          ))}
        <span className="opd-grow" />
        <button
          type="button"
          className={comments.open ? "op-comments has-open" : "op-comments"}
          aria-label={`Comments on ${node.path}${comments.total ? `: ${comments.total}, ${comments.open} open` : ""}`}
          onClick={actions.onComments}
        >
          💬{comments.total ? ` ${comments.total}` : ""}
          {comments.open > 0 && <span className="op-open-badge">{comments.open} open</span>}
        </button>
        <RequireRole minimum="editor">
          <button type="button" className="button secondary small" disabled={!canEdit} title={editTitle} onClick={actions.onEdit}>
            Edit…
          </button>
          <button type="button" className="button secondary small" disabled={!canEdit} title={editTitle} onClick={actions.onSetOnModes}>
            {node.allModes.length ? `Set on its ${node.allModes.length} Mode${node.allModes.length === 1 ? "" : "s"}…` : "Make Modes from values…"}
          </button>
          <MenuButton label="⋯" className="row-menu-button" ariaLabel={`Actions for ${op.name}`} items={menu} />
        </RequireRole>
      </div>
      {op.description && <p className="opd-description">{op.description}</p>}

      <div className="opd-params" aria-label="Plan" role="group">
          {lines.map(({ param, label }) => {
            const mine = own.filter((x) => LINE_OF[x.kind] === param);
            const from = plan.from[param];
            const inherited = !mine.length && from && from !== op.name;
            const picks = canEdit ? pickable(param) : [];
            const paired = param === "pw" && plan.paired;
            const states = mine.map(({ key, item }) => {
              const c = cov?.chips.find((x) => x.key === `${CHIP_KEY[key]}${indexIn(key, item)}`);
              return c?.checked === false ? "unchecked" : c?.covered ? "ok" : "warn";
            });
            const cardState = !mine.length ? (inherited ? "inherited" : "empty") : states.includes("warn") ? "warn" : "ok";
            const behaviour = mine.length > 0 && op.plan?.[`${param}_behaviour`] ? behaviourText(op.plan[`${param}_behaviour`]).replace(" · ", "") : null;
            return (
              <div key={param} className={`opd-line opd-param-card ${cardState}`}>
                <div className="opd-param-head">
                  <span className="opd-param-name">{label}</span>
                  <span className="opd-param-unit">{param === "rf" ? "MHz" : "µs"}</span>
                  <span className="opd-grow" />
                  {param === "pri" && op.plan?.pri_dwell_switch && <span className="opd-param-how">dwell &amp; switch</span>}
                  {behaviour && <span className="opd-param-how">{behaviour}</span>}
                  {mine.length > 0 && (
                    <span className={`opd-param-count ${cardState}`}>
                      {states.filter((x) => x === "ok").length}/{mine.length}
                      {cardState === "warn" ? " ⚠" : " ✓"}
                    </span>
                  )}
                </div>
                <span className="opd-values">
                  {mine.map(({ key, kind, item }) => {
                    const i = indexIn(key, item);
                    const chip = cov?.chips.find((c) => c.key === `${CHIP_KEY[key]}${i}`);
                    const lib = item.param_id ? libById.get(item.param_id) : undefined;
                    const others = lib ? lib.usedBy.filter((o) => o.id !== op.id) : [];
                    const state = chip?.checked === false ? "unchecked" : chip?.covered ? "ok" : "warn";
                    return (
                      <span
                        key={`${key}${i}`}
                        className={`opd-chip ${state}`}
                        title={[
                          chip?.checked === false ? "Not checked against the Modes" : chip?.covered ? `A Mode in it covers it${chip.how ? ` ${chip.how}` : ""}` : "No Mode in it covers it",
                          item.note ? `Note: ${item.note}` : null,
                          others.length ? `Linked — also in ${others.map((o) => o.name).join(", ")}` : null,
                        ]
                          .filter(Boolean)
                          .join("\n")}
                      >
                        {kind === "stagger" || kind === "jittered" ? <span className="opd-kind">{KIND_LABEL[kind].replace("PRI ", "")}</span> : null}
                        {item.param_name && <strong>{item.param_name} </strong>}
                        <ValueText text={itemText(kind, item)} />
                        <span className="opd-state">{state === "unchecked" ? " (not checked)" : state === "ok" ? " ✓" : " ⚠"}</span>
                        {others.length > 0 && <span className="opd-link">🔗{others.length}</span>}
                        {item.note && <span className="opd-note">✎</span>}
                        {canEdit && (
                          <button type="button" className="opd-x" aria-label={`Take ${itemText(kind, item)} off ${op.name}'s plan`} onClick={() => actions.onRemoveItem(key, i)}>
                            ×
                          </button>
                        )}
                      </span>
                    );
                  })}
                  {paired && <span className="hint-text">with each PRI</span>}
                  {inherited && (
                    <span className="opd-inherited">
                      {(param === "pri" && plan.staggers.length
                        ? plan.staggers.map((s) => itemText("stagger", s))
                        : param === "pri" && plan.jittered.length
                          ? plan.jittered.map((j) => itemText("jittered", j))
                          : (plan.values[param] ?? []).map((v) => itemText(param, v))
                      ).map((t, k) => (
                        <span key={k} className="opd-inherited-value">
                          <ValueText text={t} />
                        </span>
                      ))}
                      <span className="opd-from">↑ from {from}</span>
                    </span>
                  )}
                  {!mine.length && !inherited && !paired && <span className="opd-none-planned">none planned</span>}
                  {picks.length > 0 && (
                    <select className="opd-pick" aria-label={`Add ${label} from other plans to ${op.name}`} value="" onChange={(e) => {
                      const p = libById.get(e.target.value);
                      if (p) actions.onAddParam(p);
                    }}>
                      <option value="">+ {label} ▾</option>
                      {picks.map((p) => (
                        <option key={p.id} value={p.id}>
                          {paramLabel(p)}
                          {p.kind === "stagger" || p.kind === "jittered" ? ` (${KIND_LABEL[p.kind]})` : ""} — {p.usedBy.map((o) => o.name).join(", ")}
                        </option>
                      ))}
                    </select>
                  )}
                </span>
              </div>
            );
          })}
      </div>
      <div className="opd-meta" aria-label="Scan and emission" role="group">
        <span>
          <span className="opd-label">Scan</span>{" "}
          <span className="mono">{nodeScans.length ? nodeScans.map((x) => scanLine(x)).join(" / ") : <span className="hint-text">none</span>}</span>
          {nodeScans.length > 0 && !ownScan && <span className="hint-text"> (from {node.scanFrom})</span>}
        </span>
        <span>
          <span className="opd-label">Sends</span> {emissionSummary(op.emission) ?? <span className="hint-text">its Modes as they are, all the time</span>}
        </span>
        {cov && cov.combos.length > 0 && (
          <span className="hint-text">
            {cov.combos.length} combination{cov.combos.length === 1 ? "" : "s"} of RF × PRI × PW — a Mode covers one when it holds all three
          </span>
        )}
      </div>

      <div className="opd-box opd-modes" role="group" aria-label={`Modes in ${op.name}`}>
        <div className="opd-modes-head">
          <h4>
            Modes in {op.name} <span className="opnav-count">{node.modes.length}</span>
          </h4>
          <span className="opd-grow" />
          {canEdit && addable.length > 0 && (
            <select className="opd-pick" aria-label={`Add a Mode to ${op.name}`} value="" onChange={(e) => e.target.value && actions.onAddModes([e.target.value])}>
              <option value="">+ Add Mode ▾</option>
              {addable.map(({ m, fits }) => (
                <option key={m.id} value={m.id}>
                  {m.name} — {bare(modeParams(m).rf)} · {bare(modeParams(m).pri)} · {bare(modeParams(m).pw)}
                  {fits ? ` · fits ${fits} of the plan ✓` : ""}
                </option>
              ))}
            </select>
          )}
        </div>
        {node.modes.length ? (
          <table className="data-table opd-table">
            <thead>
              <tr>
                <th>Mode</th>
                <th className="num">
                  RF <span className="op-unit">MHz</span>
                </th>
                <th className="num">
                  PRI <span className="op-unit">µs</span>
                </th>
                <th className="num">
                  PW <span className="op-unit">µs</span>
                </th>
                <th>Covers</th>
                <th className="row-actions" aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {node.modes.map((m) => {
                const p = modeParams(m, scanOf(m));
                const n = combos.length ? coversHere(m) : null;
                const others = alsoIn(m, op.id, byId);
                const isOpen = open === m.id;
                return (
                  <Fragment key={m.id}>
                    <tr
                      className={isOpen ? "opd-row open" : "opd-row"}
                      draggable={canEdit}
                      onDragStart={(e) => {
                        e.dataTransfer.setData(MODE_DRAG, m.id);
                        e.dataTransfer.effectAllowed = "copy";
                      }}
                      onClick={() => setOpen(isOpen ? null : m.id)}
                    >
                      <td>
                        <button type="button" className="opd-mode" aria-expanded={isOpen} onClick={(e) => (e.stopPropagation(), setOpen(isOpen ? null : m.id))}>
                          {isOpen ? "▾" : "▸"} {m.name}
                        </button>
                        {others.length > 0 && (
                          <span className="op-also" title={`Also in ${others.join(", ")}`}>
                            +{others.length}
                          </span>
                        )}
                      </td>
                      <td className="num mono">{bare(p.rf)}</td>
                      <td className="num mono">{bare(p.pri)}</td>
                      <td className="num mono">{bare(p.pw)}</td>
                      <td>
                        {n === null ? (
                          <span className="hint-text">—</span>
                        ) : n ? (
                          <span className="ok-text">
                            ✓ {n} of {combos.length}
                          </span>
                        ) : (
                          <span className="hint-text">none of the plan</span>
                        )}
                      </td>
                      <td className="row-actions">
                        {canEdit && (
                          <button
                            type="button"
                            className="link-button"
                            aria-label={`Take ${m.name} out of ${op.name}`}
                            onClick={(e) => (e.stopPropagation(), actions.onRemoveMode(m.id))}
                          >
                            Remove
                          </button>
                        )}
                      </td>
                    </tr>
                    {isOpen && (
                      <tr className="opd-more">
                        <td colSpan={6}>
                          <dl>
                            <dt>PRI type</dt>
                            <dd>{p.pri_type}</dd>
                            <dt>Jitter</dt>
                            <dd className="mono">{p.jitter}</dd>
                            <dt>Scan</dt>
                            <dd>{p.scan}</dd>
                            <dt>Also in</dt>
                            <dd>{others.length ? others.join(", ") : "—"}</dd>
                            {combos.length > 0 && (
                              <>
                                <dt>Covers</dt>
                                <dd>{combos.filter((c) => coversAll(m, c, stepTol)).map(comboText).join(" | ") || "none of the plan"}</dd>
                              </>
                            )}
                          </dl>
                          <Link to={`/emitters/${op.emitter_id}?tab=modes&mode=${encodeURIComponent(m.name)}`}>Open in Modes →</Link>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        ) : (
          <p className="hint-text opd-empty">No Modes in it{below.length ? " itself" : ""} yet.</p>
        )}
        {below.length > 0 && (
          <div className="opd-below">
            <button type="button" className="link-button" aria-expanded={showBelow} onClick={() => setShowBelow((x) => !x)}>
              {showBelow ? "▾" : "▸"} {below.length} more in the ones under it
            </button>
            {showBelow && <p className="hint-text">{below.map((m) => m.name).join(", ")}</p>}
          </div>
        )}
      </div>

      {suggestions.length > 0 && (
        <div className="opd-suggest" role="group" aria-label="Suggested Modes">
          <div className="opd-modes-head">
            <h4>
              Fits the plan, not in it <span className="opnav-count">{suggestions.length}</span>
            </h4>
            <span className="opd-grow" />
            {canEdit && chosenSuggestions.length > 1 && (
              <button type="button" className="button secondary small" onClick={() => actions.onAddModes(chosenSuggestions.map((s) => s.mode.id))}>
                Add all {chosenSuggestions.length}
              </button>
            )}
          </div>
          {suggestions.map((s) => {
            const p = modeParams(s.mode);
            return (
              <div key={linkKey(s)} className="opd-suggest-row">
                <strong>{s.mode.name}</strong>
                <span className="mono hint-text">
                  {bare(p.rf)} · {bare(p.pri)} · {bare(p.pw)}
                </span>
                <span className={s.onlyAbove ? "hint-text warn-text" : "hint-text"} title={s.combos.map(comboText).join("\n")}>
                  {s.onlyAbove ? "only this one's part of the plan · " : ""}covers {s.combos.length}
                </span>
                <span className="opd-grow" />
                {canEdit && (
                  <button type="button" className="button secondary small" aria-label={`Add ${s.mode.name} to ${op.name}`} onClick={() => actions.onAddModes([s.mode.id])}>
                    + Add
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {gaps.length > 0 && (
        <div className="opd-missing" role="group" aria-label="Missing a Mode">
          <div className="opd-modes-head">
            <h4 className="warn-text">Missing a Mode — {gaps.length}</h4>
            <span className="opd-grow" />
            {canEdit && (
              <button type="button" className="button secondary small" onClick={actions.onSetOnModes}>
                Make Modes from the plan…
              </button>
            )}
          </div>
          <ul>
            {(showAllGaps ? gaps : gaps.slice(0, SHOWN_GAPS)).map((g, i) => (
              <li key={i}>⚠ {comboText(g.combo)}</li>
            ))}
          </ul>
          {gaps.length > SHOWN_GAPS && (
            <button type="button" className="link-button" onClick={() => setShowAllGaps((x) => !x)}>
              {showAllGaps ? "Fewer" : `All ${gaps.length}`}
            </button>
          )}
        </div>
      )}

      <SensorView plan={plan} node={node} stepTol={stepTol} />
    </section>
  );
}
