import { describe, expect, it } from "vitest";
import { buildTree } from "./opTree";
import { autoAddLinks, linkKey, stillMissing } from "./autoAdd";
import { comboText } from "./planCoverage";
import type { OperationalMode } from "../../api/operationalModes";
import type { Mode } from "../../types/domain";

const op = (id: string, name: string, parent: string | null, plan: OperationalMode["plan"] = null): OperationalMode => ({
  id,
  emitter_id: "e",
  parent_id: parent,
  name,
  description: null,
  scan_id: null,
  plan,
  sort_order: 0,
  modes_count: 0,
  created_at: "",
  updated_at: "",
});
const mode = (id: string, ops: string[], pri: number, rf: [number, number] = [9400, 9450]): Mode =>
  ({
    id,
    name: id,
    pri_type: "fixed",
    operational_mode_id: ops[0] ?? null,
    operational_mode_ids: ops,
    line: { rf_min_mhz: rf[0], rf_max_mhz: rf[1], rf_delta: 0, pw_min_us: 1, pw_max_us: 1, pw_delta: 0, pri_min_us: pri, pri_max_us: pri, pri_delta: 1 },
  }) as unknown as Mode;

// TRACK plans the RF and PW; Track 1 a PRI of 100 µs, Track 2 of 120 and 150 µs; SEARCH PRI 1000 µs in S-band.
const ops = [
  op("track", "TRACK", null, { rf: [{ min: 9400, max: 9450 }], pw: [{ min: 1 }] }),
  op("t1", "Track 1", "track", { pri: [{ min: 100 }] }),
  op("t2", "Track 2", "track", { pri: [{ min: 120 }, { min: 150 }] }),
  op("search", "SEARCH", null, { rf: [{ min: 3000, max: 3100 }], pri: [{ min: 1000 }] }),
  op("idle", "IDLE", null),
];

describe("auto-adding Modes to the operational modes they match", () => {
  it("puts each Mode in the deepest ones it matches, several if it matches several, never where it counts already", () => {
    const modes = [
      mode("A", [], 100),
      mode("B", ["t2"], 120), // in Track 2 already
      // PRI 999–1001 µs over 3000–3100 and 9400–9450 MHz: matches SEARCH only.
      mode("C", [], 1000, [3000, 3100]),
      mode("Wide", [], 100, [3000, 9450]), // RF wide enough for TRACK's and SEARCH's, PRI 100: Track 1 only.
      mode("None", [], 500),
    ];
    const { roots, byId } = buildTree(ops, modes);
    const links = autoAddLinks(roots, byId, modes, 1);
    expect(links.map((l) => [l.node.op.name, l.mode.name, l.onlyAbove])).toEqual([
      ["SEARCH", "C", false],
      // PRI 500 µs: TRACK's RF and PW, but no PRI of the Tracks under it — suggested, not chosen.
      ["TRACK", "None", true],
      ["Track 1", "A", false],
      ["Track 1", "Wide", false],
    ]);
    expect(comboText(links[2].combos[0])).toBe("RF 9400–9450 MHz · PRI 100 µs · PW 1 µs");
  });

  it("matches a Mode to several operational modes when it covers each one's plan", () => {
    const both = [op("a", "A-mode", null, { pri: [{ min: 100 }] }), op("b", "B-mode", null, { rf: [{ min: 9400 }] })];
    const modes = [mode("M", [], 100)];
    const { roots, byId } = buildTree(both, modes);
    expect(autoAddLinks(roots, byId, modes, 1).map((l) => l.node.op.name)).toEqual(["A-mode", "B-mode"]);
  });

  it("says which operational modes would still miss a Mode, with the links chosen", () => {
    const modes = [mode("A", [], 100), mode("C", [], 1000, [3000, 3100])];
    const { roots, byId } = buildTree(ops, modes);
    const links = autoAddLinks(roots, byId, modes, 1);
    const all = new Set(links.map(linkKey));
    const after = stillMissing(roots, byId, links, all, 1);
    // Track 2's 120 and 150 µs have no Mode; TRACK itself plans only RF and PW, covered through Track 1.
    expect(after.map((x) => [x.node.op.name, x.combos.length, x.total])).toEqual([["Track 2", 2, 2]]);
    // None chosen: Track 1 and SEARCH miss theirs too (and TRACK, with no Mode under it).
    const none = stillMissing(roots, byId, links, new Set(), 1);
    expect(none.map((x) => x.node.op.name)).toEqual(["SEARCH", "TRACK", "Track 1", "Track 2"]);
  });
});

describe("a partial match above", () => {
  it("isn't suggested for a Mode that matches a whole plan elsewhere", () => {
    // RF 3000–9500 holds both TRACK's and SEARCH's; PRI 1000 µs is SEARCH's whole plan (it's in SEARCH already),
    // and TRACK's RF and PW alone aren't worth suggesting.
    const modes = [mode("S", ["search"], 1000, [3000, 9500])];
    const { roots, byId } = buildTree(ops, modes);
    expect(autoAddLinks(roots, byId, modes, 1)).toEqual([]);
  });
});
