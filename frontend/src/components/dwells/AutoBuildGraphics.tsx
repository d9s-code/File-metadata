/** Pictures for building the dwells automatically: the search as it goes (every cycle tried, and the best so far),
 * the best cycle as a strip of its dwells, and a Mode's POI now against built. */

import type { PlannerDwell } from "./dwellPlanner";
import type { Attempt } from "./dwellOptimizer";

const pct = (v: number) => `${Math.round(v * 100)}%`;
const msText = (v: number) => (v < 1000 ? `${Math.round(v)} ms` : `${Math.round(v / 10) / 100} s`);
const tone = (v: number) => (v >= 0.9 ? "good" : v >= 0.5 ? "warn" : "bad");

const W = 640;
const H = 170;
const M = { left: 38, right: 10, top: 10, bottom: 24 };

/** Every cycle the search tried — its mean POI — the best so far as a line, and the dwells as they stand dashed. */
export function SearchTrail({ trail, capacity, nowMean }: { trail: Attempt[]; capacity: number; nowMean: number | null }) {
  const n = Math.max(capacity, trail.length, 1);
  const plotW = W - M.left - M.right;
  const plotH = H - M.top - M.bottom;
  const x = (i: number) => M.left + (n <= 1 ? 0 : (i / (n - 1)) * plotW);
  const y = (v: number) => M.top + (1 - Math.max(0, Math.min(1, v))) * plotH;
  // The best so far (by the search's score), drawn by its mean POI.
  let best = -Infinity;
  let bestMean = 0;
  let path = "";
  trail.forEach((a, i) => {
    if (a.value > best) {
      best = a.value;
      const next = a.mean;
      path += i === 0 ? `M${x(0)} ${y(next)}` : ` H${x(i)} V${y(next)}`;
      bestMean = next;
    }
  });
  if (trail.length) path += ` H${x(trail.length - 1)}`;
  const ticks = [0, 0.5, 1];
  const xTicks = [0, Math.round(n / 2), n].filter((v, k, all) => all.indexOf(v) === k);
  return (
    <figure className="auto-trail">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="viz-plot auto-trail-plot"
        role="img"
        aria-label={`The search: ${trail.length} cycles tried, the best so far ${pct(bestMean)} POI on average${nowMean != null ? `, the dwells now ${pct(nowMean)}` : ""}`}
      >
        {ticks.map((t) => (
          <g key={t}>
            <line className="auto-grid" x1={M.left} x2={W - M.right} y1={y(t)} y2={y(t)} />
            <text className="auto-axis" x={M.left - 6} y={y(t) + 4} textAnchor="end">
              {pct(t)}
            </text>
          </g>
        ))}
        {xTicks.map((t) => (
          <text key={t} className="auto-axis" x={x(Math.min(t, n - 1))} y={H - 6} textAnchor={t === 0 ? "start" : t === n ? "end" : "middle"}>
            {t}
          </text>
        ))}
        {nowMean != null && (
          <>
            <line className="auto-now" x1={M.left} x2={W - M.right} y1={y(nowMean)} y2={y(nowMean)} />
            <text className="auto-now-label" x={W - M.right - 2} y={y(nowMean) - 4} textAnchor="end">
              now {pct(nowMean)}
            </text>
          </>
        )}
        {trail.map((a, i) =>
          a.nudge ? (
            <circle key={i} className="auto-nudge" cx={x(i)} cy={y(a.mean)} r={3.2} />
          ) : (
            <circle key={i} className="auto-try" cx={x(i)} cy={y(a.mean)} r={2} />
          ),
        )}
        {path && <path className="auto-best" d={path} />}
      </svg>
      <figcaption className="auto-legend hint-text">
        <span>
          <svg width="10" height="10" aria-hidden="true">
            <circle className="auto-try" cx="5" cy="5" r="2.5" />
          </svg>{" "}
          a cycle tried (its mean POI)
        </span>
        <span>
          <svg width="10" height="10" aria-hidden="true">
            <circle className="auto-nudge" cx="5" cy="5" r="3.5" />
          </svg>{" "}
          a nudge: a few dwells changed at once
        </span>
        <span>
          <svg width="18" height="10" aria-hidden="true">
            <path className="auto-best" d="M1 5 H17" />
          </svg>{" "}
          best so far
        </span>
        {nowMean != null && (
          <span>
            <svg width="18" height="10" aria-hidden="true">
              <path className="auto-now" d="M1 5 H17" />
            </svg>{" "}
            your dwells now
          </span>
        )}
        <span>across: cycles tried</span>
      </figcaption>
    </figure>
  );
}

/** One cycle as a strip: each dwell as wide as it's long, coloured by its band (the same band, the same colour). */
export function CycleStrip({ dwells, bandwidth }: { dwells: PlannerDwell[]; bandwidth: number }) {
  const cycle = dwells.reduce((n, d) => n + d.dwell_time_ms, 0);
  if (!(cycle > 0)) return null;
  const bands = [...new Set(dwells.map((d) => d.freq_mhz))];
  return (
    <div className="auto-strip-wrap">
      <div className="auto-strip viz-plot" role="img" aria-label={`One cycle of ${msText(cycle)}: ${dwells.length} dwells`}>
        {dwells.map((d, i) => {
          const k = bands.indexOf(d.freq_mhz);
          const n = Math.round(d.dwell_time_ms / d.collect_time_ms);
          const share = d.dwell_time_ms / cycle;
          return (
            <span
              key={i}
              className={`auto-strip-dwell series-${(k % 8) + 1}`}
              style={{ flexGrow: d.dwell_time_ms }}
              title={`Dwell ${i + 1}: ${d.freq_mhz - bandwidth / 2}–${d.freq_mhz + bandwidth / 2} MHz, ${msText(d.dwell_time_ms)} (${n} × ${msText(d.collect_time_ms)})`}
            >
              {share > 0.06 && (
                <span className="auto-strip-label">
                  {i + 1} · {d.freq_mhz} MHz
                </span>
              )}
              {/* The collects inside it. */}
              {n > 1 && n <= 40 && share > 0.02 && (
                <span className="auto-strip-collects" style={{ backgroundSize: `${100 / n}% 100%` }} aria-hidden="true" />
              )}
            </span>
          );
        })}
      </div>
      <div className="auto-strip-axis hint-text">
        <span>0</span>
        <span>one cycle, {msText(cycle)} — each dwell as long as it lasts, its collects marked</span>
        <span>{msText(cycle)}</span>
      </div>
    </div>
  );
}

/** A Mode's POI now (grey) above built (by how good). */
export function PoiNowBuilt({ now, built }: { now: number | null; built: number }) {
  return (
    <span className="auto-poi" title={`${now != null ? `Now ${pct(now)} → ` : ""}built ${pct(built)}`}>
      {now != null && (
        <span className="pb-bar auto-poi-now">
          <span className="pb-fill auto-poi-now-fill" style={{ width: `${Math.max(1, now * 100)}%` }} />
        </span>
      )}
      <span className="pb-bar">
        <span className={`pb-fill ${tone(built)}`} style={{ width: `${Math.max(1, built * 100)}%` }} />
      </span>
    </span>
  );
}
