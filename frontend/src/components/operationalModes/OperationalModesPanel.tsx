/** The Emitter's Operational modes tab: a navigator (the operational modes
 * as a short tree, and the plan parameters) beside one operational mode in
 * full — or the Matrix, every Mode against every operational mode, to link
 * many at once. The Modes stay what's exported; all of this is app-only. */
import { useSearchParams } from "react-router-dom";
import { useMemo, useState } from "react";
import { EmptyState } from "../common/EmptyState";
import { RenameDialog } from "../common/RenameDialog";
import { RequireRole } from "../../auth/RequireAuth";
import { useConfirmDialog } from "../common/ConfirmDialog";
import { ApiRequestError } from "../../api/client";
import type { OperationalMode, OperationalModePlan } from "../../api/operationalModes";
import type { Mode } from "../../types/domain";
import { useEmitter } from "../../state/hooks/useEmitters";
import { useEmitterCheckoutState } from "../../state/hooks/useEmitterCheckout";
import { useBatchEditModes, useEmitterModes } from "../../state/hooks/useModes";
import {
  useDeleteOperationalMode,
  useOperationalModes,
  useOrderOperationalModes,
  usePlanComments,
  useRenamePlanParameter,
  useUpdateOperationalMode,
} from "../../state/hooks/useOperationalModes";
import { useModeDefaults } from "../../state/hooks/useDwells";
import { useScans } from "../../state/hooks/useScans";
import { PlanComments, commentCounts } from "./PlanComments";
import { SetOnModesDialog } from "./SetOnModesDialog";
import { AutoAddDialog } from "./AutoAddDialog";
import { OperationalModeDialog } from "./OperationalModeDialog";
import { OpNavigator, NONE_ID, MODE_DRAG, type NodeStatus } from "./OpNavigator";
import { OpDetail } from "./OpDetail";
import { OpMatrix } from "./OpMatrix";
import { buildTree, flatten, modeParams, type TreeNode } from "./opTree";
import { planCoverage, type PlanCoverage } from "./planCoverage";
import { core, library as libraryOf, type PlanListKey, type PlanParameter } from "./planParams";
import { autoAddLinks, type AutoAddLink } from "./autoAdd";

const VIEW_KEY = "operational-modes-view";
const bare = (v: string) => v.replace(/ (MHz|µs)(?= ±|$)/, "");
const LIST_OF: Record<PlanParameter["kind"], PlanListKey> = { rf: "rf", pri: "pri", pw: "pw", stagger: "pri_stagger", jittered: "pri_jittered" };

function remembered<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const v = localStorage.getItem(key) as T | null;
    return v && allowed.includes(v) ? v : fallback;
  } catch {
    return fallback;
  }
}
function remember(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Not kept; fine.
  }
}

export function OperationalModesPanel({ emitterId }: { emitterId: string }) {
  const { data: ops } = useOperationalModes(emitterId);
  const { data: modes } = useEmitterModes(emitterId);
  const { data: scans } = useScans(emitterId);
  const { data: emitter } = useEmitter(emitterId);
  const { data: comments } = usePlanComments(emitterId);
  const { canEdit } = useEmitterCheckoutState(emitter);
  const editTitle = canEdit ? undefined : "Start editing this Emitter first";
  const stepTol = useModeDefaults().defaults.stagger_step_delta_us;
  const batch = useBatchEditModes(emitterId);
  const update = useUpdateOperationalMode(emitterId);
  const del = useDeleteOperationalMode(emitterId);
  const order = useOrderOperationalModes(emitterId);
  const renameParam = useRenamePlanParameter(emitterId);
  const { confirmDelete, dialog } = useConfirmDialog();

  const [view, setView] = useState<"navigator" | "matrix">(() => remembered(VIEW_KEY, ["navigator", "matrix"] as const, "navigator"));
  const selKey = `operational-modes-selected:${emitterId}`;
  const [linkParams] = useSearchParams();
  const [selected, setSelected] = useState<string | null>(() => {
    // A link straight to one (?op=…) first.
    if (linkParams.get("op")) return linkParams.get("op");
    try {
      return localStorage.getItem(selKey);
    } catch {
      return null;
    }
  });
  const [highlight, setHighlight] = useState<string | null>(null);
  const [adding, setAdding] = useState<{ parentId: string | null } | null>(null);
  const [editing, setEditing] = useState<OperationalMode | null>(null);
  const [setting, setSetting] = useState<TreeNode | null>(null);
  const [autoAdding, setAutoAdding] = useState(false);
  const [naming, setNaming] = useState<PlanParameter | null>(null);
  const [commentsOn, setCommentsOn] = useState<{ opId: string | null; title: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const scanNames = useMemo(() => new Map((scans ?? []).map((x) => [x.id, x.name])), [scans]);
  const scanById = useMemo(() => new Map((scans ?? []).map((x) => [x.id, x])), [scans]);
  const { roots, unlinked, byId, scanOf } = useMemo(() => buildTree(ops ?? [], modes ?? [], scanNames), [ops, modes, scanNames]);
  const all = useMemo(() => flatten(roots), [roots]);
  const coverage = useMemo(() => {
    const out = new Map<string, PlanCoverage>();
    for (const x of all) {
      const c = planCoverage(x, byId, stepTol);
      if (c) out.set(x.op.id, c);
    }
    return out;
  }, [all, byId, stepTol]);
  const lib = useMemo(() => libraryOf(ops ?? []), [ops]);
  const suggestions = useMemo(() => autoAddLinks(roots, byId, modes ?? [], stepTol), [roots, byId, modes, stepTol]);
  const statusOf = useMemo(() => {
    const memo = new Map<string, NodeStatus>();
    const of = (n: TreeNode): NodeStatus => {
      const known = memo.get(n.op.id);
      if (known) return known;
      const own = coverage.get(n.op.id);
      const kids = n.children.map(of);
      const st: NodeStatus =
        (own && own.uncovered) || kids.includes("warn") ? "warn" : own || kids.includes("ok") ? "ok" : "none";
      memo.set(n.op.id, st);
      return st;
    };
    return of;
  }, [coverage]);

  const totalCombos = [...coverage.values()].reduce((n, c) => n + c.combos.length, 0);
  const totalGaps = [...coverage.values()].reduce((n, c) => n + c.uncovered, 0);
  const planNotes = commentCounts(comments ?? [], null);
  const current = selected && selected !== NONE_ID ? byId.get(selected) : undefined;
  const shownId = current ? current.op.id : selected === NONE_ID || !all.length ? NONE_ID : all[0].op.id;
  const node = shownId === NONE_ID ? undefined : byId.get(shownId);

  const select = (id: string) => {
    setSelected(id);
    remember(selKey, id);
  };
  const chooseView = (v: "navigator" | "matrix") => {
    setView(v);
    remember(VIEW_KEY, v);
  };
  async function run(what: string, f: () => Promise<unknown>) {
    setError(null);
    try {
      await f();
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : `Couldn't ${what}`);
    }
  }
  const addModes = (modeIds: string[], opId: string) =>
    run("add them", () => batch.mutateAsync({ mode_ids: modeIds, fields: { add_operational_mode_id: opId } }));
  const removeMode = (modeId: string, opId: string) =>
    run("take it out", () => batch.mutateAsync({ mode_ids: [modeId], fields: { remove_operational_mode_id: opId } }));
  const setPlan = (n: TreeNode, plan: OperationalModePlan) => run("change the plan", () => update.mutateAsync({ id: n.op.id, input: { plan } }));
  const addParam = (n: TreeNode, p: PlanParameter) => {
    const plan = structuredClone(n.op.plan ?? {}) as Record<string, unknown[]>;
    const key = LIST_OF[p.kind];
    plan[key] = [...(plan[key] ?? []), { ...core(p.kind, p.item), param_id: p.id, ...(p.name ? { param_name: p.name } : {}) }];
    return setPlan(n, plan as OperationalModePlan);
  };
  const removeItem = (n: TreeNode, key: PlanListKey, i: number) => {
    const plan = structuredClone(n.op.plan ?? {}) as Record<string, unknown[]>;
    plan[key] = (plan[key] ?? []).filter((_, j) => j !== i);
    return setPlan(n, plan as OperationalModePlan);
  };
  const siblingsOf = (n: TreeNode) => (n.op.parent_id && byId.get(n.op.parent_id) ? byId.get(n.op.parent_id)!.children : roots);
  const shift = (n: TreeNode, by: -1 | 1) => {
    const ids = siblingsOf(n).map((x) => x.op.id);
    const i = ids.indexOf(n.op.id);
    const j = i + by;
    if (i < 0 || j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    void run("move it", () => order.mutateAsync({ parentId: byId.has(n.op.parent_id ?? "") ? n.op.parent_id : null, ids }));
  };
  async function remove(n: TreeNode) {
    const what = [n.modes.length && `${n.modes.length} Mode${n.modes.length === 1 ? "" : "s"}`, n.children.length && `${n.children.length} operational mode${n.children.length === 1 ? "" : "s"}`]
      .filter(Boolean)
      .join(" and ");
    const where = n.op.parent_id ? byId.get(n.op.parent_id)?.op.name : null;
    if (await confirmDelete(`Delete operational mode "${n.op.name}"?${what ? ` Its ${what} move up ${where ? `to ${where}` : "to the top"}.` : ""}`))
      await run("delete it", () => del.mutateAsync(n.op.id));
  }
  const acceptAll = (links: AutoAddLink[]) =>
    run("add them", async () => {
      const byNode = new Map<string, string[]>();
      for (const l of links) byNode.set(l.node.op.id, [...(byNode.get(l.node.op.id) ?? []), l.mode.id]);
      for (const [opId, ids] of byNode) await batch.mutateAsync({ mode_ids: ids, fields: { add_operational_mode_id: opId } });
    });

  if (!ops || !modes) return null;
  return (
    <section className="card op-panel" aria-label="Operational modes">
      <div className="card-header op-panel-head">
        <h2 className="as-h4">Operational modes</h2>
        <span className="op-view-switch" role="group" aria-label="View">
          {(["navigator", "matrix"] as const).map((v) => (
            <button key={v} type="button" className={view === v ? "button primary small" : "button secondary small"} aria-pressed={view === v} onClick={() => chooseView(v)}>
              {v === "navigator" ? "Navigator" : "Matrix"}
            </button>
          ))}
        </span>
        <span className="opd-grow" />
        {totalCombos > 0 && (
          <span className={totalGaps ? "op-plan-summary bad" : "op-plan-summary"}>
            Plan: {totalCombos} combination{totalCombos === 1 ? "" : "s"} across {coverage.size} operational mode{coverage.size === 1 ? "" : "s"} —{" "}
            {totalGaps ? `${totalGaps} not covered by a Mode` : "all covered"}
          </span>
        )}
        <button type="button" className="button secondary small" onClick={() => setCommentsOn({ opId: null, title: "Notes on the whole plan" })}>
          Plan notes{planNotes.total ? ` (${planNotes.total}${planNotes.open ? `, ${planNotes.open} open` : ""})` : ""}
        </button>
        <RequireRole minimum="editor">
          <button
            type="button"
            className="button secondary small"
            disabled={!canEdit || !totalCombos}
            title={!canEdit ? editTitle : !totalCombos ? "Plan an operational mode first — Modes are matched against its plan" : "Put the Modes in the operational modes whose plan they match — previewed first"}
            onClick={() => setAutoAdding(true)}
          >
            Auto-add matching Modes…
          </button>
          <button className="button secondary small" disabled={!canEdit} title={editTitle} onClick={() => setAdding({ parentId: null })}>
            + Add operational mode
          </button>
        </RequireRole>
      </div>
      {error && <p className="error-text op-panel-error">{error}</p>}
      {!all.length && !modes.length ? (
        <EmptyState compact icon="◎" title="No operational modes yet" message="Add the radar's operational modes, then put its Modes in them." />
      ) : view === "matrix" ? (
        <OpMatrix
          roots={roots}
          modes={modes}
          coverage={coverage}
          suggestions={suggestions}
          canEdit={canEdit}
          editTitle={editTitle}
          busy={batch.isPending}
          onToggle={(m, n, on) => void (on ? addModes([m.id], n.op.id) : removeMode(m.id, n.op.id))}
          onAcceptAll={(links) => void acceptAll(links)}
          onOpen={(id) => {
            select(id);
            chooseView("navigator");
          }}
        />
      ) : (
        <div className="op-layout">
          <OpNavigator
            roots={roots}
            unlinkedCount={unlinked.length}
            selectedId={shownId}
            onSelect={select}
            statusOf={statusOf}
            library={lib}
            highlight={highlight}
            onHighlight={setHighlight}
            onRenameParam={setNaming}
            canEdit={canEdit}
            onDropMode={(modeId, opId) => void addModes([modeId], opId)}
          />
          {node ? (
            <OpDetail
              key={node.op.id}
              node={node}
              byId={byId}
              cov={coverage.get(node.op.id) ?? null}
              library={lib}
              suggestions={suggestions.filter((s) => s.node.op.id === node.op.id)}
              modes={modes}
              scanById={scanById}
              scanOf={scanOf}
              canEdit={canEdit}
              editTitle={editTitle}
              stepTol={stepTol}
              comments={commentCounts(comments ?? [], node.op.id)}
              canMoveUp={siblingsOf(node)[0]?.op.id !== node.op.id}
              canMoveDown={siblingsOf(node).at(-1)?.op.id !== node.op.id}
              actions={{
                onEdit: () => setEditing(node.op),
                onSetOnModes: () => setSetting(node),
                onAddUnder: () => setAdding({ parentId: node.op.id }),
                onMove: (by) => shift(node, by),
                onDelete: () => void remove(node),
                onComments: () => setCommentsOn({ opId: node.op.id, title: `Comments — ${node.path}` }),
                onAddModes: (ids) => void addModes(ids, node.op.id),
                onRemoveMode: (id) => void removeMode(id, node.op.id),
                onAddParam: (p) => void addParam(node, p),
                onRemoveItem: (key, i) => void removeItem(node, key, i),
              }}
            />
          ) : (
            <UnlinkedDetail
              modes={unlinked}
              nodes={all}
              suggestions={suggestions}
              canEdit={canEdit}
              onAdd={(modeId, opId) => void addModes([modeId], opId)}
            />
          )}
        </div>
      )}
      {(adding || editing) && (
        <OperationalModeDialog
          key={editing?.id ?? `new-${adding?.parentId}`}
          emitterId={emitterId}
          initial={editing ?? undefined}
          parentId={adding?.parentId}
          nodes={roots}
          scans={scans ?? []}
          modes={modes}
          library={lib}
          onSaved={(made) => select(made.id)}
          onClose={() => {
            setAdding(null);
            setEditing(null);
          }}
        />
      )}
      {setting && <SetOnModesDialog emitterId={emitterId} node={setting} byId={byId} onClose={() => setSetting(null)} />}
      {autoAdding && <AutoAddDialog emitterId={emitterId} roots={roots} byId={byId} modes={modes} tol={stepTol} onClose={() => setAutoAdding(false)} />}
      {naming && (
        <RenameDialog
          what="parameter"
          currentName={naming.name ?? ""}
          takenNames={lib.filter((p) => p.id !== naming.id && p.name).map((p) => p.name!)}
          takenWhere="among this Emitter's plan parameters"
          onRename={(name) => renameParam.mutateAsync({ paramId: naming.id, name: name.trim() || null })}
          onClose={() => setNaming(null)}
        />
      )}
      {commentsOn && (
        <PlanComments emitterId={emitterId} opId={commentsOn.opId} title={commentsOn.title} comments={comments ?? []} onClose={() => setCommentsOn(null)} />
      )}
      {dialog}
    </section>
  );
}

/** "Not in any": the Modes in no operational mode, each to put in one — first where it fits a plan. */
function UnlinkedDetail({
  modes,
  nodes,
  suggestions,
  canEdit,
  onAdd,
}: {
  modes: Mode[];
  nodes: TreeNode[];
  suggestions: AutoAddLink[];
  canEdit: boolean;
  onAdd: (modeId: string, opId: string) => void;
}) {
  return (
    <section className="opd" aria-label="Not in any operational mode">
      <div className="opd-head">
        <h3>Not in any operational mode</h3>
        <span className="opnav-count">{modes.length}</span>
      </div>
      {modes.length ? (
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
              <th>Fits</th>
              <th>Put in</th>
            </tr>
          </thead>
          <tbody>
            {modes.map((m) => {
              const p = modeParams(m);
              const fits = suggestions.filter((s) => s.mode.id === m.id && !s.onlyAbove);
              return (
                <tr
                  key={m.id}
                  draggable={canEdit}
                  onDragStart={(e) => {
                    e.dataTransfer.setData(MODE_DRAG, m.id);
                    e.dataTransfer.effectAllowed = "copy";
                  }}
                >
                  <td>
                    <strong>{m.name}</strong>
                  </td>
                  <td className="num mono">{bare(p.rf)}</td>
                  <td className="num mono">{bare(p.pri)}</td>
                  <td className="num mono">{bare(p.pw)}</td>
                  <td>
                    {fits.length ? (
                      fits.map((s) => (
                        <button
                          key={s.node.op.id}
                          type="button"
                          className="button secondary small opd-fit"
                          disabled={!canEdit}
                          aria-label={`Add ${m.name} to ${s.node.path}`}
                          onClick={() => onAdd(m.id, s.node.op.id)}
                        >
                          + {s.node.op.name}
                        </button>
                      ))
                    ) : (
                      <span className="hint-text">no plan</span>
                    )}
                  </td>
                  <td>
                    {canEdit && (
                      <select aria-label={`Put ${m.name} in`} value="" onChange={(e) => e.target.value && onAdd(m.id, e.target.value)}>
                        <option value="">Put in…</option>
                        {nodes.map((n) => (
                          <option key={n.op.id} value={n.op.id}>
                            {" ".repeat(n.depth)}
                            {n.op.name}
                          </option>
                        ))}
                      </select>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : (
        <p className="hint-text opd-empty">Every Mode is in an operational mode.</p>
      )}
    </section>
  );
}
