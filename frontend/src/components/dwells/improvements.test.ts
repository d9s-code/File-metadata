import { describe, expect, it } from "vitest";
import { improvements } from "./DwellPlanner";
import { DEFAULT_SETTINGS, planMode, type PlannerDwell, type PlannerMode } from "./dwellPlanner";

const mode = (over: Partial<PlannerMode> = {}): PlannerMode => ({
  key: "m",
  emitterId: "e",
  emitterName: "Search",
  modeName: "S1",
  priType: "fixed",
  rf: [9400, 9400],
  longestIntervalUs: 1000,
  frameUs: null,
  scanS: [2, 2],
  priority: 1,
  confirmationQuantity: 2,
  ...over,
});
const dwell = (freq: number, time: number, collect = 50): PlannerDwell => ({ freq_mhz: freq, dwell_time_ms: time, collect_time_ms: collect });
const S = { ...DEFAULT_SETTINGS, horizonS: 60 };

describe("ways to raise a Mode's POI", () => {
  it("are each worked out against it, only those that help, best first", () => {
    const dwells = [dwell(9400, 50), dwell(3000, 300), dwell(5000, 350)];
    const p = planMode(mode(), dwells, 3, S);
    const opts = improvements(p, dwells, 3, S);
    expect(opts.length).toBeGreaterThan(0);
    expect(opts.length).toBeLessThanOrEqual(4);
    for (const o of opts) {
      expect(o.after.pConfirm >= p.pConfirm - 1e-9).toBe(true);
      expect(o.after.pConfirm > p.pConfirm + 0.005 || o.after.medianTrackMs < p.medianTrackMs * 0.9).toBe(true);
      expect(o.dwells.every((d) => d.dwell_time_ms % d.collect_time_ms === 0)).toBe(true);
    }
    for (let i = 1; i < opts.length; i++) expect(opts[i - 1].after.pConfirm).toBeGreaterThanOrEqual(opts[i].after.pConfirm);
    expect(opts[0].cycleBefore).toBe(700);
  });

  it("offers dwells for RF nothing reaches", () => {
    const dwells = [dwell(3000, 100)];
    const p = planMode(mode({ scanS: null }), dwells, 3, S);
    const opts = improvements(p, dwells, 3, S);
    expect(opts[0].what).toMatch(/^Add a dwell/);
    expect(opts[0].after.pConfirm).toBeGreaterThan(p.pConfirm);
  });
});
