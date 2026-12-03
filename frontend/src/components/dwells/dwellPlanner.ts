/** The dwell planner: for each of a Platform's Modes, how a Strategy's dwells
 * cover it and how likely it is to be intercepted — and what to change.
 * Pure (no React, no API), so it can be tested on its own.
 *
 * Units: frequencies in MHz, receiver times in ms, PRI in µs, scan periods in s.
 *
 * The model, kept deliberately simple and said so on the page:
 * - A Mode is seen when the receiver sits on its frequency long enough to
 *   collect `pulses` pulses — within one dwell, or within one collect if the
 *   receiver needs them in a single collect. That's `pulses` × its longest
 *   gap between pulses (a Fixed PRI's longest, with its jitter; a stagger's
 *   longest step) — a stagger also needs two whole frames, to see the
 *   sequence repeat. A CW Mode needs one collect.
 * - Its frequency is anywhere in its RF range (with its delta), so each part
 *   of that range counts by its width: a part no dwell reaches is never seen.
 *   A merged Mode (the same Mode across several RF ranges) is in any one of
 *   its ranges, each as likely: each range counts the same, by its parts.
 * - A Mode with a scan period illuminates the Platform once each scan, for
 *   its scan's illumination time (worked out from its pattern — see
 *   scans/scanPatterns), else its Emitter's, else (beamwidth ÷ 360°) of the
 *   scan — its own beamwidth: its scan's, else its Emitter's narrowest, and
 *   only without either the planner's default; one without a scan period (or a tracking scan), all the time. The
 *   scan period is its scan's revisit (its own scan, else its operational
 *   mode's), else its EW Group's overall range.
 * - The receiver repeats the cycle; the radar's scan starts at any moment.
 *   Each Mode is played against the cycle from many starting phases: the
 *   share caught within the time allowed, and how soon. Phases never caught
 *   at all while others are — the cycle and the scan keep missing each other —
 *   is synchronism. */

import { timeForPulses, type PulseTrain } from "../pulses/pulseTrain";
import { shareInBand, type RfBehaviour } from "../signal/signal";

export interface PlannerDwell {
  freq_mhz: number;
  dwell_time_ms: number;
  collect_time_ms: number;
}

export interface PlannerMode {
  key: string;
  emitterId: string;
  emitterName: string;
  modeName: string;
  priType: string;
  /** RF range with its delta, MHz (a merged Mode: from its lowest band to its highest). */
  rf: [number, number];
  /** A merged Mode — the same Mode across several RF ranges — each of its ranges (with its delta), MHz.
   * It's in any one of them, each as likely: every one must be reached. Missing: just `rf`. */
  rfBands?: [number, number][];
  /** A merged Mode: how many Modes it stands for. */
  mergedCount?: number;
  /** Longest gap between pulses, µs (null: CW, or not known). */
  longestIntervalUs: number | null;
  /** A stagger's longest frame time, µs. */
  frameUs: number | null;
  /** Its scan period, s: its scan's revisit, or its EW Group's range (null: not scanning — on the Platform all the time). */
  scanS: [number, number] | null;
  /** Where its scan comes from: the Mode's own, its operational mode's — or none, the EW Group's range. */
  scanFrom?: "mode" | "operational" | "group" | null;
  /** When it's an operational mode's scan: which one it's set on. */
  scanFromOperational?: string | null;
  /** Its scan's name and pattern, when it has one. */
  scanName?: string | null;
  scanPattern?: string | null;
  /** Its EW Group's overall scan range, s — the box should sit inside it. */
  groupScanS?: [number, number] | null;
  /** Its Emitter's illumination time, ms, where set (else worked out from the beamwidth). */
  illuminationTimeMs?: number | null;
  /** Its own beamwidth (azimuth, °): its scan's, else its Emitter's (the narrowest of its scans');
   * none: the planner's default. */
  beamwidthDeg?: number | null;
  beamFrom?: "scan" | "emitter" | null;
  /** The radar's operational mode it's transmitted in. */
  operationalMode?: string | null;
  /** Its scan's illumination time, ms (ahead of the Emitter's). */
  scanIlluminationMs?: number | null;
  /** Looks each revisit (a raster's bars over the target), this far apart, ms. */
  looks?: { count: number; spacingMs: number } | null;
  /** Its own pulses over time — in pulse groups, or in an operational mode's timeline — when not continuous. */
  train?: PulseTrain | null;
  /** The operational mode whose timeline it's sent in, if one is. */
  timelineOf?: string | null;
  /** On/off periods it's switched with, s [on, off], and where they're set. */
  onOffS?: [number, number] | null;
  onOffFrom?: string | null;
  /** The share of bearings its scan doesn't transmit in (0–1): never caught there. */
  blankedShare?: number;
  /** How its RF behaves: agile, hopping, swept or several at once spread its pulses over its range (or channels). */
  rfBehaviour?: RfBehaviour | null;
  priority: number | null;
  confirmationQuantity: number | null;
  /** The same Mode in each other scan it can be in (it's in several operational
   * modes, or one with several scans): played too, and the worst counts. */
  otherScans?: PlannerMode[];
}

export interface PlannerSettings {
  /** Pulses the receiver needs to detect a Mode. */
  pulses: number;
  /** Where those pulses must fall: anywhere in one dwell, or in one collect. */
  within: "dwell" | "collect";
  /** Antenna beamwidth of the scanning radars, degrees. */
  beamwidthDeg: number;
  /** The time allowed to intercept, s. */
  horizonS: number;
  /** How much a radar's scan period wanders from one revisit to the next, ± % (a real antenna is never exact). */
  scanWobblePct: number;
}

export const DEFAULT_SETTINGS: PlannerSettings = { pulses: 8, within: "dwell", beamwidthDeg: 3, horizonS: 10, scanWobblePct: 1 };

/** Where the planner keeps its settings, per browser. */
export const PLANNER_SETTINGS_KEY = "dwell-planner-settings";

/** The planner's settings as last set in this browser (else the defaults). */
export function readPlannerSettings(): PlannerSettings {
  try {
    const raw = localStorage.getItem(PLANNER_SETTINGS_KEY);
    return raw ? { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<PlannerSettings>) } : DEFAULT_SETTINGS;
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export type Issue = "not_covered" | "partly_covered" | "too_short" | "illumination_too_short" | "synchronism" | "slow" | "ok";

export interface ModePlan {
  mode: PlannerMode;
  /** Share of its RF range the dwell bands reach, 0–1. */
  coverage: number;
  /** The dwells (0-based) whose band reaches it. */
  covering: number[];
  /** Time it needs on frequency to be seen, ms. */
  needMs: number;
  /** The shortest dwell (or collect) that's long enough: `needMs` rounded up to whole collects. */
  recommendedMs: number | null;
  /** How often a long-enough look at it comes round, ms (the longest gap); null: never. */
  revisitMs: number | null;
  /** Its illumination time: how long its main beam is on the Platform each scan, ms (null: all the time). */
  illuminationMs: number | null;
  /** Where that comes from: its scan, its Emitter's, or worked out from the beamwidth. */
  illuminationFrom: "scan" | "emitter" | "beamwidth" | null;
  /** Scan-on-scan: how far the receiver's looks slide against its scan each revisit, ms (null: not scanning). */
  slideMs: number | null;
  /** …so how long until every part of the scan has been looked at, ms (Infinity: never — in step). */
  sweepMs: number | null;
  /** Share of starting phases (weighted by RF) first intercepted within the time allowed. */
  pWithin: number;
  /** …and tracked — its confirmation quantity of intercepts, each a look on its band long enough
   * for the pulses that match it — within it: its probability of intercept (POI), the result that counts. */
  pConfirm: number;
  /** Median time to the first intercept, ms (Infinity: half or more never caught). */
  medianMs: number;
  /** Share of starting phases never caught, however long (weighted), when others are. */
  lockedOut: number;
  issue: Issue;
  /** The scan period, ms, the result is for (the worst of its range; null: not scanning). */
  periodMs: number | null;
  /** From each starting moment (each part of its RF, by width): when it's first intercepted (t) and when it has its
   * confirmation quantity of intercepts — a track (c), ms (Infinity: never). */
  samples: { t: number; c: number; w: number; phase: number }[];
  /** Median time to a track (its confirmation quantity of intercepts), ms (Infinity: half or more never). */
  medianTrackMs: number;
  /** The longest look at it there is — a dwell (or collect) reaching it, ms (null: none). */
  longestLookMs: number | null;
  /** A Mode that can be in several scans: how it fared in each (worst first) — this plan is the worst's. */
  scanOptions?: { scanName: string | null; scanFromOperational: string | null; issue: Issue; pWithin: number; pConfirm: number; medianMs: number }[];
  /** What the result had to assume because its Emitter doesn't say: an estimate, not a figure to trust. */
  assumed: Assumption[];
  /** Over a scan range it doesn't know the true period of (its EW Group's): the average over the range, not its worst. */
  averaged: boolean;
}

/** Data a Mode lacks that the planner filled in: the EW Group's scan range for its own scan, the default beamwidth,
 * the PRI (so a collect's worth of pulses), the confirmation quantity (1). */
export type Assumption = "group_scan" | "default_beam" | "no_pri" | "no_confirmation";

const EPS = 1e-9;

/** A dwell's band: its frequency ± half the bandwidth. */
export const band = (d: PlannerDwell, bw: number): [number, number] => [d.freq_mhz - bw / 2, d.freq_mhz + bw / 2];

/** Rounded up to a whole number of collects (as the receiver needs it). */
export function wholeCollects(ms: number, collectMs: number): number {
  if (!(collectMs > 0)) return ms;
  const n = Math.ceil(ms / collectMs - 1e-9);
  return Math.max(1, n) * collectMs;
}

export function isWholeCollects(d: PlannerDwell): boolean {
  if (!(d.collect_time_ms > 0)) return true;
  const n = d.dwell_time_ms / d.collect_time_ms;
  return Math.abs(n - Math.round(n)) < 1e-6;
}

/** Time a Mode needs on frequency to be seen, ms. */
export function needMs(m: PlannerMode, s: PlannerSettings, collectMs: number): number {
  if (m.priType === "cw" || (m.longestIntervalUs == null && !m.train)) return collectMs > 0 ? collectMs : 1;
  // In groups or a timeline: long enough to hold that many of its pulses wherever it starts.
  let us = m.train ? timeForPulses(m.train, s.pulses) : s.pulses * m.longestIntervalUs!;
  if (m.priType === "stagger" && m.frameUs != null) us = Math.max(us, 2 * m.frameUs);
  return us / 1000;
}

interface Window {
  start: number;
  length: number;
}

/** The parts of [lo, hi] each with the same set of dwells reaching it, and their width. */
function segments(rf: [number, number], dwells: PlannerDwell[], bw: number): { covering: number[]; width: number }[] {
  const [lo, hi] = rf;
  if (hi - lo < EPS) {
    return [{ covering: dwells.flatMap((d, i) => (band(d, bw)[0] <= lo + EPS && lo <= band(d, bw)[1] + EPS ? [i] : [])), width: 1 }];
  }
  const cuts = new Set([lo, hi]);
  for (const d of dwells) for (const e of band(d, bw)) if (e > lo && e < hi) cuts.add(e);
  const xs = [...cuts].sort((a, b) => a - b);
  const out: { covering: number[]; width: number }[] = [];
  for (let k = 0; k + 1 < xs.length; k++) {
    const mid = (xs[k] + xs[k + 1]) / 2;
    const covering = dwells.flatMap((d, i) => {
      const [a, b] = band(d, bw);
      return a <= mid && mid <= b ? [i] : [];
    });
    const key = covering.join(",");
    const last = out[out.length - 1];
    if (last && last.covering.join(",") === key) last.width += xs[k + 1] - xs[k];
    else out.push({ covering, width: xs[k + 1] - xs[k] });
  }
  return out;
}

/** The looks at a Mode in one cycle long enough to see it; `share`: the part of each dwell's time its pulses are in that dwell's band (spread RF). */
function windows(
  dwells: PlannerDwell[],
  starts: number[],
  covering: number[],
  need: number,
  within: PlannerSettings["within"],
  share?: Map<number, number>,
): Window[] {
  const out: Window[] = [];
  for (const i of covering) {
    const f = share?.get(i) ?? 1;
    // Seeing only a share of its pulses, a look counts for that share of its time.
    const d = f < 1 ? { ...dwells[i], dwell_time_ms: dwells[i].dwell_time_ms * f, collect_time_ms: dwells[i].collect_time_ms * f } : dwells[i];
    if (within === "collect" && d.collect_time_ms > 0) {
      const n = Math.floor(d.dwell_time_ms / d.collect_time_ms + 1e-9);
      if (d.collect_time_ms + EPS < need) continue;
      for (let k = 0; k < n; k++) out.push({ start: starts[i] + k * dwells[i].collect_time_ms, length: d.collect_time_ms });
    } else if (d.dwell_time_ms + EPS >= need) out.push({ start: starts[i], length: d.dwell_time_ms });
  }
  return out.sort((a, b) => a.start - b.start);
}

/** The longest wait between the starts of two looks, cycle round. */
function longestGap(ws: Window[], cycle: number): number | null {
  if (!ws.length) return null;
  let gap = 0;
  for (let k = 0; k < ws.length; k++) {
    const next = k + 1 < ws.length ? ws[k + 1].start : ws[0].start + cycle;
    gap = Math.max(gap, next - ws[k].start);
  }
  return gap;
}

/** When a look of length ≥ need fits inside [a, b] first — the time it
 * completes, and when that look ends — or null. The looks repeat every cycle. */
function firstHit(a: number, b: number, ws: Window[], cycle: number, need: number): { t: number; end: number } | null {
  let best: { t: number; end: number } | null = null;
  for (const w of ws) {
    const nLo = Math.floor((a - w.start - w.length) / cycle);
    const nHi = Math.ceil((b - w.start) / cycle);
    for (let n = Math.max(nLo, 0); n <= nHi; n++) {
      const s = Math.max(a, w.start + n * cycle);
      const e = Math.min(b, w.start + n * cycle + w.length);
      if (e - s + EPS >= need) {
        const t = s + need;
        if (best == null || t < best.t) best = { t, end: w.start + n * cycle + w.length };
        break;
      }
    }
  }
  return best;
}

export const PHASES = 72;

/** Scan periods tried across an EW Group's range, averaged. */
const GROUP_PERIODS = 9;

/** On/off periods: on for `on` ms, then off for `off`, from `phase`. */
export interface Gate {
  on: number;
  off: number;
  phase: number;
}

/** The parts of [a, b] the gate is on in (all of it, without one). */
function onParts(a: number, b: number, gate: Gate | null): [number, number][] {
  if (!gate || gate.off <= 0) return [[a, b]];
  const period = gate.on + gate.off;
  const out: [number, number][] = [];
  let k = Math.floor((a - gate.phase) / period);
  for (; gate.phase + k * period < b && out.length < 10000; k++) {
    const s = Math.max(a, gate.phase + k * period);
    const e = Math.min(b, gate.phase + k * period + gate.on);
    if (e > s) out.push([s, e]);
  }
  return out;
}

/** The first look long enough inside [a, b] while the gate is on. */
function firstGatedHit(a: number, b: number, ws: Window[], cycle: number, need: number, gate: Gate | null) {
  for (const [s, e] of onParts(a, b, gate)) {
    if (e - s + EPS < need) continue;
    const hit = firstHit(s, e, ws, cycle, need);
    if (hit) return hit;
  }
  return null;
}

/** How a Mode is lit: each revisit `periodMs`, `looks.count` looks of `illumination` ms, `looks.spacingMs` apart (null: all the time). */
interface Lighting {
  illumination: number | null;
  periodMs: number | null;
  looks: { count: number; spacingMs: number };
  /** ± share each revisit's period wanders (0: exact). */
  wobble: number;
}

const GOLDEN = 0.6180339887498949;
/** Where starting phase j puts its beam in a scan of `periodMs`, ms: the 72
 * phases are a lattice — 8 places round the scan, each tried from 9 places
 * along the receiver's cycle (staggered so no two coincide). That way a scan
 * in step with the cycle (a whole number of cycles) is still tried against
 * every part of the cycle: spread over the scan alone, T/72 apart, they land
 * on a few places of the cycle when T is a whole number of cycles, and every
 * one can miss the dwells on its band — 0% where the true chance is the share
 * of the cycle the beam and its dwells overlap. */
/** When the beam's next revisit starts, after the one at `a` (the k-th, from starting phase j): a period later, give
 * or take the wobble — a different, fixed amount each revisit, so a scan that's a whole number of cycles doesn't
 * stay in step for ever, as no real antenna does. */
export function nextRevisit(a: number, k: number, j: number, periodMs: number, wobble: number): number {
  if (!(wobble > 0)) return a + periodMs;
  return a + periodMs * (1 + wobble * (2 * hash01(j, k) - 1));
}

/** A fixed pseudo-random number in [0, 1) for (j, k): independent from one revisit to the next, so the wobble adds
 * up as a real scan's drift does (a low-discrepancy sequence would cancel itself out and never drift). */
function hash01(j: number, k: number): number {
  let h = Math.imul(j + 1, 0x9e3779b1) ^ Math.imul(k + 1, 0x85ebca77);
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function beamPhase(j: number, periodMs: number, cycle: number): number {
  const a = j % 8;
  const b = Math.floor(j / 8);
  const along = (b + (((a + 0.5) * GOLDEN) % 1)) / 9;
  return (((a + 0.5) / 8) * periodMs + along * cycle) % periodMs;
}

/** The gate for starting phase j: the on/off periods start somewhere else for each (spread evenly). */
function gateFor(onOffMs: [number, number] | null, j: number): Gate | null {
  if (!onOffMs) return null;
  const period = onOffMs[0] + onOffMs[1];
  return { on: onOffMs[0], off: onOffMs[1], phase: ((j * GOLDEN) % 1) * period };
}

/** From starting phase j: the times of the first q intercepts (ms from the start), within `limit`. */
function phaseHits(j: number, ws: Window[], cycle: number, need: number, light: Lighting, onOffMs: [number, number] | null, q: number, limit: number): number[] {
  const gate = gateFor(onOffMs, j);
  const hits: number[] = [];
  if (light.illumination == null || light.periodMs == null) {
    // On the Platform all the time: the phase is where in the cycle we start.
    const t0 = ((j + 0.5) / PHASES) * cycle;
    let from = t0;
    while (hits.length < q && from - t0 < limit) {
      const hit = firstGatedHit(from, from + cycle * 2, ws, cycle, need, gate);
      if (hit == null) {
        if (!gate) break; // never, without on/off periods to wait out
        from += cycle * 2;
        continue;
      }
      hits.push(hit.t - t0);
      from = hit.end; // one intercept a look: the next comes from the next look
    }
    return hits;
  }
  const { illumination, periodMs, looks } = light;
  const phase = beamPhase(j, periodMs, cycle);
  for (let a = phase - periodMs, r = 0; a < limit && hits.length < q; a = nextRevisit(a, r++, j, periodMs, light.wobble)) {
    for (let k = 0; k < looks.count && hits.length < q; k++) {
      const start = a + k * looks.spacingMs;
      const s = Math.max(start, 0);
      const e = start + illumination;
      if (e - s + EPS < need) continue;
      // Each look on its band long enough while the beam is on us is an intercept of its own — one a look.
      let from = s;
      while (hits.length < q && e - from + EPS >= need) {
        const hit = firstGatedHit(from, e, ws, cycle, need, gate);
        if (hit == null) break;
        hits.push(hit.t);
        from = hit.end;
      }
    }
  }
  return hits;
}

/** From each starting phase: when the first and the q-th intercept come (Infinity if not within `limit`). */
function play(ws: Window[], cycle: number, need: number, light: Lighting, onOffMs: [number, number] | null, q: number, limit: number) {
  const first: number[] = [];
  const confirm: number[] = [];
  for (let j = 0; j < PHASES; j++) {
    const hits = phaseHits(j, ws, cycle, need, light, onOffMs, q, limit);
    first.push(hits[0] ?? Infinity);
    confirm.push(hits.length >= q ? hits[q - 1] : Infinity);
  }
  return { first, confirm };
}

/** Scan-on-scan: how far the receiver's cycle slides against a scan of `periodMs` each revisit, and how long until it has tried every part. */
export function scanOnScan(cycle: number, periodMs: number, window: number): { slideMs: number; sweepMs: number } {
  const d = ((periodMs % cycle) + cycle) % cycle;
  const slide = Math.min(d, cycle - d);
  // In step: it comes back to the same place every time.
  if (slide < 1e-6 * Math.max(1, cycle)) return { slideMs: 0, sweepMs: Infinity };
  // Each revisit tries a new part `slide` along; a window that wide or more needs no more than cycle ÷ it.
  const steps = Math.ceil(cycle / Math.max(slide, Math.min(window, cycle)));
  return { slideMs: slide, sweepMs: steps * periodMs };
}

function weightedMedian(samples: { t: number; w: number }[]): number {
  const total = samples.reduce((n, s) => n + s.w, 0);
  if (total <= 0) return Infinity;
  const sorted = [...samples].sort((a, b) => a.t - b.t);
  let acc = 0;
  for (const s of sorted) {
    acc += s.w;
    if (acc >= total / 2 - EPS) return s.t;
  }
  return Infinity;
}

/** The scan periods to try: its range's ends and middle (one if fixed) — or, `spread`, evenly across it. */
function periods(scanS: [number, number] | null, spread = false): number[] | null {
  if (!scanS) return null;
  const [a, b] = scanS.map((x) => x * 1000);
  if (!(b > 0)) return null;
  if (b - a < EPS) return [b];
  const lo = Math.max(a, EPS);
  if (!spread) return [lo, (a + b) / 2, b];
  return Array.from({ length: GROUP_PERIODS }, (_, k) => lo + ((b - lo) * k) / (GROUP_PERIODS - 1));
}

/** A Mode played only against its EW Group's overall scan range: that's the range of every Emitter in the group,
 * not this one's period, so the result is the average over it — its worst end would be a guess at the worst radar
 * in the group (a 60 s scan can't give two intercepts in a minute). */
const groupScan = (m: PlannerMode) => m.scanFrom === "group";

/** Where the dwells reach a Mode: its RF in parts (each with the dwells
 * reaching it, by width) — or, its RF spread (agile, hopping, swept, several
 * at once), one part every dwell reaching some of it sees a share of its
 * pulses in; and the share of its RF (or channels) reached. */
interface Reach {
  segs: { covering: number[]; width: number }[];
  share: Map<number, number> | undefined;
  coverage: number | null;
  spread: boolean;
}

function reach(m: PlannerMode, dwells: PlannerDwell[], bw: number): Reach {
  const bands = bandsOf(m);
  if (bands.length > 1) {
    // A merged Mode: each of its ranges played as that Mode, each counting the same.
    const parts: Reach[] = bands.map((rf) => reach({ ...m, rf, rfBands: undefined }, dwells, bw));
    const segs = parts.flatMap((r) => {
      const total = r.segs.reduce((n, g) => n + g.width, 0) || 1;
      return r.segs.map((g) => ({ covering: g.covering, width: g.width / total / parts.length }));
    });
    const spread = parts.some((r) => r.spread);
    const coverage = spread ? parts.reduce((n, r) => n + (r.coverage ?? 0), 0) / parts.length : null;
    let share: Map<number, number> | undefined;
    if (spread) {
      // Spread RF in each range: a dwell sees the share of its pulses there, in whichever range it is.
      share = new Map();
      for (const r of parts) for (const [i, f] of r.share ?? []) share.set(i, Math.max(share.get(i) ?? 0, f));
    }
    return { segs, share, coverage, spread };
  }
  const rfb = m.rfBehaviour;
  if (!rfb || rfb.kind === "fixed") {
    const segs = segments(m.rf, dwells, bw);
    return { segs, share: undefined as Map<number, number> | undefined, coverage: null as number | null, spread: false };
  }
  const share = new Map<number, number>();
  dwells.forEach((d, i) => {
    const [lo, hi] = band(d, bw);
    const f = shareInBand({ rf: rfb }, m.rf, lo, hi) ?? 0;
    if (f > EPS) share.set(i, Math.min(1, f));
  });
  let coverage: number;
  if (rfb.kind === "hopping" || rfb.kind === "diverse") {
    const ch = rfb.channels_mhz ?? [];
    const reached = ch.filter((c) => dwells.some((d) => band(d, bw)[0] <= c + EPS && c <= band(d, bw)[1] + EPS)).length;
    coverage = ch.length ? reached / ch.length : 0;
  } else {
    const width = m.rf[1] - m.rf[0];
    const gaps = uncoveredParts(m.rf, dwells, bw).reduce((n, g) => n + (g.hi - g.lo), 0);
    coverage = width > 0 ? 1 - gaps / width : share.size ? 1 : 0;
  }
  return { segs: [{ covering: [...share.keys()], width: 1 }], share, coverage, spread: true };
}

/** The settings' scan wobble as a share (0–0.2). */
const wobbleOf = (s: PlannerSettings) => Math.min(0.2, Math.max(0, (s.scanWobblePct ?? 0) / 100));

/** The beamwidth a Mode's illumination is worked out with: its own (its scan's
 * or its Emitter's), else the planner's default. */
export function beamOf(m: PlannerMode, s: PlannerSettings): number {
  return m.beamwidthDeg != null && m.beamwidthDeg > 0 ? m.beamwidthDeg : s.beamwidthDeg;
}

/** Which of two plans of a Mode is worse: the bigger problem, then the less often caught in time, then the slower. */
function worse(a: ModePlan, b: ModePlan): number {
  return ISSUE_ORDER.indexOf(a.issue) - ISSUE_ORDER.indexOf(b.issue) || a.pConfirm - b.pConfirm || (b.medianTrackMs - a.medianTrackMs || 0);
}

/** One Mode against the dwells — in each scan it can be in, the worst counting. */
export function planMode(m: PlannerMode, dwells: PlannerDwell[], bw: number, s: PlannerSettings): ModePlan {
  if (!m.otherScans?.length) return planOne(m, dwells, bw, s);
  const { otherScans, ...first } = m;
  const plans = [first, ...otherScans].map((x) => planOne(x, dwells, bw, s)).sort(worse);
  return {
    ...plans[0],
    scanOptions: plans.map((p) => ({
      scanName: p.mode.scanName ?? null,
      scanFromOperational: p.mode.scanFromOperational ?? null,
      issue: p.issue,
      pWithin: p.pWithin,
      pConfirm: p.pConfirm,
      medianMs: p.medianMs,
    })),
  };
}

function planOne(m: PlannerMode, dwells: PlannerDwell[], bw: number, s: PlannerSettings): ModePlan {
  const starts: number[] = [];
  let cycle = 0;
  for (const d of dwells) {
    starts.push(cycle);
    cycle += d.dwell_time_ms;
  }
  const collect = commonCollect(dwells);
  const need = needMs(m, s, collect);
  const reached = reach(m, dwells, bw);
  const segs = reached.segs;
  const total = segs.reduce((n, g) => n + g.width, 0) || 1;
  const covered = segs.filter((g) => g.covering.length).reduce((n, g) => n + g.width, 0);
  // Spread RF: the share of its range (or channels) the dwells reach; its pulses come to them whichever it is.
  const coverage = reached.coverage ?? covered / total;
  const covering = [...new Set(segs.flatMap((g) => g.covering))].sort((a, b) => a - b);
  const q = Math.max(1, m.confirmationQuantity ?? 1);
  const horizon = s.horizonS * 1000;
  const averaged = groupScan(m) && !!m.scanS && m.scanS[1] - m.scanS[0] > EPS;
  const ps = periods(m.scanS, averaged);
  const set = (v: number | null | undefined) => (v != null && v > 0 ? v : null);
  const onOffMs: [number, number] | null = m.onOffS && m.onOffS[0] > 0 && m.onOffS[1] > 0 ? [m.onOffS[0] * 1000, m.onOffS[1] * 1000] : null;
  const looks = m.looks && m.looks.count > 1 ? m.looks : { count: 1, spacingMs: 0 };
  const blanked = Math.min(1, Math.max(0, m.blankedShare ?? 0));
  const wobble = wobbleOf(s);
  const fromScan = set(m.scanIlluminationMs);
  const own = fromScan ?? set(m.illuminationTimeMs);
  // Never longer than the scan itself.
  const illuminationOf = (T: number) => Math.min(T, own ?? (T * beamOf(m, s)) / 360);
  const recommendedMs = covering.length || coverage === 0 ? wholeCollects(need, s.within === "collect" ? 0 : collect) : null;

  // Worst over the scan periods it may have (averaged over an EW Group's range); each scored over its RF parts.
  type Run = {
    pWithin: number;
    pConfirm: number;
    median: number;
    lockedOut: number;
    revisit: number | null;
    illumination: number | null;
    T: number | null;
    samples: { t: number; c: number; w: number; phase: number }[];
    medianTrack: number;
  };
  const runs: Run[] = [];
  for (const T of ps ?? [null]) {
    const illumination = T == null ? null : illuminationOf(T);
    const longLimit = Math.min(600_000, Math.max(horizon, 40 * Math.max(T ?? 0, cycle)));
    const samples: { t: number; c: number; w: number; phase: number }[] = [];
    let pWithin = 0;
    let pConfirm = 0;
    let lockedOut = 0;
    let revisit: number | null = null;
    for (const g of segs) {
      const w = g.width / total;
      const ws = cycle > 0 ? windows(dwells, starts, g.covering, need, s.within, reached.share) : [];
      const gap = longestGap(ws, cycle);
      if (gap != null) revisit = revisit == null ? gap : Math.max(revisit, gap);
      if (!ws.length || (illumination != null && illumination + EPS < need)) {
        samples.push({ t: Infinity, c: Infinity, w, phase: -1 });
        continue;
      }
      const { first, confirm } = play(ws, cycle, need, { illumination, periodMs: T, looks, wobble }, onOffMs, q, longLimit);
      const share = w / first.length;
      const trackedAtAll = confirm.some((t) => Number.isFinite(t));
      for (let k = 0; k < first.length; k++) {
        samples.push({ t: first[k], c: confirm[k], w: share, phase: k });
        if (first[k] <= horizon) pWithin += share;
        if (confirm[k] <= horizon) pConfirm += share;
        // Never a track from here, however long, when other starting moments get one: in step with its scan.
        if (!Number.isFinite(confirm[k]) && trackedAtAll) lockedOut += share;
      }
    }
    // A blanked share of bearings: never lit there, so never caught.
    if (blanked > 0) {
      for (const x of samples) x.w *= 1 - blanked;
      samples.push({ t: Infinity, c: Infinity, w: blanked, phase: -1 });
      pWithin *= 1 - blanked;
      pConfirm *= 1 - blanked;
    }
    const median = weightedMedian(samples);
    const medianTrack = weightedMedian(samples.map((x) => ({ t: x.c, w: x.w })));
    runs.push({ pWithin, pConfirm, median, lockedOut, revisit, illumination, T, samples, medianTrack });
  }
  let w: Run;
  if (averaged) {
    // Every period across the range equally likely: the average, drawn (and its illumination said) at the middle.
    const n = runs.length;
    const mid = runs[Math.floor(n / 2)];
    const samples = runs.flatMap((r) => r.samples.map((x) => ({ ...x, w: x.w / n })));
    const mean = (f: (r: Run) => number) => runs.reduce((a, r) => a + f(r), 0) / n;
    const revisits = runs.map((r) => r.revisit).filter((x): x is number => x != null);
    w = {
      ...mid,
      pWithin: mean((r) => r.pWithin),
      pConfirm: mean((r) => r.pConfirm),
      lockedOut: mean((r) => r.lockedOut),
      revisit: revisits.length ? Math.max(...revisits) : null,
      samples: mid.samples,
      median: weightedMedian(samples),
      medianTrack: weightedMedian(samples.map((x) => ({ t: x.c, w: x.w }))),
    };
  } else {
    // The worst scan period: the least often tracked in time.
    w = runs.reduce((a, r) => (r.pConfirm < a.pConfirm - EPS ? r : a));
  }

  // Scan-on-scan, at the middle of its scan period: how far the looks slide against the scan each time round.
  let sos: { slideMs: number; sweepMs: number } | null = null;
  if (ps && cycle > 0 && covering.length) {
    const T = ps[Math.floor(ps.length / 2)];
    const longest = Math.max(...covering.map((i) => dwells[i].dwell_time_ms));
    sos = scanOnScan(cycle, T, Math.max(longest + illuminationOf(T) - need, 0));
  }

  const anyUsable = covering.some((i) => {
    const d = dwells[i];
    const f = reached.share?.get(i) ?? 1;
    return f * (s.within === "collect" && d.collect_time_ms > 0 ? d.collect_time_ms : d.dwell_time_ms) + EPS >= need;
  });
  let issue: Issue = "ok";
  if (coverage === 0) issue = "not_covered";
  else if (!anyUsable) issue = "too_short";
  else if (w.illumination != null && w.illumination + EPS < need) issue = "illumination_too_short";
  else if (w.lockedOut > 0.02 || (w.pConfirm < EPS && sos?.slideMs === 0)) issue = "synchronism";
  else if (coverage < 1 - EPS && !reached.spread) issue = "partly_covered";
  else if (w.pConfirm < 0.9) issue = "slow";

  return {
    mode: m,
    coverage,
    covering,
    needMs: need,
    recommendedMs,
    revisitMs: w.revisit,
    periodMs: w.T,
    samples: w.samples,
    longestLookMs: covering.length
      ? Math.max(
          ...covering.map((i) => {
            const d = dwells[i];
            const f = reached.share?.get(i) ?? 1;
            return f * (s.within === "collect" && d.collect_time_ms > 0 ? d.collect_time_ms : d.dwell_time_ms);
          }),
        )
      : null,
    illuminationMs: w.illumination,
    illuminationFrom: w.illumination == null ? null : fromScan != null ? "scan" : own != null ? "emitter" : "beamwidth",
    slideMs: sos?.slideMs ?? null,
    sweepMs: sos?.sweepMs ?? null,
    pWithin: w.pWithin,
    pConfirm: w.pConfirm,
    medianMs: w.median,
    medianTrackMs: w.medianTrack,
    lockedOut: w.lockedOut,
    issue,
    assumed: assumptions(m, w.illumination != null && own == null),
    averaged,
  };
}

/** What a Mode's result assumes for want of its Emitter's data. */
function assumptions(m: PlannerMode, beamUsed: boolean): Assumption[] {
  const out: Assumption[] = [];
  if (groupScan(m)) out.push("group_scan");
  if (beamUsed && !(m.beamwidthDeg != null && m.beamwidthDeg > 0)) out.push("default_beam");
  if (m.priType !== "cw" && m.longestIntervalUs == null && !m.train) out.push("no_pri");
  if (m.confirmationQuantity == null) out.push("no_confirmation");
  return out;
}

/** One Mode's timeline from one starting phase, for drawing: the receiver's
 * looks at its RF (long enough or not), the beam on the Platform, the on
 * periods, and the intercepts — from the worst phase unless one is given. */
export interface ModeTimeline {
  spanMs: number;
  cycleMs: number;
  needMs: number;
  /** The receiver on its RF: each look, and whether it's long enough. */
  receiver: { start: number; length: number; enough: boolean }[];
  /** The beam on the Platform (null: all the time). */
  beams: [number, number][] | null;
  /** When it transmits (null: all the time). */
  on: [number, number][] | null;
  /** When it's intercepted. */
  hits: number[];
  phase: number;
  /** The scan period it's drawn at, ms (null: not scanning). */
  periodMs: number | null;
  /** Where in its cycle the receiver is at time 0, ms: at time t it's at (t + shift) mod cycle. */
  shiftMs: number;
  /** Every dwell of the cycle, in order: where it sits, and whether it reaches the Mode (and is long enough). */
  ring: { n: number; start: number; length: number; freqMhz: number; covers: boolean; enough: boolean }[];
  /** The beam's time on the Platform each scan, ms (null: all the time), and when one starts: beams start at beamStartMs + k × period. */
  illuminationMs: number | null;
  beamStartMs: number | null;
  /** When each revisit's beam starts, ms (the first is beamStartMs): a period apart, give or take the scan wobble. */
  revisitsMs: number[];
}

export function modeTimeline(
  m: PlannerMode,
  dwells: PlannerDwell[],
  bw: number,
  s: PlannerSettings,
  phase?: number,
  /** The scan period to draw it at, ms (default: the middle of its range). */
  periodMs?: number | null,
  /** Draw at least this long, ms (so other starting moments' tracks fit on the same axis; at most 10 min). */
  minSpanMs?: number,
): ModeTimeline | null {
  const usable = dwells.filter((d) => d.freq_mhz > 0 && d.dwell_time_ms > 0);
  const starts: number[] = [];
  let cycle = 0;
  for (const d of usable) {
    starts.push(cycle);
    cycle += d.dwell_time_ms;
  }
  if (!(cycle > 0)) return null;
  const collect = commonCollect(usable);
  const need = needMs(m, s, collect);
  const reached = reach(m, usable, bw);
  const covering = [...new Set(reached.segs.flatMap((g) => g.covering))];
  const ws = windows(usable, starts, covering, need, s.within, reached.share);
  const all = covering.map((i) => ({ start: starts[i], length: usable[i].dwell_time_ms, enough: ws.some((w) => w.start >= starts[i] - EPS && w.start < starts[i] + usable[i].dwell_time_ms) }));
  const ps = periods(m.scanS);
  const T = periodMs !== undefined && ps ? periodMs : ps ? ps[Math.floor(ps.length / 2)] : null;
  const set = (v: number | null | undefined) => (v != null && v > 0 ? v : null);
  const own = set(m.scanIlluminationMs) ?? set(m.illuminationTimeMs);
  const illumination = T == null ? null : Math.min(T, own ?? (T * beamOf(m, s)) / 360);
  const looks = m.looks && m.looks.count > 1 ? m.looks : { count: 1, spacingMs: 0 };
  const onOffMs: [number, number] | null = m.onOffS && m.onOffS[0] > 0 && m.onOffS[1] > 0 ? [m.onOffS[0] * 1000, m.onOffS[1] * 1000] : null;
  const light: Lighting = { illumination, periodMs: T, looks, wobble: wobbleOf(s) };
  const horizon = s.horizonS * 1000;
  const longLimit = Math.min(600_000, Math.max(horizon, 40 * Math.max(T ?? 0, cycle)));
  const q = Math.max(1, m.confirmationQuantity ?? 1);
  let j = phase;
  if (j == null) {
    // The worst starting phase: a track last, or never.
    let latest = -1;
    for (let k = 0; k < PHASES; k++) {
      const t = phaseHits(k, ws, cycle, need, light, onOffMs, q, longLimit)[q - 1] ?? Infinity;
      if (t > latest) [latest, j] = [t, k];
      if (!Number.isFinite(t)) break;
    }
  }
  j = j ?? 0;
  // Drawn until its track (or the time allowed).
  const first = phaseHits(j, ws, cycle, need, light, onOffMs, q, longLimit)[q - 1];
  const span = Math.max(
    Math.min(Math.max(first != null ? first * 1.25 : horizon, 3 * (T ?? 0), 3 * cycle), Math.max(horizon, (first ?? 0) * 1.25, 1)),
    Math.min(minSpanMs ?? 0, 600_000),
  );
  const hits = phaseHits(j, ws, cycle, need, light, onOffMs, 50, span).filter((t) => t <= span);
  // On the Platform all the time, the phase is where in the cycle the receiver starts: drawn from there.
  const shift = illumination == null || T == null ? ((j + 0.5) / PHASES) * cycle : 0;
  const receiver: ModeTimeline["receiver"] = [];
  for (let n = 0; n * cycle - shift < span && receiver.length < 3000; n++)
    for (const w of all) {
      const start = w.start + n * cycle - shift;
      if (start + w.length > 0 && start < span) receiver.push({ ...w, start });
    }
  let beams: [number, number][] | null = null;
  const revisits: number[] = [];
  if (illumination != null && T != null) {
    beams = [];
    const ph = beamPhase(j, T, cycle);
    for (let a = ph - T, r = 0; a < span && beams.length < 3000; a = nextRevisit(a, r++, j, T, light.wobble)) {
      revisits.push(a);
      for (let k = 0; k < looks.count; k++) {
        const b0 = a + k * looks.spacingMs;
        if (b0 + illumination > 0 && b0 < span) beams.push([Math.max(0, b0), Math.min(span, b0 + illumination)]);
      }
    }
  }
  const on = onOffMs ? onParts(shift, shift + span, gateFor(onOffMs, j)).map(([a, b]) => [a - shift, b - shift] as [number, number]) : null;
  const ring = usable.map((d, i) => ({
    n: i + 1,
    start: starts[i],
    length: d.dwell_time_ms,
    freqMhz: d.freq_mhz,
    covers: covering.includes(i),
    enough: ws.some((w) => w.start >= starts[i] - EPS && w.start < starts[i] + d.dwell_time_ms),
  }));
  const beamStartMs = illumination != null && T != null ? beamPhase(j, T, cycle) - T : null;
  return { spanMs: span, cycleMs: cycle, needMs: need, receiver, beams, on, hits, phase: j, periodMs: T, shiftMs: shift, ring, illuminationMs: illumination, beamStartMs, revisitsMs: revisits };
}

const ISSUE_ORDER: Issue[] = ["not_covered", "too_short", "illumination_too_short", "synchronism", "partly_covered", "slow", "ok"];

/** Every Mode against the dwells, problems first. */
export function plan(modes: PlannerMode[], dwells: PlannerDwell[], bw: number, s: PlannerSettings): ModePlan[] {
  const usable = dwells.filter((d) => d.freq_mhz > 0 && d.dwell_time_ms > 0);
  return modes
    .map((m) => planMode(m, usable, bw, s))
    .sort(
      (a, b) =>
        ISSUE_ORDER.indexOf(a.issue) - ISSUE_ORDER.indexOf(b.issue) ||
        a.pConfirm - b.pConfirm ||
        a.mode.emitterName.localeCompare(b.mode.emitterName, undefined, { numeric: true }) ||
        a.mode.modeName.localeCompare(b.mode.modeName, undefined, { numeric: true }),
    );
}

/** The collect time most of the dwells use (50 ms when none). */
export function commonCollect(dwells: PlannerDwell[]): number {
  const counts = new Map<number, number>();
  for (const d of dwells) if (d.collect_time_ms > 0) counts.set(d.collect_time_ms, (counts.get(d.collect_time_ms) ?? 0) + 1);
  let best = 50;
  let n = 0;
  for (const [c, k] of counts) if (k > n) [best, n] = [c, k];
  return best;
}

// --- What to change ------------------------------------------------------------

/** Every dwell time rounded up to a whole number of its collects. */
export function roundToCollects(dwells: PlannerDwell[]): PlannerDwell[] {
  return dwells.map((d) => (isWholeCollects(d) ? d : { ...d, dwell_time_ms: wholeCollects(d.dwell_time_ms, d.collect_time_ms) }));
}

/** Each dwell long enough for every Mode it reaches (whole collects); in
 * "collect" mode, each collect long enough, the dwell a whole number of them. */
export function lengthenShort(dwells: PlannerDwell[], plans: ModePlan[], s: PlannerSettings): PlannerDwell[] {
  const needed = new Map<number, number>();
  for (const p of plans) for (const i of p.covering) needed.set(i, Math.max(needed.get(i) ?? 0, p.needMs));
  return dwells.map((d, i) => {
    const need = needed.get(i);
    if (need == null) return d;
    if (s.within === "collect" && d.collect_time_ms > 0) {
      if (d.collect_time_ms + EPS >= need) return d;
      const collect = Math.ceil(need);
      return { ...d, collect_time_ms: collect, dwell_time_ms: wholeCollects(Math.max(d.dwell_time_ms, collect), collect) };
    }
    if (d.dwell_time_ms + EPS >= need) return d;
    return { ...d, dwell_time_ms: wholeCollects(need, d.collect_time_ms) };
  });
}

/** Dwells for the RF no dwell reaches: bands side by side across each gap,
 * each long enough for the Modes there, added at the end of the cycle. */
export function addForUncovered(dwells: PlannerDwell[], plans: ModePlan[], bw: number, s: PlannerSettings): PlannerDwell[] {
  const collect = commonCollect(dwells);
  const gaps: { lo: number; hi: number; need: number }[] = [];
  for (const p of plans) {
    if (p.coverage >= 1 - EPS) continue;
    for (const g of uncoveredOf(p.mode, dwells, bw)) gaps.push({ ...g, need: p.needMs });
  }
  gaps.sort((a, b) => a.lo - b.lo);
  // Overlapping gaps merged, keeping the longest need.
  const merged: typeof gaps = [];
  for (const g of gaps) {
    const last = merged[merged.length - 1];
    if (last && g.lo <= last.hi + EPS) {
      last.hi = Math.max(last.hi, g.hi);
      last.need = Math.max(last.need, g.need);
    } else merged.push({ ...g });
  }
  const added: PlannerDwell[] = [];
  for (const g of merged) {
    const time = s.within === "collect" ? wholeCollects(Math.max(collect, g.need), Math.max(collect, Math.ceil(g.need))) : wholeCollects(g.need, collect);
    const c = s.within === "collect" ? Math.max(collect, Math.ceil(g.need)) : collect;
    // A single frequency (no width) gets one dwell on it.
    if (g.hi - g.lo < EPS) added.push({ freq_mhz: Math.round(g.lo * 1000) / 1000, dwell_time_ms: time, collect_time_ms: c });
    for (let f = g.lo + bw / 2; f - bw / 2 < g.hi - EPS; f += bw) {
      added.push({ freq_mhz: Math.round(f * 1000) / 1000, dwell_time_ms: time, collect_time_ms: c });
    }
  }
  return [...dwells, ...added];
}

/** A Mode's RF ranges: a merged Mode's each, else its one. */
export function bandsOf(m: PlannerMode): [number, number][] {
  return m.rfBands?.length ? m.rfBands : [m.rf];
}

/** Modes merged in their Emitter (the same Mode across several RF ranges) as one
 * Mode with each member's RF range, named for them all; the rest as they are.
 * The members are the same but for RF and PW (the merge makes sure of it), so
 * the first's PRI, scans and confirmation stand for all of them. */
export function mergePlannerModes(list: { mode: PlannerMode; mergeGroup?: string | null }[], nameOf: (names: string[]) => string): PlannerMode[] {
  const groups = new Map<string, PlannerMode[]>();
  for (const { mode, mergeGroup } of list) {
    if (!mergeGroup) continue;
    const k = `${mode.emitterId}:${mergeGroup}`;
    groups.set(k, [...(groups.get(k) ?? []), mode]);
  }
  const out: PlannerMode[] = [];
  const done = new Set<string>();
  for (const { mode, mergeGroup } of list) {
    const k = mergeGroup ? `${mode.emitterId}:${mergeGroup}` : null;
    const members = k ? groups.get(k)! : [];
    if (!k || members.length < 2) {
      out.push(mode);
      continue;
    }
    if (done.has(k)) continue;
    done.add(k);
    const seen = new Map<string, [number, number]>();
    for (const m of members) for (const r of bandsOf(m)) seen.set(`${r[0]}:${r[1]}`, r);
    const rfBands = [...seen.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const merged = {
      key: `${mode.emitterId}:merged:${mergeGroup}`,
      modeName: nameOf(members.map((m) => m.modeName)),
      rf: [Math.min(...rfBands.map((r) => r[0])), Math.max(...rfBands.map((r) => r[1]))] as [number, number],
      rfBands,
      mergedCount: members.length,
    };
    out.push({ ...mode, ...merged, otherScans: mode.otherScans?.map((o) => ({ ...o, ...merged })) });
  }
  return out;
}

/** The parts of a Mode's RF — each of a merged Mode's ranges — no dwell's band reaches. */
export function uncoveredOf(m: PlannerMode, dwells: PlannerDwell[], bw: number): { lo: number; hi: number }[] {
  return bandsOf(m).flatMap((rf) => uncoveredParts(rf, dwells, bw));
}

/** The parts of an RF range no dwell's band reaches. */
export function uncoveredParts(rf: [number, number], dwells: PlannerDwell[], bw: number): { lo: number; hi: number }[] {
  let parts = [{ lo: rf[0], hi: rf[1] }];
  for (const d of dwells) {
    const [a, b] = band(d, bw);
    parts = parts.flatMap((p) => {
      if (b < p.lo || a > p.hi) return [p];
      const out: { lo: number; hi: number }[] = [];
      if (a > p.lo) out.push({ lo: p.lo, hi: a });
      if (b < p.hi) out.push({ lo: b, hi: p.hi });
      return out;
    });
  }
  return parts.filter((p) => p.hi - p.lo > EPS || rf[1] - rf[0] < EPS);
}

/** A score for a whole plan: the share of every Mode tracked in time (its confirmation quantity of intercepts). */
export function score(plans: ModePlan[]): number {
  return plans.reduce((n, p) => n + p.pConfirm, 0);
}

/** Tries one to three collects more on each dwell, keeps the one that helps
 * most — what breaks a cycle out of step with the scans (scan-on-scan). Null when none helps. */
export function breakSynchronism(
  modes: PlannerMode[],
  dwells: PlannerDwell[],
  bw: number,
  s: PlannerSettings,
): { dwells: PlannerDwell[]; changed: number; gain: number } | null {
  const base = score(plan(modes, dwells, bw, s));
  let best: { dwells: PlannerDwell[]; changed: number; gain: number } | null = null;
  dwells.forEach((d, i) => {
    // One to three collects more (10 ms steps without collects): whichever slides the cycle best against every scan.
    const step = d.collect_time_ms > 0 ? d.collect_time_ms : 10;
    for (const k of [1, 2, 3]) {
      const next = dwells.map((x, j) => (j === i ? { ...x, dwell_time_ms: x.dwell_time_ms + k * step } : x));
      const gain = score(plan(modes, next, bw, s)) - base;
      // A bigger change only for a clearly bigger gain.
      if (gain > 0.01 * k && (!best || gain > best.gain + 0.005)) best = { dwells: next, changed: i, gain };
    }
  });
  return best;
}

