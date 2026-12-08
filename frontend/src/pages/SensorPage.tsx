/** The sensor, characterized: its profiles (what it can tell apart), the tests that measure them, and every
 * operational mode in the library as the sensor will report it. */
import { useSearchParams } from "react-router-dom";
import { useHasRole } from "../auth/RequireAuth";
import { PageHeader } from "../components/common/PageHeader";
import { LibraryPanel } from "../components/sensor/LibraryPanel";
import { ProfilesPanel } from "../components/sensor/ProfilesPanel";
import { TestsPanel } from "../components/sensor/TestsPanel";
import { useCharacterizationTests, useSensorProfiles } from "../state/hooks/useSensor";

type Tab = "profiles" | "tests" | "library";

export function SensorPage() {
  const canEdit = useHasRole("editor");
  const [params, setParams] = useSearchParams();
  const tab = (["profiles", "tests", "library"] as const).find((t) => t === params.get("tab")) ?? "profiles";
  const profileId = params.get("profile");
  const testId = params.get("test");
  const { data: profiles } = useSensorProfiles();
  const { data: tests } = useCharacterizationTests();
  const profile = profiles?.find((p) => p.id === profileId) ?? profiles?.find((p) => p.is_default) ?? profiles?.[0] ?? null;
  const set = (patch: Record<string, string | null>) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        for (const [k, v] of Object.entries(patch)) {
          if (v == null) n.delete(k);
          else n.set(k, v);
        }
        return n;
      },
      { replace: true },
    );
  const tabButton = (id: Tab, label: React.ReactNode) => (
    <button type="button" role="tab" aria-selected={tab === id} className={tab === id ? "tab active" : "tab"} onClick={() => set({ tab: id })}>
      {label}
    </button>
  );
  return (
    <div className="page sensor-page">
      <PageHeader
        title="Sensor"
        info="What the sensor can tell apart — how close two PRIs can be before it merges them, how many pulses it needs to accept one, how many stagger positions it holds… — kept in profiles, each value with where it comes from, measured by characterization tests. Each operational mode's plan is played through a profile to predict how the sensor will report it."
      />
      <div className="tab-bar" role="tablist" aria-label="Sensor">
        {tabButton("profiles", <>Profiles {profiles && <span className="tab-count">{profiles.length}</span>}</>)}
        {tabButton("tests", <>Tests {tests && <span className="tab-count">{tests.length}</span>}</>)}
        {tabButton("library", "Across the library")}
      </div>
      {tab === "profiles" && (
        <ProfilesPanel canEdit={canEdit} selectedId={profile?.id ?? null} onSelect={(id) => set({ profile: id })} tests={tests ?? []} onOpenTest={(id) => set({ tab: "tests", test: id })} />
      )}
      {tab === "tests" && <TestsPanel tests={tests ?? []} canEdit={canEdit} openId={testId} onOpen={(id) => set({ test: id })} profileId={profile?.id ?? null} />}
      {tab === "library" && (
        <>
          {profiles && profiles.length > 1 && (
            <label className="planner-setting sensor-lib-profile">
              Profile
              <select value={profile?.id ?? ""} onChange={(e) => set({ profile: e.target.value })} aria-label="Profile to predict with">
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                    {p.is_default ? " (default)" : ""}
                  </option>
                ))}
              </select>
            </label>
          )}
          <LibraryPanel profile={profile} />
        </>
      )}
    </div>
  );
}
