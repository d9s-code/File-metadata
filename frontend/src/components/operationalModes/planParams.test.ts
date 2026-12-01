import { describe, expect, it } from "vitest";
import { changedLinks, library, paramLabel } from "./planParams";
import type { OperationalMode } from "../../api/operationalModes";

const op = (id: string, name: string, plan: OperationalMode["plan"]): OperationalMode => ({
  id,
  emitter_id: "e",
  parent_id: null,
  name,
  description: null,
  scan_id: null,
  plan,
  sort_order: 0,
  modes_count: 0,
  created_at: "",
  updated_at: "",
});

const ops = [
  op("a", "Track 1", { rf: [{ min: 9400, max: 9450, param_id: "rf1" }], pri: [{ min: 100, param_id: "p100", param_name: "Trk-PRI" }] }),
  op("b", "Track 2", { rf: [{ min: 9400, max: 9450, param_id: "rf1", note: "own note" }], pri: [{ min: 120, param_id: "p120" }] }),
  op("c", "SEARCH", { pri_stagger: [{ steps: [300, 400, 500], param_id: "s1" }] }),
];

describe("the plan parameters", () => {
  it("are read off the plans: one per id, with the plans that use it", () => {
    const lib = library(ops);
    expect(lib.map((p) => [p.kind, paramLabel(p), p.usedBy.map((o) => o.name)])).toEqual([
      ["rf", "9400–9450 MHz", ["Track 1", "Track 2"]],
      ["pri", "Trk-PRI (100 µs)", ["Track 1"]],
      ["pri", "120 µs", ["Track 2"]],
      ["stagger", "300/400/500 µs", ["SEARCH"]],
    ]);
  });

  it("say which linked values a new plan changes — not a plan's own note", () => {
    const lib = library(ops);
    const same = { rf: [{ min: 9400, max: 9450, param_id: "rf1", note: "changed note" }] };
    expect(changedLinks(same, "a", lib)).toEqual([]);
    const moved = { rf: [{ min: 9400, max: 9460, param_id: "rf1" }] };
    const [c] = changedLinks(moved, "a", lib);
    expect([c.from, c.to, c.others.map((o) => o.name)]).toEqual(["9400–9450 MHz", "9400–9460 MHz", ["Track 2"]]);
    // Used by no other plan: nothing to ask.
    expect(changedLinks({ pri: [{ min: 101, param_id: "p100" }] }, "a", lib)).toEqual([]);
  });
});
