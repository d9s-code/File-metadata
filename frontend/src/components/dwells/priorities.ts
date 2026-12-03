/** How the planner prioritises the Emitters, and what each priority (10–100, 100 the highest) requires.
 *  - All equal: one requirement for every Mode — the planner's time allowed, and 90%.
 *  - Library threat priority: each Mode its EW Group's threat priority.
 *  - Set for this strategy: a priority per Emitter, for all its Modes; one not set takes the library's.
 * A Mode without a priority counts as the lowest, 10. */
import { withNeed, type PlannerMode } from "./dwellPlanner";

export type PrioritiseBy = "equal" | "library" | "manual";

export interface PriorityRequirement {
  /** This priority and up (to the next row's): */
  from_priority: number;
  /** …a track within this, s… */
  within_s: number;
  /** …from this share of the moments it could start (0–1). */
  poi: number;
}

export interface StrategyPriorities {
  by: PrioritiseBy;
  /** Emitter id → its priority here. */
  manual: Record<string, number>;
  /** Highest priority first. */
  requirements: PriorityRequirement[];
}

export const MIN_PRIORITY = 10;
export const MAX_PRIORITY = 100;

export const DEFAULT_REQUIREMENTS: PriorityRequirement[] = [
  { from_priority: 80, within_s: 2, poi: 0.95 },
  { from_priority: 60, within_s: 10, poi: 0.9 },
  { from_priority: 30, within_s: 30, poi: 0.8 },
  { from_priority: 10, within_s: 60, poi: 0.5 },
];

export const PRIORITISE_BY: { value: PrioritiseBy; label: string; hint: string }[] = [
  { value: "equal", label: "All equal", hint: "Every Emitter held to the same requirement: the time allowed (Settings), and 90%." },
  { value: "library", label: "Library threat priority", hint: "Each Mode by its EW Group's threat priority, as the library has it. Change the library and it follows." },
  { value: "manual", label: "Set for this strategy", hint: "You set each Emitter's priority here; one you haven't set takes the library's." },
];

/** The strategy's priorities as stored, with what's missing filled in (none: all equal). */
export function readPriorities(raw: Partial<StrategyPriorities> | null | undefined): StrategyPriorities {
  const requirements = raw?.requirements?.length ? [...raw.requirements].sort((a, b) => b.from_priority - a.from_priority) : DEFAULT_REQUIREMENTS;
  return { by: raw?.by ?? "equal", manual: raw?.manual ?? {}, requirements };
}

const clamp = (v: number) => Math.min(MAX_PRIORITY, Math.max(MIN_PRIORITY, Math.round(v)));

/** The requirement row a priority falls under: the highest row starting at or below it (else the lowest row). */
export function requirementFor(priority: number, rows: PriorityRequirement[]): { row: PriorityRequirement; index: number } {
  const sorted = [...rows].sort((a, b) => b.from_priority - a.from_priority);
  const index = sorted.findIndex((r) => priority >= r.from_priority);
  return index >= 0 ? { row: sorted[index], index } : { row: sorted[sorted.length - 1], index: sorted.length - 1 };
}

/** "80–100", "60–79", "10–29": the priorities a row covers. */
export function rowRange(rows: PriorityRequirement[], index: number): string {
  const sorted = [...rows].sort((a, b) => b.from_priority - a.from_priority);
  const lo = sorted[index].from_priority;
  const hi = index === 0 ? MAX_PRIORITY : sorted[index - 1].from_priority - 1;
  return lo === hi ? `${lo}` : `${lo}–${hi}`;
}

/** An Emitter's priority in the library: the highest of its Modes' EW Groups' (null: none set). */
export function libraryPriority(modes: PlannerMode[]): number | null {
  const set = modes.map((m) => m.priority).filter((p): p is number => p != null && Number.isFinite(p));
  return set.length ? clamp(Math.max(...set)) : null;
}

/** A Mode's priority, and where it comes from ("none": not set anywhere — counted as the lowest). */
export function priorityOf(m: PlannerMode, p: StrategyPriorities): { priority: number; from: "library" | "manual" | "none" } {
  const own = p.by === "manual" ? p.manual[m.emitterId] : undefined;
  if (own != null) return { priority: clamp(own), from: "manual" };
  if (m.priority != null && Number.isFinite(m.priority)) return { priority: clamp(m.priority), from: "library" };
  return { priority: MIN_PRIORITY, from: "none" };
}

/** The Modes, each with what its priority requires — unchanged when all equal. */
export function applyPriorities(modes: PlannerMode[], p: StrategyPriorities): PlannerMode[] {
  if (p.by === "equal") return modes;
  return modes.map((m) => {
    const { priority, from } = priorityOf(m, p);
    const { row } = requirementFor(priority, p.requirements);
    return withNeed(m, { priority, horizonS: row.within_s, poi: row.poi, from });
  });
}
