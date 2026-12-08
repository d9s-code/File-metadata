import { describe, expect, it } from "vitest";
import { changedText, readSummary } from "./EmitterSynopsis";

describe("the synopsis's header", () => {
  it("says what it read", () => {
    expect(
      readSummary({ sources: 6, values: 40, sequences: 1, source_notes: 7, emitter_notes: 2, operational_modes: 3, modes: 12, corrections: 1 }),
    ).toBe("6 Sources (40 values, 1 sequence), 9 comments and notes, 3 operational modes, 12 Modes, 1 correction");
    expect(readSummary({ sources: 1, values: 0, sequences: 0, source_notes: 1, emitter_notes: 0, operational_modes: 0, modes: 0, corrections: 0 })).toBe(
      "1 Source, 1 comment or note, 0 operational modes, 0 Modes, 0 corrections",
    );
    expect(readSummary(null)).toBe("");
  });

  it("says what changed since", () => {
    expect(changedText(["Sources"])).toBe("its Sources");
    expect(changedText(["Sources", "corrections"])).toBe("its Sources and corrections");
    expect(changedText(["Sources", "comments and notes", "corrections"])).toBe("its Sources, comments and notes and corrections");
  });
});
