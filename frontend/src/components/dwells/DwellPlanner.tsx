import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useQueries } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { platformCoverageApi, type CoverageMode, type EmitterCoverage } from "../../api/platforms";
import { DwellChart, num } from "./DwellChart";
import { usePlatformsEmitterOverlay } from "./platformOverlay";
import { blankedShare, patternName, scanTiming } from "../scans/scanPatterns";
import { modeTrain, timelineTrain } from "../pulses/pulseTrain";
import { ScanAnimation } from "./ScanAnimation";
import { usePlans } from "./usePlans";
import { durText, HORIZONS, mhz, ms, pct, tone } from "./plannerFormat";
import { applyPriorities, libraryPriority, PRIORITISE_BY, readPriorities, type StrategyPriorities } from "./priorities";
import { PlannerPriorities, requirementsProblem, type PriorityEmitter } from "./PlannerPriorities";
import { PlannerBands } from "./PlannerBands";

import { better, scorePlans, scoreSets, type PlanScore } from "./planScore";
import { DEFAULT_OPTIMIZE, optimizeSteps, type OptimizeResult } from "./dwellOptimizer";
import { CycleStrip, PoiNowBuilt, SearchTrail } from "./AutoBuildGraphics";
import {
  PLANNER_SETTINGS_KEY,
  addForUncovered,
  readPlannerSettings,
  beamOf,
  breakSynchronism,
  commonCollect,
  isWholeCollects,
  lengthenShort,
  planMode,
  wholeCollects,
  plan,
  roundToCollects,
  settingsFor,
  uncoveredParts,
  type Issue,
  type ModePlan,
  type PlannerDwell,
  type PlannerMode,
  type PlannerSettings,
} from "./dwellPlanner";

const SETTINGS_KEY = PLANNER_SETTINGS_KEY;
const readSettings = readPlannerSettings;

/** One of a pinned Emitter's Modes as the planner plays it, in one of the scans it can be in. */
function plannerMode(
  e: EmitterCoverage,
  m: CoverageMode,
  key: string,
  scan: NonNullable<CoverageMode["planner"]>["scan"] | null,
  scanFrom: "mode" | "operational" | null,
  scanFromOp: string | null,
): PlannerMode {
  const timing = scan ? scanTiming(scan, m.planner?.mean_interval_us) : null;
  const rev = timing?.revisitS;
  const pl = m.planner;
  // Its pulses when not continuous: an operational mode's timeline, else its own pulse groups.
  const train = pl?.timeline?.steps.length
    ? timelineTrain(pl.timeline.steps)
    : pl?.group_pulses && pl.group_off_ms != null
      ? modeTrain(pl.steps_us ?? [], pl.group_pulses, pl.group_off_ms)
      : null;
  const params = (scan?.params ?? {}) as Record<string, number>;
  return {
    key,
    emitterId: e.emitter_id,
    emitterName: e.designation ? `${e.designation} — ${e.emitter_name}` : e.emitter_name,
    modeName: m.name,
    priType: m.pri_type,
    rf: m.rf,
    longestIntervalUs: m.planner?.longest_interval_us ?? null,
    frameUs: m.planner?.frame_us ?? null,
    // Its scan's revisit; a tracking scan is on it all the time; without either, the EW Group's range.
    scanS: timing?.continuous ? null : rev ? [rev.lo, rev.hi] : (m.planner?.scan_s ?? null),
    scanFrom: timing && (timing.continuous || rev) ? (scanFrom ?? null) : m.planner?.scan_s ? "group" : null,
    scanFromOperational: scanFromOp ?? null,
    scanName: scan?.name ?? null,
    scanPattern: scan?.pattern ?? null,
    groupScanS: m.planner?.group_scan_s ?? null,
    illuminationTimeMs: e.illumination_time_ms ?? null,
    beamwidthDeg: scan?.beam_az_deg ?? e.beam_az_deg ?? null,
    beamFrom: scan?.beam_az_deg ? "scan" : e.beam_az_deg ? "emitter" : null,
    operationalMode: m.planner?.operational_mode ?? null,
    scanIlluminationMs: timing?.illuminationMs?.nom ?? null,
    looks:
      timing && timing.looks > 1 && params.frame_s > 0 && params.bars > 0
        ? { count: timing.looks, spacingMs: (params.frame_s / Math.round(params.bars)) * 1000 }
        : null,
    train,
    timelineOf: pl?.timeline?.operational_mode ?? null,
    onOffS: pl?.on_off_s ?? null,
    onOffFrom: pl?.on_off_from ?? null,
    blankedShare: scan ? blankedShare(scan) : 0,
    rfBehaviour: pl?.rf_behaviour ?? null,
    priority: m.planner?.priority ?? null,
    confirmationQuantity: m.planner?.confirmation_quantity ?? null,
  };
}

/** The Platforms' pinned Modes, as the planner reads them — every Mode once. */
function usePlannerModes(platformIds: string[]): PlannerMode[] | undefined {
  const results = useQueries({
    queries: platformIds.map((id) => ({ queryKey: ["platform-coverage", id], queryFn: () => platformCoverageApi.get(id) })),
  });
  return useMemo(() => {
    if (platformIds.length === 0 || results.some((r) => !r.data)) return undefined;
    const seen = new Map<string, PlannerMode>();
    for (const r of results)
      for (const e of r.data ?? [])
        for (const m of e.modes) {
          const key = `${e.emitter_id}:${m.id ?? m.name}`;
          if (seen.has(key) || !m.rf) continue;
          // In each scan it can be in (its own, else each its operational modes give it): the planner counts the worst.
          const options = m.planner?.scans?.length ? m.planner.scans : [{ scan: m.planner?.scan ?? null, scan_from: m.planner?.scan_from ?? null, scan_from_operational: m.planner?.scan_from_operational ?? null }];
          const [first, ...rest] = options.map((o) => plannerMode(e, m, key, o.scan, o.scan_from, o.scan_from_operational));
          seen.set(key, rest.length ? { ...first, otherScans: rest } : first);
        }
    return [...seen.values()];
    // results' data is what matters; the array itself is new every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [platformIds.join(), ...results.map((r) => r.dataUpdatedAt)]);
}

const secs = (r: [number, number]) => (r[1] - r[0] < 1e-9 ? `${num(r[0])} s` : `${num(r[0])}–${num(r[1])} s`);

/** Which scan period it was played at: its scan's revisit, or its EW Group's range. */
function ScanNote({ mode }: { mode: PlannerMode }) {
  if (!mode.scanS) return null;
  const fromScan = mode.scanFrom === "mode" || mode.scanFrom === "operational";
  const outside =
    fromScan && mode.groupScanS && (mode.scanS[0] < mode.groupScanS[0] - 1e-9 || mode.scanS[1] > mode.groupScanS[1] + 1e-9);
  const whose = mode.scanFrom === "operational" ? ` (its operational mode ${mode.scanFromOperational}'s)` : "";
  return (
    <span
      className={outside ? "jitter-subline planner-scan-outside" : "jitter-subline"}
      title={
        fromScan
          ? `The revisit of its scan ${mode.scanName}${whose}${mode.groupScanS ? `, inside its EW Group's ${secs(mode.groupScanS)}` : ""}${outside ? " — but it reaches outside it" : ""}`
          : "Its EW Group's scan period — give the Mode, or its operational mode, a scan to narrow it"
      }
    >
      {fromScan ? mode.scanName : "EW Group's"} {secs(mode.scanS)}
      {outside && " ⚠"}
    </span>
  );
}

/** What it transmits, when not continuously: "8-pulse groups", "in TRACK's timeline", "on 2 s / off 8 s", "blanked 20%". */
function emissionNote(m: PlannerMode): string | null {
  const parts = [
    m.timelineOf ? `in ${m.timelineOf}'s timeline` : m.train ? "in pulse groups" : null,
    m.onOffS ? `on ${num(m.onOffS[0])} s / off ${num(m.onOffS[1])} s` : null,
    m.blankedShare ? `blanked ${Math.round(m.blankedShare * 100)}%` : null,
    m.looks ? `${m.looks.count} looks a frame` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

/** "16.7 ms", "1.05 s", "11.2 s", "42 s". */

const ISSUE: Record<Issue, { label: string; tone: string }> = {
  not_covered: { label: "Not reached", tone: "bad" },
  too_short: { label: "Dwell too short", tone: "bad" },
  illumination_too_short: { label: "Illumination too short", tone: "bad" },
  synchronism: { label: "Synchronism", tone: "bad" },
  partly_covered: { label: "Partly reached", tone: "warn" },
  slow: { label: "Slow", tone: "warn" },
  ok: { label: "OK", tone: "good" },
};

/** What to do about one Mode, in a sentence. */
function advice(p: ModePlan, dwells: PlannerDwell[], s: PlannerSettings, cycle: number, bw: number): string {
  const covering = p.covering.map((i) => dwells[i]);
  switch (p.issue) {
    case "not_covered":
      return `No dwell reaches ${mhz(p.mode.rf)} — add one there.`;
    case "too_short": {
      const longest = Math.max(...covering.map((d) => (s.within === "collect" ? d.collect_time_ms : d.dwell_time_ms)));
      return `The ${s.within === "collect" ? "collects" : "dwells"} reaching it are at most ${ms(longest)}; ${s.pulses} pulses take ${ms(p.needMs)} — make ${p.covering.length === 1 ? "it" : "them"} ${ms(p.recommendedMs)}.`;
    }
    case "illumination_too_short":
      return `Its illumination time is ~${ms(p.illuminationMs)} a scan, but ${s.pulses} pulses take ${ms(p.needMs)} — no dwell can fix that: fewer pulses to detect, or it's caught only when it stops scanning.`;
    case "synchronism":
      return `The ${ms(cycle)} cycle keeps missing its scan: from ${pct(p.lockedOut)} of starting moments it never gets a track. Change the cycle by a collect or so.`;
    case "partly_covered": {
      const gaps = uncoveredParts(p.mode.rf, dwells, bw);
      return `The dwells reach ${pct(p.coverage)} of its RF${gaps.length ? ` — not ${gaps.slice(0, 2).map((g) => mhz([g.lo, g.hi])).join(", ")}${gaps.length > 2 ? "…" : ""}` : ""}.`;
    }
    case "slow":
      return `Tracked within ${durText(s.horizonS)} from ${pct(p.pConfirm)} of starts — come back to its band more often than every ${ms(p.revisitMs)}, or dwell longer there.`;
    default:
      return "";
  }
}

const PAGE = 25;

/** The planner's tabs, and where the one open is kept (per browser). */
type PlannerView = "emitters" | "bands" | "priorities" | "build" | "settings";
const VIEW_KEY = "dwell-planner-view";
function readView(): PlannerView {
  try {
    const v = localStorage.getItem(VIEW_KEY);
    if (v === "emitters" || v === "bands" || v === "priorities" || v === "build" || v === "settings") return v;
  } catch {
    // None kept.
  }
  return "emitters";
}
/** The Modes an opened Emitter draws to start with (across its problems, worst first); more a page at a time. */

/** Where its illumination time comes from, short and in full. */
function illuminationNote(p: ModePlan, settings: PlannerSettings): { short: string; title: string } | null {
  if (!p.illuminationFrom) return null;
  if (p.illuminationFrom === "scan")
    return {
      short: `from its scan ${p.mode.scanName}`,
      title: `Worked out from its scan ${p.mode.scanName} (${patternName(p.mode.scanPattern ?? "")})${p.mode.scanFrom === "operational" ? `, its operational mode ${p.mode.scanFromOperational}'s` : ""}`,
    };
  if (p.illuminationFrom === "emitter")
    return { short: "its Emitter's", title: `Its Emitter's illumination time${p.mode.scanName ? ` (its scan, ${p.mode.scanName}, can't work one out)` : " (it has no scan)"}` };
  return {
    short: `${num(beamOf(p.mode, settings))}° beam${p.mode.beamFrom ? "" : ", default"}`,
    title: `Scan period × ${num(beamOf(p.mode, settings))}° ÷ 360° — ${
      p.mode.beamFrom === "scan"
        ? `the beamwidth of its scan, ${p.mode.scanName}`
        : p.mode.beamFrom === "emitter"
          ? "its Emitter's beamwidth (the narrowest of its scans)"
          : "the planner's default beamwidth: its Emitter has none — give one of its scans a beamwidth"
    }`,
  };
}

/** What its result had to assume, for want of its Emitter's data — so a low POI there reads as "fill this in", not as a verdict. */
export function assumedText(p: ModePlan, settings: PlannerSettings): string[] {
  return p.assumed.map((a) => {
    switch (a) {
      case "group_scan":
        return `no scan of its own: its EW Group's ${p.mode.scanS ? secs(p.mode.scanS) : "range"}${p.averaged ? ", averaged" : ""}`;
      case "default_beam":
        return `no beamwidth or illumination time: the default ${num(settings.beamwidthDeg)}°`;
      case "no_pri":
        return "no PRI: one collect assumed enough";
      case "no_confirmation":
        return "no confirmation quantity: 1 assumed";
    }
  });
}

/** RF ranges merged where they touch or overlap: "8700–8780, 9000–9080 MHz" (the first few). */
function mergedRanges(rfs: [number, number][]): string {
  const sorted = [...rfs].sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const [lo, hi] of sorted) {
    const last = out[out.length - 1];
    if (last && lo <= last[1] + 25) last[1] = Math.max(last[1], hi);
    else out.push([lo, hi]);
  }
  const shown = out.slice(0, 4).map(([a, b]) => `${num(a)}–${num(b)}`);
  return `${shown.join(", ")}${out.length > 4 ? ` and ${out.length - 4} more` : ""} MHz`;
}

/** One step of an intercept: its number, what it asks, the value, a line on it. */
function Step({ n, name, state, value, children }: { n: number; name: string; state: "good" | "warn" | "bad" | "none"; value: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className={`pb-step ${state}`}>
      <span className="pb-step-name">
        <span className="pb-step-n">{n}</span>
        {name}
      </span>
      <span className="pb-step-value">{value}</span>
      {children && <span className="pb-step-expl">{children}</span>}
    </div>
  );
}

/** "about 1 in 6", "about 40%". */
const chanceText = (p: number) => (p <= 0 ? "no" : p >= 0.999 ? "a sure" : p < 0.45 ? `about a 1-in-${Math.max(2, Math.round(1 / p))}` : `about a ${pct(p)}`);

/** Changes to the dwells that might raise a Mode's POI — each played against it, to say by how much. */
export { durText };

export function improvements(p: ModePlan, usable: PlannerDwell[], bw: number, s: PlannerSettings) {
  const cyc = (ds: PlannerDwell[]) => ds.reduce((n, d) => n + d.dwell_time_ms, 0);
  const cycle = cyc(usable);
  const starts: number[] = [];
  usable.reduce((t, d) => (starts.push(t), t + d.dwell_time_ms), 0);
  const cands: { what: string; dwells: PlannerDwell[] }[] = [];
  if (p.coverage < 1 - 1e-9) {
    const n = addForUncovered(usable, [p], bw, s);
    if (n.length > usable.length)
      cands.push({ what: `Add ${n.length - usable.length === 1 ? "a dwell" : `${n.length - usable.length} dwells`} for the RF of it no dwell reaches`, dwells: n });
  }
  if (p.issue === "too_short") {
    const n = roundToCollects(lengthenShort(usable, [p], s));
    cands.push({ what: `Lengthen the dwells on its band to ${ms(p.recommendedMs)} — long enough for ${s.pulses} pulses`, dwells: n });
  }
  if (p.covering.length && cycle > 0) {
    const i = p.covering.reduce((a, b) => (usable[b].dwell_time_ms > usable[a].dwell_time_ms ? b : a), p.covering[0]);
    const d = usable[i];
    // The same look again, half a cycle later.
    const target = (starts[i] + cycle / 2) % cycle;
    let k = starts.findIndex((t) => t >= target);
    if (k < 0) k = usable.length;
    const twice = [...usable.slice(0, k), { ...d }, ...usable.slice(k)];
    cands.push({ what: `Listen on its band twice a cycle: dwell ${i + 1} (${num(d.freq_mhz)} MHz, ${ms(d.dwell_time_ms)}) again half a cycle later`, dwells: twice });
    const longer = wholeCollects(d.dwell_time_ms * 2, d.collect_time_ms);
    cands.push({ what: `Make dwell ${i + 1} (${num(d.freq_mhz)} MHz) twice as long: ${ms(d.dwell_time_ms)} → ${ms(longer)}`, dwells: usable.map((x, j) => (j === i ? { ...x, dwell_time_ms: longer } : x)) });
    const others = usable.map((x, j) => ({ x, j })).filter((o) => !p.covering.includes(o.j));
    if (others.length) {
      const o = others.reduce((a, b) => (b.x.dwell_time_ms > a.x.dwell_time_ms ? b : a));
      const shorter = wholeCollects(o.x.dwell_time_ms / 2, o.x.collect_time_ms);
      if (shorter < o.x.dwell_time_ms)
        cands.push({
          what: `Shorten dwell ${o.j + 1} (${num(o.x.freq_mhz)} MHz): ${ms(o.x.dwell_time_ms)} → ${ms(shorter)} — the cycle comes round sooner, but less time on ${num(o.x.freq_mhz)} MHz`,
          dwells: usable.map((x, j) => (j === o.j ? { ...x, dwell_time_ms: shorter } : x)),
        });
    }
  }
  if (p.issue === "synchronism" || p.slideMs === 0) {
    const fix = breakSynchronism([p.mode], usable, bw, s);
    if (fix) cands.push({ what: `Break the synchronism: dwell ${fix.changed + 1} made ${ms(fix.dwells[fix.changed].dwell_time_ms)}`, dwells: fix.dwells });
  }
  return cands
    .map((c) => ({ ...c, after: planMode(p.mode, c.dwells, bw, s), cycleBefore: cycle, cycleAfter: cyc(c.dwells) }))
    .filter((c) => c.after.pConfirm > p.pConfirm + 0.005 || (c.after.pConfirm >= p.pConfirm - 1e-9 && c.after.medianTrackMs < p.medianTrackMs * 0.9))
    .sort((a, b) => b.after.pConfirm - a.after.pConfirm || a.after.medianTrackMs - b.after.medianTrackMs)
    .slice(0, 4);
}

/** A Mode's POI in plain words — what it means, why it's what it is — and changes that would raise it, worked out. */
function PoiExplain({
  p,
  usable,
  settings,
  bandwidth,
  cycle,
  onTry,
}: {
  p: ModePlan;
  usable: PlannerDwell[];
  settings: PlannerSettings;
  bandwidth: number;
  cycle: number;
  onTry?: (dwells: PlannerDwell[], what: string) => void;
}) {
  const options = useMemo(() => improvements(p, usable, bandwidth, settings), [p, usable, bandwidth, settings]);
  const q = Math.max(1, p.mode.confirmationQuantity ?? 1);
  const h = durText(settings.horizonS);
  const tracked = p.samples.filter((x) => Number.isFinite(x.c));
  const latest = tracked.length ? Math.max(...tracked.map((x) => x.c)) : Infinity;
  const what = `${q} intercept${q === 1 ? "" : "s"}, each enough good pulses to match the library`;
  // How often we're on its band long enough, and the chance each sweep of its beam finds us there.
  const looks = p.covering.filter((i) => (settings.within === "collect" ? usable[i].collect_time_ms : usable[i].dwell_time_ms) + 1e-9 >= p.needMs);
  const onBand = looks.reduce((n, i) => n + usable[i].dwell_time_ms, 0);
  const T = p.periodMs;
  const ill = p.illuminationMs;
  const perSweep = T != null && ill != null && cycle > 0 ? Math.min(1, looks.reduce((n, i) => n + Math.max(0, usable[i].dwell_time_ms + ill - p.needMs), 0) / cycle) : null;
  const dwellList = looks.length ? `dwell${looks.length === 1 ? "" : "s"} ${looks.map((i) => i + 1).join(", ")}` : "";
  // Given more time.
  const later = [30, 60, 120, 300]
    .filter((sec) => sec > settings.horizonS)
    .slice(0, 3)
    .map((sec) => ({ sec, poi: p.samples.reduce((n, x) => (x.c <= sec * 1000 ? n + x.w : n), 0) }))
    .filter((x) => x.poi > p.pConfirm + 0.005);

  let why: React.ReactNode;
  if (p.coverage === 0) why = <>No dwell reaches its RF ({mhz(p.mode.rf)}) — we never listen where it transmits.</>;
  else if (p.issue === "too_short")
    why = (
      <>
        Our looks on its band are at most {ms(p.longestLookMs)}, but {settings.pulses} pulses at its PRI take {ms(p.needMs)} — no single look sees enough good
        pulses to match it.
      </>
    );
  else if (p.issue === "illumination_too_short")
    why = (
      <>
        Its beam is on us only {ms(ill)} each sweep — less than the {ms(p.needMs)} {settings.pulses} pulses take. No dwell can fix that: we can&apos;t get enough good
        pulses in one sweep.
      </>
    );
  else if (T != null && ill != null)
    why = (
      <>
        Its beam sweeps past us every {ms(T)} and lights us for {ms(ill)}. We&apos;re on its band with a look long enough {ms(onBand)} of every {ms(cycle)} (
        {dwellList}, {pct(onBand / cycle)} of the time), so each sweep has {chanceText(perSweep ?? 0)} chance of finding us there.{" "}
        {perSweep && perSweep > 0 ? (
          <>
            A track needs {q === 1 ? "one such sweep" : `${q} such sweeps`}: about {Math.max(q, Math.round(q / perSweep))} sweeps — roughly{" "}
            {ms((q / perSweep) * T)} — on average.
          </>
        ) : null}
        {p.issue === "synchronism" && (
          <>
            {" "}
            But our {ms(cycle)} cycle and its {ms(T)} scan line up so our looks keep falling between its sweeps: from {pct(p.lockedOut)} of the starting moments we
            never get a track, however long.
          </>
        )}
        {p.coverage < 1 - 1e-9 && <> And our dwells reach only {pct(p.coverage)} of its RF — on the rest we never hear it.</>}
      </>
    );
  else
    why = (
      <>
        Its beam is on us all the time, so it&apos;s only about our cycle: we&apos;re on its band with a look long enough {ms(onBand)} of every {ms(cycle)} — a track (
        {q} look{q === 1 ? "" : "s"}) about every {ms(q * cycle)} at most.
        {p.coverage < 1 - 1e-9 && <> Our dwells reach only {pct(p.coverage)} of its RF.</>}
      </>
    );

  return (
    <div className="poi-explain">
      <div className="poi-words">
        <h4>In plain words</h4>
        <p className="poi-headline">
          <strong className={`pb-pct ${tone(p.pConfirm)}`}>POI {pct(p.pConfirm)}</strong> in {h}:{" "}
          {p.pConfirm >= 0.999 ? (
            <>
              whenever {p.mode.modeName} starts transmitting, we have a track on it ({what}) within {h} — at the latest after {ms(latest)}. That&apos;s as good as it
              gets for this time.
            </>
          ) : p.pConfirm <= 0.001 ? (
            <>
              whenever {p.mode.modeName} starts transmitting, we won&apos;t have a track on it ({what}) within {h}
              {Number.isFinite(p.medianTrackMs) ? <> — typically it takes {ms(p.medianTrackMs)}</> : null}.
            </>
          ) : (
            <>
              if {p.mode.modeName} starts transmitting at a moment we can&apos;t predict, there&apos;s a {pct(p.pConfirm)} chance we have a track on it ({what}) within{" "}
              {h}
              {Number.isFinite(p.medianTrackMs) ? <> — half the time within {ms(p.medianTrackMs)}</> : <> — more often than not, never</>}.
            </>
          )}
        </p>
        <p>
          <span className="poi-why">Why:</span> {why}
        </p>
        {(later.length > 0 || q > 1) && (
          <p className="hint-text">
            {later.length > 0 && <>Given longer: {later.map((x) => `${durText(x.sec)} ${pct(x.poi)}`).join(" · ")}. </>}
            {q > 1 && (
              <>
                One intercept alone (not a track) would come within {h} {pct(p.pWithin)} of the time — the {q} its confirmation quantity asks for is what costs.
              </>
            )}
          </p>
        )}
      </div>
      <div className="poi-raise">
        <h4>How to raise it</h4>
        {options.length ? (
          <ul>
            {options.map((o, k) => (
              <li key={k}>
                <span className="poi-option">{o.what}</span>
                <span className="poi-gain">
                  POI {pct(p.pConfirm)} → <strong className={tone(o.after.pConfirm)}>{pct(o.after.pConfirm)}</strong>
                  {Number.isFinite(o.after.medianTrackMs) && Math.abs(o.after.medianTrackMs - p.medianTrackMs) > 1 && (
                    <span className="hint-text"> · typically {Number.isFinite(p.medianTrackMs) ? ms(p.medianTrackMs) : "never"} → {ms(o.after.medianTrackMs)}</span>
                  )}
                  {o.cycleAfter !== o.cycleBefore && (
                    <span className="hint-text">
                      {" "}
                      · cycle {ms(o.cycleBefore)} → {ms(o.cycleAfter)}
                    </span>
                  )}
                </span>
                {onTry && (
                  <button type="button" className="button secondary small" onClick={() => onTry(o.dwells, `${p.mode.modeName}: ${o.what}`)}>
                    Try it
                  </button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="hint-text">
            {p.pConfirm >= 0.999 ? "Nothing to raise within this time." : "No single change to the dwells raises it — look at the time allowed, or how many pulses and intercepts it takes."}
          </p>
        )}
        {options.length > 0 && (
          <p className="hint-text">
            Each worked out for this Mode alone. <strong>Try it</strong> changes the unsaved dwells above; every Mode is checked again — keep it if it&apos;s better
            overall, then save.
          </p>
        )}
      </div>
    </div>
  );
}

/** One Mode as the four steps of an intercept — heard, long enough, back on its band often enough, the result — and what to do. */
function ModeSteps({
  p,
  usable,
  settings,
  bandwidth,
  cycle,
  onExplain,
}: {
  p: ModePlan;
  usable: PlannerDwell[];
  settings: PlannerSettings;
  bandwidth: number;
  cycle: number;
  /** Opens what it means and how to raise it — on its Emitter — for this Mode. */
  onExplain?: (p: ModePlan) => void;
}) {
  const heard = p.coverage === 0 ? "bad" : p.coverage < 1 - 1e-9 ? "warn" : "good";
  const longEnough = p.coverage === 0 ? "none" : p.issue === "too_short" ? "bad" : "good";
  const often =
    p.coverage === 0 || p.issue === "too_short"
      ? "none"
      : p.issue === "synchronism" || p.issue === "illumination_too_short"
        ? "bad"
        : p.issue === "slow"
          ? "warn"
          : "good";
  const result = p.coverage === 0 ? "bad" : tone(p.pConfirm);
  const q = Math.max(1, p.mode.confirmationQuantity ?? 1);
  const gaps = p.coverage > 0 && p.coverage < 1 ? uncoveredParts(p.mode.rf, usable, bandwidth) : [];
  const ill = illuminationNote(p, settings);
  const assumed = assumedText(p, settings);
  const scanText = p.illuminationMs == null ? "its beam is on us all the time" : `its beam is on us ${ms(p.illuminationMs)}${p.periodMs ? ` every ${ms(p.periodMs)}` : ""}`;
  const meta = [
    p.mode.priority != null ? `priority ${p.mode.priority}` : null,
    emissionNote(p.mode),
    p.scanOptions && p.scanOptions.length > 1 ? `worst of ${p.scanOptions.length} scans: ${p.scanOptions[0].scanName ?? "EW Group's"}` : null,
  ].filter(Boolean);
  return (
    <div className={`pb-mode ${ISSUE[p.issue].tone}`} role="group" aria-label={`Mode ${p.mode.modeName}`}>
      <div className="pb-mode-name">
        <Link to={`/emitters/${p.mode.emitterId}?tab=modes&mode=${encodeURIComponent(p.mode.modeName)}`} title="Open it in its Emitter">
          <strong>{p.mode.modeName}</strong>
        </Link>
        <span className="mono">{mhz(p.mode.rf)}</span>
        {meta.length > 0 && <span className="hint-text">{meta.join(" · ")}</span>}
        {assumed.length > 0 && (
          <span
            className="pb-assumed"
            title="Its Emitter doesn't give these, so the planner filled them in: the POI is an estimate. Add a scan (with its beamwidth) under the Emitter's Details or Operational modes for a real figure."
          >
            ⚠ Estimate — {assumed.join(" · ")}
          </span>
        )}
      </div>
      <Step n={1} name="Heard" state={heard} value={pct(p.coverage)}>
        {p.coverage === 0
          ? "no dwell reaches its RF"
          : `${p.covering.length === 1 ? "dwell" : "dwells"} ${p.covering.map((i) => i + 1).join(", ")}${gaps.length ? ` · not ${gaps.slice(0, 2).map((g) => mhz([g.lo, g.hi])).join(", ")}` : p.covering.length === 1 ? " reaches all of it" : " reach all of it"}`}
      </Step>
      <Step
        n={2}
        name="Long enough"
        state={longEnough}
        value={p.longestLookMs == null ? "—" : `${ms(p.longestLookMs)} ${p.issue === "too_short" ? "<" : "≥"} ${ms(p.needMs)}`}
      >
        {p.longestLookMs == null ? null : `its longest ${settings.within === "collect" ? "collect" : "dwell"} vs the time ${settings.pulses} pulses take`}
      </Step>
      <Step n={3} name="Back on its band" state={often} value={p.revisitMs == null ? "—" : `every ${ms(p.revisitMs)}`}>
        {p.revisitMs == null ? null : (
          <>
            {scanText}
            {ill && <span title={ill.title}> ({ill.short})</span>}
            {p.issue === "synchronism" && ` — in step: from ${pct(p.lockedOut)} of moments never a track`}
            {p.issue === "illumination_too_short" && " — shorter than it needs"}
            {p.slideMs != null && p.slideMs > 0 && p.issue !== "synchronism" && ` · our looks slide ${ms(p.slideMs)} a scan`}
            <ScanNote mode={p.mode} />
          </>
        )}
      </Step>
      <Step
        n={4}
        name="Result"
        state={result}
        value={
          <>
            {pct(p.pConfirm)} <span className="pb-unit">POI in {durText(settings.horizonS)}</span>
          </>
        }
      >
        {q > 1 ? `a track: ${q} intercepts · ` : ""}
        {Number.isFinite(p.medianTrackMs) ? `typically after ${ms(p.medianTrackMs)}` : "typically never"}
        {q > 1 && ` · first intercept ${pct(p.pWithin)} in ${durText(settings.horizonS)}`}
      </Step>
      <div className="pb-todo">
        <span className={`planner-issue ${ISSUE[p.issue].tone}`}>{ISSUE[p.issue].label}</span>
        <span className="planner-advice">{advice(p, usable, settings, cycle, bandwidth)}</span>
        {p.coverage > 0 && onExplain && (
          <button
            type="button"
            className="link-button pb-anim-toggle"
            aria-label={`Show ${p.mode.modeName}'s POI explained`}
            title="Opens at the top of its Emitter: what its POI means, how to raise it, and its scan against our cycle"
            onClick={() => onExplain(p)}
          >
            ↑ What it means, how to raise it
          </button>
        )}
      </div>
    </div>
  );
}

/** What an Emitter's POI means, how to raise it, and its radar scan against our dwell cycle — once for the Emitter, for
 * one of its Modes at a time (its worst to start with; "What it means" under a Mode picks that one). */
function EmitterExplain({
  id,
  plans,
  usable,
  bandwidth,
  settings,
  cycle,
  onTry,
  state,
  setState,
}: {
  id: string;
  plans: ModePlan[];
  usable: PlannerDwell[];
  bandwidth: number;
  settings: PlannerSettings;
  cycle: number;
  onTry?: (dwells: PlannerDwell[], what: string) => void;
  state: { open: boolean; key: string | null };
  setState: (x: { open: boolean; key: string | null }) => void;
}) {
  // Only Modes some dwell reaches have anything to explain; worst first (plans come that way).
  const drawable = plans.filter((p) => p.coverage > 0);
  if (!drawable.length || !usable.length) return null;
  const p = drawable.find((x) => x.mode.key === state.key) ?? drawable[0];
  // Only the worst PAGE to pick from (hundreds of options are slow), and the one shown; any other via its line below.
  const pickable = drawable.slice(0, PAGE).some((x) => x === p) ? drawable.slice(0, PAGE) : [...drawable.slice(0, PAGE), p];
  return (
    <div className="pb-emitter-scan" id={`pb-explain-${id}`}>
      <div className="pb-emitter-scan-head">
        <button type="button" className="link-button" aria-expanded={state.open} onClick={() => setState({ open: !state.open, key: p.mode.key })}>
          {state.open ? "▾" : "▸"} What it means, how to raise it, its scan against our cycle
        </button>
        {drawable.length > 1 ? (
          <label className="planner-setting">
            for Mode
            <select value={p.mode.key} onChange={(e) => setState({ open: true, key: e.target.value })} aria-label="The Mode explained">
              {pickable.map((x, k) => (
                <option key={x.mode.key} value={x.mode.key}>
                  {x.mode.modeName} — POI {pct(x.pConfirm)}
                  {k === 0 ? " (worst)" : ""}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <span className="hint-text">for {p.mode.modeName}</span>
        )}
      </div>
      {state.open && (
        <div className="pb-anim">
          <PoiExplain p={p} usable={usable} settings={settingsFor(p.mode, settings)} bandwidth={bandwidth} cycle={cycle} onTry={onTry} />
          <h4 className="poi-anim-head">Its scan against our cycle</h4>
          <ScanAnimation key={p.mode.key} plan={p} dwells={usable} bw={bandwidth} settings={settingsFor(p.mode, settings)} />
        </div>
      )}
    </div>
  );
}

/** One Mode in a line — its POI, how soon, its problem and what to do — opening to its four steps. */
function ModeRow({
  p,
  usable,
  settings,
  bandwidth,
  cycle,
  onExplain,
}: {
  p: ModePlan;
  usable: PlannerDwell[];
  settings: PlannerSettings;
  bandwidth: number;
  cycle: number;
  onExplain?: (p: ModePlan) => void;
}) {
  const [open, setOpen] = useState(false);
  const own = settingsFor(p.mode, settings);
  const todo = advice(p, usable, own, cycle, bandwidth);
  const assumed = p.assumed.length ? assumedText(p, settings) : [];
  return (
    <>
      <tr className={open ? "pb-row open" : "pb-row"}>
        <td>
          <button
            type="button"
            className="link-button pb-row-toggle"
            aria-expanded={open}
            aria-label={`${open ? "Hide" : "Show"} ${p.mode.modeName}'s steps`}
            onClick={() => setOpen((x) => !x)}
          >
            <span className="pb-twist">{open ? "▾" : "▸"}</span> <strong>{p.mode.modeName}</strong>
          </button>
        </td>
        <td className="mono pb-row-rf">{mhz(p.mode.rf)}</td>
        <td className="num">
          <strong className={`pb-pct ${p.coverage === 0 ? "bad" : p.mode.need ? (p.met ? "good" : p.pConfirm >= p.mode.need.poi / 2 ? "warn" : "bad") : tone(p.pConfirm)}`}>
            {pct(p.pConfirm)}
          </strong>
          {p.mode.need && (
            <span className="pb-need" title={`Priority ${p.mode.need.priority}${p.mode.need.from === "manual" ? " (set here)" : p.mode.need.from === "none" ? " (none set: the lowest)" : ""}: needs a track within ${durText(p.mode.need.horizonS)} from ${pct(p.mode.need.poi)} of starts`}>
              {" "}
              of {pct(p.mode.need.poi)} in {durText(p.mode.need.horizonS)}
            </span>
          )}
        </td>
        <td className="num hint-text">{Number.isFinite(p.medianTrackMs) ? ms(p.medianTrackMs) : "never"}</td>
        <td className="pb-row-todo" title={todo || undefined}>
          {todo || <span className="hint-text">—</span>}
        </td>
        <td>
          {assumed.length > 0 && (
            <span className="planner-issue warn" title={`Estimate: ${assumed.join("; ")}`}>
              ⚠ estimate
            </span>
          )}
        </td>
      </tr>
      {open && (
        <tr className="pb-row-detail">
          <td colSpan={6}>
            <ModeSteps p={p} usable={usable} settings={own} bandwidth={bandwidth} cycle={cycle} onExplain={onExplain} />
          </td>
        </tr>
      )}
    </>
  );
}

/** An Emitter's result in plain words: how many of its Modes are tracked in time, its worst, and what's wrong where. */
function EmitterWords({ name, plans, usable, settings, cycle, bandwidth }: { name: string; plans: ModePlan[]; usable: PlannerDwell[]; settings: PlannerSettings; cycle: number; bandwidth: number }) {
  const sc = scorePlans(plans);
  const worst = plans.reduce((a, p) => (p.pConfirm < a.pConfirm ? p : a), plans[0]);
  const typical = Number.isFinite(worst.medianTrackMs) ? `, typically after ${ms(worst.medianTrackMs)}` : ", never typically";
  const kinds = (Object.keys(ISSUE) as Issue[]).filter((k) => k !== "ok" && plans.some((p) => p.issue === k));
  const one = sc.n === 1;
  // What they must reach: all one requirement (all equal, or one priority), or each its own priority's.
  const needs = new Set(plans.map((p) => (p.mode.need ? `${p.mode.need.priority}` : "")));
  const need = plans[0].mode.need;
  const what =
    needs.size > 1
      ? "what their priority needs"
      : need
        ? `priority ${need.priority}'s need — a track within ${durText(need.horizonS)} from ${pct(need.poi)} of the moments ${name} could start`
        : `a track within ${durText(settings.horizonS)} from 90% or more of the moments ${name} could start`;
  return (
    <div className="pb-words">
      <h4>In plain words</h4>
      <p className="poi-headline">
        {sc.good === sc.n ? (
          <>
            <strong className="pb-pct good">{one ? "Its Mode meets" : `All ${sc.n} Modes meet`}</strong> {what}. The worst, {worst.mode.modeName}: POI{" "}
            {pct(worst.pConfirm)}
            {typical}.
          </>
        ) : (
          <>
            <strong className={`pb-pct ${tone(sc.good / sc.n)}`}>
              {sc.good} of {sc.n}
            </strong>{" "}
            of {name}&apos;s Modes meet {what}. Its worst, {worst.mode.modeName}: POI {pct(worst.pConfirm)}
            {typical}.
          </>
        )}
      </p>
      {kinds.length > 0 && (
        <ul className="pb-words-list">
          {kinds.map((k) => {
            const items = plans.filter((p) => p.issue === k);
            const w = items[0];
            const n = `${items.length} Mode${items.length === 1 ? "" : "s"}`;
            return (
              <li key={k}>
                <span className={`planner-issue ${ISSUE[k].tone}`}>{ISSUE[k].label}</span> {n}
                {k === "not_covered" ? (
                  <> — no dwell reaches {mergedRanges(items.map((p) => p.mode.rf))}.</>
                ) : (
                  <>
                    {items.length > 1 ? `; the worst, ${w.mode.modeName}` : `, ${w.mode.modeName}`}: {advice(w, usable, settingsFor(w.mode, settings), cycle, bandwidth)}
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** Changes to the dwells that would raise an Emitter — each played against all its Modes, in the background — best first. */
function EmitterRaise({
  plans,
  modes,
  usable,
  bandwidth,
  settings,
  onTry,
  auto,
}: {
  plans: ModePlan[];
  modes: PlannerMode[];
  usable: PlannerDwell[];
  bandwidth: number;
  settings: PlannerSettings;
  onTry?: (dwells: PlannerDwell[], what: string) => void;
  /** Work them out straight away (only a few Emitters open); else on asking. */
  auto: boolean;
}) {
  const [asked, setAsked] = useState(false);
  const run = auto || asked;
  const before = useMemo(() => scorePlans(plans), [plans]);
  const cycle = usable.reduce((n, d) => n + d.dwell_time_ms, 0);
  const cands = useMemo(() => {
    if (!usable.length) return [];
    const out: { what: string; dwells: PlannerDwell[] }[] = [];
    if (plans.some((p) => p.coverage < 1 - 1e-9)) {
      const n = addForUncovered(usable, plans, bandwidth, settings);
      const k = n.length - usable.length;
      if (k > 0) out.push({ what: `Add ${k === 1 ? "a dwell" : `${k} dwells`} for its RF no dwell reaches`, dwells: n });
    }
    if (plans.some((p) => p.issue === "too_short")) {
      const n = roundToCollects(lengthenShort(usable, plans, settings));
      if (n.some((d, i) => d.dwell_time_ms !== usable[i]?.dwell_time_ms)) out.push({ what: "Lengthen the dwells on its bands that are too short for its pulses", dwells: n });
    }
    // The worst of each of its problems (one some dwell reaches): its own ways up, tried on all its Modes.
    const seen = new Set<Issue>();
    for (const p of plans) {
      if (p.coverage <= 0 || p.issue === "ok" || seen.has(p.issue) || seen.size >= 3) continue;
      seen.add(p.issue);
      for (const c of improvements(p, usable, bandwidth, settings)) out.push({ what: `${c.what} (worked out for ${p.mode.modeName})`, dwells: c.dwells });
    }
    const keys = new Set<string>();
    return out
      .filter((c) => {
        const k = c.dwells.map((d) => `${d.freq_mhz},${d.dwell_time_ms},${d.collect_time_ms}`).join(";");
        if (keys.has(k)) return false;
        keys.add(k);
        return true;
      })
      .slice(0, 8);
  }, [plans, usable, bandwidth, settings]);
  const [scores, setScores] = useState<{ cands: typeof cands; scores: PlanScore[] } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setScores(null);
    setFailed(false);
    if (!cands.length || !run) return;
    const job = scoreSets(modes, cands.map((c) => c.dwells), bandwidth, settings);
    let live = true;
    job.result.then(
      (sc) => live && setScores({ cands, scores: sc }),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
      job.cancel();
    };
  }, [cands, modes, bandwidth, settings, run]);

  if (before.good === before.n && before.worst >= 0.999) return null;
  const options = scores
    ? scores.cands
        .map((c, i) => ({ ...c, after: scores.scores[i], cycleAfter: c.dwells.reduce((n, d) => n + d.dwell_time_ms, 0) }))
        .filter((c) => better(c.after, before))
        .sort((a, b) => (better(a.after, b.after) ? -1 : better(b.after, a.after) ? 1 : 0))
        .slice(0, 4)
    : [];
  return (
    <div className="poi-raise pb-raise">
      <h4>How to raise it</h4>
      {!cands.length ? (
        <p className="hint-text">Nothing to try from these dwells — its problems need data on the Emitter, or fewer pulses to detect.</p>
      ) : !run ? (
        <button type="button" className="button secondary small" onClick={() => setAsked(true)}>
          Work out {cands.length} way{cands.length === 1 ? "" : "s"} to raise it
        </button>
      ) : failed ? (
        <p className="hint-text">Couldn&apos;t work them out — open a Mode below for its own.</p>
      ) : !scores ? (
        <p className="hint-text planner-busy" role="status">
          Trying {cands.length} change{cands.length === 1 ? "" : "s"} on all {before.n} of its Modes…
        </p>
      ) : !options.length ? (
        <p className="hint-text">None of the changes tried helps it overall — open a Mode below for its own.</p>
      ) : (
        <>
          <ul>
            {options.map((o) => (
              <li key={o.what}>
                <span className="poi-option">{o.what}</span>
                <span className="poi-gain">
                  {before.good} → <strong className={tone(o.after.good / o.after.n)}>{o.after.good}</strong> of {o.after.n} Modes{" "}
                  {plans.some((p) => p.mode.need) ? "meet theirs" : "at 90%+"}
                  <span className="hint-text">
                    {" "}
                    · worst {pct(before.worst)} → {pct(o.after.worst)} · average {pct(before.mean)} → {pct(o.after.mean)}
                    {o.cycleAfter !== cycle && ` · cycle ${ms(cycle)} → ${ms(o.cycleAfter)}`}
                  </span>
                </span>
                {onTry && (
                  <button type="button" className="button secondary small" onClick={() => onTry(o.dwells, o.what)}>
                    Try it
                  </button>
                )}
              </li>
            ))}
          </ul>
          <p className="hint-text">
            Each tried on all its Modes. <strong>Try it</strong> changes the unsaved dwells above; every Emitter is checked again — keep it if
            it&apos;s better overall, then save.
          </p>
        </>
      )}
    </div>
  );
}

/** An Emitter with fewer Modes than this lists them as soon as it's opened; more, and they wait behind their problems. */
const FEW_MODES = 8;

/** The Emitters: a line each — its worst Mode's POI as a bar, how many of its Modes are tracked in time, its problems —
 * folded by default. Opened: the Emitter in plain words, ways to raise it, one of its Modes explained, and its Modes
 * behind a button per problem (listed straight away for a few, or for a search), a page at a time. */
function PlannerBoard({
  plans,
  shownPlans,
  modes,
  usable,
  settings,
  bandwidth,
  cycle,
  onTry,
  open,
  setOpen,
  listMatches,
}: {
  /** Every Mode's result: an Emitter's numbers are over all its Modes. */
  plans: ModePlan[];
  /** Those the search and filters keep: they say which Emitters show, and which Modes a search lists. */
  shownPlans: ModePlan[];
  modes: PlannerMode[];
  usable: PlannerDwell[];
  settings: PlannerSettings;
  bandwidth: number;
  cycle: number;
  onTry?: (dwells: PlannerDwell[], what: string) => void;
  /** The Emitters opened. */
  open: Set<string>;
  setOpen: (f: (o: Set<string>) => Set<string>) => void;
  /** A search or filter: every Emitter shown is open, its matching Modes listed. */
  listMatches: boolean;
}) {
  const [shownCount, setShownCount] = useState<Map<string, number>>(new Map());
  // Each Emitter's "what it means, how to raise it": open or not, and for which of its Modes.
  const [explain, setExplain] = useState<Map<string, { open: boolean; key: string | null }>>(new Map());
  const explainMode = (p: ModePlan) => {
    setExplain((m) => new Map(m).set(p.mode.emitterId, { open: true, key: p.mode.key }));
    requestAnimationFrame(() => document.getElementById(`pb-explain-${p.mode.emitterId}`)?.scrollIntoView({ block: "start", behavior: "smooth" }));
  };
  // The problems whose Modes are listed, per Emitter ("emitter:issue").
  const [listed, setListed] = useState<Set<string>>(new Set());
  const byEmitter = useMemo(() => {
    const out = new Map<string, { id: string; name: string; plans: ModePlan[]; modes: PlannerMode[]; shown: ModePlan[] }>();
    for (const p of plans) {
      const g = out.get(p.mode.emitterId) ?? { id: p.mode.emitterId, name: p.mode.emitterName, plans: [], modes: [], shown: [] };
      g.plans.push(p);
      out.set(p.mode.emitterId, g);
    }
    for (const m of modes) out.get(m.emitterId)?.modes.push(m);
    for (const p of shownPlans) out.get(p.mode.emitterId)?.shown.push(p);
    // Plans come problems first: each Emitter's first is its worst; the Emitters in that order too — or, prioritised,
    // the highest priority first, then the most Modes missing what they need.
    const list = [...out.values()];
    if (!list.some((g) => g.plans.some((p) => p.mode.need))) return list;
    const top = (g: (typeof list)[number]) => Math.max(...g.plans.map((p) => p.mode.need?.priority ?? 0));
    const misses = (g: (typeof list)[number]) => g.plans.filter((p) => !p.met).length;
    return list.map((g, i) => ({ g, i })).sort((a, b) => top(b.g) - top(a.g) || misses(b.g) - misses(a.g) || a.i - b.i).map((x) => x.g);
  }, [plans, shownPlans, modes]);
  const groups = byEmitter.filter((g) => g.shown.length);
  if (!groups.length) return <p className="hint-text">No Emitter or Mode matches.</p>;

  const table = (key: string, items: ModePlan[]) => {
    const n = shownCount.get(key) ?? PAGE;
    return (
      <>
        <div className="pb-mode-table-wrap">
          <table className="data-table pb-mode-table">
            <colgroup>
              <col className="pb-col-mode" />
              <col className="pb-col-rf" />
              <col className="pb-col-poi" />
              <col className="pb-col-typ" />
              <col />
              <col className="pb-col-est" />
            </colgroup>
            <thead>
              <tr>
                <th>Mode</th>
                <th>RF</th>
                <th className="num" title={`Probability of a track within ${durText(settings.horizonS)}`}>
                  POI
                </th>
                <th className="num" title="Half the starting moments get a track by then">
                  Typically
                </th>
                <th>What to do</th>
                <th aria-label="Estimate" />
              </tr>
            </thead>
            <tbody>
              {items.slice(0, n).map((p) => (
                <ModeRow key={p.mode.key} p={p} usable={usable} settings={settings} bandwidth={bandwidth} cycle={cycle} onExplain={explainMode} />
              ))}
            </tbody>
          </table>
        </div>
        {items.length > n && (
          <button type="button" className="button secondary small pb-more" onClick={() => setShownCount((m) => new Map(m).set(key, n + PAGE))}>
            Show {Math.min(PAGE, items.length - n)} more ({items.length - n} left, worst first)
          </button>
        )}
      </>
    );
  };

  return (
    <div className="pb" role="list" aria-label="Emitters">
      {groups.map((g) => {
        const worst = g.plans[0];
        const isOpen = listMatches || open.has(g.id);
        const sc = scorePlans(g.plans);
        const counts = new Map<Issue, number>();
        for (const p of g.plans) counts.set(p.issue, (counts.get(p.issue) ?? 0) + 1);
        const estimates = g.plans.filter((p) => p.assumed.length > 0);
        const kinds = (Object.keys(ISSUE) as Issue[]).filter((k) => counts.get(k));
        const few = g.plans.length <= FEW_MODES;
        // Its priorities, highest first (none: all equal).
        const prios = [...new Set(g.plans.map((p) => p.mode.need?.priority).filter((x): x is number => x != null))].sort((a, b) => b - a);
        const from = g.plans[0].mode.need?.from;
        const prioTitle = `Priority ${prios.length === 1 ? prios[0] : `${prios[prios.length - 1]}–${prios[0]} (by EW Group)`}${from === "manual" ? ", set for this strategy" : from === "none" ? ": none set, so the lowest" : ", from the library"}`;
        return (
          <section key={g.id} className={`pb-emitter${isOpen ? " open" : ""}`} role="listitem" aria-label={`Emitter ${g.name}`}>
            <button
              type="button"
              className="pb-head"
              aria-expanded={isOpen}
              onClick={() =>
                setOpen((o) => {
                  const x = new Set(o);
                  if (x.has(g.id)) x.delete(g.id);
                  else x.add(g.id);
                  return x;
                })
              }
            >
              <span className="pb-twist">{isOpen ? "▾" : "▸"}</span>
              <span className="pb-name">
                <strong>
                  {prios.length > 0 && (
                    <span className="pb-prio" title={prioTitle}>
                      {prios.length === 1 ? prios[0] : `${prios[prios.length - 1]}–${prios[0]}`}
                    </span>
                  )}
                  {g.name}
                </strong>
                <span className="hint-text" title={prios.length ? "Its Modes that meet what their priority needs" : "Its Modes tracked within the time allowed from 90% or more of starting moments"}>
                  {prios.length
                    ? sc.good === sc.n
                      ? `${sc.n} Mode${sc.n === 1 ? "" : "s"}, all meet theirs`
                      : `${sc.good} of ${sc.n} Modes meet theirs`
                    : sc.good === sc.n
                      ? `${sc.n} Mode${sc.n === 1 ? "" : "s"}, all at 90%+`
                      : `${sc.good} of ${sc.n} Modes at 90%+`}
                </span>
              </span>
              <span className="pb-issues">
                {kinds
                  .filter((k) => k !== "ok")
                  .map((k) => (
                    <span key={k} className={`planner-issue ${ISSUE[k].tone}`}>
                      {counts.get(k)} {ISSUE[k].label.toLowerCase()}
                    </span>
                  ))}
                {kinds.every((k) => k === "ok") && <span className="planner-issue good">all OK</span>}
                {estimates.length > 0 && (
                  <span
                    className="planner-issue warn"
                    title="Its Emitter doesn't give everything the planner needs, so it filled some in: these POIs are estimates. See what's missing on the Emitter's Operational modes tab."
                  >
                    ⚠ {estimates.length} estimate{estimates.length === 1 ? "" : "s"}
                  </span>
                )}
              </span>
              <span className="pb-bar" title={`Its worst Mode, ${worst.mode.modeName}: POI ${pct(worst.pConfirm)} within ${durText(worst.mode.need?.horizonS ?? settings.horizonS)} (a track: its confirmation quantity of intercepts)`}>
                <span className={`pb-fill ${tone(worst.pConfirm)}`} style={{ width: `${Math.max(1, worst.pConfirm * 100)}%` }} />
              </span>
              <span className="pb-score">
                <strong className={`pb-pct ${tone(worst.pConfirm)}`}>{pct(worst.pConfirm)}</strong>
                <span className="hint-text"> worst POI · {Number.isFinite(worst.medianTrackMs) ? `typically ${ms(worst.medianTrackMs)}` : "typically never"}</span>
              </span>
            </button>
            {isOpen && (
              <div className="pb-modes">
                <div className="pb-emitter-top">
                  <EmitterWords name={g.name} plans={g.plans} usable={usable} settings={settings} cycle={cycle} bandwidth={bandwidth} />
                  <EmitterRaise plans={g.plans} modes={g.modes} usable={usable} bandwidth={bandwidth} settings={settings} onTry={onTry} auto={!listMatches && open.size <= 3} />
                </div>
                <EmitterExplain
                  id={g.id}
                  plans={g.plans}
                  usable={usable}
                  bandwidth={bandwidth}
                  settings={settings}
                  cycle={cycle}
                  onTry={onTry}
                  state={explain.get(g.id) ?? { open: false, key: null }}
                  setState={(x) => setExplain((m) => new Map(m).set(g.id, x))}
                />
                {listMatches ? (
                  <div className="pb-issue-group">
                    <p className="hint-text pb-matching">
                      {g.shown.length} of its {g.plans.length} Modes match:
                    </p>
                    {table(`${g.id}:match`, g.shown)}
                  </div>
                ) : few ? (
                  <div className="pb-issue-group">{table(`${g.id}:all`, g.plans)}</div>
                ) : (
                  <>
                    <div className="pb-mode-chips" role="group" aria-label={`${g.name}'s Modes`}>
                      <span className="hint-text">Its Modes:</span>
                      {kinds.map((k) => {
                        const key = `${g.id}:${k}`;
                        const on = listed.has(key);
                        return (
                          <button
                            key={k}
                            type="button"
                            className={`planner-issue ${ISSUE[k].tone} planner-filter${on ? " active" : ""}`}
                            aria-pressed={on}
                            title={on ? "Hide them" : "List them, worst first"}
                            onClick={() =>
                              setListed((x) => {
                                const y = new Set(x);
                                if (on) y.delete(key);
                                else y.add(key);
                                return y;
                              })
                            }
                          >
                            {counts.get(k)} {ISSUE[k].label.toLowerCase()}
                          </button>
                        );
                      })}
                    </div>
                    {kinds
                      .filter((k) => listed.has(`${g.id}:${k}`))
                      .map((k) => (
                        <div key={k} className="pb-issue-group">
                          <h5 className="pb-issue-title">
                            <span className={`planner-issue ${ISSUE[k].tone}`}>{ISSUE[k].label}</span> {counts.get(k)} Mode{counts.get(k) === 1 ? "" : "s"}
                          </h5>
                          {table(`${g.id}:${k}`, g.plans.filter((p) => p.issue === k))}
                        </div>
                      ))}
                  </>
                )}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}

/** Where the preview's Now → built keeps its view (by Emitter or by Mode), per browser. */
const NOW_BUILT_VIEW_KEY = "auto-build-now-built-view";

/** The Modes a dwell reaches, by Emitter: "X-band search · 120 Modes" — the first few Emitters, the rest counted (all on hover). */
function reachText(plans: ModePlan[]): { shown: { name: string; modes: number }[]; more: number; all: string } {
  const by = new Map<string, { name: string; modes: number }>();
  for (const p of plans) {
    const e = by.get(p.mode.emitterId) ?? { name: p.mode.emitterName, modes: 0 };
    e.modes++;
    by.set(p.mode.emitterId, e);
  }
  const list = [...by.values()].sort((a, b) => b.modes - a.modes);
  return { shown: list.slice(0, 3), more: Math.max(0, list.length - 3), all: list.map((e) => `${e.name}: ${e.modes} Mode${e.modes === 1 ? "" : "s"}`).join("\n") };
}

/** The built dwells, a line each: band, N × collect, the Emitters it reaches (by count of Modes), and why it's that long — a page at a time. */
function DwellsWhy({ r, base, fill, bandwidth, settings }: { r: OptimizeResult; base: number; fill: number; bandwidth: number; settings: PlannerSettings }) {
  const [shown, setShown] = useState(PAGE);
  return (
    <>
      <div className="pb-mode-table-wrap">
        <table className="data-table planner-auto-table">
          <thead>
            <tr>
              <th className="num">#</th>
              <th>Band</th>
              <th className="num">Dwell</th>
              <th className="num">Collect</th>
              <th>Reaches</th>
              <th>Why this long</th>
            </tr>
          </thead>
          <tbody>
            {r.dwells.slice(0, shown).map((d, i) => {
              const b = r.bands.find((x) => Math.abs(x.freq_mhz - d.freq_mhz) < 1e-6);
              const n = Math.round(d.dwell_time_ms / d.collect_time_ms);
              const reaching = reachText(r.plans.filter((p) => p.covering.includes(i)));
              const visit = r.dwells.slice(0, i + 1).filter((x) => x.freq_mhz === d.freq_mhz).length;
              // The Emitter named only where the dwell reaches more than one.
              const who = (x: { modeName: string; emitterName: string }) => (reaching.shown.length + reaching.more > 1 ? `${x.modeName} (${x.emitterName})` : x.modeName);
              const why = [
                b?.raisedFor ? `collect ${Math.round(b.collect_time_ms / base)} × ${ms(base)}: ${who(b.raisedFor)} has a ${ms(b.raisedFor.frameMs)} frame, ${fill}× over` : null,
                b?.minFor && settings.within === "dwell"
                  ? `at least ${b.minCollects} collect${b.minCollects === 1 ? "" : "s"}: ${who(b.minFor)}'s ${settings.pulses} pulses take ${ms(b.minFor.needMs)}, the longest here`
                  : b?.minFor
                    ? `${who(b.minFor)}'s ${settings.pulses} pulses (${ms(b.minFor.needMs)}) in one collect`
                    : null,
                b && n > b.minCollects ? `${n - b.minCollects} more: raised the POI` : null,
                visit > 1 ? "its band again, about half a cycle on" : null,
              ].filter(Boolean);
              return (
                <tr key={i}>
                  <td className="num">{i + 1}</td>
                  <td className="mono">{mhz([d.freq_mhz - bandwidth / 2, d.freq_mhz + bandwidth / 2])}</td>
                  <td className="num">
                    {ms(d.dwell_time_ms)} <span className="hint-text">({n} × {ms(d.collect_time_ms)})</span>
                  </td>
                  <td className="num">{ms(d.collect_time_ms)}</td>
                  <td title={reaching.all || undefined}>
                    {reaching.shown.length ? (
                      <span className="auto-reach">
                        {reaching.shown.map((e) => (
                          <span key={e.name}>
                            {e.name} <span className="hint-text">· {e.modes} Mode{e.modes === 1 ? "" : "s"}</span>
                          </span>
                        ))}
                        {reaching.more > 0 && <span className="hint-text">+{reaching.more} more Emitter{reaching.more === 1 ? "" : "s"}</span>}
                      </span>
                    ) : (
                      <span className="hint-text">—</span>
                    )}
                  </td>
                  <td className="hint-text">{why.join(" · ") || "the least it can be"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {r.dwells.length > shown && (
        <button type="button" className="button secondary small pb-more" onClick={() => setShown(shown + PAGE)}>
          Show {Math.min(PAGE, r.dwells.length - shown)} more dwells ({r.dwells.length - shown} left)
        </button>
      )}
    </>
  );
}

/** Each Mode's POI now and built — by Emitter, a line each (its worst Mode, the average, its problems), opened to its Modes worst first, a page at a time. */
function ModesNowBuilt({ plans, before, settings }: { plans: ModePlan[]; before: Map<string, ModePlan> | null; settings: PlannerSettings }) {
  const groups = useMemo(() => {
    const out = new Map<string, { id: string; name: string; plans: ModePlan[] }>();
    for (const p of plans) {
      const g = out.get(p.mode.emitterId) ?? { id: p.mode.emitterId, name: p.mode.emitterName, plans: [] };
      g.plans.push(p);
      out.set(p.mode.emitterId, g);
    }
    for (const g of out.values()) g.plans.sort((a, b) => a.pConfirm - b.pConfirm || a.mode.modeName.localeCompare(b.mode.modeName, undefined, { numeric: true }));
    // Worst-off Emitter first.
    return [...out.values()].sort((a, b) => a.plans[0].pConfirm - b.plans[0].pConfirm || a.name.localeCompare(b.name));
  }, [plans]);
  // Few Modes: all open. Many: folded, a line per Emitter.
  const [open, setOpen] = useState<Set<string>>(() => new Set(plans.length <= 20 ? groups.map((g) => g.id) : []));
  const [shown, setShown] = useState<Map<string, number>>(new Map());
  const [view, setViewState] = useState<"emitter" | "mode">(() => {
    try {
      return localStorage.getItem(NOW_BUILT_VIEW_KEY) === "mode" ? "mode" : "emitter";
    } catch {
      return "emitter";
    }
  });
  const setView = (v: "emitter" | "mode") => {
    setViewState(v);
    try {
      localStorage.setItem(NOW_BUILT_VIEW_KEY, v);
    } catch {
      // Not kept: by Emitter next time.
    }
  };
  const [modesShown, setModesShown] = useState(PAGE);
  const byMode = useMemo(
    () => [...plans].sort((a, b) => a.pConfirm - b.pConfirm || a.mode.emitterName.localeCompare(b.mode.emitterName) || a.mode.modeName.localeCompare(b.mode.modeName, undefined, { numeric: true })),
    [plans],
  );
  const typ = (v: number) => (Number.isFinite(v) ? ms(v) : "never");
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  const poiCell = (p: ModePlan) => {
    const was = before?.get(p.mode.key);
    return (
      <>
        <td className="num">
          <span className="auto-poi-cell">
            <PoiNowBuilt now={was?.pConfirm ?? null} built={p.pConfirm} />
            <span>
              {was && <span className="hint-text">{pct(was.pConfirm)} → </span>}
              <strong className={`pb-pct ${tone(p.pConfirm)}`}>{pct(p.pConfirm)}</strong>
            </span>
          </span>
        </td>
        <td className="num">
          {was && <span className="hint-text">{typ(was.medianTrackMs)} → </span>}
          {typ(p.medianTrackMs)}
        </td>
        <td>
          <span className={`planner-issue ${ISSUE[p.issue].tone}`}>{ISSUE[p.issue].label}</span>
        </td>
      </>
    );
  };
  const head = (
    <div className="auto-nowbuilt-head">
      <h4 className="planner-auto-head">Now → built</h4>
      <span className="theme-toggle" role="group" aria-label="Show it">
        <button type="button" className={view === "emitter" ? "active" : ""} aria-pressed={view === "emitter"} title="A line per Emitter: its worst Mode, the average, its problems" onClick={() => setView("emitter")}>
          By Emitter
        </button>
        <button type="button" className={view === "mode" ? "active" : ""} aria-pressed={view === "mode"} title="Every Mode, worst first" onClick={() => setView("mode")}>
          By Mode
        </button>
      </span>
      <span className="hint-text">
        {groups.length} Emitter{groups.length === 1 ? "" : "s"} · {plans.length} Mode{plans.length === 1 ? "" : "s"}
      </span>
    </div>
  );
  if (view === "mode")
    return (
      <>
        {head}
        <div className="pb-mode-table-wrap">
          <table className="data-table planner-auto-table auto-modes">
            <thead>
              <tr>
                <th>Mode</th>
                <th>Emitter</th>
                <th className="num" title={`Probability of a track within ${durText(settings.horizonS)}: now → built`}>
                  POI
                </th>
                <th className="num" title="Half the starting moments get a track by then: now → built">
                  Typically
                </th>
                <th>Built</th>
              </tr>
            </thead>
            <tbody>
              {byMode.slice(0, modesShown).map((p) => (
                <tr key={p.mode.key}>
                  <td>
                    <strong>{p.mode.modeName}</strong>
                  </td>
                  <td>{p.mode.emitterName}</td>
                  {poiCell(p)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {byMode.length > modesShown && (
          <button type="button" className="button secondary small pb-more" onClick={() => setModesShown(modesShown + PAGE)}>
            Show {Math.min(PAGE, byMode.length - modesShown)} more ({byMode.length - modesShown} left, worst first)
          </button>
        )}
      </>
    );
  return (
    <>
    {head}
    <div className="pb-mode-table-wrap">
      <table className="data-table planner-auto-table auto-modes">
        <thead>
          <tr>
            <th>Emitter / Mode</th>
            <th className="num" title={`Probability of a track within ${durText(settings.horizonS)}: now → built`}>
              POI
            </th>
            <th className="num" title="Half the starting moments get a track by then: now → built">
              Typically
            </th>
            <th>Built</th>
          </tr>
        </thead>
        {groups.map((g) => {
          const isOpen = open.has(g.id);
          const worst = g.plans[0];
          const wasWorst = before?.get(worst.mode.key);
          const avgNow = before ? mean(g.plans.map((p) => before.get(p.mode.key)?.pConfirm ?? 0)) : null;
          const avg = mean(g.plans.map((p) => p.pConfirm));
          const counts = new Map<Issue, number>();
          for (const p of g.plans) counts.set(p.issue, (counts.get(p.issue) ?? 0) + 1);
          const n = shown.get(g.id) ?? PAGE;
          return (
            <tbody key={g.id} className="auto-emitter">
              <tr className="auto-emitter-row">
                <td>
                  <button
                    type="button"
                    className="link-button pb-row-toggle"
                    aria-expanded={isOpen}
                    onClick={() =>
                      setOpen((o) => {
                        const x = new Set(o);
                        if (x.has(g.id)) x.delete(g.id);
                        else x.add(g.id);
                        return x;
                      })
                    }
                  >
                    <span className="pb-twist">{isOpen ? "▾" : "▸"}</span> <strong>{g.name}</strong>{" "}
                    <span className="hint-text">
                      {g.plans.length} Mode{g.plans.length === 1 ? "" : "s"}
                      {g.plans.length > 1 && ` · worst ${worst.mode.modeName}`}
                    </span>
                  </button>
                </td>
                <td className="num">
                  <span className="auto-poi-cell" title={g.plans.length > 1 ? `Its worst Mode; on average ${avgNow != null ? `${pct(avgNow)} → ` : ""}${pct(avg)}` : undefined}>
                    <PoiNowBuilt now={wasWorst?.pConfirm ?? null} built={worst.pConfirm} />
                    <span>
                      {wasWorst && <span className="hint-text">{pct(wasWorst.pConfirm)} → </span>}
                      <strong className={`pb-pct ${tone(worst.pConfirm)}`}>{pct(worst.pConfirm)}</strong>
                      {g.plans.length > 1 && <span className="hint-text auto-avg">avg {avgNow != null ? `${pct(avgNow)} → ` : ""}{pct(avg)}</span>}
                    </span>
                  </span>
                </td>
                <td className="num">
                  {wasWorst && <span className="hint-text">{typ(wasWorst.medianTrackMs)} → </span>}
                  {typ(worst.medianTrackMs)}
                </td>
                <td>
                  <span className="auto-issues">
                    {(Object.keys(ISSUE) as Issue[])
                      .filter((k) => counts.get(k))
                      .map((k) => (
                        <span key={k} className={`planner-issue ${ISSUE[k].tone}`}>
                          {g.plans.length > 1 ? `${counts.get(k)} ` : ""}
                          {g.plans.length > 1 ? ISSUE[k].label.toLowerCase() : ISSUE[k].label}
                        </span>
                      ))}
                  </span>
                </td>
              </tr>
              {isOpen &&
                g.plans.slice(0, n).map((p) => (
                  <tr key={p.mode.key} className="auto-mode-row">
                    <td>{p.mode.modeName}</td>
                    {poiCell(p)}
                  </tr>
                ))}
              {isOpen && g.plans.length > n && (
                <tr className="auto-mode-row">
                  <td colSpan={4}>
                    <button type="button" className="button secondary small" onClick={() => setShown((m) => new Map(m).set(g.id, n + PAGE))}>
                      Show {Math.min(PAGE, g.plans.length - n)} more ({g.plans.length - n} left, worst first)
                    </button>
                  </td>
                </tr>
              )}
            </tbody>
          );
        })}
      </table>
    </div>
    </>
  );
}

/** Builds the dwells from scratch for the Emitters chosen: bands reaching every one of their Modes, collects
 * raised (by a whole number of times) where a frame wouldn't sit comfortably in one, and dwell times — whole
 * collects — tuned for the best POI. Shown beside the dwells as they stand; "Use these dwells" replaces them, unsaved. */
function AutoBuild({
  platformIds,
  modes,
  usable,
  bandwidth,
  settings,
  canEdit,
  onApply,
}: {
  platformIds: string[];
  modes: PlannerMode[];
  usable: PlannerDwell[];
  bandwidth: number;
  settings: PlannerSettings;
  canEdit: boolean;
  onApply: (dwells: PlannerDwell[], what: string) => void;
}) {
  const emitters = useMemo(() => {
    const out = new Map<string, { id: string; name: string; modes: number }>();
    for (const m of modes) {
      const e = out.get(m.emitterId) ?? { id: m.emitterId, name: m.emitterName, modes: 0 };
      e.modes++;
      out.set(m.emitterId, e);
    }
    return [...out.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  }, [modes]);
  // The Emitters left out (every one in, to start with — and any added later).
  const [left, setLeft] = useState<Set<string>>(new Set());
  const chosen = useMemo(() => new Set(emitters.filter((e) => !left.has(e.id)).map((e) => e.id)), [emitters, left]);
  const [baseCollect, setBaseCollect] = useState(() => String(commonCollect(usable)));
  const [frameFill, setFrameFill] = useState(String(DEFAULT_OPTIMIZE.frameFill));
  const [running, setRunning] = useState(false);
  const run = useRef<{ stop: boolean } | null>(null);
  const [progress, setProgress] = useState(0);
  const [result, setResult] = useState<{ r: OptimizeResult; keys: string[]; done: boolean; base: number; fill: number } | null>(null);
  const picked = modes.filter((m) => chosen.has(m.emitterId));
  const allOverlay = usePlatformsEmitterOverlay(platformIds);
  const base = Number(baseCollect);
  const fill = Number(frameFill);
  const problem = !(base > 0) ? "Give a collect time above 0 ms." : !(Number.isInteger(fill) && fill >= 1) ? "The frame fit is a whole number, 1 or more." : picked.length === 0 ? "Choose at least one Emitter." : null;
  // The chosen Modes against the dwells as they stand, to compare.
  // Worked out once a build (its Modes), not on every step of it.
  const builtKeys = result?.keys.join("\n") ?? null;
  const before = useMemo(() => {
    if (builtKeys == null) return null;
    const keys = new Set(builtKeys.split("\n"));
    const ps = plan(modes.filter((m) => keys.has(m.key)), usable, bandwidth, settings);
    return ps.length
      ? { mean: ps.reduce((n, p) => n + p.pConfirm, 0) / ps.length, worst: Math.min(...ps.map((p) => p.pConfirm)), byKey: new Map(ps.map((p) => [p.mode.key, p])) }
      : null;
  }, [builtKeys, modes, usable, bandwidth, settings]);

  // Leaving the page stops a build.
  useEffect(
    () => () => {
      if (run.current) run.current.stop = true;
    },
    [],
  );

  function build() {
    if (problem) return;
    const token = { stop: false };
    run.current = token;
    setRunning(true);
    setProgress(0);
    const keys = picked.map((m) => m.key);
    const made = { keys, base, fill };
    const steps = optimizeSteps(picked, bandwidth, settings, { baseCollectMs: base, frameFill: fill });
    // A few plans at a time, so the page keeps drawing.
    const tick = () => {
      const until = performance.now() + 60;
      let r = steps.next();
      while (!r.done && performance.now() < until && !token.stop) r = steps.next();
      if (r.done) {
        setResult({ ...made, r: r.value, done: !r.value.budgetHit });
        setProgress(r.value.evaluations);
        return setRunning(false);
      }
      setResult({ ...made, r: r.value.best, done: false });
      setProgress(r.value.evaluations);
      if (token.stop) return setRunning(false);
      setTimeout(tick, 0);
    };
    setTimeout(tick, 0);
  }

  const toggle = (id: string) =>
    setLeft((c) => {
      const x = new Set(c);
      if (x.has(id)) x.delete(id);
      else x.add(id);
      return x;
    });
  const r = result?.r;
  const low = (r?.plans ?? []).filter((p) => p.pConfirm < 0.5);
  const builtFor = new Set((r?.plans ?? []).map((p) => p.mode.emitterId));
  return (
    <div className="planner-auto">
      <p className="hint-text">
        Choose the Emitters the dwells are for. It places bands to reach every one of their Modes, raises a band&apos;s collect — to {num(base > 0 ? base : 50)} ms
        times a whole number — where a frame wouldn&apos;t fit comfortably in one, then tries dwell times (whole collects) and visiting a band twice a cycle,
        keeping each change that raises the POI.
      </p>
      <div className="planner-nav">
        <button type="button" className="button secondary small" onClick={() => setLeft(new Set())}>
          All
        </button>
        <button type="button" className="button secondary small" onClick={() => setLeft(new Set(emitters.map((e) => e.id)))}>
          None
        </button>
        <span className="hint-text">
          {chosen.size} of {emitters.length} Emitters · {picked.length} Mode{picked.length === 1 ? "" : "s"}
        </span>
      </div>
      <div className="planner-auto-emitters" role="group" aria-label="Emitters to build the dwells for">
        {emitters.map((e) => (
          <label key={e.id} className="inline-check">
            <input type="checkbox" checked={chosen.has(e.id)} onChange={() => toggle(e.id)} />
            {e.name} <span className="hint-text">({e.modes})</span>
          </label>
        ))}
      </div>
      <div className="planner-settings">
        <label className="planner-setting" title="The collect every dwell starts from. A raised one is this times a whole number.">
          Collect
          <input type="number" step="any" min={1} value={baseCollect} onChange={(e) => setBaseCollect(e.target.value)} />
          ms
        </label>
        <label className="planner-setting" title="A collect holds at least this many of the longest frame among the Modes its dwell reaches (2: a frame fills at most half a collect). A stagger's frame; in one collect, all the pulses it needs.">
          Collect ≥ frame ×
          <input type="number" step={1} min={1} value={frameFill} onChange={(e) => setFrameFill(e.target.value)} />
        </label>
        {running ? (
          <button type="button" className="button secondary small" onClick={() => {
              if (run.current) run.current.stop = true;
            }}>
            Stop
          </button>
        ) : (
          <button type="button" className="button small" disabled={!!problem} onClick={build}>
            Build the dwells
          </button>
        )}
      </div>
      {problem && <p className="hint-text">{problem}</p>}
      {running && (
        <div className="planner-auto-live">
          <p className="hint-text" role="status">
            Building… {progress} of up to {DEFAULT_OPTIMIZE.maxEvaluations} tried (at most {DEFAULT_OPTIMIZE.maxMs / 1000} s)
            {r ? <> — the best so far: POI {pct(r.meanPoi)} on average, worst {pct(r.worstPoi)}, cycle {ms(r.cycleMs)}</> : null}
          </p>
          {r && (
            <>
              <SearchTrail trail={r.trail} capacity={DEFAULT_OPTIMIZE.maxEvaluations} nowMean={before?.mean ?? null} />
              <CycleStrip dwells={r.dwells} bandwidth={bandwidth} />
            </>
          )}
        </div>
      )}
      {r && !running && (
        <div className="planner-auto-result">
          <h4 className="planner-auto-head">Preview — nothing changes until you use it</h4>
          {r.dwells.length === 0 ? (
            <p className="hint-text">No Modes with RF to build for.</p>
          ) : (
            <>
              <p>
                <strong>
                  {r.dwells.length} dwell{r.dwells.length === 1 ? "" : "s"}, cycle {ms(r.cycleMs)}
                </strong>{" "}
                for {result!.keys.length} Mode{result!.keys.length === 1 ? "" : "s"}: POI{" "}
                {before && <>{pct(before.mean)} → </>}
                <strong className={`pb-pct ${tone(r.meanPoi)}`}>{pct(r.meanPoi)}</strong> on average, worst {before && <>{pct(before.worst)} → </>}
                <strong className={`pb-pct ${tone(r.worstPoi)}`}>{pct(r.worstPoi)}</strong>
                <span className="hint-text">
                  {" "}
                  (now → built, in {durText(settings.horizonS)}; {r.evaluations} tried{result!.done ? "" : `, stopped at its limit (${DEFAULT_OPTIMIZE.maxEvaluations} cycles or ${DEFAULT_OPTIMIZE.maxMs / 1000} s) — more might still help`})
                </span>
              </p>
              {low.some((p) => p.issue === "illumination_too_short") && (
                <p className="hint-text">
                  Illumination too short is out of the dwells&apos; reach: its beam is on us for less time than its pulses take. Give its scan a beamwidth, or ask
                  for fewer pulses.
                </p>
              )}
              <h4 className="planner-auto-head">How the search went</h4>
              <SearchTrail trail={r.trail} capacity={r.trail.length} nowMean={before?.mean ?? null} />
              <h4 className="planner-auto-head">The cycle it built</h4>
              <CycleStrip dwells={r.dwells} bandwidth={bandwidth} />
              <DwellChart
                dwells={r.dwells}
                bandwidthMhz={bandwidth}
                title="Preview: the built dwells over one cycle"
                overlay={allOverlay?.filter((o) => builtFor.has(o.id))}
                overlayTitle="The Emitters it's built for" height={Math.min(420, 140 + r.dwells.length * 28)} />
              <h4 className="planner-auto-head">The dwells, and why</h4>
              <DwellsWhy r={r} base={result!.base} fill={result!.fill} bandwidth={bandwidth} settings={settings} />
              <ModesNowBuilt plans={r.plans} before={before?.byKey ?? null} settings={settings} />
              {canEdit && (
                <div className="planner-actions">
                  <button
                    type="button"
                    className="button small"
                    onClick={() => onApply(r.dwells, `Dwells built for ${chosen.size} Emitter${chosen.size === 1 ? "" : "s"} (${r.dwells.length} dwells, cycle ${ms(r.cycleMs)})`)}
                  >
                    Use these dwells
                  </button>
                  <span className="hint-text">Replaces the dwells above; nothing is saved until you save.</span>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** The planner's result in a line, for the top of the page. */
export interface PlannerSummary {
  modes: number;
  /** Modes with a POI under 50%. */
  below: number;
  worst: number;
  horizonS: number;
  /** Modes whose POI is an estimate: the planner filled in data their Emitter lacks. */
  estimates: number;
}

/** The dwell planner: how likely each of the Platforms' Modes is to be
 * intercepted with the dwells as they stand (as they're typed), what each
 * needs, and changes to make — applied to the unsaved dwells, to check and save. */
export function DwellPlanner({
  dwells,
  bandwidth,
  platformIds,
  title,
  canEdit,
  onApply,
  onSummary,
  priorities,
  onSavePriorities,
}: {
  dwells: PlannerDwell[];
  bandwidth: number;
  platformIds: string[];
  title: string;
  canEdit: boolean;
  onApply: (dwells: PlannerDwell[], what: string) => void;
  /** The result in a line, each time it's worked out (null: nothing to plan). */
  onSummary?: (summary: PlannerSummary | null) => void;
  /** How the strategy prioritises its Emitters, as saved (none: all equal). */
  priorities?: Partial<StrategyPriorities> | null;
  onSavePriorities?: (p: StrategyPriorities) => Promise<unknown>;
}) {
  const modes = usePlannerModes(platformIds);
  const [view, setViewState] = useState<PlannerView>(readView);
  const setView = (v: PlannerView) => {
    setViewState(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      // Not kept: Emitters next time.
    }
  };
  // The priorities: as saved, and as being edited (shown in the planner at once).
  const savedKey = JSON.stringify(priorities ?? null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const saved = useMemo(() => readPriorities(priorities), [savedKey]);
  const [draft, setDraft] = useState(saved);
  useEffect(() => setDraft(saved), [saved]);
  const [savingPriorities, setSavingPriorities] = useState(false);
  const priorityDirty = JSON.stringify(draft) !== JSON.stringify(saved);
  // A draft with a mistake in it isn't applied: the last good one stands.
  const effective = draft.by !== "equal" && requirementsProblem(draft.requirements) ? saved : draft;
  const effectiveKey = JSON.stringify(effective);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const needModes = useMemo(() => (modes ? applyPriorities(modes, effective) : undefined), [modes, effectiveKey]);
  const prioritised = effective.by !== "equal";
  const [settings, setSettingsState] = useState(readSettings);
  const [message, setMessage] = useState<string | null>(null);
  const [trying, setTrying] = useState(false);
  const [onlyProblems, setOnlyProblems] = useState(false);
  const [query, setQuery] = useState("");
  const [issueFilter, setIssueFilter] = useState<Issue | null>(null);
  const [onlyEstimates, setOnlyEstimates] = useState(false);
  const [openEmitters, setOpenEmitters] = useState<Set<string>>(new Set());
  // The dwells by their values: the editor hands a new list every time it draws, and replaying hundreds of Modes for
  // nothing is what made big Platforms crawl.
  const dwellsKey = dwells.map((d) => `${d.freq_mhz},${d.dwell_time_ms},${d.collect_time_ms}`).join(";");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const sameDwells = useMemo(() => dwells, [dwellsKey]);
  const deferredDwells = useDeferredValue(sameDwells);
  const deferredSettings = useDeferredValue(settings);
  const usable = useMemo(() => deferredDwells.filter((d) => d.freq_mhz > 0 && d.dwell_time_ms > 0), [deferredDwells]);
  const { plans, busy } = usePlans(needModes, usable, bandwidth, deferredSettings);
  const total = useMemo(() => scorePlans(plans ?? []), [plans]);
  const priorityEmitters = useMemo<PriorityEmitter[]>(() => {
    const by = new Map<string, { id: string; name: string; modes: PlannerMode[] }>();
    for (const m of modes ?? []) {
      const e = by.get(m.emitterId) ?? { id: m.emitterId, name: m.emitterName, modes: [] };
      e.modes.push(m);
      by.set(m.emitterId, e);
    }
    return [...by.values()].map((e) => ({ id: e.id, name: e.name, modes: e.modes.length, library: libraryPriority(e.modes) }));
  }, [modes]);
  async function savePriorities() {
    if (!onSavePriorities) return;
    setSavingPriorities(true);
    try {
      await onSavePriorities(draft);
      setMessage("Priorities saved.");
    } catch {
      setMessage("The priorities couldn't be saved — try again.");
    } finally {
      setSavingPriorities(false);
    }
  }

  useEffect(() => {
    if (!onSummary) return;
    if (!plans || plans.length === 0) return onSummary(null);
    onSummary({
      modes: plans.length,
      below: plans.filter((p) => p.pConfirm < 0.5).length,
      worst: Math.min(...plans.map((p) => p.pConfirm)),
      horizonS: deferredSettings.horizonS,
      estimates: plans.filter((p) => p.assumed.length > 0).length,
    });
  }, [plans, deferredSettings, onSummary]);

  function setSettings(patch: Partial<PlannerSettings>) {
    const next = { ...settings, ...patch };
    setSettingsState(next);
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
    } catch {
      // Not kept: the defaults next time.
    }
  }
  const numberSetting = (key: "pulses" | "beamwidthDeg" | "scanWobblePct", label: string, unit: string, min: number, title: string) => (
    <label className="planner-setting" title={title}>
      {label}
      <input
        type="number"
        step="any"
        min={min}
        value={settings[key]}
        onChange={(e) => {
          const v = Number(e.target.value);
          if (v > 0 || (key === "scanWobblePct" && v === 0 && e.target.value !== "")) setSettings({ [key]: key === "pulses" ? Math.max(1, Math.round(v)) : key === "scanWobblePct" ? Math.min(20, v) : v });
        }}
      />
      {unit}
    </label>
  );

  if (platformIds.length === 0) return null;
  const cycle = usable.reduce((n, d) => n + d.dwell_time_ms, 0);
  const counts = new Map<Issue, number>();
  for (const p of plans ?? []) counts.set(p.issue, (counts.get(p.issue) ?? 0) + 1);
  const notWhole = usable.filter((d) => !isWholeCollects(d)).length;
  const lengthened = plans ? lengthenShort(usable, plans, settings) : usable;
  const toLengthen = lengthened.filter((d, i) => d !== usable[i]).length;
  const withAdded = plans ? addForUncovered(usable, plans, bandwidth, settings) : usable;
  const toAdd = withAdded.length - usable.length;
  const q = query.trim().toLowerCase();
  const shown = (plans ?? []).filter(
    (p) =>
      (!onlyProblems || p.issue !== "ok") &&
      (!issueFilter || p.issue === issueFilter) &&
      (!onlyEstimates || p.assumed.length > 0) &&
      (!q || p.mode.modeName.toLowerCase().includes(q) || p.mode.emitterName.toLowerCase().includes(q)),
  );
  const emitterIds = [...new Set(shown.map((p) => p.mode.emitterId))];
  const emitterCount = new Set((plans ?? []).map((p) => p.mode.emitterId)).size;
  const estimateCount = (plans ?? []).filter((p) => p.assumed.length > 0).length;
  const filtering = !!(q || issueFilter || onlyEstimates || onlyProblems);
  const bandCount = new Set(usable.map((d) => d.freq_mhz)).size;

  function apply(next: PlannerDwell[], what: string) {
    onApply(next, what);
    setMessage(`${what} — check the dwells above, then save.`);
  }
  function tryBreak() {
    if (!modes) return;
    setTrying(true);
    setMessage("Trying one collect more on each dwell…");
    // Let the message draw before the work.
    setTimeout(() => {
      const fix = breakSynchronism(needModes ?? modes, usable, bandwidth, settings);
      setTrying(false);
      if (!fix) return setMessage("No single dwell one collect longer helps — try another order, or other dwell times.");
      const d = fix.dwells[fix.changed];
      apply(fix.dwells, `Dwell ${fix.changed + 1} (${num(d.freq_mhz)} MHz) made ${ms(d.dwell_time_ms)}: the cycle out of step with the scans`);
    }, 30);
  }

  const tab = (id: PlannerView, label: React.ReactNode) => (
    <button
      type="button"
      role="tab"
      id={`planner-tab-${id}`}
      aria-selected={view === id}
      aria-controls="planner-tabpanel"
      className={view === id ? "tab active" : "tab"}
      onClick={() => setView(id)}
    >
      {label}
    </button>
  );
  const byLabel = PRIORITISE_BY.find((o) => o.value === effective.by)!.label;

  return (
    <section className="card dwell-planner" aria-label="Planner" id="dwell-planner">
      <div className="planner-head">
        <div>
          <h2 className="as-h4">Planner</h2>
          <p className="hint-text">
            How likely each of {title} is to be intercepted with these dwells — worked out as you edit them.
          </p>
        </div>
      </div>

      {!plans ? (
        <p className="hint-text" role="status">
          {modes ? `Working out ${modes.length} Mode${modes.length === 1 ? "" : "s"}…` : "Reading the Platforms\u2019 Emitters…"}
        </p>
      ) : plans.length === 0 ? (
        <p className="hint-text">The Platforms pin no Emitters with Modes yet.</p>
      ) : (
        <>
          <div className="planner-summary">
            <span className="dwell-cycle" title="One pass through all the dwells: how often each band comes round">
              Cycle {ms(cycle)}
            </span>
            {busy && (
              <span className="planner-busy" role="status">
                Working it out again…
              </span>
            )}
            <span>
              {emitterCount} Emitter{emitterCount === 1 ? "" : "s"}, {plans.length} Mode{plans.length === 1 ? "" : "s"}:
            </span>
            {(Object.keys(ISSUE) as Issue[])
              .filter((k) => counts.get(k))
              .map((k) => (
                <button
                  key={k}
                  type="button"
                  className={`planner-issue ${ISSUE[k].tone} planner-filter${issueFilter === k ? " active" : ""}`}
                  aria-pressed={issueFilter === k}
                  title={issueFilter === k ? "Show every problem again" : `Show only these ${counts.get(k)}`}
                  onClick={() => {
                    setIssueFilter(issueFilter === k ? null : k);
                    setView("emitters");
                  }}
                >
                  {counts.get(k)} {ISSUE[k].label.toLowerCase()}
                </button>
              ))}
            {estimateCount > 0 && (
              <button
                type="button"
                className={`planner-issue warn planner-filter${onlyEstimates ? " active" : ""}`}
                aria-pressed={onlyEstimates}
                title={onlyEstimates ? "Show them all again" : "Show only the Modes whose POI is an estimate (data missing on their Emitter)"}
                onClick={() => {
                  setOnlyEstimates(!onlyEstimates);
                  setView("emitters");
                }}
              >
                ⚠ {estimateCount} estimate{estimateCount === 1 ? "" : "s"}
              </button>
            )}
          </div>
          <p className="hint-text planner-judged">
            {prioritised ? (
              <>
                Prioritised by <strong>{byLabel.toLowerCase()}</strong>: <strong>{total.good} of {total.n}</strong> Modes meet what their priority needs
                {total.tiers.length > 1 && (
                  <>
                    {" "}({total.tiers.map((t) => `${t[0]}: ${t[1]}/${t[2]}`).join(" · ")})
                  </>
                )}
                .{" "}
              </>
            ) : (
              <>
                All equal: POI is the chance of a track within <strong>{durText(settings.horizonS)}</strong>; 90% or more counts as met.{" "}
              </>
            )}
            <button type="button" className="link-button" onClick={() => setView("priorities")}>
              Priorities
            </button>
            {" · "}
            <button type="button" className="link-button" onClick={() => setView("settings")}>
              {settings.pulses} pulses in one {settings.within}
            </button>
          </p>
          {message && (
            <p className="hint-text planner-message" role="status">
              {message}
            </p>
          )}

          <div className="tab-bar planner-tabs" role="tablist" aria-label="Planner views">
            {tab("emitters", <>Emitters <span className="tab-count">{emitterCount}</span></>)}
            {tab("bands", <>Bands <span className="tab-count">{bandCount}</span></>)}
            {tab("priorities", <>Priorities{priorityDirty && <span className="tab-count tab-count-warn" title="Not saved">•</span>}</>)}
            {tab("build", "Build automatically")}
            {tab("settings", "Settings")}
          </div>

          <div className="planner-tabpanel" role="tabpanel" id="planner-tabpanel" aria-labelledby={`planner-tab-${view}`}>
            {view === "emitters" && (
              <>
          {canEdit && (notWhole > 0 || toLengthen > 0 || toAdd > 0 || counts.get("synchronism")) && (
            <div className="planner-actions">
              {notWhole > 0 && (
                <button type="button" className="button secondary small" onClick={() => apply(roundToCollects(usable), `${notWhole} dwell time${notWhole === 1 ? "" : "s"} rounded up to whole collects`)}>
                  Round {notWhole} dwell time{notWhole === 1 ? "" : "s"} up to whole collects
                </button>
              )}
              {toLengthen > 0 && (
                <button type="button" className="button secondary small" onClick={() => apply(roundToCollects(lengthened), `${toLengthen} dwell${toLengthen === 1 ? "" : "s"} lengthened`)}>
                  Lengthen {toLengthen} short dwell{toLengthen === 1 ? "" : "s"}
                </button>
              )}
              {toAdd > 0 && (
                <button type="button" className="button secondary small" onClick={() => apply(withAdded, `${toAdd} dwell${toAdd === 1 ? "" : "s"} added for the RF nothing reached`)}>
                  Add {toAdd} dwell{toAdd === 1 ? "" : "s"} for RF nothing reaches
                </button>
              )}
              {(!!counts.get("synchronism") || shown.some((p) => p.slideMs === 0 || (p.sweepMs ?? 0) > settings.horizonS * 1000)) && (
                <button type="button" className="button secondary small" disabled={trying} onClick={tryBreak}>
                  {trying ? "Trying…" : "Break the synchronism"}
                </button>
              )}
            </div>
          )}
          <div className="planner-nav">
            <input
              type="search"
              placeholder="Find an Emitter or Mode…"
              aria-label="Find an Emitter or Mode"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <button type="button" className="button secondary small" disabled={filtering} onClick={() => setOpenEmitters(new Set(emitterIds))}>
              Open all
            </button>
            <button type="button" className="button secondary small" disabled={filtering} onClick={() => setOpenEmitters(new Set())}>
              Close all
            </button>
            <label className="inline-check">
              <input type="checkbox" checked={onlyProblems} onChange={(e) => setOnlyProblems(e.target.checked)} />
              Only problems
            </label>
            {filtering && (
              <span className="hint-text">
                {shown.length} of {plans.length} Modes in {emitterIds.length} Emitter{emitterIds.length === 1 ? "" : "s"}{" "}
                <button
                  type="button"
                  className="link-button"
                  onClick={() => {
                    setQuery("");
                    setIssueFilter(null);
                    setOnlyEstimates(false);
                    setOnlyProblems(false);
                  }}
                >
                  Show all
                </button>
              </span>
            )}
          </div>
          <PlannerBoard
            plans={plans}
            shownPlans={shown}
            modes={needModes ?? []}
            usable={usable}
            settings={settings}
            bandwidth={bandwidth}
            cycle={cycle}
            onTry={canEdit ? apply : undefined}
            open={openEmitters}
            setOpen={setOpenEmitters}
            listMatches={filtering}
          />
              </>
            )}
            {view === "bands" && <PlannerBands plans={plans} dwells={usable} bandwidth={bandwidth} prioritised={prioritised} />}
            {view === "priorities" && (
              <PlannerPriorities
                value={draft}
                saved={saved}
                emitters={priorityEmitters}
                horizonS={settings.horizonS}
                canEdit={canEdit && !!onSavePriorities}
                saving={savingPriorities}
                onChange={setDraft}
                onSave={savePriorities}
              />
            )}
            {view === "build" && (
              <div className="planner-auto-box">
                <p className="hint-text">Build the dwells from scratch for the Emitters you choose{prioritised ? ", the highest priorities first" : ""}.</p>
                <AutoBuild platformIds={platformIds} modes={needModes ?? []} usable={usable} bandwidth={bandwidth} settings={deferredSettings} canEdit={canEdit} onApply={apply} />
              </div>
            )}
            {view === "settings" && (
              <div className="planner-settings-tab">
        <div className="planner-settings">
          {numberSetting("pulses", "Pulses to detect", "", 1, "How many of a Mode's pulses the receiver needs to detect it")}
          <label className="planner-setting" title="Where those pulses must fall">
            in one
            <select value={settings.within} onChange={(e) => setSettings({ within: e.target.value as PlannerSettings["within"] })}>
              <option value="dwell">dwell</option>
              <option value="collect">collect</option>
            </select>
          </label>
          {numberSetting("beamwidthDeg", "Default beamwidth", "°", 0.1, "For an Emitter with no beamwidth of its own (none on its scans): how long each scan lights the Platform. Each Emitter's own — its Mode's scan's, else the narrowest of its scans' — comes first.")}
          {numberSetting("scanWobblePct", "Scan wobble ±", "%", 0, "How much each radar's scan period varies from one sweep to the next. No real antenna is exact, so a scan that's a whole number of our cycles drifts out of step instead of missing for ever. 0: exact (the strictest).")}
          <label className="planner-setting" title="The time allowed for a track — up to 5 minutes">
            Within
            <select value={settings.horizonS} onChange={(e) => setSettings({ horizonS: Number(e.target.value) })} aria-label="Time allowed">
              {[...new Set([...HORIZONS, settings.horizonS])]
                .sort((a, b) => a - b)
                .map((v) => (
                  <option key={v} value={v}>
                    {durText(v)}
                  </option>
                ))}
            </select>
          </label>
        </div>
                <p className="hint-text planner-assumptions">
                  Counted as: an intercept is {settings.pulses} pulses inside one {settings.within} while its beam is on us; a track takes each Mode&apos;s
                  confirmation quantity of intercepts (its <em>Track needs</em> on the Emitter); POI is the chance of a track within{" "}
                  {prioritised ? "the time its priority allows (Priorities)" : durText(settings.horizonS)}. These settings are kept in this browser.
                </p>
          <section className="planner-model" aria-label="How it works it out">
            <h4>How it works it out</h4>
            <ul>
              <li>
                A Mode is seen when the receiver sits on its frequency long enough for {settings.pulses} pulses in one {settings.within}: pulses
                × its longest gap between pulses (a Fixed PRI&apos;s longest with its jitter; a stagger&apos;s longest step, and two whole frames
                at least). Sent in <strong>pulse groups</strong> or in an operational mode&apos;s <strong>timeline</strong>, it&apos;s the longest
                any look must be to hold that many of its pulses wherever it starts — waiting out the gaps when a group is shorter. A CW Mode needs
                one collect.
              </li>
              <li>A dwell reaches the frequencies in its band (its frequency ± half the bandwidth); a Mode&apos;s RF counts with its delta, each part by its width.</li>
              <li>
                A Mode&apos;s scan is its own, else its operational mode&apos;s: scanning, it illuminates the Platform once each revisit (a
                raster several times a frame, a bar apart) for the illumination time worked out from the scan, else its Emitter&apos;s own (Edit
                details), else its beamwidth ÷ 360° of the scan period — its scan&apos;s beamwidth, else its Emitter&apos;s (the narrowest of its scans&apos;), else the default {num(settings.beamwidthDeg)}° — its EW Group&apos;s range without a scan. A tracking scan,
                or none, illuminates it all the time. A range is tried at both ends and the middle; the worst counts. A scan&apos;s{" "}
                <strong>blanked sectors</strong> count as never caught, by their share of the bearings.
              </li>
              <li>
                An operational mode&apos;s <strong>on/off periods</strong> switch its Modes off for a while, again and again; only time it&apos;s
                transmitting counts, from a different starting moment for each.
              </li>
              <li>
                The cycle repeats; the scan may start at any moment. Each Mode is played from {72} starting moments: the share intercepted within{" "}
                {durText(settings.horizonS)}, the median time, and — when some moments are never caught while others are — synchronism.
              </li>
              <li>
                <strong>Scan-on-scan</strong>: each scan, the receiver&apos;s looks land a little further along it — by the scan period&apos;s remainder
                after whole cycles. &ldquo;slides 12 ms/scan&rdquo; under the median says how far; flagged when that&apos;s so little that trying every
                part of the scan takes longer than {durText(settings.horizonS)}, or when it&apos;s nothing (in step). <strong>Break the synchronism</strong>{" "}
                tries one to three collects more on each dwell and keeps the best. ▸ What it means, how to raise it, under a Mode, says its POI in plain words, lists changes that would raise it (each with <strong>Try it</strong>), and plays its scan against the dwell cycle — the 72 marks round the dial are the starting moments, green with a track in time, amber later, red never.
              </li>
              <li>
                The result is its <strong>probability of intercept (POI)</strong>: the share of starting moments that get a <strong>track</strong> within{" "}
                {durText(settings.horizonS)} — its <strong>confirmation quantity</strong> of intercepts, each a look on its band long enough for the pulses
                that match it while its beam is on us (several looks in one pass of the beam are several intercepts; one look, one). The first intercept
                alone is shown beside it. Changes keep dwell times whole numbers of their collects.
              </li>
            </ul>
          </section>
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}
