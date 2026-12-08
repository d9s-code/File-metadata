/** The Sensor page's Tests tab: characterization tests — a list, a new one from a kind (its defaults filled in), and
 * the one open: what it varies and what counts as right, its setup, the cases to play (CSV), the results — tallied
 * here or imported — the curve and its thresholds (or, for accuracy, bias, 95% error and worst), and the value to put
 * in a profile. */
import { useEffect, useMemo, useState } from "react";
import { useDeleteTest, useSaveProfile, useSaveTest, useSensorProfiles } from "../../state/hooks/useSensor";
import {
  accuracy,
  analyse,
  casesCsv,
  kindInfo,
  KINDS,
  parseResultsCsv,
  profileKeyOf,
  testCases,
  unitOf,
  wilson90,
  type CharacterizationTest,
  type StepResult,
  type TestKind,
  type TestSetup,
} from "./characterize";
import { PROFILE_FIELDS } from "./profile";
import { SeparationCurve } from "./SeparationCurve";

const listText = (xs: number[]) => xs.join(", ");
const parseList = (s: string) =>
  s
    .split(/[\s,;/]+/)
    .map((x) => Number(x.replace(",", ".")))
    .filter((x) => Number.isFinite(x));
const r3 = (v: number) => Math.round(v * 1000) / 1000;

export function TestsPanel({
  tests,
  canEdit,
  openId,
  onOpen,
  profileId,
}: {
  tests: CharacterizationTest[];
  canEdit: boolean;
  openId: string | null;
  onOpen: (id: string | null) => void;
  /** The profile picked on the Profiles tab: new tests are for it. */
  profileId: string | null;
}) {
  const save = useSaveTest();
  const { data: profiles } = useSensorProfiles();
  const [kind, setKind] = useState<TestKind>("stagger_gap");
  const open = tests.find((t) => t.id === openId) ?? null;

  async function create() {
    const k = kindInfo(kind);
    const t = await save.mutateAsync({
      id: null,
      input: { name: k.label, kind, setup: k.defaults, results: k.defaults.steps.map(() => ({ trials: 0, ok: 0, reported: [] })), profile_id: profileId ?? profiles?.find((p) => p.is_default)?.id ?? null },
    });
    onOpen(t.id);
  }

  return (
    <div className="sensor-tests">
      <div className="sensor-tests-list">
        {canEdit && (
          <div className="sensor-new-test">
            <label className="planner-setting">
              New test
              <select aria-label="Kind of test" value={kind} onChange={(e) => setKind(e.target.value as TestKind)}>
                {KINDS.map((k) => (
                  <option key={k.kind} value={k.kind}>
                    {k.label}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className="button secondary small" disabled={save.isPending} onClick={() => void create()}>
              + Test
            </button>
            <p className="hint-text">{kindInfo(kind).how}</p>
          </div>
        )}
        {!tests.length ? (
          <p className="hint-text">No tests yet.</p>
        ) : (
          <ul className="sensor-test-items">
            {tests.map((t) => {
              const a = analyse(t);
              const done = t.results.reduce((n, r) => n + r.trials + r.reported.length, 0);
              return (
                <li key={t.id}>
                  <button type="button" className={`sensor-test-item${t.id === openId ? " sel" : ""}`} aria-current={t.id === openId ? "true" : undefined} onClick={() => onOpen(t.id)}>
                    <strong>{t.name}</strong>
                    <span className="hint-text">
                      {kindInfo(t.kind).label}
                      {profiles?.find((p) => p.id === t.profile_id) ? ` · ${profiles.find((p) => p.id === t.profile_id)!.name}` : ""}
                    </span>
                    <span className="hint-text">
                      {done ? (a.reliable != null ? `90% at ${r3(a.reliable)} ${unitOf(t)}` : `${done} result${done === 1 ? "" : "s"}`) : "no results yet"}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {open ? <TestDetail key={open.id} test={open} canEdit={canEdit} onClosed={() => onOpen(null)} /> : <p className="hint-text sensor-test-empty">Open a test, or start one.</p>}
    </div>
  );
}

function TestDetail({ test, canEdit, onClosed }: { test: CharacterizationTest; canEdit: boolean; onClosed: () => void }) {
  const info = kindInfo(test.kind);
  const save = useSaveTest();
  const del = useDeleteTest();
  const saveProfile = useSaveProfile();
  const { data: profiles } = useSensorProfiles();
  const [name, setName] = useState(test.name);
  const [setup, setSetup] = useState<TestSetup>(test.setup);
  const [stepsText, setStepsText] = useState(listText(test.setup.steps));
  const [results, setResults] = useState<StepResult[]>(test.results);
  const [notes, setNotes] = useState(test.notes ?? "");
  const [message, setMessage] = useState<string | null>(null);
  const unit = unitOf({ kind: test.kind, setup });
  // Results follow the steps: a step added starts empty.
  useEffect(() => {
    setResults((rs) => setup.steps.map((_, i) => rs[i] ?? { trials: 0, ok: 0, reported: [] }));
  }, [setup.steps]);
  const dirty =
    name.trim() !== test.name || JSON.stringify(setup) !== JSON.stringify(test.setup) || JSON.stringify(results) !== JSON.stringify(test.results) || (notes.trim() || null) !== (test.notes || null);
  const live = { kind: test.kind, setup, results };
  const a = useMemo(() => analyse(live), [live.kind, setup, results]); // eslint-disable-line react-hooks/exhaustive-deps
  const acc = useMemo(() => (info.direction === "acc" ? accuracy({ setup, results }) : null), [info.direction, setup, results]);
  const profile = profiles?.find((p) => p.id === test.profile_id) ?? null;
  const key = profileKeyOf(live);
  const field = PROFILE_FIELDS.find((f) => f.key === key)!;
  const suggest = info.direction === "acc" ? (acc?.p95 != null ? { key, value: r3(acc.p95), why: `95% of reported values within ±${r3(acc.p95)} ${unit} of the truth.` } : null) : a.suggest;
  const b = setup.base;
  const setBase = (patch: Partial<TestSetup["base"]>) => setSetup((s) => ({ ...s, base: { ...s.base, ...patch } }));
  const numField = (label: string, k: keyof TestSetup["base"], u: string) => (
    <label className="planner-setting">
      {label}
      <input
        type="number"
        step="any"
        min={0}
        className="planner-num"
        value={(b[k] as number | undefined) ?? ""}
        disabled={!canEdit}
        onChange={(e) => setBase({ [k]: e.target.value === "" ? undefined : Number(e.target.value) })}
      />
      {u}
    </label>
  );
  const usesPri = !["stagger_gap", "pri_acc"].includes(test.kind);
  const usesPulses = ["ds_gap", "ds_pulses", "ds_elements"].includes(test.kind);
  const usesSpacing = ["ds_pulses", "stagger_positions", "ds_elements"].includes(test.kind);

  function download() {
    const blob = new Blob([casesCsv(test.kind, setup)], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${name.trim().replace(/[^\w.-]+/g, "_") || "test"}-cases.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  async function importCsv(file: File) {
    const text = await file.text();
    const { results: got, read, problems } = parseResultsCsv(text, setup);
    if (!read) return setMessage(problems.join(" ") || "Nothing read from it.");
    setResults(got);
    setMessage(`Read ${read} case${read === 1 ? "" : "s"}${problems.length ? ` — ${problems.length} line${problems.length === 1 ? "" : "s"} left out: ${problems.slice(0, 3).join(" ")}` : ""}. Save to keep them.`);
  }

  async function saveAll() {
    try {
      await save.mutateAsync({ id: test.id, input: { name: name.trim(), setup, results, notes: notes.trim() || null } });
      setMessage("Saved.");
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Couldn't save it.");
    }
  }

  async function putInProfile() {
    if (!suggest || !profile) return;
    await saveProfile.mutateAsync({
      id: profile.id,
      input: { values: { ...profile.values, [suggest.key]: { value: suggest.value, source: "measured", note: suggest.why, test_id: test.id } } },
    });
    setMessage(`${field.label} set to ${suggest.value} ${field.unit} in ${profile.name}.`);
  }

  const cases = setup.steps.length * Math.max(1, setup.repeats);
  return (
    <section className="card sensor-test" aria-label={`Test ${test.name}`}>
      <div className="sensor-profile-head">
        {canEdit ? <input type="text" className="sensor-profile-name" aria-label="Test name" value={name} onChange={(e) => setName(e.target.value)} /> : <h2 className="as-h4">{test.name}</h2>}
        <span className="status-badge">{info.label}</span>
        <span className="opd-grow" />
        {canEdit && (
          <button
            type="button"
            className="link-button"
            onClick={async () => {
              if (!window.confirm(`Delete the test "${test.name}" and its results?`)) return;
              await del.mutateAsync(test.id);
              onClosed();
            }}
          >
            Delete
          </button>
        )}
      </div>
      <p className="hint-text">
        {info.how} {info.direction !== "acc" && <>Right each time: <strong>{info.ok}</strong>.</>} It measures <strong>{field.label}</strong>
        {profile ? <> for <strong>{profile.name}</strong></> : " (no profile)"}.
      </p>

      <h4 className="sensor-h">Setup</h4>
      <div className="sensor-setup">
        {test.kind !== "rf_acc" && numField("RF", "rf_mhz", "MHz")}
        {usesPri && numField("PRI", "pri_us", "µs")}
        {test.kind !== "pw_acc" && numField("PW", "pw_us", "µs")}
        {test.kind === "stagger_gap" && (
          <label className="planner-setting">
            Stagger steps
            <input
              type="text"
              aria-label="Stagger steps (µs)"
              value={listText(b.steps ?? [])}
              disabled={!canEdit}
              onChange={(e) => setBase({ steps: parseList(e.target.value) })}
            />
            µs <span className="hint-text">(the 2nd becomes the 1st + the step)</span>
          </label>
        )}
        {usesPulses && numField("Pulses per element", "pulses", "")}
        {usesSpacing && numField("Spacing", "spacing_pct", "% of the PRI")}
        {info.relative && (
          <label className="planner-setting">
            Step in
            <select value={setup.unit ?? "us"} disabled={!canEdit} onChange={(e) => setSetup((s) => ({ ...s, unit: e.target.value as "us" | "pct" }))}>
              <option value="us">µs</option>
              <option value="pct">% of the PRI</option>
            </select>
          </label>
        )}
        <label className="planner-setting">
          Steps
          <input
            type="text"
            aria-label={`Steps (${unit})`}
            value={stepsText}
            disabled={!canEdit}
            onChange={(e) => setStepsText(e.target.value)}
            onBlur={() => {
              const s = [...new Set(parseList(stepsText))].sort((x, y) => x - y);
              setStepsText(listText(s));
              setSetup((x) => ({ ...x, steps: s }));
            }}
          />
          {unit}
        </label>
        <label className="planner-setting">
          Each
          <input type="number" min={1} max={1000} className="planner-num" aria-label="Repeats" value={setup.repeats} disabled={!canEdit} onChange={(e) => setSetup((s) => ({ ...s, repeats: Math.max(1, Math.round(Number(e.target.value) || 1)) }))} />
          times
        </label>
      </div>
      <div className="sensor-cases">
        <button type="button" className="button secondary small" onClick={download} disabled={!setup.steps.length}>
          Download the {cases} cases (CSV)
        </button>
        <span className="hint-text">
          A row per signal: case, step, the values to play ({info.pair ? "signals A and B, together" : "one signal"}), and empty <em>ok</em> and <em>reported</em> columns to fill in.
          E.g. {testCases(test.kind, setup)[0]?.id ?? "S01-R01"}.
        </span>
      </div>

      <h4 className="sensor-h">Results</h4>
      <div className="sensor-import">
        {canEdit && (
          <label className="button secondary small sensor-file">
            Import results (CSV)
            <input type="file" accept=".csv,text/csv,text/plain" onChange={(e) => e.target.files?.[0] && void importCsv(e.target.files[0])} />
          </label>
        )}
        <span className="hint-text">
          The cases file back with <em>ok</em> filled in (1/0, yes/no, separated/merged…){info.direction === "acc" ? ", and reported — the value it gave" : ""} — or tally them here.
        </span>
      </div>
      <div className="table-scroll">
        <table className="data-table sensor-results">
          <thead>
            <tr>
              <th className="num">Step</th>
              <th className="num">{info.direction === "acc" ? "True value" : info.varies}</th>
              {info.direction === "acc" ? (
                <>
                  <th>Reported values</th>
                  <th className="num">n</th>
                  <th className="num">Bias</th>
                  <th className="num">95% within</th>
                  <th className="num">Worst</th>
                </>
              ) : (
                <>
                  <th className="num">Tried</th>
                  <th className="num">Right</th>
                  <th className="num">Share right</th>
                  <th className="num">90% interval</th>
                </>
              )}
            </tr>
          </thead>
          <tbody>
            {setup.steps.map((v, i) => {
              const res = results[i] ?? { trials: 0, ok: 0, reported: [] };
              const setRes = (patch: Partial<StepResult>) => setResults((rs) => rs.map((x, k) => (k === i ? { ...x, ...patch } : x)));
              const row = acc?.rows.find((x) => x.truth === v);
              const [lo, hi] = wilson90(res.ok, res.trials);
              return (
                <tr key={i}>
                  <td className="num">{i + 1}</td>
                  <td className="num mono">
                    {v} {unit}
                  </td>
                  {info.direction === "acc" ? (
                    <>
                      <td>
                        <input
                          type="text"
                          className="sensor-reported"
                          aria-label={`Step ${i + 1} reported values`}
                          defaultValue={listText(res.reported)}
                          disabled={!canEdit}
                          onBlur={(e) => setRes({ reported: parseList(e.target.value) })}
                          placeholder="e.g. 1000.4, 999.8, 1000.9"
                        />
                      </td>
                      <td className="num">{row?.n ?? 0}</td>
                      <td className="num mono">{row ? `${row.bias >= 0 ? "+" : ""}${r3(row.bias)}` : "—"}</td>
                      <td className="num mono">{row ? `±${r3(row.p95)}` : "—"}</td>
                      <td className="num mono">{row ? r3(row.worst) : "—"}</td>
                    </>
                  ) : (
                    <>
                      <td className="num">
                        <input type="number" min={0} className="planner-num" aria-label={`Step ${i + 1} tried`} value={res.trials} disabled={!canEdit} onChange={(e) => setRes({ trials: Math.max(0, Math.round(Number(e.target.value) || 0)) })} />
                      </td>
                      <td className="num">
                        <input
                          type="number"
                          min={0}
                          max={res.trials}
                          className="planner-num"
                          aria-label={`Step ${i + 1} right`}
                          value={res.ok}
                          disabled={!canEdit}
                          onChange={(e) => setRes({ ok: Math.min(res.trials, Math.max(0, Math.round(Number(e.target.value) || 0))) })}
                        />
                      </td>
                      <td className="num">{res.trials ? `${Math.round((res.ok / res.trials) * 100)}%` : "—"}</td>
                      <td className="num hint-text">{res.trials ? `${Math.round(lo * 100)}–${Math.round(hi * 100)}%` : ""}</td>
                    </>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {info.direction !== "acc" && a.points.length > 0 && (
        <div className="sensor-analysis">
          <SeparationCurve analysis={a} unit={unit} varies={info.varies} />
          <p className="poi-headline">
            {a.reliable != null ? (
              <>
                Right 90% of the time {info.direction === "up" ? "from" : "up to"} <strong>{r3(a.reliable)} {unit}</strong>
                {a.coinFlip != null && (
                  <>
                    ; half the time {info.direction === "up" ? "from" : "up to"} {r3(a.coinFlip)} {unit}
                  </>
                )}
                .
              </>
            ) : (
              <>Not yet right 90% of the time.</>
            )}{" "}
            {a.note && <span className="hint-text">{a.note}</span>}
          </p>
          <p className="hint-text">Each point: the share right of its trials; its bar, where the true share lies with 90% confidence — more trials, a shorter bar.</p>
        </div>
      )}
      {info.direction === "acc" && acc?.p95 != null && (
        <p className="poi-headline">
          95% of reports within <strong>±{r3(acc.p95)} {unit}</strong> of the truth at every value tried; the worst {r3(acc.worst!)} {unit} off.
        </p>
      )}
      {suggest && canEdit && (
        <div className="sensor-suggest">
          <span>
            {field.label}: <strong>{suggest.value} {field.unit}</strong> — {suggest.why}
          </span>
          {profile ? (
            <button type="button" className="button secondary small" disabled={saveProfile.isPending || dirty} title={dirty ? "Save the test first" : undefined} onClick={() => void putInProfile()}>
              Put in {profile.name}
            </button>
          ) : (
            <span className="hint-text">Give the test a profile to put it in.</span>
          )}
        </div>
      )}

      {canEdit && (
        <label className="sensor-notes">
          Notes
          <textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Conditions: levels, the sensor's settings, what else was on the air…" />
        </label>
      )}
      {canEdit && (
        <div className="planner-prio-save">
          <button type="button" className="button primary small" disabled={!dirty || save.isPending || !name.trim()} onClick={() => void saveAll()}>
            {save.isPending ? "Saving…" : "Save test"}
          </button>
          {canEdit && profiles && (
            <label className="planner-setting">
              For
              <select
                aria-label="The test's profile"
                value={test.profile_id ?? ""}
                onChange={(e) => void save.mutateAsync({ id: test.id, input: { profile_id: e.target.value || null } })}
              >
                <option value="">No profile</option>
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
      {message && (
        <p className="hint-text" role="status">
          {message}
        </p>
      )}
    </section>
  );
}
