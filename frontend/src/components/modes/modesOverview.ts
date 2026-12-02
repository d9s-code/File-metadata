/** An Emitter's Modes counted the ways people look for them — by EW Group,
 * operational mode, RF band and PRI type — for the overview above the list.
 * Pure: tested on its own. */
import type { EwGroup, Mode, PriType } from "../../types/domain";
import { priTypeLabel } from "./modeFormat";

/** The radar bands (IEEE), MHz: [name, from, to). */
export const RF_BANDS: [string, number, number][] = [
  ["HF/VHF/UHF", 0, 1000],
  ["L", 1000, 2000],
  ["S", 2000, 4000],
  ["C", 4000, 8000],
  ["X", 8000, 12000],
  ["Ku", 12000, 18000],
  ["K", 18000, 27000],
  ["Ka", 27000, 40000],
  ["mm", 40000, Infinity],
];

export interface OverviewCount {
  /** What filtering on it sets: an EW Group's or operational mode's id, a band's name, a PRI type; "" for none. */
  key: string;
  label: string;
  count: number;
}

/** "Not in any operational mode". */
export const NO_OPERATIONAL_MODE = "__none";

/** The bands a Mode's RF (raw) reaches. */
export function bandsOf(m: Mode): string[] {
  const lo = m.line?.rf_min_mhz;
  const hi = m.line?.rf_max_mhz ?? lo;
  if (lo == null || hi == null) return [];
  return RF_BANDS.filter(([, a, b]) => Math.max(lo, a) < Math.min(hi, b) || (lo >= a && lo < b)).map(([n]) => n);
}

export function modesOverview(
  modes: Mode[],
  groups: EwGroup[],
  ops: { id: string; name: string }[],
): { groups: OverviewCount[]; operational: OverviewCount[]; bands: OverviewCount[]; priTypes: OverviewCount[] } {
  const count = (keys: (m: Mode) => string[]) => {
    const out = new Map<string, number>();
    for (const m of modes) for (const k of new Set(keys(m))) out.set(k, (out.get(k) ?? 0) + 1);
    return out;
  };
  const byGroup = count((m) => [m.ew_group_id]);
  const opIds = new Set(ops.map((o) => o.id));
  const byOp = count((m) => {
    const ids = (m.operational_mode_ids?.length ? m.operational_mode_ids : m.operational_mode_id ? [m.operational_mode_id] : []).filter((id) => opIds.has(id));
    return ids.length ? ids : [NO_OPERATIONAL_MODE];
  });
  const byBand = count(bandsOf);
  const byPri = count((m) => [m.pri_type]);
  return {
    groups: groups.filter((g) => byGroup.get(g.id)).map((g) => ({ key: g.id, label: g.name, count: byGroup.get(g.id)! })),
    operational: ops.length
      ? [
          ...ops.filter((o) => byOp.get(o.id)).map((o) => ({ key: o.id, label: o.name, count: byOp.get(o.id)! })),
          ...(byOp.get(NO_OPERATIONAL_MODE) ? [{ key: NO_OPERATIONAL_MODE, label: "Not in any", count: byOp.get(NO_OPERATIONAL_MODE)! }] : []),
        ]
      : [],
    bands: RF_BANDS.filter(([n]) => byBand.get(n)).map(([n]) => ({ key: n, label: `${n} band`, count: byBand.get(n)! })),
    priTypes: (["fixed", "stagger", "cw", "xlet"] as PriType[]).filter((t) => byPri.get(t)).map((t) => ({ key: t, label: priTypeLabel(t), count: byPri.get(t)! })),
  };
}
