import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, isWholeCollects, plan, type PlannerMode } from "./dwellPlanner";
import { bandPlans, DEFAULT_OPTIMIZE, objective, optimizeDwells, placeBands, raisedCollect } from "./dwellOptimizer";

const mode = (over: Partial<PlannerMode> = {}): PlannerMode => ({
  key: "m",
  emitterId: "e",
  emitterName: "Search",
  modeName: "S1",
  priType: "fixed",
  rf: [9400, 9400],
  longestIntervalUs: 1000, // 8 pulses: 8 ms
  frameUs: null,
  scanS: null,
  priority: 1,
  confirmationQuantity: 1,
  ...over,
});
const S = { ...DEFAULT_SETTINGS, horizonS: 10, scanWobblePct: 1 };

describe("bands", () => {
  it("one band for Modes close together, side by side across a wide range, a hopping Mode by its channels", () => {
    expect(placeBands([mode({ rf: [9400, 9402] }), mode({ rf: [9405, 9408] })], 10)).toEqual([9404]);
    expect(placeBands([mode({ rf: [9000, 9025] })], 10)).toEqual([9002.5, 9012.5, 9022.5]);
    expect(placeBands([mode({ rf: [9000, 9500], rfBehaviour: { kind: "hopping", channels_mhz: [9000, 9500] } })], 10)).toEqual([9000, 9500]);
    expect(placeBands([mode({ rf: [3000, 3000] }), mode({ rf: [9400, 9400] })], 10)).toEqual([3000, 9400]);
  });
  it("every part of every Mode's RF reached", () => {
    const modes = [mode({ rf: [8800, 8900] }), mode({ rf: [8895, 8903] }), mode({ rf: [9100, 9100] }), mode({ rf: [9104, 9130] })];
    const freqs = placeBands(modes, 10);
    const ps = plan(modes, freqs.map((f) => ({ freq_mhz: f, dwell_time_ms: 50, collect_time_ms: 50 })), 10, S);
    for (const p of ps) expect(p.coverage).toBeCloseTo(1, 6);
  });
});

describe("collects", () => {
  it("raised only to whole multiples of the base collect", () => {
    expect(raisedCollect(80, 50)).toBe(100);
    expect(raisedCollect(100, 50)).toBe(100);
    expect(raisedCollect(101, 50)).toBe(150);
    expect(raisedCollect(30, 20)).toBe(40);
  });
  it("raised so a long frame fits comfortably in one collect", () => {
    const long = mode({ modeName: "Long", priType: "stagger", longestIntervalUs: 3000, frameUs: 40_000 });
    const [b] = bandPlans([mode(), long], 10, S, DEFAULT_OPTIMIZE);
    expect(b.collect_time_ms).toBe(100);
    expect(b.raisedFor?.modeName).toBe("Long");
    // A short frame keeps the base collect.
    expect(bandPlans([mode({ priType: "stagger", frameUs: 10_000 })], 10, S, DEFAULT_OPTIMIZE)[0].collect_time_ms).toBe(50);
  });
  it("in one collect: the collect holds all the pulses it needs", () => {
    const slow = mode({ longestIntervalUs: 5000 }); // 40 ms
    const [b] = bandPlans([slow], 10, { ...S, within: "collect" }, DEFAULT_OPTIMIZE);
    expect(b.collect_time_ms).toBe(100);
    expect(b.minCollects).toBe(1);
  });
  it("in one dwell: enough whole collects for the pulses", () => {
    const slow = mode({ longestIntervalUs: 20_000 }); // 160 ms
    expect(bandPlans([slow], 10, S, DEFAULT_OPTIMIZE)[0].minCollects).toBe(4);
  });
});

describe("the optimizer", () => {
  const scanning = [
    mode({ key: "a", modeName: "A", rf: [9400, 9400], scanS: [4, 4], illuminationTimeMs: 60 }),
    mode({ key: "b", modeName: "B", rf: [3000, 3005], scanS: [6, 6], illuminationTimeMs: 90, longestIntervalUs: 2500 }),
    mode({ key: "c", modeName: "C", rf: [5600, 5640], scanS: null, confirmationQuantity: 3 }),
    mode({ key: "d", modeName: "D", rf: [9000, 9002], priType: "stagger", longestIntervalUs: 900, frameUs: 45_000, scanS: [3, 3], illuminationTimeMs: 150 }),
  ];

  it("keeps every dwell a whole number of its collects, reaches every Mode, and is never worse than where it starts", () => {
    const r = optimizeDwells(scanning, 10, S, { maxEvaluations: 150 });
    expect(r.dwells.length).toBeGreaterThan(0);
    for (const d of r.dwells) expect(isWholeCollects(d)).toBe(true);
    // Every collect the base (50 ms) times a whole number.
    for (const d of r.dwells) expect(Number.isInteger(d.collect_time_ms / 50)).toBe(true);
    for (const p of r.plans) expect(p.coverage).toBeGreaterThan(0.999);
    const start = optimizeDwells(scanning, 10, S, { maxEvaluations: 1 });
    expect(objective(r.plans, S)).toBeGreaterThanOrEqual(objective(start.plans, S));
    // The stagger's band got a collect holding two of its frames.
    const dBand = r.bands.find((b) => b.freq_mhz === 9001);
    expect(dBand?.collect_time_ms).toBe(100);
    expect(r.dwells.filter((d) => d.freq_mhz === 9001).every((d) => d.collect_time_ms === 100)).toBe(true);
  });

  it("raises a scanning Mode's POI over the shortest dwells", () => {
    const r = optimizeDwells(scanning, 10, S, { maxEvaluations: 150 });
    const start = optimizeDwells(scanning, 10, S, { maxEvaluations: 1 });
    expect(r.meanPoi).toBeGreaterThanOrEqual(start.meanPoi);
    expect(r.evaluations).toBeLessThanOrEqual(150);
    // Every cycle tried is on the trail, the best among them the one returned.
    expect(r.trail).toHaveLength(r.evaluations);
    expect(Math.max(...r.trail.map((a) => a.value))).toBeCloseTo(objective(r.plans, S), 9);
    expect(r.trail.some((a) => a.nudge)).toBe(true);
  });

  it("gets out of step with the scans where single changes can't", () => {
    // A 6 s scan and two 2 s ones: one collect more or fewer on any dwell from the shortest cycle keeps some Mode in step.
    const modes = [
      mode({ key: "s", modeName: "Surv", rf: [3000, 3010], longestIntervalUs: 2500, scanS: [6, 6] }),
      mode({ key: "a", modeName: "S1", rf: [9400, 9420], scanS: [2, 2] }),
      mode({ key: "b", modeName: "S2", rf: [9450, 9455], longestIntervalUs: 800, scanS: [2, 2] }),
    ];
    const r = optimizeDwells(modes, 20, S);
    expect(r.plans.some((p) => p.issue === "synchronism")).toBe(false);
    expect(r.meanPoi).toBeGreaterThan(0.75);
  });

  it("nothing chosen: no dwells", () => {
    const r = optimizeDwells([], 10, S);
    expect(r.dwells).toEqual([]);
  });
});
