/** An operational mode as the sensor will see it: its plan played through a sensor profile — each thing it will
 * report, how that differs from the plan, which of its Modes cover it (with the sensor's accuracy to spare, or only
 * just), what none covers, and Modes that expect what the sensor won't report. */
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import type { TreeNode } from "../operationalModes/opTree";
import type { EffectivePlan } from "../operationalModes/planCoverage";
import { useSensorProfiles } from "../../state/hooks/useSensor";
import { compareWithModes, predict, type ReportPri } from "./predict";
import { PROFILE_FIELDS } from "./profile";

const n = (v: number) => String(Math.round(v * 100) / 100);
const range = (a: number, b: number) => (Math.abs(a - b) < 1e-9 ? n(a) : `${n(a)}–${n(b)}`);

export function priText(p: ReportPri | null): string {
  if (!p) return "no PRI";
  if (p.type === "fixed") return `PRI ${range(p.min, p.max)} µs`;
  if (p.type === "stagger") return `stagger ${p.steps.map(n).join(" / ")} µs`;
  return `jittered PRI ${range(p.min, p.max)} µs (±${n(p.jitterUs)} µs)`;
}

export function SensorView({ plan, node, stepTol }: { plan: EffectivePlan; node: TreeNode; stepTol: number }) {
  const { data: profiles } = useSensorProfiles();
  const [pick, setPick] = useState<string | null>(null);
  const profile = profiles?.find((p) => p.id === pick) ?? profiles?.find((p) => p.is_default) ?? profiles?.[0] ?? null;
  const prediction = useMemo(() => (profile ? predict(plan, profile.values ?? {}) : null), [plan, profile]);
  const cmp = useMemo(
    () => (profile && prediction ? compareWithModes(plan, prediction, node.allModes, profile.values ?? {}, stepTol) : null),
    [plan, prediction, node.allModes, profile, stepTol],
  );
  const uncovered = cmp?.reports.filter((r) => !r.covered.length && !r.tight.length).length ?? 0;
  const tight = cmp?.reports.filter((r) => !r.covered.length && r.tight.length).length ?? 0;
  const something = !!prediction && (prediction.findings.length > 0 || uncovered > 0 || tight > 0 || (cmp?.unreachable.length ?? 0) > 0);
  const [open, setOpen] = useState<boolean | null>(null);
  const isOpen = open ?? something;
  if (profiles && !profiles.length)
    return (
      <div className="opd-sensor" role="group" aria-label="As the sensor will see it">
        <h4>As the sensor will see it</h4>
        <p className="hint-text">
          No sensor profile yet — add one under <Link to="/sensor">Sensor</Link> to see how its plan will be reported.
        </p>
      </div>
    );
  if (!profile || !prediction || !cmp) return null;
  if (!prediction.planned) return null;
  const summary = [
    prediction.findings.length ? `${prediction.findings.length} change${prediction.findings.length === 1 ? "" : "s"} from the plan` : "as planned",
    uncovered ? `${uncovered} no Mode covers` : null,
    tight ? `${tight} covered only without the sensor's accuracy to spare` : null,
    cmp.unreachable.length ? `${cmp.unreachable.length} Mode${cmp.unreachable.length === 1 ? "" : "s"} expecting what it won't report` : null,
  ].filter(Boolean);

  return (
    <div className={`opd-sensor${something ? " warn" : ""}`} role="group" aria-label="As the sensor will see it">
      <div className="opd-modes-head">
        <button type="button" className="link-button opd-sensor-toggle" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
          {isOpen ? "▾" : "▸"} <h4>As the sensor will see it</h4>
        </button>
        <span className={something ? "warn-text" : "hint-text"}>{summary.join(" · ")}</span>
        <span className="opd-grow" />
        {profiles && profiles.length > 1 ? (
          <select aria-label="Sensor profile" value={profile.id} onChange={(e) => setPick(e.target.value)}>
            {profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        ) : (
          <Link className="hint-text" to={`/sensor?profile=${profile.id}`}>
            {profile.name}
          </Link>
        )}
      </div>
      {isOpen && (
        <>
          <ul className="opd-sensor-reports">
            {cmp.reports.map((r, i) => (
              <li key={i} className={!r.covered.length ? (r.tight.length ? "tight" : "gap") : undefined}>
                <div>
                  <strong>{r.report.label}</strong>
                  <span className="mono"> → {priText(r.report.pri)}</span>
                  {r.report.changed && <span className="warn-text"> ({r.report.changed})</span>}
                </div>
                <div className="hint-text">
                  {r.covered.length ? (
                    <>✓ {r.covered.map((m) => m.name).join(", ")}</>
                  ) : r.tight.length ? (
                    <span className="warn-text">⚠ Only just: {r.tight.map((m) => m.name).join(", ")} — without the sensor&apos;s accuracy to spare</span>
                  ) : (
                    <span className="warn-text">⚠ No Mode under it covers what the sensor will report</span>
                  )}
                  {r.covered.length > 0 && r.tight.length > 0 && <> · only just: {r.tight.map((m) => m.name).join(", ")}</>}
                </div>
              </li>
            ))}
          </ul>
          {prediction.findings.length > 0 && (
            <ul className="sensor-findings">
              {prediction.findings.map((f, i) => (
                <li key={i} className={f.level}>
                  {f.text}
                </li>
              ))}
            </ul>
          )}
          {cmp.unreachable.length > 0 && (
            <p className="warn-text">
              ⚠ Expect what the sensor won&apos;t report: {cmp.unreachable.map((m) => m.name).join(", ")} — they match the plan, not what the sensor makes of it.
            </p>
          )}
          {prediction.missing.length > 0 && (
            <p className="hint-text">
              Not in {profile.name}, so not checked: {prediction.missing.map((k) => PROFILE_FIELDS.find((f) => f.key === k)?.label.toLowerCase() ?? k).join(", ")}.
            </p>
          )}
        </>
      )}
    </div>
  );
}
