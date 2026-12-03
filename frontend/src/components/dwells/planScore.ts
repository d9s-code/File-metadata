/** A set of Modes' result in a few numbers — for an Emitter, and to compare ways of raising it. */
import { plan, type ModePlan, type PlannerDwell, type PlannerMode, type PlannerSettings } from "./dwellPlanner";

export interface PlanScore {
  /** Modes. */
  n: number;
  /** Modes that meet what they must (their priority's requirement; all equal: 90% within the time allowed). */
  good: number;
  /** Their average POI. */
  mean: number;
  /** The worst Mode's POI. */
  worst: number;
  /** Per priority, highest first: [priority, Modes meeting it, Modes]. All equal: one, priority 0. */
  tiers: [number, number, number][];
}

export function scorePlans(plans: ModePlan[]): PlanScore {
  const n = plans.length;
  if (!n) return { n: 0, good: 0, mean: 0, worst: 0, tiers: [] };
  let good = 0;
  let sum = 0;
  let worst = 1;
  const tiers = new Map<number, [number, number, number]>();
  for (const p of plans) {
    const pr = p.mode.need?.priority ?? 0;
    const t = tiers.get(pr) ?? [pr, 0, 0];
    t[2]++;
    if (p.met) {
      good++;
      t[1]++;
    }
    tiers.set(pr, t);
    sum += p.pConfirm;
    worst = Math.min(worst, p.pConfirm);
  }
  return { n, good, mean: sum / n, worst, tiers: [...tiers.values()].sort((a, b) => b[0] - a[0]) };
}

/** Better: more of the highest priority meeting theirs — then the next priority, and so on (never trading a
 * high-priority Mode for any number lower down) — then a higher average, then a better worst. */
export function better(a: PlanScore, b: PlanScore): boolean {
  const prios = [...new Set([...a.tiers, ...b.tiers].map((t) => t[0]))].sort((x, y) => y - x);
  for (const pr of prios) {
    const am = a.tiers.find((t) => t[0] === pr)?.[1] ?? 0;
    const bm = b.tiers.find((t) => t[0] === pr)?.[1] ?? 0;
    if (am !== bm) return am > bm;
  }
  if (Math.abs(a.mean - b.mean) > 0.002) return a.mean > b.mean;
  return a.worst > b.worst + 0.005;
}

/** Each set of dwells scored for these Modes — in a Web Worker of its own where there is one, here otherwise.
 * `cancel` stops it (the Emitter closed, or the dwells changed). */
export function scoreSets(
  modes: PlannerMode[],
  sets: PlannerDwell[][],
  bw: number,
  settings: PlannerSettings,
): { result: Promise<PlanScore[]>; cancel: () => void } {
  const here = () => ({ result: Promise.resolve(sets.map((s) => scorePlans(plan(modes, s, bw, settings)))), cancel: () => {} });
  if (typeof Worker === "undefined") return here();
  let w: Worker;
  try {
    w = new Worker(new URL("./planWorker.ts", import.meta.url), { type: "module" });
  } catch {
    return here();
  }
  const result = new Promise<PlanScore[]>((resolve, reject) => {
    w.onmessage = (e: MessageEvent<{ scores: PlanScore[] }>) => {
      resolve(e.data.scores);
      w.terminate();
    };
    w.onerror = (e) => {
      reject(e);
      w.terminate();
    };
    w.postMessage({ kind: "score", id: 1, modes, sets, bw, settings });
  });
  return { result, cancel: () => w.terminate() };
}
