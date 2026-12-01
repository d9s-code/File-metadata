/** The plan parameters: every value planned on an operational mode is a
 * parameter, which other plans can use too (the same param_id — linked). The
 * library is read off the plans; nothing else stores it. What's shared is the
 * value itself (an RF, PRI or PW's min–max, a stagger's steps and frame
 * delta, a jittered PRI's range and jitters) and its name; a note, a dwell
 * and a paired PW are each plan's own. Pure, so it can be tested on its own. */
import type { OperationalMode, OperationalModePlan, PlannedJitteredPri, PlannedStagger, PlannedValue } from "../../api/operationalModes";
import { jitteredText, staggerText } from "./planCoverage";

export type ParamKind = "rf" | "pri" | "pw" | "stagger" | "jittered";
/** A plan's lists, and the kind of parameter each holds. */
export const PLAN_LISTS = { rf: "rf", pri: "pri", pw: "pw", pri_stagger: "stagger", pri_jittered: "jittered" } as const satisfies Record<
  string,
  ParamKind
>;
export type PlanListKey = keyof typeof PLAN_LISTS;
export const KIND_LABEL: Record<ParamKind, string> = { rf: "RF", pri: "PRI", pw: "PW", stagger: "PRI stagger", jittered: "PRI jittered" };
const CORE: Record<ParamKind, string[]> = {
  rf: ["min", "max"],
  pri: ["min", "max"],
  pw: ["min", "max"],
  stagger: ["steps", "frame_time_delta_us"],
  jittered: ["min", "max", "jitter", "check"],
};

export type PlanItem = PlannedValue | PlannedStagger | PlannedJitteredPri;

export interface PlanParameter {
  id: string;
  kind: ParamKind;
  /** Its own name, if given. */
  name: string | null;
  /** Its value, as text: "9400–9450 MHz", "300/400/500 µs". */
  text: string;
  /** The value as the first plan that has it holds it. */
  item: PlanItem;
  /** The operational modes whose plan uses it. */
  usedBy: OperationalMode[];
}

const n = (v: number) => String(Number(v.toFixed(4)));
const span = (lo: number, hi?: number | null) => (hi == null || hi === lo ? n(lo) : `${n(lo)}–${n(hi)}`);
const UNIT: Record<ParamKind, string> = { rf: "MHz", pri: "µs", pw: "µs", stagger: "µs", jittered: "µs" };

/** A parameter's value as text. */
export function itemText(kind: ParamKind, item: PlanItem): string {
  if (kind === "stagger") return staggerText({ ...(item as PlannedStagger), pw_steps: null });
  if (kind === "jittered") return jitteredText(item as PlannedJitteredPri);
  const v = item as PlannedValue;
  return `${span(v.min, v.max)} ${UNIT[kind]}`;
}

/** "Trk-PRI (100 µs)", or just "100 µs". */
export const paramLabel = (p: { name: string | null; text: string }) => (p.name ? `${p.name} (${p.text})` : p.text);

/** Its shared part: the value (and name) as another plan takes it — no note, dwell or paired PW. */
export function core(kind: ParamKind, item: PlanItem): Record<string, unknown> {
  const raw = item as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const f of CORE[kind]) if (raw[f] != null) out[f] = raw[f];
  return out;
}

/** The same value (what's shared), whatever each plan's own parts. */
export function sameValue(kind: ParamKind, a: PlanItem, b: PlanItem): boolean {
  return JSON.stringify(core(kind, a)) === JSON.stringify(core(kind, b));
}

/** Every item of a plan with its kind and list. */
export function planItems(plan: OperationalModePlan | null | undefined): { key: PlanListKey; kind: ParamKind; item: PlanItem }[] {
  const out: { key: PlanListKey; kind: ParamKind; item: PlanItem }[] = [];
  for (const [key, kind] of Object.entries(PLAN_LISTS) as [PlanListKey, ParamKind][])
    for (const item of ((plan ?? {}) as Record<string, PlanItem[] | undefined>)[key] ?? []) out.push({ key, kind, item });
  return out;
}

/** The library: every parameter the plans have, by kind then value (numbers as numbers). */
export function library(ops: OperationalMode[]): PlanParameter[] {
  const byId = new Map<string, PlanParameter>();
  for (const op of ops)
    planItems(op.plan).forEach(({ key, kind, item }, i) => {
      // One without an id (saved before ids) is its own.
      const id = item.param_id || `${op.id}:${key}:${i}`;
      const p = byId.get(id);
      if (p) {
        if (!p.usedBy.includes(op)) p.usedBy.push(op);
      } else byId.set(id, { id, kind, name: item.param_name ?? null, text: itemText(kind, item), item, usedBy: [op] });
    });
  const order: ParamKind[] = ["rf", "pri", "stagger", "jittered", "pw"];
  return [...byId.values()].sort(
    (a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.text.localeCompare(b.text, undefined, { numeric: true }),
  );
}

/** The linked parameters of a new plan whose value differs from what the other plans using them have. */
export function changedLinks(
  plan: OperationalModePlan | null,
  ownId: string | null,
  lib: PlanParameter[],
): { param: PlanParameter; kind: ParamKind; from: string; to: string; others: OperationalMode[] }[] {
  const byId = new Map(lib.map((p) => [p.id, p]));
  const out: { param: PlanParameter; kind: ParamKind; from: string; to: string; others: OperationalMode[] }[] = [];
  for (const { kind, item } of planItems(plan)) {
    const p = item.param_id ? byId.get(item.param_id) : undefined;
    if (!p) continue;
    const others = p.usedBy.filter((o) => o.id !== ownId);
    if (!others.length) continue;
    const theirs = (others[0].plan ? planItems(others[0].plan).find((x) => x.item.param_id === p.id)?.item : undefined) ?? p.item;
    if (!sameValue(kind, item, theirs) || (item.param_name ?? null) !== (theirs.param_name ?? null))
      out.push({ param: p, kind, from: itemText(kind, theirs), to: itemText(kind, item), others });
  }
  return out;
}
