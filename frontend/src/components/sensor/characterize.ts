/** Characterization tests: what each kind varies and what "right" means, the test cases to play (one variable stepped,
 * each step repeated), the sensor's results as a curve — how often it got it right at each step, with a 90% interval —
 * and the thresholds read off it: the step where it's right 90% of the time (reliable) and 50% (a coin flip). Accuracy
 * tests give bias, the 95% error and the worst. Each kind says which profile value it measures. Pure. */
import type { ProfileKey } from "./profile";

export type TestKind =
  | "rf_sep"
  | "pw_sep"
  | "pri_sep"
  | "stagger_gap"
  | "stagger_positions"
  | "ds_pulses"
  | "ds_gap"
  | "ds_elements"
  | "jitter_fixed"
  | "rf_acc"
  | "pri_acc"
  | "pw_acc";

export interface TestSetup {
  /** The base signal: RF (MHz), PRI (µs), PW (µs); a stagger's steps; a dwell & switch's pulses per element. */
  base: { rf_mhz?: number; pri_us?: number; pw_us?: number; steps?: number[]; pulses?: number; spacing_pct?: number };
  /** The values stepped through. */
  steps: number[];
  /** Times each step is played. */
  repeats: number;
  /** For PRI differences: in µs, or % of the PRI. */
  unit?: "us" | "pct";
}

export interface StepResult {
  trials: number;
  ok: number;
  /** Accuracy tests: what it reported, each time. */
  reported: number[];
}

export interface CharacterizationTest {
  id: string;
  name: string;
  profile_id: string | null;
  kind: TestKind;
  setup: TestSetup;
  results: StepResult[];
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface KindInfo {
  kind: TestKind;
  label: string;
  /** What's stepped, and in what. */
  varies: string;
  unit: string;
  /** What counts as right, each trial. */
  ok: string;
  /** "up": the larger the step, the easier (separation); "down": the larger, the harder (positions, elements); "acc": accuracy. */
  direction: "up" | "down" | "acc";
  /** The profile value it measures (PRI ones by the unit chosen). */
  sets: ProfileKey | ((unit: "us" | "pct") => ProfileKey);
  /** Two signals at once. */
  pair: boolean;
  /** Its unit can be µs or %. */
  relative?: boolean;
  defaults: TestSetup;
  /** How the cases are made, in a line. */
  how: string;
}

export const KINDS: KindInfo[] = [
  {
    kind: "pri_sep",
    label: "PRI separation (two emitters)",
    varies: "PRI difference between two emitters",
    unit: "µs",
    ok: "two emitters reported, each with its PRI",
    direction: "up",
    sets: (u) => (u === "pct" ? "pri_tol_pct" : "pri_tol_us"),
    pair: true,
    relative: true,
    defaults: { base: { rf_mhz: 9400, pri_us: 1000, pw_us: 1 }, steps: [1, 2, 3, 5, 8, 12, 20], repeats: 10, unit: "us" },
    how: "Two fixed-PRI signals on the same RF and PW; B's PRI is A's plus the step.",
  },
  {
    kind: "stagger_gap",
    label: "Stagger step gap",
    varies: "gap between two stagger steps",
    unit: "µs",
    ok: "every position reported with its own value",
    direction: "up",
    sets: (u) => (u === "pct" ? "pri_tol_pct" : "pri_tol_us"),
    pair: false,
    relative: true,
    defaults: { base: { rf_mhz: 9400, pw_us: 1, steps: [100, 100, 140] }, steps: [0.5, 1, 2, 3, 5, 8], repeats: 10, unit: "us" },
    how: "One stagger; its second step is its first plus the step, the others as given. Repeat at a short and a long PRI to tell an absolute tolerance from a relative one.",
  },
  {
    kind: "ds_gap",
    label: "Dwell & switch element gap",
    varies: "PRI gap between two elements",
    unit: "µs",
    ok: "both elements reported",
    direction: "up",
    sets: (u) => (u === "pct" ? "pri_tol_pct" : "pri_tol_us"),
    pair: false,
    relative: true,
    defaults: { base: { rf_mhz: 9400, pri_us: 1000, pw_us: 1, pulses: 32 }, steps: [1, 2, 3, 5, 8, 12, 20], repeats: 10, unit: "us" },
    how: "A dwell & switch of two elements, plenty of pulses each; the second element's PRI is the first's plus the step.",
  },
  {
    kind: "ds_pulses",
    label: "Dwell & switch pulses per element",
    varies: "pulses in the element tested",
    unit: "pulses",
    ok: "that element reported",
    direction: "up",
    sets: "min_pulses",
    pair: false,
    defaults: { base: { rf_mhz: 9400, pri_us: 1000, pw_us: 1, pulses: 32, spacing_pct: 20 }, steps: [2, 3, 4, 6, 8, 12, 16, 32], repeats: 10 },
    how: "A dwell & switch of three elements 20% apart in PRI; the middle one has the step's pulses, the others plenty.",
  },
  {
    kind: "stagger_positions",
    label: "Stagger positions",
    varies: "positions per frame",
    unit: "positions",
    ok: "every position reported",
    direction: "down",
    sets: "max_positions",
    pair: false,
    defaults: { base: { rf_mhz: 9400, pri_us: 1000, pw_us: 1, spacing_pct: 10 }, steps: [2, 3, 4, 6, 8, 12, 16], repeats: 10 },
    how: "A stagger of that many positions, each 10% apart in PRI (well separated).",
  },
  {
    kind: "ds_elements",
    label: "Dwell & switch elements",
    varies: "elements per cycle",
    unit: "elements",
    ok: "every element reported",
    direction: "down",
    sets: "max_elements",
    pair: false,
    defaults: { base: { rf_mhz: 9400, pri_us: 1000, pw_us: 1, pulses: 32, spacing_pct: 20 }, steps: [2, 3, 4, 6, 8, 12], repeats: 10 },
    how: "A dwell & switch of that many elements, 20% apart in PRI, plenty of pulses each.",
  },
  {
    kind: "jitter_fixed",
    label: "Jitter read as jitter",
    varies: "jitter, ± % of the PRI",
    unit: "%",
    ok: "reported as a jittered PRI (not fixed)",
    direction: "up",
    sets: "jitter_fixed_pct",
    pair: false,
    defaults: { base: { rf_mhz: 9400, pri_us: 1000, pw_us: 1 }, steps: [0.25, 0.5, 1, 2, 3, 5, 10], repeats: 10 },
    how: "One PRI with random jitter of ± the step.",
  },
  {
    kind: "rf_sep",
    label: "RF separation (two emitters)",
    varies: "RF difference between two emitters",
    unit: "MHz",
    ok: "two emitters reported",
    direction: "up",
    sets: "rf_sep_mhz",
    pair: true,
    defaults: { base: { rf_mhz: 9400, pri_us: 1000, pw_us: 1 }, steps: [0.5, 1, 2, 5, 10, 20], repeats: 10 },
    how: "Two signals, same PRI and PW; B's RF is A's plus the step.",
  },
  {
    kind: "pw_sep",
    label: "PW separation (two emitters)",
    varies: "PW difference between two emitters",
    unit: "µs",
    ok: "two emitters reported",
    direction: "up",
    sets: "pw_sep_us",
    pair: true,
    defaults: { base: { rf_mhz: 9400, pri_us: 1000, pw_us: 1 }, steps: [0.05, 0.1, 0.2, 0.5, 1, 2], repeats: 10 },
    how: "Two signals, same RF and PRI; B's PW is A's plus the step.",
  },
  {
    kind: "rf_acc",
    label: "RF accuracy",
    varies: "true RF",
    unit: "MHz",
    ok: "",
    direction: "acc",
    sets: "rf_acc_mhz",
    pair: false,
    defaults: { base: { pri_us: 1000, pw_us: 1 }, steps: [2000, 6000, 9400, 15000], repeats: 20 },
    how: "One signal at each true RF; note what the sensor reports each time.",
  },
  {
    kind: "pri_acc",
    label: "PRI accuracy",
    varies: "true PRI",
    unit: "µs",
    ok: "",
    direction: "acc",
    sets: "pri_acc_us",
    pair: false,
    defaults: { base: { rf_mhz: 9400, pw_us: 1 }, steps: [50, 200, 1000, 4000], repeats: 20 },
    how: "One signal at each true PRI; note what the sensor reports each time.",
  },
  {
    kind: "pw_acc",
    label: "PW accuracy",
    varies: "true PW",
    unit: "µs",
    ok: "",
    direction: "acc",
    sets: "pw_acc_us",
    pair: false,
    defaults: { base: { rf_mhz: 9400, pri_us: 1000 }, steps: [0.1, 0.5, 1, 5, 20], repeats: 20 },
    how: "One signal at each true PW; note what the sensor reports each time.",
  },
];

export const kindInfo = (k: TestKind) => KINDS.find((x) => x.kind === k)!;
export const unitOf = (t: Pick<CharacterizationTest, "kind" | "setup">) => {
  const k = kindInfo(t.kind);
  return k.relative && t.setup.unit === "pct" ? "%" : k.unit;
};
export const profileKeyOf = (t: Pick<CharacterizationTest, "kind" | "setup">): ProfileKey => {
  const s = kindInfo(t.kind).sets;
  return typeof s === "function" ? s(t.setup.unit === "pct" ? "pct" : "us") : s;
};

const r = (v: number) => Math.round(v * 1000) / 1000;
const pad = (n: number, w: number) => String(n).padStart(w, "0");

/** One signal of a case, as the simulator plays it. */
export interface CaseSignal {
  signal: "A" | "B";
  rf_mhz: number | null;
  pri_us: number | null;
  /** A stagger's steps, or a dwell & switch's element PRIs. */
  pri_steps_us: number[] | null;
  /** A dwell & switch's pulses per element. */
  pulses: number[] | null;
  pw_us: number | null;
  jitter_pct: number | null;
}

export interface TestCase {
  /** "S03-R07": step 3, repeat 7. */
  id: string;
  step: number;
  value: number;
  repeat: number;
  signals: CaseSignal[];
}

/** The signals one step plays. */
export function signalsAt(kind: TestKind, setup: TestSetup, value: number): CaseSignal[] {
  const b = setup.base;
  const base: CaseSignal = { signal: "A", rf_mhz: b.rf_mhz ?? null, pri_us: b.pri_us ?? null, pri_steps_us: null, pulses: null, pw_us: b.pw_us ?? null, jitter_pct: null };
  const delta = (from: number) => (setup.unit === "pct" ? (from * value) / 100 : value);
  const spacing = (b.spacing_pct ?? 20) / 100;
  switch (kind) {
    case "pri_sep":
      return [base, { ...base, signal: "B", pri_us: r((b.pri_us ?? 0) + delta(b.pri_us ?? 0)) }];
    case "rf_sep":
      return [base, { ...base, signal: "B", rf_mhz: r((b.rf_mhz ?? 0) + value) }];
    case "pw_sep":
      return [base, { ...base, signal: "B", pw_us: r((b.pw_us ?? 0) + value) }];
    case "stagger_gap": {
      const steps = [...(b.steps ?? [100, 100, 140])];
      if (steps.length >= 2) steps[1] = r(steps[0] + delta(steps[0]));
      return [{ ...base, pri_us: null, pri_steps_us: steps }];
    }
    case "ds_gap": {
      const p = b.pri_us ?? 1000;
      return [{ ...base, pri_us: null, pri_steps_us: [p, r(p + delta(p))], pulses: [b.pulses ?? 32, b.pulses ?? 32] }];
    }
    case "ds_pulses": {
      const p = b.pri_us ?? 1000;
      return [{ ...base, pri_us: null, pri_steps_us: [p, r(p * (1 + spacing)), r(p * (1 + 2 * spacing))], pulses: [b.pulses ?? 32, value, b.pulses ?? 32] }];
    }
    case "stagger_positions": {
      const p = b.pri_us ?? 1000;
      return [{ ...base, pri_us: null, pri_steps_us: Array.from({ length: Math.round(value) }, (_, k) => r(p * (1 + k * spacing))) }];
    }
    case "ds_elements": {
      const p = b.pri_us ?? 1000;
      const n = Math.round(value);
      return [{ ...base, pri_us: null, pri_steps_us: Array.from({ length: n }, (_, k) => r(p * (1 + k * spacing))), pulses: Array.from({ length: n }, () => b.pulses ?? 32) }];
    }
    case "jitter_fixed":
      return [{ ...base, jitter_pct: value }];
    case "rf_acc":
      return [{ ...base, rf_mhz: value }];
    case "pri_acc":
      return [{ ...base, pri_us: value }];
    case "pw_acc":
      return [{ ...base, pw_us: value }];
  }
}

/** Every case: each step, each repeat. */
export function testCases(kind: TestKind, setup: TestSetup): TestCase[] {
  const w = Math.max(2, String(setup.steps.length).length);
  const wr = Math.max(2, String(setup.repeats).length);
  return setup.steps.flatMap((value, i) =>
    Array.from({ length: Math.max(1, setup.repeats) }, (_, k) => ({
      id: `S${pad(i + 1, w)}-R${pad(k + 1, wr)}`,
      step: i + 1,
      value,
      repeat: k + 1,
      signals: signalsAt(kind, setup, value),
    })),
  );
}

const csvCell = (v: unknown) => {
  const s = v == null ? "" : Array.isArray(v) ? v.join("/") : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** The cases as CSV, a row per signal: what the simulator plays — and empty result columns to fill in. */
export function casesCsv(kind: TestKind, setup: TestSetup): string {
  const head = ["case", "step", "value", "repeat", "signal", "rf_mhz", "pri_us", "pri_steps_us", "pulses", "pw_us", "jitter_pct", "ok", "reported"];
  const rows = testCases(kind, setup).flatMap((c) =>
    c.signals.map((s) =>
      [c.id, c.step, c.value, c.repeat, s.signal, s.rf_mhz, s.pri_us, s.pri_steps_us, s.pulses, s.pw_us, s.jitter_pct, "", ""].map(csvCell).join(","),
    ),
  );
  return [head.join(","), ...rows].join("\n") + "\n";
}

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === "," || ch === ";" || ch === "\t") {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out.map((x) => x.trim());
}

const OK_WORDS = new Set(["1", "y", "yes", "true", "ok", "pass", "passed", "separated", "two", "correct", "right", "jittered"]);
const NOT_WORDS = new Set(["0", "n", "no", "false", "fail", "failed", "merged", "one", "dropped", "wrong", "missed", "fixed"]);

/** Results from a CSV: a "case" column (S03-R07) — or "step" and "repeat" — with "ok" (1/0, yes/no, separated/merged…)
 * and, for accuracy tests, "reported" (the value it gave). Rows without either are left out; a case given twice counts
 * once (its last row). Returns the results per step, and what it couldn't read. */
export function parseResultsCsv(text: string, setup: TestSetup): { results: StepResult[]; read: number; problems: string[] } {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const problems: string[] = [];
  if (!lines.length) return { results: [], read: 0, problems: ["The file is empty."] };
  const head = splitCsvLine(lines[0]).map((h) => h.toLowerCase());
  const col = (n: string) => head.indexOf(n);
  const ci = col("case");
  const si = col("step");
  const ri = col("repeat");
  const oi = col("ok");
  const vi = col("reported");
  if (ci < 0 && si < 0) return { results: [], read: 0, problems: ['No "case" column (or "step").'] };
  if (oi < 0 && vi < 0) return { results: [], read: 0, problems: ['No "ok" or "reported" column.'] };
  const seen = new Map<string, { step: number; ok: boolean | null; reported: number | null }>();
  lines.slice(1).forEach((line, n) => {
    const cells = splitCsvLine(line);
    let step: number;
    let key: string;
    if (ci >= 0 && cells[ci]) {
      const m = /^S(\d+)(?:-R(\d+))?$/i.exec(cells[ci]);
      if (!m) return void problems.push(`Line ${n + 2}: case "${cells[ci]}" isn't like S03-R07.`);
      step = Number(m[1]);
      key = cells[ci].toUpperCase();
    } else {
      step = Number(cells[si]);
      key = `${step}:${cells[ri] ?? n}`;
    }
    if (!(step >= 1 && step <= setup.steps.length)) return void problems.push(`Line ${n + 2}: step ${step} isn't one of the ${setup.steps.length}.`);
    const okText = oi >= 0 ? (cells[oi] ?? "").toLowerCase() : "";
    const ok = OK_WORDS.has(okText) ? true : NOT_WORDS.has(okText) ? false : null;
    const rep = vi >= 0 && cells[vi] !== "" && cells[vi] != null ? Number(cells[vi].replace(",", ".")) : null;
    if (ok == null && (rep == null || !Number.isFinite(rep))) return; // a signal B row, or not filled in
    const prev = seen.get(key);
    seen.set(key, { step, ok: ok ?? prev?.ok ?? null, reported: rep != null && Number.isFinite(rep) ? rep : (prev?.reported ?? null) });
  });
  const results: StepResult[] = setup.steps.map(() => ({ trials: 0, ok: 0, reported: [] }));
  for (const x of seen.values()) {
    const s = results[x.step - 1];
    if (x.ok != null) {
      s.trials++;
      if (x.ok) s.ok++;
    }
    if (x.reported != null) s.reported.push(x.reported);
  }
  return { results, read: seen.size, problems };
}

/** A 90% interval for a share right of `n` trials (Wilson's). */
export function wilson90(ok: number, n: number): [number, number] {
  if (n <= 0) return [0, 1];
  const z = 1.6449;
  const p = ok / n;
  const den = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / den;
  const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / den;
  return [Math.max(0, c - h), Math.min(1, c + h)];
}

export interface CurvePoint {
  value: number;
  trials: number;
  ok: number;
  share: number;
  interval: [number, number];
}

export interface Analysis {
  points: CurvePoint[];
  /** The step value where it's right 90% of the time (interpolated between steps); null: never there, or always. */
  reliable: number | null;
  /** …and 50%. */
  coinFlip: number | null;
  /** In words, when the curve doesn't cross. */
  note: string | null;
  /** The value to put in the profile, and why. */
  suggest: { key: ProfileKey; value: number; why: string } | null;
}

/** Where the curve crosses `level`, going in the test's direction. */
function crossing(points: CurvePoint[], level: number, dir: "up" | "down"): number | null {
  const pts = dir === "up" ? points : [...points].reverse();
  for (let i = 0; i < pts.length; i++) {
    if (pts[i].share >= level - 1e-9) {
      // "up": the first step at or above it from below — and every step after it stays at or above it.
      if (!pts.slice(i).every((p) => p.share >= level - 1e-9) && dir === "up") continue;
      if (i === 0) return pts[0].value;
      const a = pts[i - 1];
      const b = pts[i];
      const t = (level - a.share) / (b.share - a.share || 1);
      return a.value + t * (b.value - a.value);
    }
  }
  return null;
}

export function analyse(test: Pick<CharacterizationTest, "kind" | "setup" | "results">): Analysis {
  const info = kindInfo(test.kind);
  const unit = unitOf(test);
  const key = profileKeyOf(test);
  const points: CurvePoint[] = test.setup.steps
    .map((value, i) => {
      const res = test.results[i] ?? { trials: 0, ok: 0, reported: [] };
      return { value, trials: res.trials, ok: res.ok, share: res.trials ? res.ok / res.trials : 0, interval: wilson90(res.ok, res.trials) };
    })
    .filter((p) => p.trials > 0)
    .sort((a, b) => a.value - b.value);
  if (info.direction === "acc") return { points: [], reliable: null, coinFlip: null, note: null, suggest: null };
  if (!points.length) return { points, reliable: null, coinFlip: null, note: "No results yet.", suggest: null };
  if (info.direction === "up") {
    const reliable = crossing(points, 0.9, "up");
    const coinFlip = crossing(points, 0.5, "up");
    const note =
      reliable == null
        ? `Never right 90% of the time up to ${points[points.length - 1].value} ${unit}: try larger steps.`
        : reliable <= points[0].value && points[0].share >= 0.9
          ? `Right 90% of the time already at the smallest step (${points[0].value} ${unit}): try smaller steps.`
          : null;
    return {
      points,
      reliable,
      coinFlip,
      note,
      suggest: reliable != null ? { key, value: Math.round(reliable * 1000) / 1000, why: `Right 90% of the time from ${Math.round(reliable * 1000) / 1000} ${unit} (${info.varies}).` } : null,
    };
  }
  // "down": right while small; the largest step still right 90% of the time.
  const ok90 = points.filter((p) => p.share >= 0.9 - 1e-9);
  const lastOk = [...points].reverse().find((p, i, arr) => p.share >= 0.9 - 1e-9 && arr.slice(i).every((q) => q.share >= 0.9 - 1e-9)) ?? null;
  const half = points.filter((p) => p.share >= 0.5 - 1e-9);
  return {
    points,
    reliable: lastOk?.value ?? null,
    coinFlip: half.length ? half[half.length - 1].value : null,
    note: !ok90.length ? `Not right 90% of the time even at ${points[0].value} ${unit}.` : points.every((p) => p.share >= 0.9) ? `Right 90% of the time up to ${points[points.length - 1].value} ${unit}: try more.` : null,
    suggest: lastOk ? { key, value: lastOk.value, why: `Right 90% of the time up to ${lastOk.value} ${unit} (${info.varies}).` } : null,
  };
}

export interface AccuracyRow {
  truth: number;
  n: number;
  /** Mean error (reported − truth). */
  bias: number;
  /** 95% of errors (absolute) within this. */
  p95: number;
  worst: number;
}

/** An accuracy test: each true value's bias, 95% error and worst — instead of only a mean. */
export function accuracy(test: Pick<CharacterizationTest, "setup" | "results">): { rows: AccuracyRow[]; p95: number | null; worst: number | null } {
  const rows = test.setup.steps
    .map((truth, i) => {
      const rep = test.results[i]?.reported ?? [];
      if (!rep.length) return null;
      const err = rep.map((x) => x - truth);
      const abs = err.map(Math.abs).sort((a, b) => a - b);
      return {
        truth,
        n: rep.length,
        bias: err.reduce((a, b) => a + b, 0) / rep.length,
        p95: abs[Math.min(abs.length - 1, Math.ceil(0.95 * abs.length) - 1)],
        worst: abs[abs.length - 1],
      };
    })
    .filter((x): x is AccuracyRow => !!x);
  return { rows, p95: rows.length ? Math.max(...rows.map((x) => x.p95)) : null, worst: rows.length ? Math.max(...rows.map((x) => x.worst)) : null };
}
