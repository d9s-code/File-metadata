/** How the sensor will report an operational mode's signal: its effective plan (what the radar transmits) played
 * through a sensor profile (what the sensor can tell apart). Stagger steps and dwell & switch elements closer than the
 * PRI tolerance merge; elements with fewer pulses than it needs drop; too many positions or elements, a cycle longer
 * than its window, jitter it reads as fixed, RFs and PWs closer than it separates — each said. Then, against the Modes
 * under the operational mode: what no Mode covers, Modes that cover it only without the sensor's accuracy to spare,
 * and Modes that expect what the sensor won't report. Pure, so it can be tested on its own. */
import type { PlannedJitteredPri, PlannedStagger, PlannedValue } from "../../api/operationalModes";
import type { Mode } from "../../types/domain";
import { combinations, coversAll, jitterUs, pairedPw, type Combination, type EffectivePlan } from "../operationalModes/planCoverage";
import { valueOf, type ProfileKey, type ProfileValues } from "./profile";

export type ReportPri =
  | { type: "fixed"; min: number; max: number }
  | { type: "stagger"; steps: number[] }
  | { type: "jittered"; min: number; max: number; jitterUs: number };

/** One thing the sensor will report: a PRI (as the sensor sees it), with the RFs and PWs it comes with. */
export interface Report {
  /** What it is, in a few words: "Stagger, 3 positions", "Element 2 (1200 µs)". */
  label: string;
  pri: ReportPri | null;
  rf: PlannedValue[];
  pw: PlannedValue[];
  /** How it differs from the plan, if it does. */
  changed?: string;
}

export type FindingKind = "merge" | "drop" | "limit" | "window" | "as_fixed" | "frames" | "no_length";
export interface Finding {
  level: "bad" | "warn";
  kind: FindingKind;
  text: string;
}

export interface Prediction {
  /** It plans something to predict from. */
  planned: boolean;
  reports: Report[];
  findings: Finding[];
  /** Profile values that would have mattered but aren't set. */
  missing: ProfileKey[];
}

const r2 = (v: number) => Math.round(v * 100) / 100;
const num = (v: number) => String(r2(v));
const hi = (v: PlannedValue) => v.max ?? v.min;
const mid = (v: PlannedValue) => (v.min + hi(v)) / 2;
const range = (min: number, max: number) => (Math.abs(max - min) < 1e-9 ? num(min) : `${num(min)}–${num(max)}`);

interface Item {
  v: number;
  /** Its weight in a merged value: pulses, or how often it comes. */
  w: number;
  label: string;
}
interface Group {
  items: Item[];
  min: number;
  max: number;
  mean: number;
}

/** Values in groups the sensor can't tell apart: sorted, a value joins the group before it when within `tol` of that
 * group's last (as a PRI histogram's neighbouring bins run together). `tol` null: nothing merges. */
export function groupWithin(items: Item[], tol: (a: number, b: number) => number | null): Group[] {
  const sorted = [...items].sort((a, b) => a.v - b.v);
  const groups: Group[] = [];
  for (const it of sorted) {
    const g = groups[groups.length - 1];
    const last = g?.items[g.items.length - 1];
    const t = last ? tol(last.v, it.v) : null;
    if (g && last && t != null && it.v - last.v <= t + 1e-9) g.items.push(it);
    else groups.push({ items: [it], min: it.v, max: it.v, mean: it.v });
  }
  for (const g of groups) {
    const w = g.items.reduce((n, x) => n + x.w, 0) || 1;
    g.min = g.items[0].v;
    g.max = g.items[g.items.length - 1].v;
    g.mean = g.items.reduce((n, x) => n + x.v * x.w, 0) / w;
  }
  return groups;
}

/** The PRI tolerance between two values, µs: absolute, relative to the larger, or the larger of both (null: unknown). */
export function priTolerance(values: ProfileValues, a: number, b: number): number | null {
  const abs = valueOf(values, "pri_tol_us");
  const rel = valueOf(values, "pri_tol_pct");
  if (abs == null && rel == null) return null;
  return Math.max(abs ?? 0, rel != null ? (rel / 100) * Math.max(a, b) : 0);
}

/** One parameter's values (RF or PW) as the sensor tells them apart, when they change within one emitter. */
function sepValues(values: PlannedValue[], sep: number | null, within: boolean, what: "RF" | "PW", unit: string, findings: Finding[]): PlannedValue[] {
  if (!within || sep == null || values.length < 2) return values;
  const groups = groupWithin(
    values.map((v) => ({ v: mid(v), w: 1, label: range(v.min, hi(v)) })),
    () => sep,
  );
  for (const g of groups.filter((x) => x.items.length > 1))
    findings.push({
      level: "warn",
      kind: "merge",
      text: `${what} ${g.items.map((x) => x.label).join(" and ")} ${unit} are within the ${num(sep)} ${unit} it separates: read as one, ${range(g.min, g.max)} ${unit}.`,
    });
  return groups.map((g) => ({ min: g.min, max: g.max }));
}

/** The sensor's view of an operational mode's (effective) plan. */
export function predict(plan: EffectivePlan, values: ProfileValues): Prediction {
  const findings: Finding[] = [];
  const missing = new Set<ProfileKey>();
  const need = (k: ProfileKey) => {
    const v = valueOf(values, k);
    if (v == null) missing.add(k);
    return v;
  };
  const tolOf = (a: number, b: number) => {
    const t = priTolerance(values, a, b);
    if (t == null) missing.add("pri_tol_us");
    return t;
  };
  const rfWithin = !!plan.behaviour.rf;
  const pwWithin = !!plan.behaviour.pw;
  const rf = sepValues(plan.values.rf ?? [], rfWithin ? need("rf_sep_mhz") : null, rfWithin, "RF", "MHz", findings);
  const pwList = plan.paired ? [] : sepValues(plan.values.pw ?? [], pwWithin ? need("pw_sep_us") : null, pwWithin, "PW", "µs", findings);
  const pwOf = (item: PlannedValue | PlannedStagger) => {
    if (!plan.paired) return pwList;
    const p = pairedPw(item);
    return p ? [p] : [];
  };
  const reports: Report[] = [];
  const priBehaviour = plan.behaviour.pri;
  const pris = plan.values.pri ?? [];

  // Dwell & switch — or PRIs that change group to group: elements, each for its pulses.
  if (pris.length && (plan.dwellSwitch || priBehaviour?.changes === "group")) {
    const minPulses = need("min_pulses");
    const elements = pris.map((v, i) => {
      const pulses = v.dwell_pulses ?? (v.dwell_ms ? (v.dwell_ms * 1000) / mid(v) : null);
      return { v, i, pulses };
    });
    const kept = elements.filter((e) => {
      if (minPulses == null || e.pulses == null || e.pulses + 1e-9 >= minPulses) return true;
      findings.push({
        level: "bad",
        kind: "drop",
        text: `Element ${e.i + 1} (${range(e.v.min, hi(e.v))} µs) has ${num(e.pulses)} pulses — fewer than the ${num(minPulses)} the sensor needs: likely dropped.`,
      });
      return false;
    });
    const unknown = elements.filter((e) => e.pulses == null);
    if (unknown.length && minPulses != null)
      findings.push({
        level: "warn",
        kind: "no_length",
        text: `No dwell length planned for element${unknown.length === 1 ? "" : "s"} ${unknown.map((e) => e.i + 1).join(", ")}: can't tell whether ${unknown.length === 1 ? "it's" : "they're"} long enough.`,
      });
    const groups = groupWithin(
      kept.map((e) => ({ v: mid(e.v), w: e.pulses ?? 1, label: `${e.i + 1}` })),
      tolOf,
    );
    for (const g of groups.filter((x) => x.items.length > 1)) {
      const t = priTolerance(values, g.min, g.max) ?? 0;
      findings.push({
        level: "bad",
        kind: "merge",
        text: `Elements ${g.items.map((x) => x.label).join(" and ")} (${g.items.map((x) => num(x.v)).join(" / ")} µs) are within the ${num(t)} µs PRI tolerance: read as one, ≈${num(g.mean)} µs.`,
      });
    }
    const maxEl = need("max_elements");
    if (maxEl != null && groups.length > maxEl)
      findings.push({ level: "bad", kind: "limit", text: `${groups.length} elements a cycle — more than the ${num(maxEl)} the sensor recovers.` });
    const cycleMs = elements.reduce((n, e) => n + (e.v.dwell_ms ?? (e.pulses != null ? (e.pulses * mid(e.v)) / 1000 : 0)), 0);
    const windowMs = need("window_ms");
    if (windowMs != null && cycleMs > windowMs)
      findings.push({
        level: "warn",
        kind: "window",
        text: `One cycle takes ${num(cycleMs)} ms — longer than the sensor's ${num(windowMs)} ms window: its elements may come as separate emitters.`,
      });
    for (const g of groups) {
      const els = g.items.map((x) => x.label);
      const first = kept.find((e) => `${e.i + 1}` === els[0])!;
      const lo = Math.min(...g.items.map((x) => elements[Number(x.label) - 1].v.min));
      const top = Math.max(...g.items.map((x) => hi(elements[Number(x.label) - 1].v)));
      reports.push({
        label: els.length > 1 ? `Elements ${els.join(" + ")}, merged` : `Element ${els[0]}`,
        pri: { type: "fixed", min: lo, max: top },
        rf,
        pw: pwOf(first.v),
        changed: els.length > 1 ? `${els.length} elements read as one` : undefined,
      });
    }
  } else if (pris.length && priBehaviour?.changes === "pulse") {
    // Pulse to pulse: in sequence it's a stagger of these values; at random, one jittered PRI.
    if (priBehaviour.order === "random") {
      const lo = Math.min(...pris.map((v) => v.min));
      const top = Math.max(...pris.map(hi));
      reports.push({
        label: "PRI changing at random, pulse to pulse",
        pri: { type: "jittered", min: lo, max: top, jitterUs: (top - lo) / 2 },
        rf,
        pw: plan.paired ? pris.flatMap((v) => pwOf(v)) : pwList,
        changed: "seen as one jittered PRI",
      });
    } else {
      staggerReports({ steps: pris.map(mid), pw_steps: plan.paired ? pris.map((v) => v.pw_min ?? NaN).filter((x) => Number.isFinite(x)) : null }, "PRI changing pulse to pulse");
    }
  } else {
    // PRIs used one at a time: each as itself.
    for (const v of pris) reports.push({ label: `PRI ${range(v.min, hi(v))} µs`, pri: { type: "fixed", min: v.min, max: hi(v) }, rf, pw: pwOf(v) });
  }

  for (const st of plan.staggers) staggerReports(st, null);
  for (const j of plan.jittered) jitteredReport(j);

  if (!reports.length && (rf.length || pwList.length)) reports.push({ label: "No PRI planned", pri: null, rf, pw: pwList });

  function staggerReports(st: Pick<PlannedStagger, "steps" | "pw_steps">, label: string | null) {
    const steps = st.steps;
    if (!steps.length) return;
    const counts = new Map<number, number>();
    for (const s of steps) counts.set(s, (counts.get(s) ?? 0) + 1);
    const groups = groupWithin(
      [...counts].map(([v, w]) => ({ v, w, label: num(v) })),
      tolOf,
    );
    const name = label ?? `Stagger ${steps.map(num).join(" / ")} µs`;
    for (const g of groups.filter((x) => x.items.length > 1)) {
      const t = priTolerance(values, g.min, g.max) ?? 0;
      findings.push({
        level: "bad",
        kind: "merge",
        text: `${name}: steps ${g.items.map((x) => x.label).join(" and ")} µs are ${num(g.max - g.min)} µs apart — within the ${num(t)} µs PRI tolerance: read as one, ≈${num(g.mean)} µs.`,
      });
    }
    const maxPos = need("max_positions");
    if (maxPos != null && steps.length > maxPos)
      findings.push({ level: "bad", kind: "limit", text: `${name}: ${steps.length} positions — more than the ${num(maxPos)} the sensor recovers.` });
    const frameUs = steps.reduce((a, b) => a + b, 0);
    const minFrames = valueOf(values, "min_frames");
    const windowMs = valueOf(values, "window_ms");
    if (minFrames != null && windowMs != null && (windowMs * 1000) / frameUs < minFrames)
      findings.push({
        level: "warn",
        kind: "frames",
        text: `${name}: a frame takes ${num(frameUs / 1000)} ms, so only ${num((windowMs * 1000) / frameUs)} fit in the sensor's ${num(windowMs)} ms window — it needs ${num(minFrames)}.`,
      });
    const pw = plan.paired && st.pw_steps?.length ? [{ min: Math.min(...st.pw_steps), max: Math.max(...st.pw_steps) }] : plan.paired ? [] : pwList;
    if (groups.length === 1 && counts.size > 1) {
      const g = groups[0];
      findings.push({ level: "bad", kind: "merge", text: `${name}: every step is within the tolerance — likely seen as one PRI, ${range(g.min, g.max)} µs, not a stagger.` });
      reports.push({ label: name, pri: { type: "jittered", min: g.min, max: g.max, jitterUs: (g.max - g.min) / 2 }, rf, pw, changed: "seen as one PRI" });
      return;
    }
    const byStep = (s: number) => groups.find((g) => s >= g.min - 1e-9 && s <= g.max + 1e-9)!;
    const seen = steps.map((s) => r2(byStep(s).mean));
    const merged = groups.some((g) => g.items.length > 1);
    reports.push({
      label: `${name}, ${steps.length} positions`,
      pri: { type: "stagger", steps: seen },
      rf,
      pw,
      changed: merged ? "close steps read as one" : undefined,
    });
  }

  function jitteredReport(j: PlannedJitteredPri) {
    const m = (j.min + (j.max ?? j.min)) / 2;
    const jHi = Math.max(0, ...j.jitter.map((x) => jitterUs(x, j)[1]));
    const pct = m > 0 ? (jHi / m) * 100 : 0;
    const fixedBelow = need("jitter_fixed_pct");
    const name = `Jittered PRI ${range(j.min, j.max ?? j.min)} µs`;
    if (fixedBelow != null && pct < fixedBelow) {
      findings.push({
        level: "warn",
        kind: "as_fixed",
        text: `${name}: its jitter (±${num(pct)}%) is below the ${num(fixedBelow)}% the sensor calls jitter — likely reported as a fixed PRI.`,
      });
      reports.push({ label: name, pri: { type: "fixed", min: j.min - jHi, max: (j.max ?? j.min) + jHi }, rf, pw: pwList, changed: "seen as a fixed PRI" });
    } else reports.push({ label: name, pri: { type: "jittered", min: j.min, max: j.max ?? j.min, jitterUs: jHi }, rf, pw: pwList });
  }

  return { planned: reports.length > 0, reports, findings, missing: [...missing] };
}

/** A report as combinations to match Modes against — its PRI, each of its RFs, each of its PWs — widened by `acc`
 * (the sensor's accuracy) on each side. */
function reportCombos(r: Report, acc: { rf: number; pri: number; pw: number }): Combination[] {
  const widen = (v: PlannedValue, a: number): PlannedValue => ({ min: v.min - a, max: hi(v) + a });
  let pri: Partial<Combination> = {};
  if (r.pri?.type === "fixed") pri = { pri: widen({ min: r.pri.min, max: r.pri.max }, acc.pri) };
  else if (r.pri?.type === "stagger") pri = { stagger: { steps: r.pri.steps } };
  else if (r.pri?.type === "jittered")
    pri = { jittered: { min: r.pri.min, max: r.pri.max, jitter: [{ min: 0, max: r.pri.jitterUs, unit: "us" }] } as PlannedJitteredPri };
  const rfs: (PlannedValue | undefined)[] = r.rf.length ? r.rf.map((v) => widen(v, acc.rf)) : [undefined];
  const pws: (PlannedValue | undefined)[] = r.pw.length ? r.pw.map((v) => widen(v, acc.pw)) : [undefined];
  return rfs.flatMap((rfv) => pws.map((pwv) => ({ ...pri, ...(rfv ? { rf: rfv } : {}), ...(pwv ? { pw: pwv } : {}) })));
}

export interface ReportVsModes {
  report: Report;
  /** Modes that cover it, the sensor's accuracy to spare. */
  covered: Mode[];
  /** Modes that cover it only as planned — not with the sensor's accuracy around it. */
  tight: Mode[];
}

export interface Comparison {
  reports: ReportVsModes[];
  /** Modes that cover something planned but none of what the sensor will report: they expect what it won't send on. */
  unreachable: Mode[];
}

/** The prediction against the Modes under the operational mode. `tol`: the stagger step tolerance the app matches with. */
export function compareWithModes(plan: EffectivePlan, prediction: Prediction, modes: Mode[], values: ProfileValues, tol: number): Comparison {
  const acc = { rf: valueOf(values, "rf_acc_mhz") ?? 0, pri: valueOf(values, "pri_acc_us") ?? 0, pw: valueOf(values, "pw_acc_us") ?? 0 };
  const none = { rf: 0, pri: 0, pw: 0 };
  const reports = prediction.reports.map((report) => {
    const widened = reportCombos(report, acc);
    const nominal = reportCombos(report, none);
    const covered = modes.filter((m) => widened.some((c) => coversAll(m, c, tol)));
    const tight = modes.filter((m) => !covered.includes(m) && nominal.some((c) => coversAll(m, c, tol)));
    return { report, covered, tight };
  });
  const planned = combinations(plan);
  const reached = new Set(reports.flatMap((r) => [...r.covered, ...r.tight]).map((m) => m.id));
  const unreachable = modes.filter((m) => !reached.has(m.id) && planned.some((c) => coversAll(m, c, tol)));
  return { reports, unreachable };
}
