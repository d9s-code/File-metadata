import { useState, type FormEvent } from "react";
import { Modal } from "../common/Modal";
import { ChipsPicker } from "../common/ChipsPicker";
import { ApiRequestError } from "../../api/client";
import type { OperationalMode } from "../../api/operationalModes";
import type { EmitterScan } from "../../api/scans";
import type { Mode } from "../../types/domain";
import { useCreateOperationalMode, useUpdateOperationalMode } from "../../state/hooks/useOperationalModes";
import { patternName } from "../scans/scanPatterns";
import { EmissionEditor, emissionDraftFrom, emissionPayload, emissionProblem } from "../pulses/EmissionEditor";
import { PlanEditor, draftFrom, draftPlan, draftProblem } from "./PlanEditor";
import { effectivePlan } from "./planCoverage";
import { changedLinks, type PlanParameter } from "./planParams";
import { scansOf } from "./links";
import { below, flatten, type TreeNode } from "./opTree";
import { inheritedOnOff, scanLine } from "./opText";

/** Adding or editing one: its name, what it sits under, its scan and description. */
export function OperationalModeDialog({
  emitterId,
  initial,
  parentId,
  nodes,
  scans,
  modes,
  library,
  onClose,
  onSaved,
}: {
  emitterId: string;
  initial?: OperationalMode;
  parentId?: string | null;
  nodes: TreeNode[];
  scans: EmitterScan[];
  modes: Mode[];
  /** The parameters the Emitter's plans have, to pick from. */
  library: PlanParameter[];
  onClose: () => void;
  /** A new one made (to open it). */
  onSaved?: (op: OperationalMode) => void;
}) {
  const create = useCreateOperationalMode(emitterId);
  const update = useUpdateOperationalMode(emitterId);
  const [name, setName] = useState(initial?.name ?? "");
  const [parent, setParent] = useState(initial?.parent_id ?? parentId ?? "");
  const [scanIds, setScanIds] = useState<string[]>(() => (initial ? scansOf(initial) : []));
  const [emission, setEmission] = useState(() => emissionDraftFrom(initial?.emission));
  const emissionBad = emissionProblem(emission);
  // Folded unless there's something in it: the timeline, on/off periods, description.
  // Open or folded as the user leaves it (open to start with something in it, and while it has a mistake).
  const [moreOpen, setMoreOpen] = useState(() => !!(initial?.emission?.timeline?.length || initial?.emission?.on_s != null || initial?.description));
  const [description, setDescription] = useState(initial?.description ?? "");
  const [error, setError] = useState<string | null>(null);
  // Not under itself or one of its own.
  const ownBranch = initial ? below(flatten(nodes).find((x) => x.op.id === initial.id)!) : new Set<string>();
  const options = flatten(nodes).filter((x) => !ownBranch.has(x.op.id));
  const parentNode = flatten(nodes).find((x) => x.op.id === parent);
  const [plan, setPlan] = useState(() => draftFrom(initial?.plan));
  const planBad = draftProblem(plan);
  const byIdAll = new Map(flatten(nodes).map((x) => [x.op.id, x]));

  // Linked values changed here: asked whether in all the plans that use them, or only here.
  const [asking, setAsking] = useState<ReturnType<typeof changedLinks> | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!name.trim()) return setError("Give it a name");
    if (planBad || emissionBad) return;
    const changed = changedLinks(draftPlan(plan), initial?.id ?? null, library);
    if (changed.length && !asking) return setAsking(changed);
    await save([]);
  }

  async function save(syncParams: string[]) {
    setAsking(null);
    const input = {
      name: name.trim(),
      parent_id: parent || null,
      scan_ids: scanIds,
      emission: emissionPayload(emission),
      description: description.trim() || null,
      plan: draftPlan(plan),
    };
    try {
      if (initial) await update.mutateAsync({ id: initial.id, input: { ...input, ...(syncParams.length ? { sync_params: syncParams } : {}) } });
      else onSaved?.(await create.mutateAsync(input));
      onClose();
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : "Couldn't save it");
    }
  }

  return (
    <Modal title={initial ? `Edit ${initial.name}` : "Add operational mode"} onClose={onClose} wide>
      <form className="edit-fields op-mode-form" onSubmit={submit}>
        <div className="op-mode-form-top">
        <label>
          Name
          <input value={name} placeholder="e.g. TRACK, or Track 1" onChange={(e) => setName(e.target.value)} autoFocus />
        </label>
        <label>
          Under
          <select value={parent} onChange={(e) => setParent(e.target.value)}>
            <option value="">— At the top —</option>
            {options.map((x) => (
              <option key={x.op.id} value={x.op.id}>
                {" ".repeat(x.depth)}
                {x.op.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Scan
          <ChipsPicker
            noun="scan"
            value={scanIds}
            onChange={setScanIds}
            emptyText={
              parentNode?.scanIds.length
                ? `— From ${parentNode.scanFrom}: ${parentNode.scanIds.map((id) => scans.find((x) => x.id === id)?.name).join(" / ")} —`
                : "— None —"
            }
            options={scans.map((x) => ({ id: x.id, label: `${x.name} (${patternName(x.pattern)})`, chip: x.name }))}
          />
          <span className="hint-text">
            {scans.length
              ? "How the antenna moves in this mode — one or several; the ones under it and its Modes take them (a Mode can have its own). Several: the dwell planner plays each Mode against each and counts the worst."
              : "Add the radar's scans in the Scans card above first."}
            {scanIds.length === 1 && scans.find((x) => x.id === scanIds[0]) ? ` ${scanLine(scans.find((x) => x.id === scanIds[0])!)}.` : ""}
          </span>
        </label>
        </div>
        <PlanEditor
          draft={plan}
          onChange={setPlan}
          inherited={parentNode ? effectivePlan(parentNode, byIdAll) : null}
          library={library}
          ownId={initial?.id ?? null}
        />
        {planBad && <p className="line-row-problem">{planBad}</p>}
        <details className="op-mode-more" open={moreOpen || !!emissionBad} onToggle={(e) => setMoreOpen(e.currentTarget.open)}>
          <summary>Timeline, on/off periods and description</summary>
        <EmissionEditor
          draft={emission}
          onChange={setEmission}
          modes={modes}
          preferred={new Set(initial ? (flatten(nodes).find((x) => x.op.id === initial.id)?.allModes ?? []).map((m) => m.id) : [])}
          inheritedOnOff={inheritedOnOff(parentNode, byIdAll)}
        />
          {emissionBad && <p className="line-row-problem">{emissionBad}</p>}
        <label>
          Description
          <textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
        </label>
        </details>
        {error && <p className="error-text">{error}</p>}
        {asking && (
          <div className="plan-link-ask" role="alertdialog" aria-label="Linked values changed">
            <strong>
              {asking.length === 1 ? "A value other plans use too has changed:" : `${asking.length} values other plans use too have changed:`}
            </strong>
            <ul>
              {asking.map((c) => (
                <li key={c.param.id}>
                  {c.from} → <strong>{c.to}</strong> <span className="hint-text">— also in {c.others.map((o) => o.name).join(", ")}</span>
                </li>
              ))}
            </ul>
            <div className="modal-actions">
              <button type="button" className="button secondary" onClick={() => setAsking(null)}>
                Back
              </button>
              <button type="button" className="button secondary" onClick={() => void save([])}>
                Only here
              </button>
              <button type="button" className="button primary" onClick={() => void save(asking.map((c) => c.param.id))}>
                Change in all
              </button>
            </div>
          </div>
        )}
        <div className="modal-actions">
          <button type="button" className="button secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="button primary" disabled={create.isPending || update.isPending || !!planBad || !!emissionBad}>
            {initial ? "Save" : "Add"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
