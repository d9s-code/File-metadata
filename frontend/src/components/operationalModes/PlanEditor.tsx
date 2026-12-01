import type { OperationalModePlan, PlannedBehaviour, PlannedJitteredPri, PlannedStagger, PlannedValue } from "../../api/operationalModes";
import { PLAN_LABEL, PLAN_PARAMS, PLAN_UNIT, behaviourText, jitteredText, staggerText, valueText, type EffectivePlan, type PlanParam } from "./planCoverage";
import { paramLabel, type ParamKind, type PlanParameter } from "./planParams";

/** Which parameter (linked from other plans or not) a row is. */
interface Linkable {
  paramId?: string;
  paramName?: string;
}

/** A planned value as typed. */
export interface PlanRow extends Linkable {
  min: string;
  max: string;
  note: string;
  dwell: string;
  dwellUnit: "pulses" | "ms";
  /** Its PW, when PW is paired with PRI. */
  pwMin: string;
  pwMax: string;
}
/** A planned stagger as typed. */
export interface StaggerRow extends Linkable {
  steps: string;
  frameDelta: string;
  note: string;
  /** A PW for each step, when PW is paired with PRI. */
  pwSteps: string;
}
/** A jitter range as typed: µs or % of the PRI. */
export interface JitterRow {
  min: string;
  max: string;
  unit: "us" | "percent";
}
/** A jittered PRI as typed: its range and jitter ranges, checked against the Modes or not. */
export interface JitteredRow extends Linkable {
  min: string;
  max: string;
  jitter: JitterRow[];
  check: boolean;
  note: string;
}
/** How a parameter's value changes ("": not said). */
export interface BehaviourDraft {
  changes: "" | "pulse" | "group";
  order: "sequence" | "random";
}
export type PriKind = "values" | "dwell" | "stagger" | "jittered";
export interface PlanDraft {
  rf: PlanRow[];
  pri: PlanRow[];
  pw: PlanRow[];
  priKind: PriKind;
  staggers: StaggerRow[];
  /** PRI as jittered PRIs. */
  jittered: JitteredRow[];
  /** PW goes with each PRI (or stagger step), pulse to pulse. */
  paired: boolean;
  behaviour: Record<PlanParam, BehaviourDraft>;
}

const blankRow = (): PlanRow => ({ min: "", max: "", note: "", dwell: "", dwellUnit: "pulses", pwMin: "", pwMax: "" });
const blankStagger = (): StaggerRow => ({ steps: "", frameDelta: "", note: "", pwSteps: "" });
const blankJitter = (): JitterRow => ({ min: "", max: "", unit: "us" });
const blankJittered = (): JitteredRow => ({ min: "", max: "", jitter: [blankJitter()], check: true, note: "" });
const noBehaviour = (): BehaviourDraft => ({ changes: "", order: "random" });
const behaviourFrom = (b: PlannedBehaviour | null | undefined): BehaviourDraft =>
  b ? { changes: b.changes, order: b.order ?? "random" } : noBehaviour();
const str = (v: number | null | undefined) => (v == null ? "" : String(v));
const linkOf = (x: { param_id?: string | null; param_name?: string | null }): Linkable => ({
  ...(x.param_id ? { paramId: x.param_id } : {}),
  ...(x.param_name ? { paramName: x.param_name } : {}),
});
const linkOut = (r: Linkable) => ({ ...(r.paramId ? { param_id: r.paramId } : {}), ...(r.paramName ? { param_name: r.paramName } : {}) });
/** "300/400/500" or "300, 400 500" → numbers (NaN where a part isn't one). */
export const parseSteps = (text: string) => text.split(/[\s,/;]+/).filter(Boolean).map(Number);

export function draftFrom(plan: OperationalModePlan | null | undefined): PlanDraft {
  const rows = (vs: PlannedValue[] | undefined): PlanRow[] =>
    (vs ?? []).map((v) => ({
      min: String(v.min),
      max: v.max != null && v.max !== v.min ? String(v.max) : "",
      note: v.note ?? "",
      dwell: v.dwell_pulses != null ? String(v.dwell_pulses) : str(v.dwell_ms),
      dwellUnit: v.dwell_ms != null ? "ms" : "pulses",
      pwMin: str(v.pw_min),
      pwMax: v.pw_max != null && v.pw_max !== v.pw_min ? String(v.pw_max) : "",
      ...linkOf(v),
    }));
  const staggers = (plan?.pri_stagger ?? []).map((st: PlannedStagger) => ({
    steps: st.steps.join("/"),
    frameDelta: str(st.frame_time_delta_us),
    note: st.note ?? "",
    pwSteps: (st.pw_steps ?? []).join("/"),
    ...linkOf(st),
  }));
  const jittered = (plan?.pri_jittered ?? []).map((j: PlannedJitteredPri) => ({
    min: String(j.min),
    max: j.max != null && j.max !== j.min ? String(j.max) : "",
    jitter: j.jitter.map((x) => ({ min: String(x.min), max: x.max != null && x.max !== x.min ? String(x.max) : "", unit: x.unit })),
    check: j.check !== false,
    note: j.note ?? "",
    ...linkOf(j),
  }));
  return {
    rf: rows(plan?.rf),
    pri: rows(plan?.pri),
    pw: rows(plan?.pw),
    priKind: staggers.length ? "stagger" : jittered.length ? "jittered" : plan?.pri_dwell_switch ? "dwell" : "values",
    staggers,
    jittered,
    paired: !!plan?.pri_pw_paired,
    behaviour: { rf: behaviourFrom(plan?.rf_behaviour), pri: behaviourFrom(plan?.pri_behaviour), pw: behaviourFrom(plan?.pw_behaviour) },
  };
}

/** What's wrong with the plan as typed, if anything. */
export function draftProblem(d: PlanDraft): string | null {
  const ownPri = d.priKind === "stagger" || d.priKind === "jittered";
  const params: PlanParam[] = ownPri ? ["rf", ...(d.paired ? [] : ["pw" as const])] : ["rf", "pri", ...(d.paired ? [] : ["pw" as const])];
  if (d.priKind === "jittered") {
    if (d.paired) return "Pairing PW with PRI is for PRI values and staggers — not jittered PRIs";
    for (const [i, j] of d.jittered.entries()) {
      const where = `Jittered PRI ${i + 1}`;
      const lo = Number(j.min);
      if (!j.min.trim() || !(lo > 0)) return `${where}: its PRI, a number above 0`;
      if (j.max.trim() && !(Number(j.max) >= lo)) return `${where}: its PRI max must be a number, not below its min`;
      if (!j.jitter.length) return `${where}: one jitter range or more`;
      for (const [k, x] of j.jitter.entries()) {
        const jl = Number(x.min);
        const jh = x.max.trim() ? Number(x.max) : jl;
        if (!x.min.trim() || !(jl >= 0)) return `${where}, jitter ${k + 1}: a number, 0 or more`;
        if (!(jh >= jl)) return `${where}, jitter ${k + 1}: its max can't be below its min`;
        if (x.unit === "percent" && jh > 100) return `${where}, jitter ${k + 1}: 100 % or less`;
      }
    }
  }
  for (const k of params) {
    for (const [i, r] of d[k].entries()) {
      const where = `${PLAN_LABEL[k]} value ${i + 1}`;
      const lo = Number(r.min);
      if (!r.min.trim() || !(lo > 0)) return `${where}: a number above 0`;
      if (r.max.trim() && !(Number(r.max) >= lo)) return `${where}: its max must be a number, not below its min`;
      if (k === "pri" && d.priKind === "dwell" && r.dwell.trim()) {
        const dw = Number(r.dwell);
        if (!(dw > 0) || (r.dwellUnit === "pulses" && !Number.isInteger(dw)))
          return `${where}: its dwell is ${r.dwellUnit === "pulses" ? "a whole number of pulses" : "a time above 0 ms"}`;
      }
      if (k === "pri" && d.paired) {
        if (!(Number(r.pwMin) > 0)) return `${where}: give its PW (paired with PRI)`;
        if (r.pwMax.trim() && !(Number(r.pwMax) >= Number(r.pwMin))) return `${where}: its PW max can't be below its PW min`;
      }
    }
  }
  if (d.priKind === "dwell" && d.pri.length < 2) return "A dwell & switch PRI needs 2 PRIs or more";
  if (d.priKind === "stagger") {
    for (const [i, st] of d.staggers.entries()) {
      const steps = parseSteps(st.steps);
      if (steps.length < 2 || steps.some((x) => !(x > 0))) return `Stagger ${i + 1}: two steps or more, each above 0 µs`;
      if (st.frameDelta.trim() && !(Number(st.frameDelta) >= 0)) return `Stagger ${i + 1}: the frame-time delta is 0 or more`;
      if (d.paired) {
        const pws = parseSteps(st.pwSteps);
        if (pws.length !== steps.length || pws.some((x) => !(x > 0))) return `Stagger ${i + 1}: a PW above 0 for each of its ${steps.length} steps`;
      }
    }
  }
  if (d.paired && !(d.priKind === "stagger" ? d.staggers.length : d.pri.length)) return "Pairing PW with PRI needs a PRI planned";
  return null;
}

/** The plan as the API takes it (null: nothing planned). Only when draftProblem is null. */
export function draftPlan(d: PlanDraft): OperationalModePlan | null {
  const values = (k: PlanParam): PlannedValue[] =>
    d[k].map((r) => {
      const v: PlannedValue = { ...linkOut(r), min: Number(r.min) };
      if (r.max.trim() && Number(r.max) !== v.min) v.max = Number(r.max);
      if (r.note.trim()) v.note = r.note.trim();
      if (k === "pri" && d.priKind === "dwell" && r.dwell.trim()) {
        if (r.dwellUnit === "pulses") v.dwell_pulses = Number(r.dwell);
        else v.dwell_ms = Number(r.dwell);
      }
      if (k === "pri" && d.paired) {
        v.pw_min = Number(r.pwMin);
        if (r.pwMax.trim() && Number(r.pwMax) !== v.pw_min) v.pw_max = Number(r.pwMax);
      }
      return v;
    });
  const stagger = d.priKind === "stagger";
  const jit = d.priKind === "jittered";
  const how = (k: PlanParam): PlannedBehaviour | null =>
    d.behaviour[k].changes ? { changes: d.behaviour[k].changes as "pulse" | "group", order: d.behaviour[k].order } : null;
  const plan: OperationalModePlan = {
    rf: values("rf"),
    pri: stagger || jit ? [] : values("pri"),
    pri_jittered: jit
      ? d.jittered.map((j) => ({
          ...linkOut(j),
          min: Number(j.min),
          ...(j.max.trim() && Number(j.max) !== Number(j.min) ? { max: Number(j.max) } : {}),
          jitter: j.jitter.map((x) => ({
            min: Number(x.min),
            ...(x.max.trim() && Number(x.max) !== Number(x.min) ? { max: Number(x.max) } : {}),
            unit: x.unit,
          })),
          check: j.check,
          ...(j.note.trim() ? { note: j.note.trim() } : {}),
        }))
      : [],
    rf_behaviour: how("rf"),
    pri_behaviour: d.priKind === "dwell" ? null : how("pri"),
    pw_behaviour: d.paired ? null : how("pw"),
    pri_dwell_switch: d.priKind === "dwell",
    pri_stagger: stagger
      ? d.staggers.map((st) => ({
          ...linkOut(st),
          steps: parseSteps(st.steps),
          ...(st.frameDelta.trim() ? { frame_time_delta_us: Number(st.frameDelta) } : {}),
          ...(st.note.trim() ? { note: st.note.trim() } : {}),
          ...(d.paired ? { pw_steps: parseSteps(st.pwSteps) } : {}),
        }))
      : [],
    pri_pw_paired: d.paired,
    pw: d.paired ? [] : values("pw"),
  };
  return plan.rf!.length || plan.pri!.length || plan.pri_stagger!.length || plan.pri_jittered!.length || plan.pw!.length ? plan : null;
}

/** An operational mode's plan — its RF, PRI and PW, the main parameters, up
 * front: several values each, with a note, and how each changes (pulse to
 * pulse or group to group, in sequence or at random). The PRI as values, a
 * dwell & switch (each PRI with its dwell), staggers, or jittered PRIs (a
 * range with one or more jitter ranges, µs or %, checked against the Modes
 * or not); PW paired with PRI pulse to pulse, each PRI (or stagger step)
 * carrying its own. A parameter left empty takes the one above it's. */
export function PlanEditor({
  draft,
  onChange,
  inherited,
  library = [],
  ownId = null,
}: {
  draft: PlanDraft;
  onChange: (d: PlanDraft) => void;
  inherited: EffectivePlan | null;
  /** The parameters the Emitter's plans have — to pick from, linked. */
  library?: PlanParameter[];
  /** The operational mode being edited (null: a new one). */
  ownId?: string | null;
}) {
  const libById = new Map(library.map((p) => [p.id, p]));
  /** "🔗 also in Track 1, SEARCH" for a value other plans use too. */
  const linkTag = (r: Linkable) => {
    const p = r.paramId ? libById.get(r.paramId) : undefined;
    const others = p ? p.usedBy.filter((o) => o.id !== ownId).map((o) => o.name) : [];
    if (!others.length && !r.paramName) return null;
    return (
      <span className="plan-link" title={others.length ? `Linked: the same parameter in ${others.join(", ")} — change it in all or only here when you save` : undefined}>
        {r.paramName ? <strong>{r.paramName}</strong> : null}
        {others.length ? ` 🔗 ${others.length > 2 ? `${others.length} other plans` : others.join(", ")}` : ""}
      </span>
    );
  };
  /** Picks a parameter from the other plans: added here, linked. */
  const pickFrom = (kind: ParamKind, k: PlanParam) => {
    const inDraft = new Set(
      [...draft.rf, ...draft.pri, ...draft.pw, ...draft.staggers, ...draft.jittered].map((r) => r.paramId).filter(Boolean),
    );
    const options = library.filter((p) => p.kind === kind && !inDraft.has(p.id) && p.usedBy.some((o) => o.id !== ownId));
    if (!options.length) return null;
    return (
      <select
        className="plan-pick"
        aria-label={`Add ${PLAN_LABEL[k]} from other plans`}
        value=""
        onChange={(e) => {
          const p = libById.get(e.target.value);
          if (!p) return;
          const link = { paramId: p.id, ...(p.name ? { paramName: p.name } : {}) };
          const it = p.item as unknown as Record<string, unknown>;
          if (kind === "stagger") {
            const st = p.item as { steps: number[]; frame_time_delta_us?: number | null };
            onChange({ ...draft, staggers: [...draft.staggers, { ...blankStagger(), steps: st.steps.join("/"), frameDelta: str(st.frame_time_delta_us), ...link }] });
          } else if (kind === "jittered") {
            const j = p.item as { min: number; max?: number | null; jitter: { min: number; max?: number | null; unit: "us" | "percent" }[]; check?: boolean };
            onChange({
              ...draft,
              jittered: [
                ...draft.jittered,
                {
                  ...blankJittered(),
                  min: String(j.min),
                  max: j.max != null && j.max !== j.min ? String(j.max) : "",
                  jitter: j.jitter.map((x) => ({ min: String(x.min), max: x.max != null && x.max !== x.min ? String(x.max) : "", unit: x.unit })),
                  check: j.check !== false,
                  ...link,
                },
              ],
            });
          } else {
            const min = it.min as number;
            const max = it.max as number | null | undefined;
            onChange({ ...draft, [k]: [...draft[k], { ...blankRow(), min: String(min), max: max != null && max !== min ? String(max) : "", ...link }] });
          }
        }}
      >
        <option value="">+ from other plans…</option>
        {options.map((p) => (
          <option key={p.id} value={p.id}>
            {paramLabel(p)} — {p.usedBy.filter((o) => o.id !== ownId).map((o) => o.name).join(", ")}
          </option>
        ))}
      </select>
    );
  };
  const setRow = (k: PlanParam, i: number, part: Partial<PlanRow>) =>
    onChange({ ...draft, [k]: draft[k].map((r, j) => (j === i ? { ...r, ...part } : r)) });
  const setStagger = (i: number, part: Partial<StaggerRow>) =>
    onChange({ ...draft, staggers: draft.staggers.map((r, j) => (j === i ? { ...r, ...part } : r)) });
  const setJittered = (i: number, part: Partial<JitteredRow>) =>
    onChange({ ...draft, jittered: draft.jittered.map((r, j) => (j === i ? { ...r, ...part } : r)) });
  const setJitter = (i: number, k: number, part: Partial<JitterRow>) =>
    setJittered(i, { jitter: draft.jittered[i].jitter.map((x, n) => (n === k ? { ...x, ...part } : x)) });
  const setBehaviour = (k: PlanParam, part: Partial<BehaviourDraft>) =>
    onChange({ ...draft, behaviour: { ...draft.behaviour, [k]: { ...draft.behaviour[k], ...part } } });

  const inheritedText = (k: PlanParam): string | null => {
    const from = inherited?.from[k];
    if (!from || !inherited) return null;
    if (k === "pri" && inherited.staggers.length) return `From ${from}: stagger ${inherited.staggers.map(staggerText).join(" | ")}`;
    if (k === "pri" && inherited.jittered.length)
      return `From ${from}: jittered ${inherited.jittered.map(jitteredText).join(" | ")}${behaviourText(inherited.behaviour.pri)}`;
    if (k === "pw" && inherited.paired) return `From ${from}: with each PRI`;
    const vs = inherited.values[k];
    return vs?.length ? `From ${from}: ${vs.map((v) => valueText(v, k)).join(" / ")}${behaviourText(inherited.behaviour[k])}` : null;
  };

  const numberInput = (label: string, value: string, onValue: (v: string) => void, placeholder: string) => (
    <input type="number" step="any" min="0" aria-label={label} placeholder={placeholder} value={value} onChange={(e) => onValue(e.target.value)} />
  );

  return (
    <fieldset className="plan-editor">
      <legend>RF · PRI · PW</legend>
      <p className="hint-text plan-editor-hint">What this mode transmits — the plan, for analysis: the Modes aren&apos;t changed.</p>
      {PLAN_PARAMS.map((k) => {
        const isPri = k === "pri";
        const isPw = k === "pw";
        const staggerMode = isPri && draft.priKind === "stagger";
        const jitteredMode = isPri && draft.priKind === "jittered";
        const rows = draft[k];
        const empty = staggerMode ? !draft.staggers.length : jitteredMode ? !draft.jittered.length : !rows.length;
        // How it changes: not for a dwell & switch (its dwells say it) or a PW paired with PRI (it follows it).
        const behaves = !(isPri && draft.priKind === "dwell") && !(isPw && draft.paired);
        const b = draft.behaviour[k];
        return (
          <div key={k} className="plan-param">
            <div className="plan-param-head">
              <strong>
                {PLAN_LABEL[k]} ({PLAN_UNIT[k]})
              </strong>
              {isPri && (
                <>
                  <label className="plan-kind">
                    as
                    <select aria-label="PRI as" value={draft.priKind} onChange={(e) => onChange({ ...draft, priKind: e.target.value as PriKind })}>
                      <option value="values">values</option>
                      <option value="dwell">dwell &amp; switch</option>
                      <option value="stagger">staggers</option>
                      <option value="jittered">jittered</option>
                    </select>
                  </label>
                  {!jitteredMode && (
                    <label className="inline-check" title="When the data suggests PRI and PW change together, pulse to pulse">
                      <input type="checkbox" checked={draft.paired} onChange={(e) => onChange({ ...draft, paired: e.target.checked })} />
                      PW goes with each PRI (pulse to pulse)
                    </label>
                  )}
                </>
              )}
              {behaves && (
                <span className="plan-behaviour">
                  <select aria-label={`${PLAN_LABEL[k]} changes`} value={b.changes} onChange={(e) => setBehaviour(k, { changes: e.target.value as BehaviourDraft["changes"] })}>
                    <option value="">Changes: —</option>
                    <option value="pulse">Changes pulse to pulse</option>
                    <option value="group">Changes group to group</option>
                  </select>
                  {b.changes && (
                    <select aria-label={`${PLAN_LABEL[k]} order`} value={b.order} onChange={(e) => setBehaviour(k, { order: e.target.value as BehaviourDraft["order"] })}>
                      <option value="random">at random</option>
                      <option value="sequence">in sequence</option>
                    </select>
                  )}
                </span>
              )}
              {isPw && draft.paired ? (
                <span className="hint-text">Paired with PRI — each PRI {draft.priKind === "stagger" ? "step " : ""}carries its PW above.</span>
              ) : (
                empty && <span className="hint-text">{inheritedText(k) ?? "None planned"}</span>
              )}
            </div>
            {jitteredMode &&
              draft.jittered.map((j, i) => (
                <div key={i} className="plan-row jittered">
                  <span className="plan-jitter-pri">
                    {numberInput(`Jittered PRI ${i + 1} min`, j.min, (v) => setJittered(i, { min: v }), "PRI min")}
                    {numberInput(`Jittered PRI ${i + 1} max`, j.max, (v) => setJittered(i, { max: v }), "PRI max")}
                  </span>
                  <span className="plan-jitters">
                    {j.jitter.map((x, n) => (
                      <span key={n} className="plan-jitter">
                        <span className="hint-text">jitter</span>
                        {numberInput(`Jittered PRI ${i + 1} jitter ${n + 1} min`, x.min, (v) => setJitter(i, n, { min: v }), "min")}
                        {numberInput(`Jittered PRI ${i + 1} jitter ${n + 1} max`, x.max, (v) => setJitter(i, n, { max: v }), "max")}
                        <select
                          aria-label={`Jittered PRI ${i + 1} jitter ${n + 1} unit`}
                          value={x.unit}
                          onChange={(e) => setJitter(i, n, { unit: e.target.value as JitterRow["unit"] })}
                        >
                          <option value="us">µs</option>
                          <option value="percent">% of PRI</option>
                        </select>
                        {j.jitter.length > 1 && (
                          <button
                            type="button"
                            className="icon-button"
                            aria-label={`Remove jitter ${n + 1} of jittered PRI ${i + 1}`}
                            onClick={() => setJittered(i, { jitter: j.jitter.filter((_, m) => m !== n) })}
                          >
                            ×
                          </button>
                        )}
                      </span>
                    ))}
                    <button type="button" className="link-button" onClick={() => setJittered(i, { jitter: [...j.jitter, blankJitter()] })}>
                      + jitter range
                    </button>
                  </span>
                  <label className="inline-check" title="Off: shown, but not checked against the Modes — a Mode's nominal PRI and jitter can be set out many ways">
                    <input type="checkbox" checked={j.check} onChange={(e) => setJittered(i, { check: e.target.checked })} />
                    Check against the Modes
                  </label>
                  <span className="plan-note-cell">
                    {linkTag(j)}
                    <input
                      className="plan-note"
                      aria-label={`Jittered PRI ${i + 1} note`}
                      placeholder="Note — why, where from…"
                      value={j.note}
                      onChange={(e) => setJittered(i, { note: e.target.value })}
                    />
                  </span>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Remove jittered PRI ${i + 1}`}
                    onClick={() => onChange({ ...draft, jittered: draft.jittered.filter((_, m) => m !== i) })}
                  >
                    ×
                  </button>
                </div>
              ))}
            {!(isPw && draft.paired) &&
              !staggerMode &&
              !jitteredMode &&
              rows.map((r, i) => (
                <div key={i} className={`plan-row${isPri && draft.priKind === "dwell" ? " dwell" : ""}${isPri && draft.paired ? " paired" : ""}`}>
                  {numberInput(`${PLAN_LABEL[k]} ${i + 1} min`, r.min, (v) => setRow(k, i, { min: v }), "min")}
                  {numberInput(`${PLAN_LABEL[k]} ${i + 1} max`, r.max, (v) => setRow(k, i, { max: v }), "max (= min)")}
                  {isPri && draft.priKind === "dwell" && (
                    <span className="plan-dwell">
                      {numberInput(`${PLAN_LABEL[k]} ${i + 1} dwell`, r.dwell, (v) => setRow(k, i, { dwell: v }), "dwell")}
                      <select
                        aria-label={`${PLAN_LABEL[k]} ${i + 1} dwell unit`}
                        value={r.dwellUnit}
                        onChange={(e) => setRow(k, i, { dwellUnit: e.target.value as PlanRow["dwellUnit"] })}
                      >
                        <option value="pulses">pulses</option>
                        <option value="ms">ms</option>
                      </select>
                    </span>
                  )}
                  {isPri && draft.paired && (
                    <span className="plan-dwell" title="This PRI's PW, µs">
                      {numberInput(`PRI ${i + 1} PW min`, r.pwMin, (v) => setRow(k, i, { pwMin: v }), "PW")}
                      {numberInput(`PRI ${i + 1} PW max`, r.pwMax, (v) => setRow(k, i, { pwMax: v }), "PW max")}
                    </span>
                  )}
                  <span className="plan-note-cell">
                    {linkTag(r)}
                    <input
                      className="plan-note"
                      aria-label={`${PLAN_LABEL[k]} ${i + 1} note`}
                      placeholder="Note — why, where from…"
                      value={r.note}
                      onChange={(e) => setRow(k, i, { note: e.target.value })}
                    />
                  </span>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Remove ${PLAN_LABEL[k]} ${i + 1}`}
                    onClick={() => onChange({ ...draft, [k]: rows.filter((_, j) => j !== i) })}
                  >
                    ×
                  </button>
                </div>
              ))}
            {staggerMode &&
              draft.staggers.map((st, i) => (
                <div key={i} className={`plan-row stagger${draft.paired ? " paired" : ""}`}>
                  <input
                    aria-label={`Stagger ${i + 1} steps`}
                    placeholder="steps, e.g. 300/400/500"
                    value={st.steps}
                    onChange={(e) => setStagger(i, { steps: e.target.value })}
                  />
                  {numberInput(`Stagger ${i + 1} frame delta`, st.frameDelta, (v) => setStagger(i, { frameDelta: v }), "frame ±")}
                  {draft.paired && (
                    <input
                      aria-label={`Stagger ${i + 1} PW per step`}
                      placeholder="PW per step, e.g. 1/2/1"
                      value={st.pwSteps}
                      onChange={(e) => setStagger(i, { pwSteps: e.target.value })}
                    />
                  )}
                  <span className="plan-note-cell">
                    {linkTag(st)}
                    <input
                      className="plan-note"
                      aria-label={`Stagger ${i + 1} note`}
                      placeholder="Note — why, where from…"
                      value={st.note}
                      onChange={(e) => setStagger(i, { note: e.target.value })}
                    />
                  </span>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Remove stagger ${i + 1}`}
                    onClick={() => onChange({ ...draft, staggers: draft.staggers.filter((_, j) => j !== i) })}
                  >
                    ×
                  </button>
                </div>
              ))}
            {!(isPw && draft.paired) && (
              <button
                type="button"
                className="link-button"
                onClick={() =>
                  staggerMode
                    ? onChange({ ...draft, staggers: [...draft.staggers, blankStagger()] })
                    : jitteredMode
                      ? onChange({ ...draft, jittered: [...draft.jittered, blankJittered()] })
                      : onChange({ ...draft, [k]: [...rows, blankRow()] })
                }
              >
                + {staggerMode ? "stagger" : jitteredMode ? "jittered PRI" : `${PLAN_LABEL[k]} value`}
              </button>
            )}
            {!(isPw && draft.paired) && pickFrom(staggerMode ? "stagger" : jitteredMode ? "jittered" : k, k)}
          </div>
        );
      })}
    </fieldset>
  );
}
