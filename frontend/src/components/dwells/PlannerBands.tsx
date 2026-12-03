/** The planner's Bands tab — where the cycle goes: each band the dwells listen on, its share of the cycle and how
 * often it comes round, against the most important Modes in it and whether they get what they need; then the RF no
 * dwell reaches. Most important first when prioritised, else by frequency. */
import { useMemo } from "react";
import type { ModePlan, PlannerDwell } from "./dwellPlanner";
import { mhz, ms, pct } from "./plannerFormat";

interface BandRow {
  key: string;
  range: [number, number];
  dwells: number[];
  timeMs: number;
  share: number;
  /** Longest wait between visits, ms (once a cycle: the cycle). */
  everyMs: number;
  modes: number;
  met: number;
  /** The highest priority of the Modes it reaches (null: none, or all equal). */
  top: number | null;
  /** The highest priority among those that don't get what they need. */
  topMissing: number | null;
}

export function bandRows(plans: ModePlan[], dwells: PlannerDwell[], bw: number): BandRow[] {
  const cycle = dwells.reduce((n, d) => n + d.dwell_time_ms, 0);
  const starts: number[] = [];
  dwells.reduce((t, d) => (starts.push(t), t + d.dwell_time_ms), 0);
  const byFreq = new Map<number, number[]>();
  dwells.forEach((d, i) => byFreq.set(d.freq_mhz, [...(byFreq.get(d.freq_mhz) ?? []), i]));
  return [...byFreq.entries()].map(([f, idx]) => {
    const timeMs = idx.reduce((n, i) => n + dwells[i].dwell_time_ms, 0);
    const s = idx.map((i) => starts[i]).sort((a, b) => a - b);
    const everyMs = s.length <= 1 ? cycle : Math.max(...s.map((t, k) => (k + 1 < s.length ? s[k + 1] - t : cycle - t + s[0])));
    const reached = plans.filter((p) => p.covering.some((i) => idx.includes(i)));
    const prio = (p: ModePlan) => p.mode.need?.priority ?? null;
    const tops = reached.map(prio).filter((x): x is number => x != null);
    const missing = reached.filter((p) => !p.met).map(prio).filter((x): x is number => x != null);
    return {
      key: String(f),
      range: [f - bw / 2, f + bw / 2] as [number, number],
      dwells: idx,
      timeMs,
      share: cycle > 0 ? timeMs / cycle : 0,
      everyMs,
      modes: reached.length,
      met: reached.filter((p) => p.met).length,
      top: tops.length ? Math.max(...tops) : null,
      topMissing: missing.length ? Math.max(...missing) : null,
    };
  });
}

export function PlannerBands({ plans, dwells, bandwidth, prioritised }: { plans: ModePlan[]; dwells: PlannerDwell[]; bandwidth: number; prioritised: boolean }) {
  const rows = useMemo(() => {
    const r = bandRows(plans, dwells, bandwidth);
    return prioritised
      ? r.sort((a, b) => (b.top ?? 0) - (a.top ?? 0) || b.share - a.share)
      : r.sort((a, b) => a.range[0] - b.range[0]);
  }, [plans, dwells, bandwidth, prioritised]);
  const unreached = useMemo(() => {
    const out = plans.filter((p) => p.coverage === 0);
    const top = out.map((p) => p.mode.need?.priority).filter((x): x is number => x != null);
    return { count: out.length, top: top.length ? Math.max(...top) : null, emitters: new Set(out.map((p) => p.mode.emitterName)).size };
  }, [plans]);
  const maxShare = Math.max(0.01, ...rows.map((r) => r.share));
  if (!dwells.length) return <p className="hint-text">No dwells yet: add some above.</p>;
  return (
    <div className="planner-bands">
      <p className="hint-text">
        Where the cycle goes: each band the dwells listen on (frequency ± half the {bandwidth} MHz bandwidth), its share of the cycle and how often it
        comes round{prioritised ? ", against the highest priority it serves — most important first" : ""}. A band with a large share and only low priorities in
        it, while a higher priority misses elsewhere, is time to move.
      </p>
      <div className="table-scroll">
        <table className="data-table planner-bands-table">
          <thead>
            <tr>
              <th>Band</th>
              <th className="num">Dwells</th>
              <th>Share of the cycle</th>
              <th className="num" title="The longest wait between its visits">
                Every
              </th>
              {prioritised && <th className="num">Highest priority</th>}
              <th className="num">Modes meeting theirs</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key} className={r.modes > r.met ? "planner-band-miss" : undefined}>
                <td className="mono">{mhz(r.range)}</td>
                <td className="num">{r.dwells.map((i) => i + 1).join(", ")}</td>
                <td>
                  <span className="planner-share">
                    <span className="planner-share-bar" aria-hidden>
                      <span style={{ width: `${(r.share / maxShare) * 100}%` }} />
                    </span>
                    <span className="mono">
                      {pct(r.share)} <span className="hint-text">({ms(r.timeMs)})</span>
                    </span>
                  </span>
                </td>
                <td className="num mono">{ms(r.everyMs)}</td>
                {prioritised && <td className="num">{r.top ?? <span className="hint-text">—</span>}</td>}
                <td className="num">
                  {r.modes === 0 ? (
                    <span className="hint-text">reaches none</span>
                  ) : (
                    <>
                      <strong className={r.met === r.modes ? "pb-pct good" : "pb-pct bad"}>{r.met}</strong> of {r.modes}
                      {r.topMissing != null && <span className="hint-text"> · missing up to {r.topMissing}</span>}
                    </>
                  )}
                </td>
              </tr>
            ))}
            {unreached.count > 0 && (
              <tr className="planner-band-miss">
                <td>
                  <em>Nothing reaches</em>
                </td>
                <td className="num">—</td>
                <td className="hint-text">no time</td>
                <td className="num">—</td>
                {prioritised && <td className="num">{unreached.top ?? "—"}</td>}
                <td className="num">
                  <strong className="pb-pct bad">0</strong> of {unreached.count}{" "}
                  <span className="hint-text">
                    in {unreached.emitters} Emitter{unreached.emitters === 1 ? "" : "s"}
                  </span>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
