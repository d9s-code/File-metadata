/** Builds a dwell strategy from scratch for the Modes chosen: bands to reach
 * every one, collects long enough to hold their frames, and dwell times (each a
 * whole number of its collects) tuned against the planner's own POI and time
 * to a track. Pure (no React, no API), so it can be tested on its own.
 *
 * How it goes:
 * 1. Bands: the Modes' RF ranges merged where they overlap (a hopping or
 *    diversity Mode by its channels), each stretch covered by as few bands as
 *    its width takes, centred on it.
 * 2. Collects: each band's collect is the base collect, raised where a Mode it
 *    reaches has a frame (a stagger's frame; in "collect" mode, the pulses it
 *    needs) that wouldn't sit comfortably in one: to the base times a whole
 *    number (2, 3, …), at least `frameFill` × that frame.
 * 3. Dwell times: each starts at the fewest whole collects that hold the
 *    pulses its Modes need; then, one change at a time, the first change that
 *    raises the score is kept — collects more or fewer on a dwell, or a band
 *    visited twice a cycle — until none helps. Cycles in step with scans make
 *    the score rugged, so the best found is then nudged (a few dwells at once)
 *    and climbed from again, until the budget runs out.
 *
 * The score is the planner's POI (see `objective`): every Mode counts, the
 * low ones most, and the time to a track breaks ties. */

import {
  band,
  needMs,
  plan,
  type ModePlan,
  type PlannerDwell,
  type PlannerMode,
  type PlannerSettings,
} from "./dwellPlanner";

const EPS = 1e-9;

export interface OptimizeOptions {
  /** The collect every dwell starts from, ms. */
  baseCollectMs: number;
  /** A collect holds at least this many of the longest frame among the Modes its dwell reaches (2: a frame fills at most half a collect). */
  frameFill: number;
  /** Plans worked out at most (each is every Mode against a cycle). */
  maxEvaluations: number;
  /** The longest a dwell may be, ms. */
  maxDwellMs: number;
  /** The longest it searches, ms from its start (many Modes make each cycle slow to work out). */
  maxMs: number;
  /** Times the best cycle found is nudged (a few dwells at once) and climbed from again (default: until the budget's spent). */
  kicks: number;
}

export const DEFAULT_OPTIMIZE: OptimizeOptions = { baseCollectMs: 50, frameFill: 2, maxEvaluations: 600, maxDwellMs: 2000, maxMs: 20_000, kicks: Infinity };

/** A band the strategy will dwell on: its frequency, its collect, and the least time it needs. */
export interface BandPlan {
  freq_mhz: number;
  collect_time_ms: number;
  /** The fewest collects that hold the pulses its Modes need. */
  minCollects: number;
  /** Why its collect is longer than the base (the Mode and its frame), when it is. */
  raisedFor: { modeName: string; emitterName: string; frameMs: number } | null;
  /** The Mode that needs longest on it, and how long its pulses take, ms. */
  minFor: { modeName: string; emitterName: string; needMs: number } | null;
  /** How many of the chosen Modes it reaches. */
  modes: number;
}

/** One cycle the search worked out: its mean and worst POI, its cycle, and whether it started a nudge (a few dwells changed at once). */
export interface Attempt {
  mean: number;
  worst: number;
  cycleMs: number;
  value: number;
  nudge: boolean;
}

export interface OptimizeResult {
  dwells: PlannerDwell[];
  bands: BandPlan[];
  plans: ModePlan[];
  /** Mean POI over the Modes (0–1). */
  meanPoi: number;
  /** The worst Mode's POI. */
  worstPoi: number;
  cycleMs: number;
  /** Plans worked out to get there. */
  evaluations: number;
  /** Whether it stopped for the budget, not because nothing more helped. */
  budgetHit: boolean;
  /** Every cycle tried, in order — for drawing the search. */
  trail: Attempt[];
}

/** Where a Mode must be heard: its RF range, or — hopping or diversity over channels — each channel. */
function rfParts(m: PlannerMode): [number, number][] {
  const rfb = m.rfBehaviour;
  if (rfb && (rfb.kind === "hopping" || rfb.kind === "diverse") && rfb.channels_mhz?.length) return rfb.channels_mhz.map((c) => [c, c]);
  return [m.rf[0] <= m.rf[1] ? m.rf : [m.rf[1], m.rf[0]]];
}

const round3 = (f: number) => Math.round(f * 1000) / 1000;

/** Bands of width `bw` reaching every part of the Modes' RF: overlapping (or touching within a band) parts merged, each stretch covered by the fewest bands, centred. */
export function placeBands(modes: PlannerMode[], bw: number): number[] {
  const parts = modes.flatMap(rfParts).sort((a, b) => a[0] - b[0]);
  const freqs: number[] = [];
  let k = 0;
  const count = (lo: number, hi: number) => Math.max(1, Math.ceil((hi - lo) / bw - EPS));
  while (k < parts.length) {
    let [lo, hi] = parts[k++];
    // Grow the stretch while the next part overlaps it, or the bands it takes don't grow.
    while (k < parts.length && (parts[k][0] <= hi + EPS || count(lo, Math.max(hi, parts[k][1])) === count(lo, hi))) hi = Math.max(hi, parts[k++][1]);
    const n = count(lo, hi);
    const start = (lo + hi) / 2 - (n * bw) / 2;
    for (let j = 0; j < n; j++) freqs.push(round3(start + bw / 2 + j * bw));
  }
  return freqs;
}

/** A Mode's frame, ms: what one collect has to hold whole — a stagger's frame; in "collect" mode, all the pulses it needs. */
export function frameMs(m: PlannerMode, s: PlannerSettings, collectMs: number): number {
  const frame = m.priType === "stagger" && m.frameUs != null ? m.frameUs / 1000 : 0;
  if (s.within === "collect") return Math.max(frame, needMs(m, s, collectMs));
  return frame;
}

/** A collect raised to hold `ms`: the base collect times a whole number (2, 3, …) — never a fraction of it. */
export function raisedCollect(ms: number, baseMs: number): number {
  return Math.max(1, Math.ceil(ms / baseMs - EPS)) * baseMs;
}

/** Does band [a, b] reach any of the Mode's RF? */
function reaches(m: PlannerMode, f: number, bw: number): boolean {
  const [a, b] = band({ freq_mhz: f, dwell_time_ms: 1, collect_time_ms: 1 }, bw);
  return rfParts(m).some(([lo, hi]) => lo <= b + EPS && hi >= a - EPS);
}

/** Each band's collect and the fewest collects its Modes need. */
export function bandPlans(modes: PlannerMode[], bw: number, s: PlannerSettings, o: OptimizeOptions): BandPlan[] {
  const base = Math.max(1, o.baseCollectMs);
  return placeBands(modes, bw).map((f) => {
    const here = modes.filter((m) => reaches(m, f, bw));
    let collect = base;
    let raisedFor: BandPlan["raisedFor"] = null;
    for (const m of here) {
      const frame = frameMs(m, s, base);
      const want = raisedCollect(frame * Math.max(1, o.frameFill), base);
      if (frame > 0 && want > collect + EPS) {
        collect = want;
        raisedFor = { modeName: m.modeName, emitterName: m.emitterName, frameMs: frame };
      }
    }
    // In one dwell: as many whole collects as its slowest Mode's pulses take. In one collect: the collect already holds them.
    let minFor: BandPlan["minFor"] = null;
    for (const m of here) {
      const need = needMs(m, s, collect);
      if (!minFor || need > minFor.needMs) minFor = { modeName: m.modeName, emitterName: m.emitterName, needMs: need };
    }
    const minCollects = s.within === "collect" ? 1 : Math.max(1, Math.ceil((minFor?.needMs ?? 0) / collect - EPS));
    return { freq_mhz: f, collect_time_ms: collect, minCollects, raisedFor, minFor, modes: here.length };
  });
}

/** One slot of the cycle: which band, how many collects. */
interface Slot {
  band: number;
  n: number;
}

function toDwells(slots: Slot[], bands: BandPlan[]): PlannerDwell[] {
  return slots.map((x) => ({ freq_mhz: bands[x.band].freq_mhz, collect_time_ms: bands[x.band].collect_time_ms, dwell_time_ms: x.n * bands[x.band].collect_time_ms }));
}

/** The planner's score for a set of plans: higher is better. Every Mode's POI counts, a low one most (its square
 * root: lifting a Mode from 0% to 10% is worth more than one from 80% to 90%), the worst again on top — of the Modes
 * the dwells can help: not one whose illumination is shorter than its pulses take. How soon tracks come breaks ties. */
export function objective(plans: ModePlan[], s: PlannerSettings): number {
  const helpable = plans.filter((p) => p.issue !== "illumination_too_short");
  if (!helpable.length) return 0;
  if (helpable.some((p) => p.mode.need)) return priorityObjective(helpable);
  const horizon = s.horizonS * 1000;
  const mean = helpable.reduce((n, p) => n + Math.sqrt(Math.max(0, p.pConfirm)), 0) / helpable.length;
  const worst = Math.min(...helpable.map((p) => p.pConfirm));
  // How soon a track comes, as a share of the time allowed (never: all of it).
  const soon = helpable.reduce((n, p) => n + Math.min(1, (Number.isFinite(p.medianTrackMs) ? p.medianTrackMs : horizon) / horizon), 0) / helpable.length;
  return mean + 0.25 * worst - 0.02 * soon;
}

/** With priorities: the most Modes of the highest priority meeting what they must, then the next priority, and so
 * on — a Mode never traded for any number of lower ones (each priority weighs more than all below it put together) —
 * and within a priority, how near each Mode is to what it needs. */
function priorityObjective(plans: ModePlan[]): number {
  const prios = [...new Set(plans.map((p) => p.mode.need?.priority ?? 0))].sort((a, b) => a - b);
  // Each priority's weight: more than everything below it can add up to (each Mode at most 1.5).
  let weight = 1;
  let total = 0;
  for (const pr of prios) {
    const these = plans.filter((p) => (p.mode.need?.priority ?? 0) === pr);
    const score = these.reduce((n, p) => n + (p.met ? 1 : 0) + 0.5 * Math.sqrt(Math.min(1, Math.max(0, p.pConfirm) / (p.mode.need?.poi ?? 0.9))), 0);
    total += weight * score;
    weight *= 1.5 * these.length + 1;
    // Past what a number can hold: the lower priorities still order the search, the higher ones decide.
    if (!Number.isFinite(weight)) break;
  }
  return total;
}

export interface OptimizeProgress {
  evaluations: number;
  best: OptimizeResult;
  done: boolean;
}

/** The search, a step at a time (each step a handful of plans), so a page can show progress and stay responsive. */
export function* optimizeSteps(modes: PlannerMode[], bw: number, s: PlannerSettings, options: Partial<OptimizeOptions> = {}): Generator<OptimizeProgress, OptimizeResult> {
  const o = { ...DEFAULT_OPTIMIZE, ...options };
  const bands = bandPlans(modes, bw, s, o);
  let evaluations = 0;
  const startedAt = performance.now();
  const trail: Attempt[] = [];
  let nudging = false;
  const evaluate = (slots: Slot[]) => {
    evaluations++;
    const dwells = toDwells(slots, bands);
    const plans = plan(modes, dwells, bw, s);
    const value = objective(plans, s);
    trail.push({
      mean: plans.length ? plans.reduce((n, p) => n + p.pConfirm, 0) / plans.length : 0,
      worst: plans.length ? Math.min(...plans.map((p) => p.pConfirm)) : 0,
      cycleMs: dwells.reduce((n, d) => n + d.dwell_time_ms, 0),
      value,
      nudge: nudging,
    });
    return { slots, plans, value };
  };
  const result = (cur: ReturnType<typeof evaluate>, done: boolean, budgetHit: boolean): OptimizeResult => {
    const dwells = toDwells(cur.slots, bands);
    return {
      dwells,
      bands,
      plans: cur.plans,
      meanPoi: cur.plans.length ? cur.plans.reduce((n, p) => n + p.pConfirm, 0) / cur.plans.length : 0,
      worstPoi: cur.plans.length ? Math.min(...cur.plans.map((p) => p.pConfirm)) : 0,
      cycleMs: dwells.reduce((n, d) => n + d.dwell_time_ms, 0),
      evaluations,
      budgetHit: budgetHit && !done,
      trail: trail.slice(),
    };
  };
  if (!bands.length) return result({ slots: [], plans: plan(modes, [], bw, s), value: 0 }, true, false);

  type Point = ReturnType<typeof evaluate>;
  const maxN = (b: BandPlan) => Math.max(b.minCollects, Math.floor(o.maxDwellMs / b.collect_time_ms + EPS));
  // Each cycle worked out once.
  const seen = new Map<string, Point>();
  const keyOf = (slots: Slot[]) => slots.map((x) => `${x.band}:${x.n}`).join(",");
  const tryOut = (raw: Slot[]): Point | null => {
    // A band twice in a row is one longer dwell (and the cycle's last and first are next to each other too).
    const slots: Slot[] = [];
    for (const x of raw) {
      const last = slots[slots.length - 1];
      if (last && last.band === x.band) last.n = Math.min(maxN(bands[x.band]), last.n + x.n);
      else slots.push({ ...x });
    }
    if (slots.length > 1 && slots[0].band === slots[slots.length - 1].band) {
      const end = slots.pop()!;
      slots[0].n = Math.min(maxN(bands[end.band]), slots[0].n + end.n);
    }
    const key = keyOf(slots);
    const known = seen.get(key);
    if (known) return known;
    if (evaluations >= o.maxEvaluations || performance.now() - startedAt > o.maxMs) return null;
    const p = evaluate(slots);
    seen.set(key, p);
    return p;
  };
  let budgetHit = false;
  let best: Point = tryOut(bands.map((b, i) => ({ band: i, n: b.minCollects })))!;
  yield { evaluations, best: result(best, false, false), done: false };

  /** The single changes from a cycle, the dwells reaching its worst-off Modes first. */
  const movesFrom = (cur: Point): Slot[][] => {
    const slotWorst = cur.slots.map(() => 1);
    for (const p of cur.plans) for (const i of p.covering) slotWorst[i] = Math.min(slotWorst[i], p.pConfirm);
    const order = cur.slots.map((_, i) => i).sort((x, y) => slotWorst[x] - slotWorst[y]);
    const visits = new Map<number, number>();
    for (const x of cur.slots) visits.set(x.band, (visits.get(x.band) ?? 0) + 1);
    const ends: number[] = [];
    cur.slots.reduce((t, x) => (ends.push(t + x.n * bands[x.band].collect_time_ms), ends[ends.length - 1]), 0);
    const total = ends[ends.length - 1] ?? 0;
    const out: Slot[][] = [];
    for (const i of order) {
      const x = cur.slots[i];
      const b = bands[x.band];
      const withN = (n: number) => cur.slots.map((y, j) => (j === i ? { ...y, n } : y));
      if (x.n + 1 <= maxN(b)) out.push(withN(x.n + 1));
      if (x.n - 1 >= b.minCollects) out.push(withN(x.n - 1));
      if ((visits.get(x.band) ?? 0) < 2) {
        // Its band again half a cycle on: inserted after the last dwell that ends by then.
        const target = ((i ? ends[i - 1] : 0) + total / 2) % total;
        const at = ends.filter((e) => e <= target + EPS).length;
        out.push([...cur.slots.slice(0, at), { ...x }, ...cur.slots.slice(at)]);
      } else if (cur.slots.findIndex((y) => y.band === x.band) !== i) out.push(cur.slots.filter((_, j) => j !== i));
      for (const k of [2, 4]) if (x.n + k <= maxN(b)) out.push(withN(x.n + k));
      if (x.n - 2 >= b.minCollects) out.push(withN(x.n - 2));
    }
    return out;
  };

  let sinceYield = 0;
  /** Climbs from a cycle: the first change that helps is kept, until none does (or the budget's spent). */
  function* climb(from: Point): Generator<OptimizeProgress, Point> {
    let cur = from;
    for (;;) {
      let improved = false;
      for (const m of movesFrom(cur)) {
        const next = tryOut(m);
        if (!next) {
          budgetHit = true;
          return cur;
        }
        if (++sinceYield >= 3) {
          sinceYield = 0;
          yield { evaluations, best: result(next.value > best.value ? next : best, false, false), done: false };
        }
        if (next.value > cur.value + 1e-6) {
          cur = next;
          if (cur.value > best.value) best = cur;
          improved = true;
          break;
        }
      }
      if (!improved) return cur;
    }
  }

  best = yield* climb(best);
  // Scans and cycles in step make the score rugged: a nudge to a few dwells at once, then climbing again, finds what single changes can't.
  let seed = 1;
  const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  for (let kick = 0; kick < o.kicks && !budgetHit; kick++) {
    const slots = best.slots.map((x) => ({ ...x }));
    const changes = Math.min(slots.length, 2 + (kick % 3));
    for (let c = 0; c < changes; c++) {
      const i = Math.floor(rand() * slots.length);
      const b = bands[slots[i].band];
      const step = 1 + Math.floor(rand() * 4);
      slots[i].n = Math.min(maxN(b), Math.max(b.minCollects, slots[i].n + (rand() < 0.5 ? -step : step)));
    }
    nudging = true;
    const start = tryOut(slots);
    nudging = false;
    if (!start) {
      budgetHit = true;
      break;
    }
    const local = yield* climb(start);
    if (local.value > best.value + 1e-6) best = local;
  }
  return result(best, !budgetHit, budgetHit);
}

/** The search run to the end, at once. */
export function optimizeDwells(modes: PlannerMode[], bw: number, s: PlannerSettings, options: Partial<OptimizeOptions> = {}): OptimizeResult {
  const it = optimizeSteps(modes, bw, s, options);
  for (;;) {
    const r = it.next();
    if (r.done) return r.value;
  }
}
