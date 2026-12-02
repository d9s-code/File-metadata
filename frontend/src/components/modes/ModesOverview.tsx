/** Above an Emitter's Modes, once there are many: how they split by EW Group,
 * operational mode, RF band and PRI type, each with its count. Clicking one
 * shows only those Modes (again: all of them). */
import type { OverviewCount } from "./modesOverview";

export interface OverviewRow {
  label: string;
  counts: OverviewCount[];
  /** The key filtered on ("": none). */
  active: string;
  onPick: (key: string) => void;
}

export function ModesOverview({ rows }: { rows: OverviewRow[] }) {
  const shown = rows.filter((r) => r.counts.length > 1 || r.active);
  if (!shown.length) return null;
  return (
    <div className="modes-overview" role="group" aria-label="Modes at a glance">
      {shown.map((r) => (
        <div key={r.label} className="modes-overview-row">
          <span className="modes-overview-label">{r.label}</span>
          {r.counts.map((c) => {
            const on = r.active === c.key;
            return (
              <button
                key={c.key}
                type="button"
                className={on ? "chip-button active" : "chip-button"}
                aria-pressed={on}
                title={on ? "Show them all again" : `Show only these ${c.count}`}
                onClick={() => r.onPick(on ? "" : c.key)}
              >
                {c.label} <span className="modes-overview-count">{c.count}</span>
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
}
