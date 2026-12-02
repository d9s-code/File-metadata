/** On an Emitter's Operational modes tab: what the dwell planner will use for
 * each of its Modes — how often its beam comes back and how long it's on us —
 * and where each value comes from. A value the planner has to fill in (so
 * its POI is only an estimate) is flagged, with a link to where it's set. Analysis only, never exported. */
import { useMemo, useState } from "react";
import { useEmitter } from "../../state/hooks/useEmitters";
import { useEmitterModes } from "../../state/hooks/useModes";
import { useOperationalModes } from "../../state/hooks/useOperationalModes";
import { useEwGroups } from "../../state/hooks/useEwGroups";
import { useScans } from "../../state/hooks/useScans";
import { buildTree } from "../operationalModes/opTree";
import { readPlannerSettings } from "../dwells/dwellPlanner";
import { num } from "../scans/scanPatterns";
import { plannerInputs, type InputFix, type InputValue } from "./plannerInputs";

const PAGE = 25;
/** More Modes than this with something missing: say what's missing in a line each, the Modes folded under it. */
const FOLD_FROM = 8;

const FIX_LABEL: Record<InputFix, string> = {
  scans: "Set it on the scan",
  details: "Set an illumination time",
  groups: "Set the EW Group's scan range",
  mode: "Open the Mode",
  operational: "Give it a scan",
};

export function PlannerInputsCard({
  emitterId,
  canEdit,
  onFix,
}: {
  emitterId: string;
  /** Holding the Emitter: its details can be edited. */
  canEdit: boolean;
  /** Go to where a value is set. */
  onFix: (fix: InputFix, modeName?: string) => void;
}) {
  const { data: emitter } = useEmitter(emitterId);
  const { data: modes } = useEmitterModes(emitterId);
  const { data: ops } = useOperationalModes(emitterId);
  const { data: groups } = useEwGroups(emitterId);
  const { data: scans } = useScans(emitterId);
  const [onlyMissing, setOnlyMissing] = useState(true);
  const [shown, setShown] = useState(PAGE);
  const [unfolded, setUnfolded] = useState(false);
  const defaultBeam = readPlannerSettings().beamwidthDeg;

  const rows = useMemo(() => {
    if (!emitter || !modes || !ops || !groups || !scans) return undefined;
    const { scanIdsOf } = buildTree(ops, modes, new Map(scans.map((s) => [s.id, s.name])));
    return plannerInputs(modes, groups, scans, scanIdsOf, emitter.illumination_time_ms, defaultBeam);
  }, [emitter, modes, ops, groups, scans, defaultBeam]);

  if (!rows || !emitter) return null;
  const missing = rows.filter((r) => r.tone !== "good");
  const list = onlyMissing ? missing : rows;
  // What's missing, each once, with how many Modes it touches.
  const gaps = new Map<string, { count: number; fix?: InputFix }>();
  for (const r of rows)
    for (const [kind, fix] of [
      ...r.defaults.map((d) => [d, d.startsWith("default") ? "details" : d.startsWith("no PRI") ? "mode" : r.scan.fix] as const),
    ]) {
      const g = gaps.get(kind) ?? { count: 0, fix: fix as InputFix | undefined };
      g.count += 1;
      gaps.set(kind, g);
    }
  const folded = onlyMissing && list.length > FOLD_FROM && !unfolded;
  const beams = (scans ?? []).map((s) => s.beam_az_deg).filter((b): b is number => b != null && b > 0);

  return (
    <div className="card planner-inputs-card">
      <div className="card-header-row">
        <h2 className="as-h4">What the dwell planner uses</h2>
        {rows.length > 0 &&
          (missing.length ? (
            <span className="planner-issue warn">
              ⚠ {missing.length} of {rows.length} Mode{rows.length === 1 ? "" : "s"} give only an estimate
            </span>
          ) : (
            <span className="planner-issue good">All {rows.length} set</span>
          ))}
      </div>
      <p className="hint-text">
        For each Mode the dwell planner needs how often its beam comes back and how long it&apos;s on us each time. Where
        one is missing the planner fills it in, and its POI is then only an estimate. Not exported.
      </p>
      <dl className="planner-inputs-emitter">
        <div>
          <dt>Illumination time (Emitter)</dt>
          <dd>
            {emitter.illumination_time_ms != null ? `${num(emitter.illumination_time_ms)} ms` : <span className="hint-text">not set: worked out from the scans</span>}{" "}
            <button
              type="button"
              className="link-button"
              disabled={!canEdit}
              title={canEdit ? undefined : "Start editing this Emitter first"}
              onClick={() => onFix("details")}
            >
              Edit
            </button>
          </dd>
        </div>
        <div>
          <dt>Beamwidth (narrowest scan)</dt>
          <dd>
            {beams.length ? `${num(Math.min(...beams))}°` : <span className="hint-text">none: the planner&apos;s default {num(defaultBeam)}° is used</span>}{" "}
            <button type="button" className="link-button" onClick={() => onFix("scans")}>
              Scans
            </button>
          </dd>
        </div>
      </dl>
      {rows.length === 0 ? (
        <p className="hint-text">No Modes yet.</p>
      ) : (
        <>
          {gaps.size > 0 && (
            <ul className="planner-inputs-gaps">
              {[...gaps.entries()].map(([kind, g]) => (
                <li key={kind}>
                  <span className="planner-issue warn">estimate</span> {kind}:{" "}
                  <strong>
                    {g.count} Mode{g.count === 1 ? "" : "s"}
                  </strong>
                  {g.fix && g.fix !== "mode" && (
                    <>
                      {" · "}
                      <button
                        type="button"
                        className="link-button"
                        disabled={g.fix === "details" && !canEdit}
                        title={g.fix === "details" && !canEdit ? "Start editing this Emitter first" : undefined}
                        onClick={() => onFix(g.fix!)}
                      >
                        {FIX_LABEL[g.fix]}
                      </button>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
          <label className="inline-check">
            <input type="checkbox" checked={onlyMissing} onChange={(e) => setOnlyMissing(e.target.checked)} />
            Only Modes with something missing
          </label>
          {folded ? (
            <button type="button" className="button secondary small" onClick={() => setUnfolded(true)}>
              Show the {list.length} Modes one by one
            </button>
          ) : list.length === 0 ? (
            <p className="hint-text">Nothing missing: every Mode has a scan and an illumination time or beamwidth.</p>
          ) : (
            <div className="matrix-scroll">
              <table className="data-table planner-inputs-table">
                <thead>
                  <tr>
                    <th>Mode</th>
                    <th>EW Group</th>
                    <th>Beam comes back</th>
                    <th>Beam on us</th>
                    <th className="num" title="Intercepts it takes for a track: its confirmation quantity">
                      Track needs
                    </th>
                    <th>PRI</th>
                  </tr>
                </thead>
                <tbody>
                  {list.slice(0, shown).map((r) => (
                    <tr key={r.mode.id}>
                      <td>
                        <button type="button" className="link-button" onClick={() => onFix("mode", r.mode.name)}>
                          {r.mode.name}
                        </button>
                      </td>
                      <td>{r.groupName}</td>
                      <td>
                        <Value v={r.scan} modeName={r.mode.name} onFix={onFix} canEdit={canEdit} />
                      </td>
                      <td>
                        <Value v={r.illumination} modeName={r.mode.name} onFix={onFix} canEdit={canEdit} />
                      </td>
                      <td className="num">
                        {r.confirmation} intercept{r.confirmation === 1 ? "" : "s"}
                      </td>
                      <td>
                        {r.noPri ? (
                          <span>
                            <span className="planner-issue warn">estimate</span> <span className="hint-text">none: one collect assumed</span>
                          </span>
                        ) : (
                          <span className="hint-text">{r.mode.pri_type === "cw" ? "CW" : "set"}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {!folded && list.length > shown && (
            <button type="button" className="button secondary small" onClick={() => setShown(shown + PAGE)}>
              Show {Math.min(PAGE, list.length - shown)} more ({list.length - shown} left)
            </button>
          )}
        </>
      )}
    </div>
  );
}

function Value({
  v,
  modeName,
  canEdit,
  onFix,
}: {
  v: InputValue;
  modeName: string;
  canEdit: boolean;
  onFix: (fix: InputFix, modeName?: string) => void;
}) {
  const locked = v.fix === "details" && !canEdit;
  return (
    <div className="planner-input-value">
      <span>
        {v.tone !== "good" && <span className={`planner-issue ${v.tone}`}>estimate</span>} {v.text}
      </span>
      <span className="hint-text">
        {v.from}
        {v.fix && (
          <>
            {" · "}
            <button
              type="button"
              className="link-button"
              disabled={locked}
              title={locked ? "Start editing this Emitter first" : undefined}
              onClick={() => onFix(v.fix!, modeName)}
            >
              {FIX_LABEL[v.fix]}
            </button>
          </>
        )}
      </span>
    </div>
  );
}
