import type { InterceptEntry, Mode } from "../../types/domain";

/** What matching needs from an entry — a saved one, or one still being
 * put together (the CSV import's preview). */
export type MatchableEntry = Pick<InterceptEntry, "pri_type" | "rf_mean_mhz" | "pri_mean_us" | "pw_mean_us" | "stagger_values"> & {
  /** Fixed only: the jitter measured, µs (compared only when asked to). */
  jitter_mean_us?: number | null;
};

/** One of the three parameters an entry is matched on (jitter, when
 * checked, is part of its PRI). */
export type MatchParam = "RF" | "PRI" | "PW";

/** Further checks, on top of RF, PRI (a stagger's frame time) and PW:
 * a fixed PRI's jitter against the Mode's jitter range, and a stagger's
 * steps against the Mode's, in order. The test run's re-check asks for both. */
export interface MatchChecks {
  jitter?: boolean;
  sequence?: boolean;
  /** A stagger by the Mode's PRI range matching, as the sensor matches it:
   * on — its frame time only (± the frame-time delta); off — its steps (the
   * same number, in order, each within the step tolerance), the frame time
   * only when no steps were logged. */
  rangeMatching?: boolean;
  /** Each stagger step's ± buffer, µs (the admin's Mode default; 1 µs). */
  stepDelta?: number;
  /** How close one value off must be to count as a near miss, % of the
   * bound it misses — the admin's near-miss limit unless given. */
  nearPct?: number;
}

/** The near-miss limit when none is given: the admin's (5% until it loads). */
let defaultNearPct = 5;
/** Set from the admin's Mode defaults once they load (NearMissLimitSync). */
export function setNearMissPct(pct: number) {
  if (Number.isFinite(pct) && pct >= 0) defaultNearPct = pct;
}

/** How far a miss is off, as a % of the Mode's bound it misses (of the
 * range's width when that's larger; for jitter, of 1 µs at least) — the
 * server's intercept_match_service.near_distance_pct. A stagger's step count
 * or order isn't a distance: 0. */
export function nearDistancePct(miss: ParamMiss): number {
  if (miss.positions || miss.sequence) return 0;
  const above = miss.value > miss.max;
  const bound = above ? miss.max : miss.min;
  const d = Math.abs(above ? miss.value - miss.max : miss.min - miss.value);
  return (d / Math.max(Math.abs(bound), miss.max - miss.min, miss.label === "Jitter" ? 1 : 1e-9)) * 100;
}

/** A stagger step's ± buffer when none is given: 1 µs. */
export const STEP_DELTA_US = 1;

/** What a test run's logged values are checked with against the Modes:
 * jitter, and a stagger by its Mode's PRI range matching. */
export const TEST_CHECKS: MatchChecks = { jitter: true, sequence: true, rangeMatching: true };

export interface ParamMiss {
  param: MatchParam;
  /** What the entry measured (the frame time, for a stagger entry's PRI). */
  value: number;
  min: number;
  max: number;
  unit: string;
  /** How to name it — "Frame time" for a stagger entry's PRI. */
  label: string;
  /** Set when the entry's stagger has a different number of positions than
   * the Mode's — the frame time alone can't say that. */
  positions?: { entry: number; mode: number };
  /** Set when the steps (same number of them) aren't the Mode's in the same
   * order, each within ± tol µs — starting anywhere, as a train repeats. */
  sequence?: { entry: number[]; mode: number[]; tol: number };
}

export interface ModeMatch {
  mode: Mode;
  /** Empty for a full match. */
  misses: ParamMiss[];
}

export type EntryMatchStatus = "match" | "near" | "none";

export interface EntryMatch {
  status: EntryMatchStatus;
  /** Modes the entry falls inside on RF, PRI and PW. */
  matches: Mode[];
  /** Modes it misses on exactly one value (RF, PRI or frame time, jitter,
   * PW, or a stagger's steps), close by (within the near-miss limit of the
   * bound) — only listed when nothing matches fully, and never for CW
   * (compared on RF alone, so "one off" would be every CW Mode). */
  near: ModeMatch[];
}

function range(min: number | null | undefined, max: number | null | undefined) {
  return min == null || max == null ? null : { min, max };
}

function check(param: MatchParam, value: number | null, r: { min: number; max: number } | null, unit: string): ParamMiss | null {
  if (value == null || r == null || (value >= r.min && value <= r.max)) return null;
  return { param, value, min: r.min, max: r.max, unit, label: param };
}

/** How far a measured step may be from the Mode's: the step buffer (± 1 µs
 * unless the admin set another) — each step on its own, not the frame-time delta. */
function stepTolerance(checks: MatchChecks): number {
  return checks.stepDelta ?? STEP_DELTA_US;
}

/** The same steps in the same order, starting at any of them (a train repeats). */
export function sameSequence(steps: number[], modeSteps: number[], tol: (step: number) => number): boolean {
  const n = modeSteps.length;
  if (steps.length !== n) return false;
  for (let r = 0; r < n; r++) {
    if (steps.every((v, i) => Math.abs(v - modeSteps[(i + r) % n]) <= tol(modeSteps[(i + r) % n]))) return true;
  }
  return false;
}

/** A stagger Mode's frame time as the sensor matches it: its engineered min–max (with the frame delta), else its frame time. */
export function frameWindow(line: NonNullable<Mode["line"]>) {
  return (
    range(line.engineered_frame_time_min_us, line.engineered_frame_time_max_us) ??
    (line.frame_time_us != null ? { min: line.frame_time_us, max: line.frame_time_us } : null)
  );
}

/** A stagger against a stagger Mode the way the Mode is matched: PRI range
 * matching on — the frame time alone; off — the steps. */
function staggerByRangeMatching(entry: MatchableEntry, line: NonNullable<Mode["line"]>, checks: MatchChecks): ParamMiss | null {
  const frameTime = frameWindow(line);
  const frameMiss = () => {
    const miss = check("PRI", entry.pri_mean_us, frameTime, "µs");
    return miss && { ...miss, label: "Frame time" };
  };
  if (line.pri_range_matching) return frameMiss();
  const steps = entry.stagger_values ?? [];
  const modeSteps = line.pri_stagger_values_us ?? [];
  // Only a frame time logged (or a Mode with no steps): that's all there is to go on.
  if (steps.length === 0 || modeSteps.length === 0) return frameMiss();
  const base: ParamMiss = {
    param: "PRI",
    value: entry.pri_mean_us ?? 0,
    min: frameTime?.min ?? 0,
    max: frameTime?.max ?? 0,
    unit: "µs",
    label: "Steps",
  };
  if (steps.length !== modeSteps.length) return { ...base, positions: { entry: steps.length, mode: modeSteps.length } };
  const tol = () => stepTolerance(checks);
  if (sameSequence(steps, modeSteps, tol)) return null;
  return { ...base, sequence: { entry: steps, mode: modeSteps, tol: tol() } };
}

/** How one entry compares with one Mode: which of RF, PRI and PW fall
 * outside the Mode's engineered range (the range the system recognises —
 * the plain min/max when a Mode has no deltas). Null when they can't be
 * compared at all: a different PRI type, or a Mode with no values yet.
 * Unless `checks` asks for them, jitter isn't compared, and a stagger is
 * compared on its frame time and number of steps only (with
 * `rangeMatching`, on what its Mode's PRI range matching says instead). A CW entry is
 * compared on RF only — it has no pulses. */
export function compareEntryToMode(entry: MatchableEntry, mode: Mode, checks: MatchChecks = {}): ParamMiss[] | null {
  const line = mode.line;
  if (!line || mode.pri_type !== entry.pri_type) return null;

  const misses: (ParamMiss | null)[] = [
    check(
      "RF",
      entry.rf_mean_mhz,
      range(line.engineered_rf_min_mhz ?? line.rf_min_mhz, line.engineered_rf_max_mhz ?? line.rf_max_mhz),
      "MHz",
    ),
  ];
  if (entry.pri_type === "cw") return misses.filter((m): m is ParamMiss => m != null);

  if (entry.pri_type === "stagger" && checks.rangeMatching) {
    misses.push(staggerByRangeMatching(entry, line, checks));
  } else if (entry.pri_type === "stagger") {
    const frameTime =
      range(line.engineered_frame_time_min_us, line.engineered_frame_time_max_us) ??
      (line.frame_time_us != null ? { min: line.frame_time_us, max: line.frame_time_us } : null);
    // The frame time and the steps are two values: each off counts on its own.
    const frame = check("PRI", entry.pri_mean_us, frameTime, "µs");
    misses.push(frame && { ...frame, label: "Frame time" });
    const stepsMiss: ParamMiss = {
      param: "PRI",
      value: entry.pri_mean_us ?? 0,
      min: frameTime?.min ?? 0,
      max: frameTime?.max ?? 0,
      unit: "µs",
      label: "Steps",
    };
    const steps = entry.stagger_values ?? [];
    const modeSteps = line.pri_stagger_values_us ?? [];
    if (steps.length > 0 && modeSteps.length > 0 && steps.length !== modeSteps.length) {
      misses.push({ ...stepsMiss, positions: { entry: steps.length, mode: modeSteps.length } });
    } else if (checks.sequence && steps.length > 0 && steps.length === modeSteps.length) {
      // The steps themselves, in order, when there's the same number of them.
      const tol = () => stepTolerance(checks);
      if (!sameSequence(steps, modeSteps, tol)) misses.push({ ...stepsMiss, sequence: { entry: steps, mode: modeSteps, tol: tol() } });
    }
  } else {
    misses.push(
      check(
        "PRI",
        entry.pri_mean_us,
        range(line.engineered_pri_min_us ?? line.pri_min_us, line.engineered_pri_max_us ?? line.pri_max_us),
        "µs",
      ),
    );
    // The jitter measured against the Mode's jitter range.
    if (checks.jitter && entry.pri_type === "fixed" && entry.jitter_mean_us != null) {
      // With its ± delta (never below 0), as the sensor matches it.
      const j = range(line.engineered_jitter_min_us ?? line.jitter_min_us, line.engineered_jitter_max_us ?? line.jitter_max_us);
      if (j && (entry.jitter_mean_us < j.min - 1e-9 || entry.jitter_mean_us > j.max + 1e-9)) {
        misses.push({ param: "PRI", value: entry.jitter_mean_us, min: j.min, max: j.max, unit: "µs", label: "Jitter" });
      }
    }
  }

  misses.push(
    check(
      "PW",
      entry.pw_mean_us,
      range(line.engineered_pw_min_us ?? line.pw_min_us, line.engineered_pw_max_us ?? line.pw_max_us),
      "µs",
    ),
  );
  return misses.filter((m): m is ParamMiss => m != null);
}

/** Which of the Emitter's Modes an entry falls in — the question an
 * Intercept answers: is this a Mode we already have? */
export function matchEntry(entry: MatchableEntry, modes: Mode[], checks: MatchChecks = {}): EntryMatch {
  const matches: Mode[] = [];
  const near: ModeMatch[] = [];
  const limit = checks.nearPct ?? defaultNearPct;
  for (const mode of modes) {
    const misses = compareEntryToMode(entry, mode, checks);
    if (misses == null) continue;
    if (misses.length === 0) matches.push(mode);
    // Near: exactly one value off — RF, PRI (or frame time), jitter, PW, or a
    // stagger's steps each count on their own, so a PRI and its jitter both
    // off is two, not one. And only when close: 500 MHz away isn't "nearly".
    else if (misses.length === 1 && entry.pri_type !== "cw" && nearDistancePct(misses[0]) <= limit + 1e-9) near.push({ mode, misses });
  }
  if (matches.length > 0) return { status: "match", matches, near: [] };
  return { status: near.length > 0 ? "near" : "none", matches, near };
}

const steps = (v: number[]) => v.map((x) => Number(x.toPrecision(10))).join(", ");

/** A number as it reads: no floating-point tail (1.6500000000000001 → 1.65). */
const num = (x: number) => Number(x.toPrecision(10));

/** How far off a miss is, relative to the Mode's range (its width, or 1% of
 * the value for a single value) — to list the closest Modes first. A
 * stagger's step count or order counts as one full range off. */
export function missCloseness(miss: ParamMiss): number {
  if (miss.positions || miss.sequence) return 1;
  const d = miss.value > miss.max ? miss.value - miss.max : miss.min - miss.value;
  return Math.abs(d) / Math.max(miss.max - miss.min, Math.abs(miss.value) * 0.01, 1e-9);
}

/** A miss in a few words, e.g. "PW 0.15 µs above" — the full text is describeMiss. */
export function shortMiss(miss: ParamMiss): string {
  if (miss.positions) return `${miss.positions.entry} steps, Mode has ${miss.positions.mode}`;
  if (miss.sequence) return "Steps differ";
  return `${miss.label} ${missDistance(miss)}`;
}

/** How far a value is outside a range, e.g. "4 above" (rounded to read). */
export function missDistance(miss: ParamMiss): string {
  const d = miss.value > miss.max ? miss.value - miss.max : miss.min - miss.value;
  return `${Number(Math.abs(d).toPrecision(3))} ${miss.unit} ${miss.value > miss.max ? "above" : "below"}`;
}

/** e.g. "RF 9244 MHz — 4 MHz above the Mode's 9060–9240". */
export function describeMiss(miss: ParamMiss): string {
  if (miss.positions) {
    return `${miss.positions.entry}-position stagger — Mode has ${miss.positions.mode}`;
  }
  if (miss.sequence) {
    const { entry, mode, tol } = miss.sequence;
    // The same steps in another order, or steps the Mode doesn't have.
    const reordered = sameSequence([...entry].sort((a, b) => a - b), [...mode].sort((a, b) => a - b), () => tol);
    return `Steps ${steps(entry)} µs — Mode has ${steps(mode)} (± ${Number(tol.toPrecision(3))})${reordered ? ", not in this order" : ""}`;
  }
  return `${miss.label} ${num(miss.value)} ${miss.unit} — ${missDistance(miss)} the Mode's ${num(miss.min)}–${num(miss.max)}`;
}

export function countMatches(entries: MatchableEntry[], modes: Mode[]) {
  const counts = { match: 0, near: 0, none: 0 };
  for (const e of entries) counts[matchEntry(e, modes).status] += 1;
  return counts;
}
