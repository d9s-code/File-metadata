import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, plan, type PlannerMode } from "./dwellPlanner";
import { applyPriorities, DEFAULT_REQUIREMENTS, libraryPriority, priorityOf, readPriorities, requirementFor, rowRange } from "./priorities";
import { better, scorePlans } from "./planScore";
import { objective } from "./dwellOptimizer";

const mode = (over: Partial<PlannerMode> = {}): PlannerMode => ({
  key: "m",
  emitterId: "e1",
  emitterName: "E1",
  modeName: "M",
  priType: "fixed",
  rf: [3000, 3000],
  longestIntervalUs: 1000,
  frameUs: null,
  scanS: null,
  priority: null,
  confirmationQuantity: 1,
  ...over,
});
const S = { ...DEFAULT_SETTINGS, horizonS: 10 };

describe("priorities", () => {
  it("fall under the highest row starting at or below them; the legend says each row's range", () => {
    const rows = DEFAULT_REQUIREMENTS;
    expect(requirementFor(100, rows).row.within_s).toBe(2);
    expect(requirementFor(80, rows).row.within_s).toBe(2);
    expect(requirementFor(79, rows).row.within_s).toBe(10);
    expect(requirementFor(10, rows).row.within_s).toBe(60);
    expect([0, 1, 2, 3].map((i) => rowRange(rows, i))).toEqual(["80–100", "60–79", "30–59", "10–29"]);
  });

  it("come from the library, or as set for the strategy, else the lowest", () => {
    const p = readPriorities({ by: "manual", manual: { e2: 90 } });
    expect(priorityOf(mode({ priority: 40 }), p)).toEqual({ priority: 40, from: "library" });
    expect(priorityOf(mode({ emitterId: "e2", priority: 40 }), p)).toEqual({ priority: 90, from: "manual" });
    expect(priorityOf(mode(), p)).toEqual({ priority: 10, from: "none" });
    // Set for the strategy only counts when that's what it's by.
    expect(priorityOf(mode({ emitterId: "e2", priority: 40 }), { ...p, by: "library" }).priority).toBe(40);
    expect(libraryPriority([mode({ priority: 40 }), mode({ priority: 70 }), mode()])).toBe(70);
  });

  it("give each Mode its own time allowed and POI needed; all equal changes nothing", () => {
    const modes = [mode({ key: "a", priority: 90 }), mode({ key: "b", priority: 20 })];
    expect(applyPriorities(modes, readPriorities(null))).toBe(modes);
    const [a, b] = applyPriorities(modes, readPriorities({ by: "library" }));
    expect(a.need).toEqual({ priority: 90, horizonS: 2, poi: 0.95, from: "library" });
    expect(b.need).toEqual({ priority: 20, horizonS: 60, poi: 0.5, from: "library" });
  });

  it("judge each Mode by its own requirement", () => {
    // Back on its band every 1 s: 2 s is enough for a non-scanning Mode, so both meet theirs.
    const dwells = [
      { freq_mhz: 3000, dwell_time_ms: 50, collect_time_ms: 50 },
      { freq_mhz: 9000, dwell_time_ms: 950, collect_time_ms: 50 },
    ];
    const modes = applyPriorities([mode({ key: "a", priority: 90 }), mode({ key: "b", priority: 20 })], readPriorities({ by: "library" }));
    const plans = plan(modes, dwells, 100, S);
    expect(plans.every((p) => p.met)).toBe(true);
    // Needing a track within 0.5 s: not met.
    const strict = applyPriorities([mode({ key: "c", priority: 90 })], readPriorities({ by: "library", requirements: [{ from_priority: 10, within_s: 0.5, poi: 0.95 }] }));
    const [c] = plan(strict, dwells, 100, S);
    expect(c.met).toBe(false);
    expect(c.issue).toBe("slow");
  });
});

describe("ordering by priority", () => {
  const tier = (pr: number, met: number, n: number): [number, number, number] => [pr, met, n];
  it("never trades a high-priority Mode for any number lower down", () => {
    const highMet = { n: 11, good: 1, mean: 0.2, worst: 0, tiers: [tier(90, 1, 1), tier(20, 0, 10)] };
    const lowMet = { n: 11, good: 10, mean: 0.9, worst: 0.1, tiers: [tier(90, 0, 1), tier(20, 10, 10)] };
    expect(better(highMet, lowMet)).toBe(true);
    expect(better(lowMet, highMet)).toBe(false);
  });

  it("the auto-builder's objective agrees", () => {
    const dwells = [
      { freq_mhz: 3000, dwell_time_ms: 50, collect_time_ms: 50 },
      { freq_mhz: 9000, dwell_time_ms: 50, collect_time_ms: 50 },
    ];
    const modes = applyPriorities(
      [mode({ key: "hi", rf: [3000, 3000], priority: 90 }), ...Array.from({ length: 5 }, (_, i) => mode({ key: `lo${i}`, rf: [9000, 9000], priority: 20 }))],
      readPriorities({ by: "library" }),
    );
    const plans = plan(modes, dwells, 100, S);
    const score = scorePlans(plans);
    expect(score.tiers.map((t) => t[0])).toEqual([90, 20]);
    // Losing the one high-priority Mode costs more than the five low ones gain.
    const hiLost = plans.map((p) => (p.mode.key === "hi" ? { ...p, met: false, pConfirm: 0 } : p));
    const loLost = plans.map((p) => (p.mode.key.startsWith("lo") ? { ...p, met: false, pConfirm: 0 } : p));
    expect(objective(loLost, S)).toBeGreaterThan(objective(hiLost, S));
  });
});
