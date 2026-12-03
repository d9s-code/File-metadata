import { describe, expect, it } from "vitest";
import {
  scanOnScan,
  DEFAULT_SETTINGS,
  addForUncovered,
  beamOf,
  breakSynchronism,
  isWholeCollects,
  lengthenShort,
  needMs,
  plan,
  modeTimeline,
  planMode,
  roundToCollects,
  uncoveredParts,
  uncoveredOf,
  mergePlannerModes,
  wholeCollects,
  type PlannerDwell,
  type PlannerMode,
} from "./dwellPlanner";

const mode = (over: Partial<PlannerMode> = {}): PlannerMode => ({
  key: "m",
  emitterId: "e",
  emitterName: "Search",
  modeName: "S1",
  priType: "fixed",
  rf: [9400, 9400],
  longestIntervalUs: 1000, // 1 ms PRI: 8 pulses need 8 ms
  frameUs: null,
  scanS: null,
  priority: 1,
  confirmationQuantity: 1,
  ...over,
});
const dwell = (freq: number, time: number, collect = 50): PlannerDwell => ({ freq_mhz: freq, dwell_time_ms: time, collect_time_ms: collect });
const S = { ...DEFAULT_SETTINGS, horizonS: 10, scanWobblePct: 0 };

describe("whole collects", () => {
  it("rounds a dwell up to whole collects", () => {
    expect(wholeCollects(120, 50)).toBe(150);
    expect(wholeCollects(100, 50)).toBe(100);
    expect(wholeCollects(8, 50)).toBe(50);
    expect(isWholeCollects(dwell(1, 120))).toBe(false);
    expect(isWholeCollects(dwell(1, 70, 0))).toBe(true);
    expect(roundToCollects([dwell(1, 120), dwell(2, 100)]).map((d) => d.dwell_time_ms)).toEqual([150, 100]);
  });
});

describe("what a Mode needs", () => {
  it("is its pulses × its longest gap; a stagger two frames at least; CW one collect", () => {
    expect(needMs(mode(), S, 50)).toBe(8);
    expect(needMs(mode({ priType: "stagger", longestIntervalUs: 300, frameUs: 3000 }), S, 50)).toBe(6);
    expect(needMs(mode({ priType: "cw", longestIntervalUs: null }), S, 50)).toBe(50);
  });
});

describe("coverage", () => {
  it("not reached at all", () => {
    const p = planMode(mode(), [dwell(3000, 100)], 10, S);
    expect(p.issue).toBe("not_covered");
    expect(p.pWithin).toBe(0);
  });

  it("partly reached: the share of its RF a band reaches", () => {
    const p = planMode(mode({ rf: [9000, 9100] }), [dwell(9050, 100)], 10, S);
    expect(p.coverage).toBeCloseTo(0.1);
    expect(p.issue).toBe("partly_covered");
    expect(uncoveredParts([9000, 9100], [dwell(9050, 100)], 10)).toEqual([
      { lo: 9000, hi: 9045 },
      { lo: 9055, hi: 9100 },
    ]);
  });

  it("dwells for the RF nothing reaches, side by side, long enough", () => {
    const plans = plan([mode({ rf: [9000, 9030], longestIntervalUs: 10_000 })], [], 10, S);
    const added = addForUncovered([], plans, 10, S);
    expect(added.map((d) => d.freq_mhz)).toEqual([9005, 9015, 9025]);
    // 8 pulses × 10 ms = 80 ms, as whole 50 ms collects: 100 ms.
    expect(added.every((d) => d.dwell_time_ms === 100 && d.collect_time_ms === 50)).toBe(true);
  });
});

describe("dwell length", () => {
  it("too short for its pulses, and lengthened to whole collects", () => {
    const m = mode({ longestIntervalUs: 10_000 }); // needs 80 ms
    const dwells = [dwell(9400, 50), dwell(3000, 50)];
    const p = planMode(m, dwells, 10, S);
    expect(p.issue).toBe("too_short");
    expect(p.recommendedMs).toBe(100);
    expect(lengthenShort(dwells, [p], S).map((d) => d.dwell_time_ms)).toEqual([100, 50]);
  });

  it("pulses needed in one collect: the collect must be long enough, the dwell whole collects of it", () => {
    const s = { ...S, within: "collect" as const };
    const m = mode({ longestIntervalUs: 10_000 }); // 80 ms in one collect
    const dwells = [dwell(9400, 200, 50)];
    const p = planMode(m, dwells, 10, s);
    expect(p.issue).toBe("too_short");
    const fixed = lengthenShort(dwells, [p], s)[0];
    expect(fixed.collect_time_ms).toBe(80);
    expect(fixed.dwell_time_ms).toBe(240);
  });
});

describe("intercept in time", () => {
  it("a radar on the Platform all the time is caught within a cycle", () => {
    const p = planMode(mode(), [dwell(9400, 100), dwell(3000, 900)], 10, S);
    expect(p.issue).toBe("ok");
    expect(p.pWithin).toBeCloseTo(1);
    expect(p.medianMs).toBeLessThanOrEqual(1000);
    expect(p.revisitMs).toBe(1000);
  });

  it("an illumination time too short to hold its pulses can't be caught however the dwells are set", () => {
    // 8 × 5 ms = 40 ms, but a 3° beam on a 1 s scan illuminates the Platform ~8 ms.
    const p = planMode(mode({ longestIntervalUs: 5000, scanS: [1, 1] }), [dwell(9400, 100), dwell(3000, 900)], 10, S);
    expect(p.issue).toBe("illumination_too_short");
    expect(p.illuminationMs).toBeCloseTo(8.33, 1);
  });

  it("synchronism: a 1 s cycle against a 2 s scan keeps missing most starting phases", () => {
    const dwells = [dwell(9400, 100), dwell(3000, 900)];
    const m = mode({ scanS: [2, 2] }); // illumination time ~16.7 ms a scan
    const p = planMode(m, dwells, 10, S);
    expect(p.issue).toBe("synchronism");
    expect(p.lockedOut).toBeGreaterThan(0.8);
    // Out of step with it (2.3 s), every phase is caught sooner or later.
    const q = planMode(mode({ scanS: [2.3, 2.3] }), dwells, 10, S);
    expect(q.lockedOut).toBe(0);
    expect(q.pWithin).toBeGreaterThan(p.pWithin);
  });

  it("one collect more on a dwell breaks the synchronism", () => {
    const dwells = [dwell(9400, 100), dwell(3000, 900)];
    const m = mode({ scanS: [2, 2] });
    const fix = breakSynchronism([m], dwells, 10, S);
    expect(fix).not.toBeNull();
    const after = planMode(m, fix!.dwells, 10, S);
    expect(after.lockedOut).toBe(0);
    // Still whole collects.
    expect(fix!.dwells.every(isWholeCollects)).toBe(true);
  });

  it("lists problems first", () => {
    const plans = plan([mode({ key: "a", modeName: "Fine" }), mode({ key: "b", modeName: "Missing", rf: [5000, 5000] })], [dwell(9400, 100), dwell(3000, 900)], 10, S);
    expect(plans.map((p) => p.issue)).toEqual(["not_covered", "ok"]);
  });

  it("its Emitter's illumination time, where set, instead of the beamwidth's", () => {
    const dwells = [dwell(9400, 100), dwell(3000, 900)];
    // A 1 s scan with a 3° beam: ~8 ms — too short for 8 × 5 ms.
    const m = mode({ longestIntervalUs: 5000, scanS: [1, 1] });
    expect(planMode(m, dwells, 10, S).illuminationFrom).toBe("beamwidth");
    // Its Emitter says 60 ms: long enough.
    const p = planMode({ ...m, illuminationTimeMs: 60 }, dwells, 10, S);
    expect(p.illuminationMs).toBe(60);
    expect(p.illuminationFrom).toBe("emitter");
    expect(p.issue).not.toBe("illumination_too_short");
    // Not scanning: no illumination time, whatever the Emitter says.
    expect(planMode({ ...m, scanS: null, illuminationTimeMs: 60 }, dwells, 10, S).illuminationFrom).toBeNull();
  });

  it("a Mode's scan's revisit is what it's played at, not its EW Group's whole range", () => {
    const dwells = [dwell(9400, 100), dwell(3000, 900)];
    // The group scans anywhere from 2 to 10 s; this function only at 2 s — locked out.
    const boxed = mode({ scanS: [2, 2], scanFrom: "mode", groupScanS: [2, 10] });
    expect(planMode(boxed, dwells, 10, S).issue).toBe("synchronism");
  });

  it("its scan's illumination time ahead of its Emitter's", () => {
    const dwells = [dwell(9400, 100), dwell(3000, 900)];
    const m = mode({ longestIntervalUs: 5000, scanS: [1, 1], illuminationTimeMs: 20 });
    // The Emitter's 20 ms is too short for 8 × 5 ms…
    expect(planMode(m, dwells, 10, S).issue).toBe("illumination_too_short");
    // …its scan's 60 ms isn't.
    const p = planMode({ ...m, scanName: "Track dwell", scanIlluminationMs: 60 }, dwells, 10, S);
    expect([p.illuminationMs, p.illuminationFrom]).toEqual([60, "scan"]);
    expect(p.issue).not.toBe("illumination_too_short");
    // A scan that can't work one out: the Emitter's.
    expect(planMode({ ...m, scanName: "Track dwell", scanIlluminationMs: null }, dwells, 10, S).illuminationFrom).toBe("emitter");
  });
});

describe("pulse groups, on/off, blanking, looks, scan-on-scan", () => {
  const S2 = { pulses: 8, within: "dwell" as const, beamwidthDeg: 3, horizonS: 10, scanWobblePct: 0 };
  const one = [{ freq_mhz: 9400, dwell_time_ms: 100, collect_time_ms: 50 }];
  const base = {
    key: "k",
    emitterId: "e",
    emitterName: "E",
    modeName: "M",
    priType: "fixed",
    rf: [9400, 9400] as [number, number],
    longestIntervalUs: 1000,
    frameUs: null,
    scanS: null,
    priority: null,
    confirmationQuantity: 1,
  };

  it("a Mode in short pulse groups needs a look long enough to wait out the gap", async () => {
    const { modeTrain } = await import("../pulses/pulseTrain");
    const grouped = { ...base, train: modeTrain([1000], 4, 50) };
    // 4 pulses 1 ms apart then off 50 ms (a 54 ms period): from just after a group's first pulse, the 8th next is two periods on.
    expect(needMs(grouped, S2, 50)).toBe(108);
    expect(needMs(base, S2, 50)).toBe(8);
  });

  it("on/off periods: only time it transmits counts", () => {
    const always = planMode(base, one, 10, S2);
    const gated = planMode({ ...base, onOffS: [1, 9] }, one, 10, S2);
    expect(always.pWithin).toBeCloseTo(1, 9);
    expect(gated.medianMs).toBeGreaterThan(always.medianMs);
  });

  it("a blanked share of bearings is never caught", () => {
    const p = planMode({ ...base, blankedShare: 0.25 }, one, 10, S2);
    expect(p.pWithin).toBeCloseTo(0.75, 6);
  });

  it("a raster's several looks a frame catch it sooner", () => {
    const m = { ...base, longestIntervalUs: 100, scanS: [2, 2] as [number, number], scanIlluminationMs: 20 };
    const single = planMode(m, [...one, { freq_mhz: 3000, dwell_time_ms: 300, collect_time_ms: 50 }], 10, S2);
    const multi = planMode({ ...m, looks: { count: 3, spacingMs: 500 } }, [...one, { freq_mhz: 3000, dwell_time_ms: 300, collect_time_ms: 50 }], 10, S2);
    expect(multi.medianMs).toBeLessThanOrEqual(single.medianMs);
    expect(multi.pWithin).toBeGreaterThanOrEqual(single.pWithin);
  });

  it("scan-on-scan: how far the looks slide each scan, and in step", () => {
    expect(scanOnScan(400, 2000, 50)).toEqual({ slideMs: 0, sweepMs: Infinity });
    const s = scanOnScan(400, 2010, 50);
    expect(s.slideMs).toBeCloseTo(10, 6);
    expect(s.sweepMs).toBe(Math.ceil(400 / 50) * 2010);
    const p = planMode({ ...base, scanS: [2, 2], scanIlluminationMs: 50 }, [{ freq_mhz: 9400, dwell_time_ms: 100, collect_time_ms: 50 }, { freq_mhz: 3000, dwell_time_ms: 300, collect_time_ms: 50 }], 10, S2);
    expect(p.slideMs).toBe(0);
  });
});

describe("spread RF: agile, hopping, several at once", () => {
  const S3 = { pulses: 8, within: "dwell" as const, beamwidthDeg: 3, horizonS: 10, scanWobblePct: 0 };
  const m = {
    key: "k",
    emitterId: "e",
    emitterName: "E",
    modeName: "M",
    priType: "fixed",
    rf: [9300, 9500] as [number, number],
    longestIntervalUs: 1000,
    frameUs: null,
    scanS: null,
    priority: null,
    confirmationQuantity: 1,
  };
  // One 100 ms dwell reaching 9350–9450: half of the range.
  const dwells = [{ freq_mhz: 9400, dwell_time_ms: 100, collect_time_ms: 50 }];

  it("fixed somewhere in its range: half the time it's where the dwell is", () => {
    const p = planMode(m, dwells, 100, S3);
    expect(p.coverage).toBeCloseTo(0.5, 6);
    expect(p.issue).toBe("partly_covered");
  });

  it("agile: always comes to the dwell, but only half its pulses are in it", () => {
    const p = planMode({ ...m, rfBehaviour: { kind: "agile" } }, dwells, 100, S3);
    expect(p.coverage).toBeCloseTo(0.5, 6);
    expect(p.issue).not.toBe("partly_covered");
    expect(p.pWithin).toBeCloseTo(1, 6);
    // A dwell of 12 ms sees 6 ms of its pulses — not 8 ms' worth.
    const short = planMode({ ...m, rfBehaviour: { kind: "agile" } }, [{ freq_mhz: 9400, dwell_time_ms: 12, collect_time_ms: 0 }], 100, S3);
    expect(short.issue).toBe("too_short");
  });

  it("hopping: the share of its channels in the band; diversity: one channel is enough", () => {
    const hop = planMode({ ...m, rfBehaviour: { kind: "hopping", channels_mhz: [9310, 9400, 9420, 9490], hop_pulses: 1 } }, dwells, 100, S3);
    expect(hop.coverage).toBeCloseTo(0.5, 6);
    const div = planMode({ ...m, rfBehaviour: { kind: "diverse", channels_mhz: [9310, 9400] } }, [{ freq_mhz: 9400, dwell_time_ms: 9, collect_time_ms: 0 }], 100, S3);
    expect(div.issue).not.toBe("too_short");
  });
});

describe("each Emitter's own beamwidth", () => {
  const dwells = [{ freq_mhz: 3000, dwell_time_ms: 100, collect_time_ms: 50 }];
  const base = { key: "k", emitterId: "e", emitterName: "E", modeName: "M", priType: "fixed", rf: [2990, 3010] as [number, number], longestIntervalUs: 1000, frameUs: null, scanS: [6, 6] as [number, number], priority: null, confirmationQuantity: null };
  it("works the illumination out with the Mode's beamwidth, else the planner's default", () => {
    const s = { ...DEFAULT_SETTINGS, beamwidthDeg: 3 };
    const wide = planMode({ ...base, beamwidthDeg: 6, beamFrom: "scan" }, dwells, 200, s);
    const own = planMode({ ...base }, dwells, 200, s);
    expect(wide.illuminationMs).toBeCloseTo((6000 * 6) / 360);
    expect(own.illuminationMs).toBeCloseTo((6000 * 3) / 360);
    expect(beamOf({ ...base, beamwidthDeg: 2 }, s)).toBe(2);
    expect(beamOf({ ...base, beamwidthDeg: null }, s)).toBe(3);
  });
});

describe("a Mode that can be in several scans", () => {
  it("is played in each, and the worst counts — saying which", () => {
    const dwells = [dwell(9400, 100), dwell(3000, 900)];
    const fine = mode({ scanName: "Steady", scanS: null, scanFrom: "operational", scanFromOperational: "TRACK" });
    const locked = mode({ scanName: "Rotate", scanS: [2, 2], scanFrom: "operational", scanFromOperational: "SEARCH" });
    expect(planMode(fine, dwells, 10, S).issue).toBe("ok");
    const p = planMode({ ...fine, otherScans: [locked] }, dwells, 10, S);
    expect(p.issue).toBe("synchronism");
    expect(p.mode.scanName).toBe("Rotate");
    expect(p.scanOptions?.map((o) => [o.scanName, o.scanFromOperational, o.issue])).toEqual([
      ["Rotate", "SEARCH", "synchronism"],
      ["Steady", "TRACK", "ok"],
    ]);
    // One scan only: no options listed.
    expect(planMode(fine, dwells, 10, S).scanOptions).toBeUndefined();
  });
});

describe("what the result is made of", () => {
  it("is when each starting moment is first intercepted: the chance is the share within the time allowed", () => {
    const dwells = [dwell(9400, 100), dwell(3000, 600)];
    const p = planMode(mode({ scanS: [2, 2], illuminationTimeMs: 50 }), dwells, 10, S);
    expect(p.periodMs).toBe(2000);
    expect(p.samples).toHaveLength(72);
    const within = p.samples.filter((x) => x.t <= S.horizonS * 1000).reduce((n, x) => n + x.w, 0);
    expect(within).toBeCloseTo(p.pWithin, 9);
    expect(p.longestLookMs).toBe(100);
  });

  it("draws the cycle as a ring, the dwells on its band marked, and where the beam starts", () => {
    const dwells = [dwell(9400, 100), dwell(3000, 600)];
    const tl = modeTimeline(mode({ scanS: [2, 2], illuminationTimeMs: 50 }), dwells, 10, S, 5, 2000)!;
    expect(tl.ring.map((d) => [d.n, d.start, d.covers, d.enough])).toEqual([
      [1, 0, true, true],
      [2, 100, false, false],
    ]);
    expect(tl.periodMs).toBe(2000);
    expect(tl.illuminationMs).toBe(50);
    // Beams start at its revisits, the first at beamStartMs, about a period apart (the second drawn: the first may be cut at 0).
    expect(tl.revisitsMs[0]).toBe(tl.beamStartMs);
    expect(tl.revisitsMs.some((r) => Math.abs(r - tl.beams![1][0]) < 1e-6)).toBe(true);
    expect(Math.abs(tl.revisitsMs[1] - tl.revisitsMs[0] - 2000)).toBeLessThanOrEqual(2000 * (S.scanWobblePct / 100) + 1e-6);
  });
});

describe("a track: its confirmation quantity of intercepts", () => {
  it("is the POI that counts; several looks in one pass of the beam are several intercepts", () => {
    // A 100 ms cycle, half of it on its band; its beam on us 400 ms every 2 s: four looks a pass.
    const dwells = [dwell(9400, 50, 0), dwell(3000, 50, 0)];
    const m = mode({ scanS: [2, 2], illuminationTimeMs: 400, confirmationQuantity: 2 });
    const p = planMode(m, dwells, 10, S);
    expect(p.pConfirm).toBeCloseTo(1, 9);
    // The second intercept comes in the same pass, not a scan later.
    expect(p.medianTrackMs - p.medianMs).toBeLessThan(400);
    expect(p.samples.every((x) => x.c >= x.t)).toBe(true);
  });

  it("decides the result: three intercepts needed, rarely in time, is slow even when the first comes quickly", () => {
    const dwells = [dwell(9400, 100), dwell(3000, 950)];
    const one = planMode(mode({ scanS: [3, 3], illuminationTimeMs: 300, confirmationQuantity: 1 }), dwells, 10, S);
    const three = planMode(mode({ scanS: [3, 3], illuminationTimeMs: 300, confirmationQuantity: 3 }), dwells, 10, S);
    expect(three.pConfirm).toBeLessThan(one.pConfirm);
    expect(three.pWithin).toBeCloseTo(one.pWithin, 9);
    expect(three.medianTrackMs).toBeGreaterThan(three.medianMs);
  });
});

describe("dwells for RF nothing reaches", () => {
  it("puts one on a Mode at a single frequency", () => {
    const p = planMode(mode({ rf: [9400, 9400] }), [dwell(3000, 100)], 3, S);
    const added = addForUncovered([dwell(3000, 100)], [p], 3, S);
    expect(added.map((d) => d.freq_mhz)).toEqual([3000, 9400]);
  });
});

describe("POI that isn't 0% for want of sampling or data", () => {
  // 10 dwells of 100 ms (a 1 s cycle); the Mode's band is reached by one of them.
  const tenDwells = Array.from({ length: 10 }, (_, i) => dwell(8250 + i * 500, 100));
  const M = (over: Partial<PlannerMode>) => mode({ rf: [9200, 9300], confirmationQuantity: 2, ...over });
  const minute = { ...DEFAULT_SETTINGS, horizonS: 60 };

  it("a scan in step with the cycle is caught from the share of the cycle the beam and its dwell overlap", () => {
    // 6 s scan, 50 ms beam: in step with a 1 s cycle. A look of 8 ms fits where the beam meets the 100 ms dwell —
    // (100 + 50 − 2 × 8) / 1000 ≈ 13% of the cycle. It used to come out 0%: the starting moments, 6000 ÷ 72 ms
    // apart, landed on a dozen places of the cycle, all missing the dwell.
    const exact = { ...minute, scanWobblePct: 0 };
    const p = planMode(M({ scanS: [6, 6], scanFrom: "mode", illuminationTimeMs: 50 }), tenDwells, 500, exact);
    expect(p.issue).toBe("synchronism");
    expect(p.pConfirm).toBeGreaterThan(0.09);
    expect(p.pConfirm).toBeLessThan(0.18);
  });

  it("a scan that wobbles, as real ones do, doesn't stay in step for ever", () => {
    const m = M({ scanS: [2, 2], scanFrom: "mode", illuminationTimeMs: 20 });
    const exact = planMode(m, tenDwells, 500, { ...minute, scanWobblePct: 0 });
    const wobbly = planMode(m, tenDwells, 500, { ...minute, scanWobblePct: 1 });
    expect(exact.issue).toBe("synchronism");
    // ±1% of 2 s each revisit drifts it some 60 ms over a minute: more of the 1 s cycle tried than the 104 ms it was stuck on.
    expect(wobbly.pConfirm).toBeGreaterThan(exact.pConfirm + 0.05);
  });

  it("averages over its EW Group's range, not its worst end, and says it's an estimate", () => {
    const own = planMode(M({ scanS: [1, 60], scanFrom: "mode" }), tenDwells, 500, minute);
    const group = planMode(M({ scanS: [1, 60], scanFrom: "group" }), tenDwells, 500, minute);
    expect(own.pConfirm).toBe(0); // the worst end: a 60 s scan can't give two intercepts in a minute
    expect(group.averaged).toBe(true);
    expect(group.pConfirm).toBeGreaterThan(0);
    expect(group.assumed).toEqual(expect.arrayContaining(["group_scan", "default_beam"]));
  });

  it("says nothing's assumed when the Emitter gives it all", () => {
    const p = planMode(M({ scanS: [6, 6], scanFrom: "mode", beamwidthDeg: 3 }), tenDwells, 500, minute);
    expect(p.assumed).toEqual([]);
    expect(p.averaged).toBe(false);
  });
});

describe("merged Modes (the same Mode across several RF ranges)", () => {
  const bands: [number, number][] = [
    [2900, 2910],
    [3500, 3510],
  ];
  const merged = mode({ rf: [2900, 3510], rfBands: bands, mergedCount: 2 });
  const bw = 20;

  it("needs every one of its ranges reached — the gap between them doesn't count", () => {
    const one = planMode(merged, [dwell(2905, 100)], bw, S);
    expect(one.coverage).toBeCloseTo(0.5);
    expect(one.issue).toBe("partly_covered");
    expect(uncoveredOf(merged, [dwell(2905, 100)], bw)).toEqual([{ lo: 3500, hi: 3510 }]);
    const both = planMode(merged, [dwell(2905, 100), dwell(3505, 100)], bw, S);
    expect(both.coverage).toBeCloseTo(1);
    expect(both.issue).toBe("ok");
    // As the two Modes it stands for, each on its own: the same POI on average.
    const apart = bands.map((rf) => planMode(mode({ rf }), [dwell(2905, 100), dwell(3505, 100)], bw, S).pConfirm);
    expect(both.pConfirm).toBeCloseTo((apart[0] + apart[1]) / 2);
  });

  it("adds dwells only on the range no dwell reaches, not across the gap", () => {
    const plans = plan([merged], [dwell(2905, 100)], bw, S);
    const added = addForUncovered([dwell(2905, 100)], plans, bw, S).slice(1);
    expect(added.length).toBe(1);
    expect(added[0].freq_mhz).toBeGreaterThanOrEqual(3500);
    expect(added[0].freq_mhz).toBeLessThanOrEqual(3520);
  });

  it("plays the members of a merge as one Mode, the rest as they are", () => {
    const list = mergePlannerModes(
      [
        { mode: mode({ key: "a", modeName: "M1 RF1", rf: [2900, 2910] }), mergeGroup: "g" },
        { mode: mode({ key: "x", modeName: "Other" }), mergeGroup: null },
        { mode: mode({ key: "b", modeName: "M1 RF2", rf: [3500, 3510] }), mergeGroup: "g" },
        { mode: mode({ key: "c", modeName: "Lone", rf: [100, 110] }), mergeGroup: "h" },
      ],
      (names) => names[0].split(" ")[0],
    );
    expect(list.map((m) => m.modeName)).toEqual(["M1", "Other", "Lone"]);
    expect(list[0].rfBands).toEqual(bands);
    expect(list[0].rf).toEqual([2900, 3510]);
    expect(list[0].mergedCount).toBe(2);
    expect(list[2].rfBands).toBeUndefined();
  });
});
