/** The Sensor page's Profiles tab: the profiles (one per sensor, or per software version; one the default), and the
 * one picked as a table — each value, its unit, where it comes from (documented, measured, an estimate), a note, and
 * the test that measured it. Saved together. */
import { useEffect, useState } from "react";
import { useDeleteProfile, useSaveProfile, useSensorProfiles } from "../../state/hooks/useSensor";
import { PROFILE_FIELDS, SOURCE_LABEL, type ProfileKey, type ProfileValue, type ProfileValues, type SensorProfile, type ValueSource } from "./profile";
import type { CharacterizationTest } from "./characterize";

export function ProfilesPanel({
  canEdit,
  selectedId,
  onSelect,
  tests,
  onOpenTest,
}: {
  canEdit: boolean;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  tests: CharacterizationTest[];
  onOpenTest: (id: string) => void;
}) {
  const { data: profiles, isLoading } = useSensorProfiles();
  const save = useSaveProfile();
  const del = useDeleteProfile();
  const [error, setError] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const profile = profiles?.find((p) => p.id === selectedId) ?? profiles?.find((p) => p.is_default) ?? profiles?.[0] ?? null;

  async function create() {
    setError(null);
    try {
      const p = await save.mutateAsync({ id: null, input: { name: newName.trim() } });
      setNewName("");
      onSelect(p.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't add it.");
    }
  }

  if (isLoading) return <p className="hint-text">Loading…</p>;
  return (
    <div className="sensor-profiles">
      <div className="sensor-profile-bar">
        {profiles?.length ? (
          <label className="planner-setting">
            Profile
            <select value={profile?.id ?? ""} onChange={(e) => onSelect(e.target.value)} aria-label="Sensor profile">
              {profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.is_default ? " (default)" : ""}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <p className="hint-text">No profile yet. Add one — say, the sensor and its software version — and fill in what you know: the documentation&apos;s values first, measured ones as the tests come in.</p>
        )}
        {canEdit && (
          <form
            className="sensor-new-profile"
            onSubmit={(e) => {
              e.preventDefault();
              if (newName.trim()) void create();
            }}
          >
            <input type="text" placeholder="New profile name…" aria-label="New profile name" value={newName} onChange={(e) => setNewName(e.target.value)} />
            <button type="submit" className="button secondary small" disabled={!newName.trim() || save.isPending}>
              + Profile
            </button>
          </form>
        )}
      </div>
      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
      {profile && (
        <ProfileEditor
          key={profile.id}
          profile={profile}
          canEdit={canEdit}
          tests={tests}
          onOpenTest={onOpenTest}
          saving={save.isPending}
          onSave={(input) => save.mutateAsync({ id: profile.id, input })}
          onDelete={async () => {
            if (!window.confirm(`Delete the profile "${profile.name}"? Its tests stay, on their own.`)) return;
            await del.mutateAsync(profile.id);
            onSelect(null);
          }}
        />
      )}
    </div>
  );
}

function ProfileEditor({
  profile,
  canEdit,
  tests,
  onOpenTest,
  saving,
  onSave,
  onDelete,
}: {
  profile: SensorProfile;
  canEdit: boolean;
  tests: CharacterizationTest[];
  onOpenTest: (id: string) => void;
  saving: boolean;
  onSave: (input: { name?: string; description?: string | null; is_default?: boolean; values?: ProfileValues }) => Promise<unknown>;
  onDelete: () => void;
}) {
  const [values, setValues] = useState<ProfileValues>(profile.values ?? {});
  const [name, setName] = useState(profile.name);
  const [description, setDescription] = useState(profile.description ?? "");
  const [message, setMessage] = useState<string | null>(null);
  // Saved (here or elsewhere — a test putting a value in): take what's saved.
  useEffect(() => {
    setValues(profile.values ?? {});
    setName(profile.name);
    setDescription(profile.description ?? "");
  }, [profile.updated_at]); // eslint-disable-line react-hooks/exhaustive-deps
  const dirty =
    JSON.stringify(values) !== JSON.stringify(profile.values ?? {}) || name.trim() !== profile.name || (description.trim() || null) !== (profile.description || null);
  const set = (key: ProfileKey, patch: Partial<ProfileValue>) =>
    setValues((v) => {
      const cur: ProfileValue = v[key] ?? { value: null, source: "estimate" };
      const next = { ...cur, ...patch };
      const out = { ...v };
      if (next.value == null && !next.note) delete out[key];
      else out[key] = next;
      return out;
    });
  const groups = [...new Set(PROFILE_FIELDS.map((f) => f.group))];
  const known = PROFILE_FIELDS.filter((f) => values[f.key]?.value != null).length;

  return (
    <section className="card sensor-profile" aria-label={`Profile ${profile.name}`}>
      <div className="sensor-profile-head">
        {canEdit ? (
          <input type="text" className="sensor-profile-name" aria-label="Profile name" value={name} onChange={(e) => setName(e.target.value)} />
        ) : (
          <h2 className="as-h4">{profile.name}</h2>
        )}
        {profile.is_default ? (
          <span className="status-badge status-active" title="Predictions use it unless another is picked">
            Default
          </span>
        ) : (
          canEdit && (
            <button type="button" className="button secondary small" onClick={() => void onSave({ is_default: true })}>
              Make default
            </button>
          )
        )}
        <span className="hint-text">
          {known} of {PROFILE_FIELDS.length} values set · {profile.tests_count} test{profile.tests_count === 1 ? "" : "s"}
        </span>
        <span className="opd-grow" />
        {canEdit && (
          <button type="button" className="link-button" onClick={onDelete}>
            Delete
          </button>
        )}
      </div>
      {canEdit ? (
        <textarea
          className="sensor-profile-desc"
          rows={2}
          placeholder="What it's for: the sensor, its software version, the settings…"
          aria-label="Profile description"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      ) : (
        profile.description && <p className="hint-text">{profile.description}</p>
      )}
      {groups.map((g) => (
        <div key={g} className="sensor-field-group">
          <h4>{g}</h4>
          <table className="data-table sensor-fields">
            <thead>
              <tr>
                <th>What</th>
                <th className="num">Value</th>
                <th>Source</th>
                <th>Note</th>
              </tr>
            </thead>
            <tbody>
              {PROFILE_FIELDS.filter((f) => f.group === g).map((f) => {
                const v = values[f.key];
                const test = v?.test_id ? tests.find((t) => t.id === v.test_id) : undefined;
                return (
                  <tr key={f.key}>
                    <td>
                      <strong>{f.label}</strong>
                      <span className="hint-text sensor-field-hint">{f.hint}</span>
                    </td>
                    <td className="num">
                      {canEdit ? (
                        <span className="sensor-value">
                          <input
                            type="number"
                            min={0}
                            step={f.integer ? 1 : "any"}
                            className="planner-num"
                            aria-label={`${f.label} (${f.unit || "count"})`}
                            value={v?.value ?? ""}
                            onChange={(e) => set(f.key, { value: e.target.value === "" ? null : Number(e.target.value) })}
                          />
                          <span className="hint-text">{f.unit}</span>
                        </span>
                      ) : v?.value != null ? (
                        `${v.value} ${f.unit}`
                      ) : (
                        <span className="hint-text">—</span>
                      )}
                    </td>
                    <td>
                      {canEdit ? (
                        <select aria-label={`${f.label} source`} value={v?.source ?? "estimate"} onChange={(e) => set(f.key, { source: e.target.value as ValueSource })} disabled={v?.value == null}>
                          {(Object.keys(SOURCE_LABEL) as ValueSource[]).map((s) => (
                            <option key={s} value={s}>
                              {SOURCE_LABEL[s]}
                            </option>
                          ))}
                        </select>
                      ) : v?.value != null ? (
                        <span className={`sensor-source ${v.source}`}>{SOURCE_LABEL[v.source]}</span>
                      ) : null}
                      {test && (
                        <button type="button" className="link-button sensor-test-link" onClick={() => onOpenTest(test.id)}>
                          {test.name}
                        </button>
                      )}
                    </td>
                    <td>
                      {canEdit ? (
                        <input type="text" className="sensor-note" aria-label={`${f.label} note`} value={v?.note ?? ""} onChange={(e) => set(f.key, { note: e.target.value || null })} placeholder="Where from…" />
                      ) : (
                        <span className="hint-text">{v?.note}</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ))}
      {canEdit && (
        <div className="planner-prio-save">
          <button
            type="button"
            className="button primary small"
            disabled={!dirty || saving || !name.trim()}
            onClick={async () => {
              try {
                await onSave({ name: name.trim(), description: description.trim() || null, values });
                setMessage("Saved.");
              } catch (e) {
                setMessage(e instanceof Error ? e.message : "Couldn't save it.");
              }
            }}
          >
            {saving ? "Saving…" : "Save profile"}
          </button>
          {dirty && (
            <button
              type="button"
              className="button secondary small"
              onClick={() => {
                setValues(profile.values ?? {});
                setName(profile.name);
                setDescription(profile.description ?? "");
              }}
            >
              Discard
            </button>
          )}
          {message && (
            <span className="hint-text" role="status">
              {message}
            </span>
          )}
        </div>
      )}
    </section>
  );
}
