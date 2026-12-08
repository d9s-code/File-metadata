/** A characterization test's curve: how often the sensor got it right at each step, with its 90% interval, the 90%
 * and 50% lines, and where the curve crosses them. A log scale when the steps span ten times or more. */
import type { Analysis } from "./characterize";

const W = 640;
const H = 230;
const L = 48;
const R = 16;
const T = 14;
const B = 40;

export function SeparationCurve({ analysis, unit, varies }: { analysis: Analysis; unit: string; varies: string }) {
  const pts = analysis.points;
  if (!pts.length) return null;
  const lo = Math.min(...pts.map((p) => p.value));
  const hi = Math.max(...pts.map((p) => p.value));
  const log = lo > 0 && hi / lo >= 10;
  const f = (v: number) => (log ? Math.log10(v) : v);
  const a = f(lo);
  const b = f(hi) === a ? a + 1 : f(hi);
  const x = (v: number) => L + ((f(v) - a) / (b - a)) * (W - L - R);
  const y = (s: number) => T + (1 - s) * (H - T - B);
  const mark = (v: number | null, level: number, label: string) =>
    v == null ? null : (
      <g className="sc-mark">
        <line x1={x(v)} x2={x(v)} y1={y(level)} y2={H - B} />
        <text x={x(v) + 4} y={y(level) - 4}>
          {label} {Math.round(v * 1000) / 1000} {unit}
        </text>
      </g>
    );
  return (
    <svg className="separation-curve" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Share right against ${varies}${analysis.reliable != null ? `: 90% from ${Math.round(analysis.reliable * 1000) / 1000} ${unit}` : ""}`}>
      {[0, 0.5, 0.9, 1].map((s) => (
        <g key={s} className={s === 0.9 || s === 0.5 ? "sc-level" : "sc-grid"}>
          <line x1={L} x2={W - R} y1={y(s)} y2={y(s)} />
          <text x={L - 6} y={y(s) + 4} textAnchor="end">
            {Math.round(s * 100)}%
          </text>
        </g>
      ))}
      {pts.map((p) => (
        <text key={`t${p.value}`} className="sc-tick" x={x(p.value)} y={H - B + 16} textAnchor="middle">
          {p.value}
        </text>
      ))}
      <text className="sc-axis" x={(L + W - R) / 2} y={H - 6} textAnchor="middle">
        {varies} ({unit}
        {log ? ", log scale" : ""})
      </text>
      <polyline className="sc-line" points={pts.map((p) => `${x(p.value)},${y(p.share)}`).join(" ")} />
      {pts.map((p) => (
        <g key={p.value} className="sc-point">
          <line x1={x(p.value)} x2={x(p.value)} y1={y(p.interval[0])} y2={y(p.interval[1])} />
          <circle cx={x(p.value)} cy={y(p.share)} r={4.5}>
            <title>
              {p.value} {unit}: right {p.ok} of {p.trials} ({Math.round(p.share * 100)}%), 90% interval {Math.round(p.interval[0] * 100)}–{Math.round(p.interval[1] * 100)}%
            </title>
          </circle>
        </g>
      ))}
      {mark(analysis.reliable, 0.9, "90%:")}
      {mark(analysis.coinFlip, 0.5, "50%:")}
    </svg>
  );
}
