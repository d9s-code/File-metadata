import { describe, expect, it } from "vitest";
import type { OperationalMode } from "../../api/operationalModes";
import type { Mode } from "../../types/domain";
import { buildTree } from "../operationalModes/opTree";
import { effectivePlan } from "../operationalModes/planCoverage";
import { compareWithModes, groupWithin, predict, priTolerance } from "./predict";
import type { ProfileValues } from "./profile";

const op = (id: string, plan: OperationalMode["plan"], parent: string | null = null): OperationalMode => ({
  id,
  emitter_id: "e",
  parent_id: parent,
  name: id,
  description: null,
  scan_id: null,
  plan,
  sort_order: 0,
  modes_count: 0,
  created_at: "",
  updated_at: "",
});
const planOf = (plan: OperationalMode["plan"], modes: Mode[] = []) => {
  const { byId } = buildTree([op("o", plan)], modes);
  return { plan: effectivePlan(byId.get("o")!, byId), node: byId.get("o")! };
};
const v = (value: number) => ({ value, source: "measured" as const });
const P = (x: Partial<Record<string, number>>): ProfileValues => Object.fromEntries(Object.entries(x).map(([k, n]) => [k, v(n!)])) as ProfileValues;

describe("the PRI tolerance", () => {
  it("is absolute, relative to the larger PRI, or the larger of both", () => {
    expect(priTolerance(P({ pri_tol_us: 3 }), 100, 102)).toBe(3);
    expect(priTolerance(P({ pri_tol_pct: 2 }), 1000, 1020)).toBeCloseTo(20.4);
    expect(priTolerance(P({ pri_tol_us: 3, pri_tol_pct: 1 }), 1000, 1010)).toBeCloseTo(10.1);
    expect(priTolerance({}, 1, 2)).toBeNull();
  });
  it("runs neighbouring values together", () => {
    const g = groupWithin([100, 102, 104, 140].map((x) => ({ v: x, w: 1, label: `${x}` })), () => 2.5);
    expect(g.map((x) => [x.min, x.max])).toEqual([[100, 104], [140, 140]]);
  });
});

describe("a stagger as the sensor sees it", () => {
  it("merges steps closer than the tolerance", () => {
    const { plan } = planOf({ pri_stagger: [{ steps: [100, 102, 140] }] });
    const p = predict(plan, P({ pri_tol_us: 3 }));
    expect(p.reports[0].pri).toEqual({ type: "stagger", steps: [101, 101, 140] });
    expect(p.findings[0].kind).toBe("merge");
    expect(p.findings[0].text).toContain("steps 100 and 102 µs are 2 µs apart");
    // A finer tolerance: as planned.
    expect(predict(plan, P({ pri_tol_us: 1 })).reports[0].pri).toEqual({ type: "stagger", steps: [100, 102, 140] });
  });
  it("by a relative tolerance, a long PRI's close steps merge too", () => {
    const { plan } = planOf({ pri_stagger: [{ steps: [1000, 1020, 1400] }] });
    expect(predict(plan, P({ pri_tol_pct: 3 })).findings.some((f) => f.kind === "merge")).toBe(true);
    expect(predict(plan, P({ pri_tol_pct: 1 })).findings).toEqual([]);
  });
  it("all within the tolerance: one PRI, not a stagger; too many positions said", () => {
    const { plan } = planOf({ pri_stagger: [{ steps: [100, 101, 102, 103, 101, 102] }] });
    const p = predict(plan, P({ pri_tol_us: 2, max_positions: 4 }));
    expect(p.reports[0].pri).toMatchObject({ type: "jittered", min: 100, max: 103 });
    expect(p.findings.map((f) => f.kind)).toContain("limit");
  });
  it("says which profile values it lacked", () => {
    const { plan } = planOf({ pri_stagger: [{ steps: [100, 102] }] });
    expect(predict(plan, {}).missing).toContain("pri_tol_us");
  });
});

describe("a dwell & switch as the sensor sees it", () => {
  const ds = {
    pri: [
      { min: 1000, dwell_pulses: 16 },
      { min: 1200, dwell_pulses: 4 },
      { min: 1500, dwell_pulses: 16 },
      { min: 1510, dwell_pulses: 8 },
    ],
    pri_dwell_switch: true,
  };
  it("drops elements with too few pulses and merges close ones", () => {
    const { plan } = planOf(ds);
    const p = predict(plan, P({ min_pulses: 6, pri_tol_us: 15 }));
    expect(p.findings.find((f) => f.kind === "drop")!.text).toContain("Element 2 (1200 µs) has 4 pulses — fewer than the 6");
    expect(p.findings.find((f) => f.kind === "merge")!.text).toContain("Elements 3 and 4");
    expect(p.reports.map((r) => r.label)).toEqual(["Element 1", "Elements 3 + 4, merged"]);
    expect(p.reports[1].pri).toEqual({ type: "fixed", min: 1500, max: 1510 });
  });
  it("says when a cycle is longer than the sensor's window, or has too many elements", () => {
    const { plan } = planOf(ds);
    const p = predict(plan, P({ window_ms: 20, max_elements: 3 }));
    expect(p.findings.map((f) => f.kind).sort()).toEqual(["limit", "window"]);
  });
});

describe("jitter the sensor reads as fixed", () => {
  it("below its threshold", () => {
    const { plan } = planOf({ pri_jittered: [{ min: 1000, jitter: [{ min: 0.5, unit: "percent" }] }] });
    const p = predict(plan, P({ jitter_fixed_pct: 1 }));
    expect(p.findings[0].kind).toBe("as_fixed");
    expect(p.reports[0].pri).toMatchObject({ type: "fixed", min: 995, max: 1005 });
    expect(predict(plan, P({ jitter_fixed_pct: 0.2 })).reports[0].pri?.type).toBe("jittered");
  });
});

describe("against the Modes", () => {
  const stagger = (id: string, steps: number[]): Mode =>
    ({
      id,
      name: id,
      pri_type: "stagger",
      operational_mode_id: "o",
      line: { rf_min_mhz: 9400, rf_max_mhz: 9450, rf_delta: 0, pw_min_us: 1, pw_max_us: 1, pw_delta: 0, pri_stagger_values_us: steps, pri_range_matching: false },
    }) as unknown as Mode;
  const fixed = (id: string, pri: number, delta: number): Mode =>
    ({
      id,
      name: id,
      pri_type: "fixed",
      operational_mode_id: "o",
      line: { rf_min_mhz: 9400, rf_max_mhz: 9450, rf_delta: 0, pw_min_us: 1, pw_max_us: 1, pw_delta: 0, pri_min_us: pri, pri_max_us: pri, pri_delta: delta },
    }) as unknown as Mode;

  it("a Mode for the planned stagger expects what the sensor won't report; one for the merged stagger covers it", () => {
    const planned = stagger("planned", [100, 102, 140]);
    const merged = stagger("merged", [101, 101, 140]);
    const { plan, node } = planOf({ rf: [{ min: 9420 }], pw: [{ min: 1 }], pri_stagger: [{ steps: [100, 102, 140] }] }, [planned, merged]);
    const values = P({ pri_tol_us: 3 });
    const c = compareWithModes(plan, predict(plan, values), node.allModes, values, 0.5);
    expect(c.reports[0].covered.map((m) => m.id)).toEqual(["merged"]);
    expect(c.unreachable.map((m) => m.id)).toEqual(["planned"]);
  });

  it("a Mode with less room than the sensor's accuracy is tight", () => {
    const narrow = fixed("narrow", 1000, 1);
    const wide = fixed("wide", 1000, 5);
    const { plan, node } = planOf({ rf: [{ min: 9420 }], pw: [{ min: 1 }], pri: [{ min: 1000 }] }, [narrow, wide]);
    const values = P({ pri_acc_us: 3 });
    const c = compareWithModes(plan, predict(plan, values), node.allModes, values, 0.5);
    expect(c.reports[0].covered.map((m) => m.id)).toEqual(["wide"]);
    expect(c.reports[0].tight.map((m) => m.id)).toEqual(["narrow"]);
  });
});
