/** The Sensor page's "Across the library" tab: every operational mode's plan played through a profile — what the
 * sensor will merge, drop or can't hold — worst first, filtered by kind or a search, 25 at a time. Each opens on its
 * Emitter's Operational modes tab, where it's compared with its Modes. */
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import type { OperationalMode } from "../../api/operationalModes";
import { useSensorLibrary } from "../../state/hooks/useSensor";
import { buildTree, flatten } from "../operationalModes/opTree";
import { effectivePlan } from "../operationalModes/planCoverage";
import { predict, type FindingKind, type Prediction } from "./predict";
import { PROFILE_FIELDS, type SensorProfile } from "./profile";

const PAGE = 25;
const KIND_LABEL: Record<FindingKind, string> = {
  merge: "Merged",
  drop: "Dropped",
  limit: "Too many",
  window: "Longer than its window",
  as_fixed: "Jitter read as fixed",
  frames: "Too few frames",
  no_length: "Length not planned",
};

interface Row {
  emitterId: string;
  emitterName: string;
  opId: string;
  path: string;
  prediction: Prediction;
}

export function LibraryPanel({ profile }: { profile: SensorProfile | null }) {
  const { data, isLoading } = useSensorLibrary();
  const [kind, setKind] = useState<FindingKind | "all">("all");
  const [onlyFindings, setOnlyFindings] = useState(true);
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState(PAGE);
  const rows = useMemo<Row[]>(() => {
    if (!data || !profile) return [];
    const byEmitter = new Map<string, typeof data>();
    for (const o of data) byEmitter.set(o.emitter_id, [...(byEmitter.get(o.emitter_id) ?? []), o]);
    const out: Row[] = [];
    for (const ops of byEmitter.values()) {
      const asOps = ops.map((o) => ({ ...o, description: null, scan_id: null, modes_count: 0, created_at: "", updated_at: "" }) as OperationalMode);
      const { roots, byId } = buildTree(asOps, []);
      for (const n of flatten(roots)) {
        const prediction = predict(effectivePlan(n, byId), profile.values ?? {});
        if (!prediction.planned) continue;
        out.push({ emitterId: ops[0].emitter_id, emitterName: ops[0].designation ? `${ops[0].designation} — ${ops[0].emitter_name}` : ops[0].emitter_name, opId: n.op.id, path: n.path, prediction });
      }
    }
    const weight = (p: Prediction) => p.findings.filter((f) => f.level === "bad").length * 10 + p.findings.length;
    return out.sort((a, b) => weight(b.prediction) - weight(a.prediction) || a.emitterName.localeCompare(b.emitterName));
  }, [data, profile]);

  if (!profile) return <p className="hint-text">Add a profile first (Profiles): the prediction needs what the sensor can tell apart.</p>;
  if (isLoading || !data) return <p className="hint-text">Reading every operational mode…</p>;
  const counts = new Map<FindingKind, number>();
  for (const r of rows) for (const k of new Set(r.prediction.findings.map((f) => f.kind))) counts.set(k, (counts.get(k) ?? 0) + 1);
  const q = query.trim().toLowerCase();
  const list = rows.filter(
    (r) =>
      (!onlyFindings || r.prediction.findings.length > 0) &&
      (kind === "all" || r.prediction.findings.some((f) => f.kind === kind)) &&
      (!q || r.emitterName.toLowerCase().includes(q) || r.path.toLowerCase().includes(q)),
  );
  // Reported differently: anything but a length the plan doesn't give.
  const withFindings = rows.filter((r) => r.prediction.findings.some((f) => f.kind !== "no_length")).length;
  const missing = [...new Set(rows.flatMap((r) => r.prediction.missing))];

  return (
    <div className="sensor-library">
      <p className="poi-headline">
        With <strong>{profile.name}</strong>: <strong>{withFindings}</strong> of {rows.length} planned operational modes will be reported differently from how they&apos;re planned.
      </p>
      {missing.length > 0 && (
        <p className="hint-text">
          Not set in the profile, so not checked: {missing.map((k) => PROFILE_FIELDS.find((f) => f.key === k)?.label.toLowerCase() ?? k).join(", ")}.
        </p>
      )}
      <div className="planner-nav">
        <input type="search" placeholder="Find an Emitter or operational mode…" aria-label="Find an Emitter or operational mode" value={query} onChange={(e) => setQuery(e.target.value)} />
        <button type="button" className={`planner-issue planner-filter${kind === "all" ? " active" : ""}`} aria-pressed={kind === "all"} onClick={() => setKind("all")}>
          All
        </button>
        {(Object.keys(KIND_LABEL) as FindingKind[])
          .filter((k) => counts.get(k))
          .map((k) => (
            <button key={k} type="button" className={`planner-issue bad planner-filter${kind === k ? " active" : ""}`} aria-pressed={kind === k} onClick={() => setKind(kind === k ? "all" : k)}>
              {counts.get(k)} {KIND_LABEL[k].toLowerCase()}
            </button>
          ))}
        <label className="inline-check">
          <input type="checkbox" checked={onlyFindings} onChange={(e) => setOnlyFindings(e.target.checked)} />
          Only those with something
        </label>
      </div>
      {!list.length ? (
        <p className="hint-text">{rows.length ? "None matches." : "No operational mode plans anything yet."}</p>
      ) : (
        <ul className="sensor-lib-list">
          {list.slice(0, shown).map((r) => (
            <li key={r.opId} className="sensor-lib-row">
              <div className="sensor-lib-head">
                <Link to={`/emitters/${r.emitterId}?tab=operational&op=${r.opId}`}>
                  <strong>{r.emitterName}</strong> › {r.path}
                </Link>
                <span className="hint-text">
                  {r.prediction.reports.length} report{r.prediction.reports.length === 1 ? "" : "s"}: {r.prediction.reports.map((x) => x.label).join(" · ")}
                </span>
              </div>
              {r.prediction.findings.length > 0 ? (
                <ul className="sensor-findings">
                  {r.prediction.findings.map((f, i) => (
                    <li key={i} className={f.level}>
                      <span className={`planner-issue ${f.level}`}>{KIND_LABEL[f.kind]}</span> {f.text}
                    </li>
                  ))}
                </ul>
              ) : (
                <span className="planner-issue good">As planned</span>
              )}
            </li>
          ))}
        </ul>
      )}
      {list.length > shown && (
        <button type="button" className="button secondary small pb-more" onClick={() => setShown((n) => n + PAGE)}>
          Show {Math.min(PAGE, list.length - shown)} more ({list.length - shown} left)
        </button>
      )}
    </div>
  );
}
