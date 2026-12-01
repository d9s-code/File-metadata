/** Short texts for an operational mode: its scan in a line, its emission, the on/off it takes from above. */
import type { Emission } from "../../api/operationalModes";
import type { EmitterScan } from "../../api/scans";
import { scanTiming, spreadText } from "../scans/scanPatterns";
import type { TreeNode } from "./opTree";

/** The on/off periods one takes from above it: the nearest with some. */
export function inheritedOnOff(node: TreeNode | undefined, byId: Map<string, TreeNode>): { onS: number; offS: number; from: string } | null {
  for (let n = node; n; n = n.op.parent_id ? byId.get(n.op.parent_id) : undefined) {
    const e = n.op.emission;
    if (e?.on_s != null && e.off_s != null) return { onS: e.on_s, offS: e.off_s, from: n.op.name };
  }
  return null;
}

/** "3 steps · on 2 s, off 8 s": an operational mode's emission, short. */
export function emissionSummary(e: Emission | null | undefined): string | null {
  if (!e) return null;
  const n = e.timeline?.length ?? 0;
  const parts = [n ? `timeline of ${n} step${n === 1 ? "" : "s"}` : null, e.on_s != null ? `on ${e.on_s} s, off ${e.off_s} s` : null];
  return parts.filter(Boolean).join(" · ") || null;
}

/** A scan in a line: "Rotate · 55.6 ms each 10 s" (or all the time). */
export function scanLine(scan: EmitterScan): string {
  const t = scanTiming(scan);
  if (t.continuous) return `${scan.name} · all the time`;
  const ill = t.illuminationMs ? spreadText(t.illuminationMs, "ms") : null;
  const rev = t.revisitS ? spreadText(t.revisitS, "s") : null;
  // An ESA dwell in pulses: its illumination is each Mode's PRI × the pulses.
  const what = ill ?? (t.working.length ? t.working[0] : null);
  return [scan.name, what && rev ? `${what}, every ${rev}` : (what ?? (rev && `every ${rev}`))].filter(Boolean).join(" · ");
}
