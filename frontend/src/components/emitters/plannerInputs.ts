/** What the dwell planner will use for each of an Emitter's Modes, and where
 * each value comes from — so a missing one, which the planner fills with a
 * estimate, shows on the Emitter before it shows as a low POI. Pure: tested on
 * its own. Follows the planner's own order (dwellPlanner.ts, planMode):
 *
 * - scan: the Mode's own, else its operational modes'; without one, its EW
 *   Group's scan range; without that, it's counted as on us all the time;
 * - illumination: the scan's (typed or worked out), else the Emitter's own
 *   illumination time, else beamwidth ÷ 360° × the scan period — the scan's
 *   beamwidth, else the Emitter's narrowest, else the planner's default. */

import type { EmitterScan } from "../../api/scans";
import type { EwGroup, Mode } from "../../types/domain";
import { num, scanTiming, spreadText } from "../scans/scanPatterns";

/** good: set; warn: the planner fills it in, so the POI is an estimate; bad: the planner can't use the Mode. */
export type InputTone = "good" | "warn" | "bad";
/** Where to go to set it. */
export type InputFix = "scans" | "details" | "groups" | "mode" | "operational";

export interface InputValue {
  text: string;
  /** Where it comes from, in a few words. */
  from: string;
  tone: InputTone;
  fix?: InputFix;
}

export interface ModeInputs {
  mode: Mode;
  groupName: string;
  scan: InputValue;
  illumination: InputValue;
  /** Intercepts a track takes (its confirmation quantity). */
  confirmation: number;
  /** What the planner fills in for it, in words ("EW Group's scan range", "default 3° beam"): its POI is then an estimate. */
  defaults: string[];
  /** No PRI: the planner takes one collect as enough to hear it. */
  noPri: boolean;
  /** The worst of its values. */
  tone: InputTone;
}

const worse = (a: InputTone, b: InputTone): InputTone => (a === "bad" || b === "bad" ? "bad" : a === "warn" || b === "warn" ? "warn" : "good");

/** Its average gap between pulses, µs — what an ESA scan's dwell is counted in. */
function meanPri(m: Mode): number | null {
  const l = m.line;
  if (!l) return null;
  if (m.pri_type === "fixed" && l.pri_min_us != null && l.pri_max_us != null) return (l.pri_min_us + l.pri_max_us) / 2;
  const steps = l.pri_stagger_values_us ?? [];
  return steps.length ? steps.reduce((a, b) => a + b, 0) / steps.length : null;
}

const secs = (lo: number, hi: number) => (Math.abs(hi - lo) < 1e-9 ? `${num(lo)} s` : `${num(lo)}–${num(hi)} s`);

export function plannerInputs(
  modes: Mode[],
  groups: EwGroup[],
  scans: EmitterScan[],
  /** Every scan a Mode can be in (opTree's buildTree().scanIdsOf). */
  scanIdsOf: (m: Mode) => string[],
  emitterIlluminationMs: number | null | undefined,
  defaultBeamDeg: number,
): ModeInputs[] {
  const scanById = new Map(scans.map((s) => [s.id, s]));
  const groupById = new Map(groups.map((g) => [g.id, g]));
  const emitterBeam = scans.reduce<number | null>((n, s) => (s.beam_az_deg && s.beam_az_deg > 0 ? Math.min(n ?? Infinity, s.beam_az_deg) : n), null);
  const ownIll = emitterIlluminationMs != null && emitterIlluminationMs > 0 ? emitterIlluminationMs : null;

  return modes.map((m) => {
    const g = groupById.get(m.ew_group_id);
    const groupName = g?.name ?? "—";
    const lo = g?.engineered_scan_min ?? g?.scan_min ?? null;
    const hi = g?.engineered_scan_max ?? g?.scan_max ?? null;
    const groupRange = lo != null && hi != null && hi > 0 ? ([lo, hi] as const) : null;
    const ids = scanIdsOf(m).filter((id) => scanById.has(id));
    const scan = ids.length ? scanById.get(ids[0])! : null;
    const more = ids.length > 1 ? ` (+${ids.length - 1} more; the worst counts)` : "";
    const fromWhere = scan ? (m.scan_id === scan.id ? "its own scan" : "its operational mode's scan") : "";
    const timing = scan ? scanTiming(scan, meanPri(m)) : null;
    const defaults: string[] = [];

    // How often it comes back.
    let scanValue: InputValue;
    let periodKnown = true;
    if (timing?.continuous) {
      scanValue = { text: `${scan!.name}: on us all the time`, from: fromWhere, tone: "good" };
    } else if (timing?.revisitS) {
      scanValue = { text: `${scan!.name}: every ${spreadText(timing.revisitS, "s")}${more}`, from: fromWhere, tone: "good" };
    } else if (groupRange) {
      const why = scan ? `${scan.name} still needs ${timing!.missing.join(", ") || "values"}` : "no scan";
      scanValue = { text: `every ${secs(groupRange[0], groupRange[1])}`, from: `EW Group's scan range (${why})`, tone: "warn", fix: scan ? "scans" : "operational" };
      defaults.push("EW Group's scan range");
    } else {
      periodKnown = false;
      scanValue = {
        text: "none",
        from: scan ? `${scan.name} still needs ${timing!.missing.join(", ") || "values"}, and its EW Group has no scan range` : "no scan, and its EW Group has no scan range",
        tone: "warn",
        fix: scan ? "scans" : "operational",
      };
      defaults.push("no scan: counted as always on us");
    }

    // How long its beam is on us each time.
    let ill: InputValue;
    if (timing?.continuous || !periodKnown) {
      ill = { text: "all the time", from: periodKnown ? "tracking scan" : "nothing to work it out from", tone: periodKnown ? "good" : "warn", fix: periodKnown ? undefined : "scans" };
    } else if (timing?.illuminationMs) {
      ill = { text: spreadText(timing.illuminationMs, "ms"), from: timing.typed ? `typed on ${scan!.name}` : `worked out from ${scan!.name}`, tone: "good" };
    } else if (ownIll != null) {
      ill = { text: `${num(ownIll)} ms`, from: "the Emitter's illumination time", tone: "good" };
    } else if (scan?.beam_az_deg) {
      ill = { text: `${num(scan.beam_az_deg)}° beam`, from: `${scan.name}'s beamwidth × the scan period`, tone: "good" };
    } else if (emitterBeam != null) {
      ill = { text: `${num(emitterBeam)}° beam`, from: "the Emitter's narrowest scan beamwidth × the scan period", tone: "good" };
    } else {
      ill = { text: `${num(defaultBeamDeg)}° beam`, from: "the planner's default beamwidth — no beamwidth or illumination time set", tone: "warn", fix: "details" };
      defaults.push(`default ${num(defaultBeamDeg)}° beam`);
    }

    const l = m.line;
    const noPri =
      (m.pri_type === "fixed" && (l?.pri_min_us == null || l?.pri_max_us == null)) ||
      (m.pri_type === "stagger" && !(l?.pri_stagger_values_us ?? []).length);
    if (noPri) defaults.push("no PRI: one collect assumed enough");

    return {
      mode: m,
      groupName,
      scan: scanValue,
      illumination: ill,
      confirmation: Math.max(1, m.confirmation_quantity ?? 1),
      defaults,
      noPri,
      tone: worse(worse(scanValue.tone, ill.tone), noPri ? "warn" : "good"),
    };
  });
}
