import { describe, expect, it } from "vitest";
import { accuracy, analyse, casesCsv, parseResultsCsv, profileKeyOf, signalsAt, testCases, wilson90, type TestSetup } from "./characterize";

const setup: TestSetup = { base: { rf_mhz: 9400, pw_us: 1, steps: [100, 100, 140] }, steps: [0.5, 1, 2, 3, 5], repeats: 10, unit: "us" };

describe("test cases", () => {
  it("step one variable, each step repeated", () => {
    const cases = testCases("stagger_gap", setup);
    expect(cases).toHaveLength(50);
    expect(cases[0].id).toBe("S01-R01");
    expect(cases[49].id).toBe("S05-R10");
    expect(cases[20].signals[0].pri_steps_us).toEqual([100, 102, 140]);
  });
  it("a relative step is a share of the PRI; two-signal tests play A and B", () => {
    expect(signalsAt("stagger_gap", { ...setup, base: { steps: [1000, 1000, 1400] }, unit: "pct" }, 2)[0].pri_steps_us).toEqual([1000, 1020, 1400]);
    const pair = signalsAt("pri_sep", { base: { rf_mhz: 9400, pri_us: 1000, pw_us: 1 }, steps: [], repeats: 1, unit: "us" }, 5);
    expect(pair.map((s) => [s.signal, s.pri_us])).toEqual([["A", 1000], ["B", 1005]]);
    expect(signalsAt("ds_pulses", { base: { pri_us: 1000, pulses: 32, spacing_pct: 20 }, steps: [], repeats: 1 }, 4)[0].pulses).toEqual([32, 4, 32]);
  });
  it("as CSV, a row per signal, with columns to fill in", () => {
    const csv = casesCsv("pri_sep", { base: { rf_mhz: 9400, pri_us: 1000, pw_us: 1 }, steps: [1, 2], repeats: 2, unit: "us" });
    const lines = csv.trim().split("\n");
    expect(lines[0]).toBe("case,step,value,repeat,signal,rf_mhz,pri_us,pri_steps_us,pulses,pw_us,jitter_pct,ok,reported");
    expect(lines).toHaveLength(1 + 2 * 2 * 2);
    expect(lines[2]).toBe("S01-R01,1,1,1,B,9400,1001,,,1,,,");
  });
});

describe("results", () => {
  it("are read from a CSV of cases with ok — words or 1/0 — a case once", () => {
    const text = ["case,ok", "S01-R01,merged", "S01-R02,0", "S02-R01,separated", "S02-R02,1", "S02-R02,1", "S09-R01,1", "S03-R01,maybe"].join("\n");
    const { results, read, problems } = parseResultsCsv(text, setup);
    expect(results.slice(0, 2)).toEqual([
      { trials: 2, ok: 0, reported: [] },
      { trials: 2, ok: 2, reported: [] },
    ]);
    expect(read).toBe(4);
    expect(problems).toEqual(["Line 7: step 9 isn't one of the 5."]);
  });

  it("give a curve and its 90% and 50% points", () => {
    const results = [0, 2, 6, 9, 10].map((ok) => ({ trials: 10, ok, reported: [] }));
    const a = analyse({ kind: "stagger_gap", setup, results });
    expect(a.points.map((p) => p.share)).toEqual([0, 0.2, 0.6, 0.9, 1]);
    expect(a.reliable).toBeCloseTo(3);
    expect(a.coinFlip).toBeCloseTo(1.75);
    expect(a.suggest).toMatchObject({ key: "pri_tol_us", value: 3 });
    expect(profileKeyOf({ kind: "stagger_gap", setup: { ...setup, unit: "pct" } })).toBe("pri_tol_pct");
  });

  it("a curve that never gets there says so", () => {
    const a = analyse({ kind: "pri_sep", setup: { ...setup, steps: [1, 2] }, results: [{ trials: 10, ok: 2, reported: [] }, { trials: 10, ok: 5, reported: [] }] });
    expect(a.reliable).toBeNull();
    expect(a.note).toContain("try larger steps");
  });

  it("positions: the most still right 90% of the time", () => {
    const s: TestSetup = { base: { pri_us: 1000 }, steps: [2, 4, 8, 16], repeats: 10 };
    const a = analyse({ kind: "stagger_positions", setup: s, results: [10, 10, 9, 3].map((ok) => ({ trials: 10, ok, reported: [] })) });
    expect(a.suggest).toMatchObject({ key: "max_positions", value: 8 });
  });

  it("accuracy: bias, 95% and worst — not only a mean", () => {
    const s: TestSetup = { base: {}, steps: [1000], repeats: 20 };
    const reported = [...Array.from({ length: 19 }, (_, i) => 1000.5 + (i % 2 ? 0.2 : -0.2)), 1003];
    const acc = accuracy({ setup: s, results: [{ trials: 0, ok: 0, reported }] });
    expect(acc.rows[0].bias).toBeCloseTo(0.615, 3);
    expect(acc.rows[0].p95).toBeCloseTo(0.7);
    expect(acc.worst).toBeCloseTo(3);
  });

  it("an interval that narrows with more trials", () => {
    const [lo10, hi10] = wilson90(9, 10);
    const [lo100, hi100] = wilson90(90, 100);
    expect(hi10 - lo10).toBeGreaterThan(hi100 - lo100);
  });
});
