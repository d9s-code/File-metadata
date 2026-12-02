import { describe, expect, it } from "vitest";
import { plannerInputs } from "./plannerInputs";
import type { EmitterScan } from "../../api/scans";
import type { EwGroup, Mode } from "../../types/domain";

const group = (scan: [number, number] | null): EwGroup =>
  ({ id: "g", name: "Search", scan_min: scan?.[0] ?? null, scan_max: scan?.[1] ?? null, scan_delta: null, engineered_scan_min: null, engineered_scan_max: null }) as unknown as EwGroup;
const mode = (over: Partial<Mode> = {}): Mode =>
  ({
    id: "m",
    name: "M1",
    ew_group_id: "g",
    pri_type: "fixed",
    confirmation_quantity: 2,
    scan_id: null,
    line: { pri_min_us: 1000, pri_max_us: 1000 },
    ...over,
  }) as unknown as Mode;
const scan = (over: Partial<EmitterScan> = {}): EmitterScan =>
  ({ id: "s", name: "Rotate", pattern: "circular", params: { period_s: 4 }, beam_az_deg: 2, beam_el_deg: null, illumination_ms: null, ...over }) as EmitterScan;

describe("what the dwell planner uses for a Mode", () => {
  it("is all set with its own scan and beamwidth", () => {
    const [r] = plannerInputs([mode({ scan_id: "s" })], [group([4, 4])], [scan()], () => ["s"], null, 3);
    expect(r.tone).toBe("good");
    expect(r.scan.text).toContain("every 4 s");
    expect(r.scan.from).toBe("its own scan");
    expect(r.illumination.from).toContain("worked out from Rotate");
    expect(r.defaults).toEqual([]);
    expect(r.confirmation).toBe(2);
  });

  it("falls back on the EW Group's range and the default beam, flagged as estimates", () => {
    const [r] = plannerInputs([mode()], [group([2, 6])], [], () => [], null, 3);
    expect(r.tone).toBe("warn");
    expect(r.scan.from).toContain("EW Group's scan range");
    expect(r.scan.fix).toBe("operational");
    expect(r.illumination.text).toBe("3° beam");
    expect(r.illumination.fix).toBe("details");
    expect(r.defaults).toEqual(["EW Group's scan range", "default 3° beam"]);
  });

  it("uses the Emitter's illumination time ahead of any beamwidth", () => {
    const [r] = plannerInputs([mode()], [group([2, 2])], [], () => [], 12, 3);
    expect(r.illumination).toMatchObject({ text: "12 ms", tone: "good" });
  });

  it("with no scan anywhere, counts it as always on us — an estimate", () => {
    const [r] = plannerInputs([mode()], [group(null)], [], () => [], null, 3);
    expect(r.scan.text).toBe("none");
    expect(r.illumination.text).toBe("all the time");
    expect(r.defaults).toContain("no scan: counted as always on us");
  });

  it("flags a Mode with no PRI", () => {
    const [r] = plannerInputs([mode({ line: { pri_min_us: null, pri_max_us: null } as Mode["line"] })], [group([2, 2])], [scan()], () => ["s"], null, 3);
    expect(r.noPri).toBe(true);
    expect(r.tone).toBe("warn");
  });
});
