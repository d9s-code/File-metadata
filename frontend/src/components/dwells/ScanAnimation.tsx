/** One Mode's scan against our dwell cycle, played out: on the left the
 * radar's beam sweeping round past the Platform (lit while it's on it), on
 * the right our dwell cycle going round (the dwells on its band lit), and
 * below them both over time, with every intercept as it happens and the
 * numbers so far. Under it, all 72 starting moments at once: when each is
 * first intercepted — what "caught within 10 s" and "typically after" are
 * made of. Picking one plays it. */
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { PHASES, modeTimeline, type ModePlan, type PlannerDwell, type PlannerSettings } from "./dwellPlanner";
import { timeText } from "../pulses/PulseTrainChart";

const RECEIVER = "var(--series-1)";
const BEAM = "var(--series-2)";
const OFF = "var(--border)";
const INK = "var(--viz-ink-muted)";
const GOOD = "var(--badge-green-fg)";
const WARN = "var(--badge-amber-fg)";
const BAD = "var(--badge-red-fg, #ff8080)";
const SPEEDS = [0.1, 0.25, 0.5, 1, 2, 5, 10];
/** The time axis the lanes, the POI curve and the starting moments share (viewBox units), so their times line up. */
const AXIS = { width: 1200, left: 150, right: 1130, never: 1170 };

const msText = (ms: number) => timeText(ms * 1000);
const pctText = (v: number) => `${Math.round(v * 100)}%`;
/** The probability of intercept by time t: the share of starting moments (weighted) first intercepted by then. */
const poiAt = (samples: ModePlan["samples"], t: number) => samples.reduce((n, s) => (s.t <= t ? n + s.w : n), 0);
const mod = (a: number, n: number) => ((a % n) + n) % n;

/** A pie slice from angle a to b (degrees, 0 at the top, clockwise). */
function arc(cx: number, cy: number, r0: number, r1: number, a: number, b: number): string {
  const p = (r: number, d: number) => {
    const t = ((d - 90) * Math.PI) / 180;
    return `${cx + r * Math.cos(t)},${cy + r * Math.sin(t)}`;
  };
  const large = b - a > 180 ? 1 : 0;
  return `M${p(r1, a)} A${r1},${r1} 0 ${large} 1 ${p(r1, b)} L${p(r0, b)} A${r0},${r0} 0 ${large} 0 ${p(r0, a)} Z`;
}

function reducedMotion(): boolean {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

export function ScanAnimation({ plan: p, dwells, bw, settings }: { plan: ModePlan; dwells: PlannerDwell[]; bw: number; settings: PlannerSettings }) {
  const [phase, setPhase] = useState<number | null>(null);
  const tl = useMemo(() => modeTimeline(p.mode, dwells, bw, settings, phase ?? undefined, p.periodMs), [p, dwells, bw, settings, phase]);
  const span = tl?.spanMs ?? 1;
  const [speed, setSpeed] = useState(() => SPEEDS.find((s) => span / s <= 25_000) ?? 10);
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(() => !reducedMotion());
  const last = useRef<number | null>(null);

  // A new starting moment: from the start again.
  useEffect(() => {
    setT(0);
  }, [phase]);
  useEffect(() => {
    if (!playing) {
      last.current = null;
      return;
    }
    let raf = 0;
    const step = (now: number) => {
      const dt = last.current == null ? 0 : now - last.current;
      last.current = now;
      let stop = false;
      setT((x) => {
        const next = x + dt * speed;
        if (next >= span) {
          stop = true;
          return span;
        }
        return next;
      });
      if (stop) setPlaying(false);
      else raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, speed, span]);

  if (!tl) return <p className="hint-text">No dwells to play it against.</p>;
  const cycle = tl.cycleMs;
  const T = tl.periodMs;
  const ill = tl.illuminationMs;
  const scanning = ill != null && T != null && tl.beamStartMs != null;
  const beamOn = scanning ? tl.beams!.some(([a, b]) => t >= a && t <= b) : true;
  const pos = mod(t + tl.shiftMs, cycle);
  const at = tl.ring.find((d) => pos >= d.start && pos < d.start + d.length) ?? tl.ring[tl.ring.length - 1];
  const listening = !!at && at.covers && at.enough;
  const done = tl.hits.filter((h) => h <= t);
  const flash = done.length > 0 && t - done[done.length - 1] < Math.max(150 * speed, Math.min(cycle, T ?? cycle) * 0.15);
  const horizon = settings.horizonS * 1000;

  // ----- The radar's dial
  const R = 86;
  const C = 100;
  const radarAngle = scanning ? mod(((t - (tl.beamStartMs! + ill! / 2)) / T!) * 360, 360) : 0;
  const half = scanning ? Math.max(4, (180 * ill!) / T!) : 180;
  // ----- Our cycle's dial
  const handAngle = (pos / cycle) * 360;

  const replay = () => {
    setT(0);
    setPlaying(true);
  };

  return (
    <div className="scan-anim">
      <div className="scan-anim-stage">
        <figure className="scan-dial">
          <svg viewBox="0 0 200 200" role="img" aria-label={`${p.mode.modeName}'s scan: its beam sweeping past the Platform`}>
            <circle cx={C} cy={C} r={R} fill="none" stroke={OFF} strokeWidth="1.5" />
            {scanning ? (
              <path
                d={arc(C, C, 0, R, radarAngle - half, radarAngle + half)}
                fill={BEAM}
                opacity={beamOn ? 0.95 : 0.35}
              />
            ) : (
              <circle cx={C} cy={C} r={R} fill={BEAM} opacity="0.3" />
            )}
            {scanning && (
              <line
                x1={C}
                y1={C}
                x2={C + R * Math.sin((radarAngle * Math.PI) / 180)}
                y2={C - R * Math.cos((radarAngle * Math.PI) / 180)}
                stroke={BEAM}
                strokeWidth="2"
              />
            )}
            {/* The Platform, at the top. */}
            <circle cx={C} cy={C - R} r={beamOn ? 8 : 6} fill={beamOn ? BEAM : "var(--card-bg)"} stroke={beamOn ? "var(--text)" : INK} strokeWidth="1.5" />
            {flash && <circle cx={C} cy={C - R} r={14} fill="none" stroke="var(--text)" strokeWidth="2.5" className="scan-flash" />}
            <text x={C} y={C - R - 14} textAnchor="middle" fontSize="10" fill={INK}>
              Platform
            </text>
            <circle cx={C} cy={C} r="3" fill={INK} />
          </svg>
          <figcaption>
            <strong>The radar&apos;s scan</strong>
            <span>{scanning ? `every ${msText(T!)} · beam on us ${msText(ill!)}` : "on the Platform all the time"}</span>
            <span className={beamOn ? "scan-state on" : "scan-state"}>{beamOn ? "● Beam on us" : "○ Beam elsewhere"}</span>
          </figcaption>
        </figure>

        <figure className="scan-dial">
          <svg viewBox="0 0 200 200" role="img" aria-label="Our dwell cycle going round, the dwells on its band lit">
            {tl.ring.map((d) => {
              const a = (d.start / cycle) * 360;
              const b = ((d.start + d.length) / cycle) * 360;
              const mid = ((a + b) / 2 - 90) * (Math.PI / 180);
              const current = d === at;
              return (
                <g key={d.n}>
                  <path
                    d={arc(C, C, R - 26, R, a + 0.6, b - 0.6)}
                    fill={d.covers ? RECEIVER : OFF}
                    opacity={d.covers ? (d.enough ? (current ? 1 : 0.75) : 0.3) : current ? 0.9 : 0.45}
                    stroke={current ? "var(--text)" : "none"}
                    strokeWidth="1.5"
                  >
                    <title>{`Dwell ${d.n}: ${d.freqMhz} MHz, ${msText(d.length)}${d.covers ? (d.enough ? " — on its band" : " — on its band, too short") : ""}`}</title>
                  </path>
                  {b - a >= 14 && (
                    <text x={C + (R - 13) * Math.cos(mid)} y={C + (R - 13) * Math.sin(mid) + 4} textAnchor="middle" fontSize="11" fontWeight="600" fill={d.covers && d.enough ? "var(--on-primary, #0b0d1a)" : "var(--text)"}>
                      {d.n}
                    </text>
                  )}
                </g>
              );
            })}
            <line
              x1={C}
              y1={C}
              x2={C + (R + 4) * Math.sin((handAngle * Math.PI) / 180)}
              y2={C - (R + 4) * Math.cos((handAngle * Math.PI) / 180)}
              stroke={listening ? RECEIVER : "var(--text)"}
              strokeWidth="2.5"
            />
            <circle cx={C} cy={C} r="4" fill="var(--text)" />
            {flash && <circle cx={C} cy={C} r={R - 32} fill="none" stroke="var(--text)" strokeWidth="2.5" className="scan-flash" />}
          </svg>
          <figcaption>
            <strong>Our dwell cycle</strong>
            <span>every {msText(cycle)} · its band in dwell{tl.ring.filter((d) => d.covers).length === 1 ? "" : "s"} {tl.ring.filter((d) => d.covers).map((d) => d.n).join(", ") || "—"}</span>
            <span className={listening ? "scan-state on" : "scan-state"}>
              {at ? (listening ? `● Listening on its band (dwell ${at.n})` : `○ Listening elsewhere (dwell ${at.n}, ${at.freqMhz} MHz)`) : ""}
            </span>
          </figcaption>
        </figure>

        <dl className="scan-live" aria-live="off">
          <dt>POI</dt>
          <dd>
            <strong className="scan-poi">{pctText(poiAt(p.samples, t))}</strong> <span className="hint-text">by now · {pctText(p.pWithin)} by {msText(horizon)}</span>
          </dd>
          <dt>Time</dt>
          <dd>
            <strong>{msText(t)}</strong> <span className="hint-text">of {msText(horizon)} allowed</span>
          </dd>
          {scanning && (
            <>
              <dt>Its scans</dt>
              <dd>{Math.max(0, Math.floor((t - tl.beamStartMs!) / T!))}</dd>
            </>
          )}
          <dt>Our cycles</dt>
          <dd>{Math.floor((t + tl.shiftMs) / cycle)}</dd>
          <dt>Intercepts</dt>
          <dd>
            <strong className={done.length ? "scan-good" : undefined}>{done.length}</strong>
            {done.length > 0 && <span className="hint-text"> · first at {msText(done[0])}</span>}
            {done.length > 0 && done[0] > horizon && <span className="scan-late"> — after the {msText(horizon)} allowed</span>}
          </dd>
          <dt>Needs</dt>
          <dd>
            {msText(tl.needMs)} <span className="hint-text">on its band while the beam is on us</span>
          </dd>
          {p.slideMs != null && (
            <>
              <dt>Each scan</dt>
              <dd className={p.slideMs === 0 ? "scan-late" : undefined}>
                {p.slideMs === 0 ? "our looks land in the same place — in step ⚠" : `our looks land ${msText(p.slideMs)} further along it`}
              </dd>
            </>
          )}
        </dl>
      </div>

      <Lanes tl={tl} t={t} label={`${p.mode.modeName} against the dwell cycle over time`} horizon={horizon} />
      <PoiCurve plan={p} spanMs={tl.spanMs} t={t} horizon={horizon} />

      <div className="scan-anim-controls">
        <button type="button" className="button secondary small" onClick={() => (t >= span ? replay() : setPlaying((x) => !x))}>
          {playing ? "❚❚ Pause" : t >= span ? "↺ Play again" : "▶ Play"}
        </button>
        <input
          type="range"
          className="scan-scrub"
          min={0}
          max={span}
          step={span / 1000}
          value={t}
          aria-label="Play position"
          onChange={(e) => {
            setPlaying(false);
            setT(Number(e.target.value));
          }}
        />
        <label>
          Speed
          <select value={speed} onChange={(e) => setSpeed(Number(e.target.value))} aria-label="Speed">
            {SPEEDS.map((s) => (
              <option key={s} value={s}>
                ×{s}
              </option>
            ))}
          </select>
        </label>
        <span className="hint-text">
          {phase == null ? "Playing the worst starting moment" : `Starting moment ${phase + 1} of ${PHASES}`}
          {phase != null && (
            <button type="button" className="link-button" onClick={() => setPhase(null)}>
              back to the worst
            </button>
          )}
        </span>
      </div>

      <StartsStrip plan={p} horizon={horizon} phase={tl.phase} spanMs={tl.spanMs} onPick={setPhase} />
    </div>
  );
}

/** The receiver on its band and the beam on the Platform over time, played up to t. */
function Lanes({ tl, t, label, horizon }: { tl: NonNullable<ReturnType<typeof modeTimeline>>; t: number; label: string; horizon: number }) {
  const { width, left, right } = AXIS;
  const rowH = 20;
  const top = 14;
  const rows = [
    { key: "beam", label: tl.beams ? "Beam on the Platform" : "Beam: all the time" },
    { key: "receiver", label: "We listen on its band" },
  ];
  const axisY = top + rows.length * (rowH + 8);
  const height = axisY + 26;
  const x = (v: number) => left + (Math.min(Math.max(v, 0), tl.spanMs) / tl.spanMs) * (right - left);
  const y = (k: string) => top + rows.findIndex((r) => r.key === k) * (rowH + 8);
  const w = (a: number, b: number) => Math.max(1, x(b) - x(a));
  const played = (a: number) => (a <= t ? 1 : 0.25);
  const raw = tl.spanMs / 8;
  const p10 = 10 ** Math.floor(Math.log10(raw));
  const stepMs = [1, 2, 5, 10].map((m) => m * p10).find((s) => s >= raw) ?? raw;
  const ticks = Array.from({ length: Math.floor(tl.spanMs / stepMs) + 1 }, (_, i) => i * stepMs);
  return (
    <svg className="scan-lanes" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label}>
      {rows.map((r) => (
        <text key={r.key} x={left - 8} y={y(r.key) + rowH / 2 + 4} textAnchor="end" fontSize="11" fill={INK}>
          {r.label}
        </text>
      ))}
      {tl.beams ? (
        tl.beams.map(([a, b], i) => <rect key={`b${i}`} x={x(a) - 1} y={y("beam")} width={Math.max(3, w(a, b))} height={rowH} rx="1.5" fill={BEAM} opacity={played(a)} />)
      ) : (
        <rect x={left} y={y("beam")} width={right - left} height={rowH} rx="2" fill={BEAM} opacity="0.45" />
      )}
      {tl.receiver.map((l, i) => (
        <rect key={`r${i}`} x={x(l.start)} y={y("receiver")} width={w(l.start, l.start + l.length)} height={rowH} rx="2" fill={RECEIVER} opacity={(l.enough ? 0.9 : 0.3) * played(l.start)} />
      ))}
      {horizon < tl.spanMs && (
        <g>
          <line x1={x(horizon)} x2={x(horizon)} y1={top - 8} y2={axisY} stroke={WARN} strokeDasharray="4 3" />
          <text x={x(horizon) + 4} y={top - 2} fontSize="10" fill={WARN}>
            {msText(horizon)} allowed
          </text>
        </g>
      )}
      {tl.hits
        .filter((h) => h <= t)
        .map((h, i) => (
          <g key={`h${i}`}>
            <line x1={x(h)} x2={x(h)} y1={top - 6} y2={axisY} stroke="var(--text)" strokeWidth="1.5" strokeDasharray={i ? "2 3" : undefined} />
            <path d={`M${x(h)},${top - 6} l5,-6 h-10 z`} fill="var(--text)">
              <title>{`Intercept ${i + 1} at ${msText(h)}`}</title>
            </path>
          </g>
        ))}
      <line x1={x(t)} x2={x(t)} y1={top - 10} y2={axisY + 4} stroke="var(--primary)" strokeWidth="2" />
      <line x1={left} x2={right} y1={axisY} y2={axisY} stroke="var(--viz-axis)" />
      {ticks.map((v) => (
        <g key={v}>
          <line x1={x(v)} x2={x(v)} y1={axisY} y2={axisY + 4} stroke="var(--viz-axis)" />
          <text x={x(v)} y={axisY + 16} textAnchor={v === 0 ? "start" : "middle"} fontSize="10" fill={INK}>
            {v === 0 ? "0" : msText(v)}
          </text>
        </g>
      ))}
    </svg>
  );
}

/** The probability of intercept over time — the share of starting moments
 * intercepted by then — on the same time axis as the lanes above, drawn up
 * to the playhead: what "caught within 10 s" grows from. */
function PoiCurve({ plan: p, spanMs, t, horizon }: { plan: ModePlan; spanMs: number; t: number; horizon: number }) {
  const clip = useId();
  const { width, left, right } = AXIS;
  const top = 12;
  const plotH = 90;
  const height = top + plotH + 22;
  const x = (v: number) => left + (Math.min(Math.max(v, 0), spanMs) / spanMs) * (right - left);
  const y = (v: number) => top + plotH * (1 - v);
  // A step up at each starting moment's first intercept.
  const steps = p.samples.filter((s) => Number.isFinite(s.t) && s.t <= spanMs).sort((a, b) => a.t - b.t);
  let level = 0;
  let d = `M${x(0)},${y(0)}`;
  for (const s of steps) {
    d += ` H${x(s.t)}`;
    level += s.w;
    d += ` V${y(level)}`;
  }
  d += ` H${x(spanMs)}`;
  const area = `${d} V${y(0)} Z`;
  const now = poiAt(p.samples, t);
  const atHorizon = poiAt(p.samples, horizon);
  const ever = p.samples.reduce((n, s) => (Number.isFinite(s.t) ? n + s.w : n), 0);
  return (
    <svg className="scan-poi-curve" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`Probability of intercept over time: ${pctText(now)} by now, ${pctText(atHorizon)} by ${msText(horizon)}`}>
      <defs>
        <clipPath id={clip}>
          <rect x={left} y={0} width={Math.max(0, x(t) - left)} height={height} />
        </clipPath>
      </defs>
      <text x={left - 8} y={top + plotH / 2 + 4} textAnchor="end" fontSize="11" fill={INK}>
        Probability of intercept
      </text>
      {[0, 0.5, 1].map((v) => (
        <g key={v}>
          <line x1={left} x2={right} y1={y(v)} y2={y(v)} stroke="var(--viz-grid, var(--border))" strokeDasharray={v === 0 ? undefined : "2 4"} />
          <text x={left + 4} y={y(v) - 3} fontSize="9.5" fill={INK}>
            {pctText(v)}
          </text>
        </g>
      ))}
      {/* The whole curve, faint; up to the playhead, solid. */}
      <path d={d} fill="none" stroke={GOOD} strokeWidth="1.5" opacity="0.3" />
      <g clipPath={`url(#${clip})`}>
        <path d={area} fill={GOOD} opacity="0.12" />
        <path d={d} fill="none" stroke={GOOD} strokeWidth="2.5" />
      </g>
      {ever < 1 - 1e-6 && (
        <text x={right} y={y(ever) - 4} textAnchor="end" fontSize="10" fill={BAD}>
          never above {pctText(ever)} — {pctText(1 - ever)} of starting moments never caught
        </text>
      )}
      {horizon <= spanMs && (
        <g>
          <line x1={x(horizon)} x2={x(horizon)} y1={top - 4} y2={y(0)} stroke={WARN} strokeDasharray="4 3" />
          <circle cx={x(horizon)} cy={y(atHorizon)} r="4" fill={WARN} />
          <text x={x(horizon) + 6} y={y(atHorizon) + (atHorizon > 0.85 ? 14 : -6)} fontSize="11" fontWeight="600" fill={WARN}>
            {pctText(atHorizon)} by {msText(horizon)}
          </text>
        </g>
      )}
      <line x1={x(t)} x2={x(t)} y1={top - 6} y2={y(0) + 4} stroke="var(--primary)" strokeWidth="2" />
      <circle cx={x(t)} cy={y(now)} r="5" fill="var(--primary)" stroke="var(--card-bg)" strokeWidth="2" />
      <text
        x={x(t) + (x(t) > right - 80 ? -8 : 8)}
        y={Math.max(top + 10, y(now) - 8)}
        textAnchor={x(t) > right - 80 ? "end" : "start"}
        fontSize="12"
        fontWeight="700"
        fill="var(--text)"
      >
        {pctText(now)}
      </text>
      <text x={left} y={height - 4} fontSize="10" fill={INK}>
        The share of the {PHASES} starting moments intercepted by then — it climbs each time another one is first caught.
      </text>
    </svg>
  );
}

/** Every starting moment as a dot at when it's first intercepted: inside the time allowed, after it, or never. */
function StartsStrip({ plan: p, horizon, phase, spanMs, onPick }: { plan: ModePlan; horizon: number; phase: number; spanMs: number; onPick: (j: number) => void }) {
  // The same time axis as above; a later one (past what's drawn) at its end, a never one in a column of its own.
  const xMax = spanMs;
  const { width, left, right, never: neverX } = AXIS;
  const x = (v: number) => (Number.isFinite(v) ? left + (Math.min(v, xMax) / xMax) * (right - left) : neverX);
  // Stacked in columns of 7 px so none hides another.
  const stacks = new Map<number, number>();
  const dots = p.samples.map((s) => {
    const col = Math.round(x(s.t) / 7);
    const k = stacks.get(col) ?? 0;
    stacks.set(col, k + 1);
    return { ...s, cx: col * 7, k };
  });
  const tallest = Math.max(1, ...stacks.values());
  const base = 18 + Math.min(tallest, 9) * 7;
  const height = base + 30;
  const within = p.samples.filter((s) => s.t <= horizon).reduce((n, s) => n + s.w, 0);
  const pct = (v: number) => `${Math.round(v * 100)}%`;
  return (
    <div className="scan-starts">
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="When each starting moment is first intercepted">
        <text x={left - 8} y={base - 2} textAnchor="end" fontSize="11" fill={INK}>
          {PHASES} starting moments
        </text>
        <rect x={left} y={10} width={x(horizon) - left} height={base - 6} fill={GOOD} opacity="0.06" />
        <line x1={x(horizon)} x2={x(horizon)} y1={6} y2={base + 4} stroke={WARN} strokeDasharray="4 3" />
        <text x={x(horizon) + 4} y={14} fontSize="10" fill={WARN}>
          {msText(horizon)} allowed
        </text>
        {Number.isFinite(p.medianMs) && (
          <g>
            <line x1={x(p.medianMs)} x2={x(p.medianMs)} y1={10} y2={base + 4} stroke="var(--text)" strokeDasharray="2 3" />
            <text x={x(p.medianMs)} y={base + 26} textAnchor="middle" fontSize="10" fill="var(--text)">
              typically {msText(p.medianMs)}
            </text>
          </g>
        )}
        {dots.map((d, i) => (
          <circle
            key={i}
            cx={d.cx}
            cy={base - Math.min(d.k, 8) * 7}
            r={d.phase === phase ? 4.5 : 3}
            fill={!Number.isFinite(d.t) ? BAD : d.t <= horizon ? GOOD : WARN}
            stroke={d.phase === phase ? "var(--text)" : "none"}
            strokeWidth="1.5"
            style={{ cursor: d.phase >= 0 ? "pointer" : undefined }}
            onClick={() => d.phase >= 0 && onPick(d.phase)}
          >
            <title>{`Starting moment ${d.phase + 1}: ${Number.isFinite(d.t) ? `first intercept at ${msText(d.t)}` : "never intercepted"} — click to play it`}</title>
          </circle>
        ))}
        <line x1={left} x2={right} y1={base + 8} y2={base + 8} stroke="var(--viz-axis)" />
        <text x={left} y={base + 26} fontSize="10" fill={INK}>
          0
        </text>
        <text x={neverX} y={base + 26} textAnchor="middle" fontSize="10" fill={BAD}>
          never
        </text>
      </svg>
      <p className="hint-text">
        Each dot is one moment its scan could start against our cycle, at when it&apos;s first intercepted: <strong>{pct(within)}</strong> are within the{" "}
        {msText(horizon)} allowed (green) — that&apos;s its chance; half are caught by <strong>{Number.isFinite(p.medianMs) ? msText(p.medianMs) : "never"}</strong>{" "}
        (typically).{p.samples.some((s) => !Number.isFinite(s.t)) ? " Red: never caught — in step with its scan." : ""} Click a dot to play that one.
      </p>
    </div>
  );
}
