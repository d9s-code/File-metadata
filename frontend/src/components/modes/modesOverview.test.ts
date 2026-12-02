import { describe, expect, it } from "vitest";
import { NO_OPERATIONAL_MODE, bandsOf, modesOverview } from "./modesOverview";
import type { EwGroup, Mode } from "../../types/domain";

const mode = (id: string, group: string, rf: [number, number], ops: string[] = [], pri: Mode["pri_type"] = "fixed"): Mode =>
  ({ id, name: id, ew_group_id: group, pri_type: pri, operational_mode_ids: ops, line: { rf_min_mhz: rf[0], rf_max_mhz: rf[1] } }) as unknown as Mode;
const groups = [{ id: "g1", name: "Search" }, { id: "g2", name: "Track" }, { id: "g3", name: "Empty" }] as EwGroup[];

describe("the Modes at a glance", () => {
  it("puts a Mode in every RF band its range reaches", () => {
    expect(bandsOf(mode("a", "g1", [9400, 9400]))).toEqual(["X"]);
    expect(bandsOf(mode("a", "g1", [3900, 4100]))).toEqual(["S", "C"]);
  });

  it("counts by EW Group, operational mode, band and PRI type — leaving out what has none", () => {
    const modes = [
      mode("a", "g1", [3000, 3100], ["op1"]),
      mode("b", "g1", [3000, 3100], ["op1", "op2"], "stagger"),
      mode("c", "g2", [9400, 9500]),
      mode("d", "g2", [9400, 9500], ["gone"]),
    ];
    const o = modesOverview(modes, groups, [
      { id: "op1", name: "SEARCH" },
      { id: "op2", name: "TRACK" },
    ]);
    expect(o.groups.map((c) => [c.label, c.count])).toEqual([["Search", 2], ["Track", 2]]);
    expect(o.operational.map((c) => [c.key, c.count])).toEqual([["op1", 2], ["op2", 1], [NO_OPERATIONAL_MODE, 2]]);
    expect(o.bands.map((c) => c.label)).toEqual(["S band", "X band"]);
    expect(o.priTypes.map((c) => [c.key, c.count])).toEqual([["fixed", 3], ["stagger", 1]]);
  });

  it("has no operational mode row when the Emitter has none", () => {
    expect(modesOverview([mode("a", "g1", [3000, 3000])], groups, []).operational).toEqual([]);
  });
});
