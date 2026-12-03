/** A set of Modes' result in a few numbers — for an Emitter, and to compare ways of raising it. */
import { plan, type ModePlan, type PlannerDwell, type PlannerMode, type PlannerSettings } from "./dwellPlanner";

export interface PlanScore {
  /** Modes. */
  n: number;
  /** Modes tracked in time from 90% of starting moments or more. */
  good: number;
  /** Their average POI. */
  mean: number;
  /** The worst Mode's POI. */
  worst: number;
}

/** The share at or above which a Mode counts as tracked in time. */
export const GOOD = 0.9;

export function scorePlans(plans: ModePlan[]): PlanScore {
  const n = plans.length;
  if (!n) return { n: 0, good: 0, mean: 0, worst: 0 };
  let good = 0;
  let sum = 0;
  let worst = 1;
  for (const p of plans) {
    if (p.pConfirm >= GOOD - 1e-9) good++;
    sum += p.pConfirm;
    worst = Math.min(worst, p.pConfirm);
  }
  return { n, good, mean: sum / n, worst };
}

/** Better: more Modes tracked in time, else a higher average, else a better worst. */
export function better(a: PlanScore, b: PlanScore): boolean {
  if (a.good !== b.good) return a.good > b.good;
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
  if (typeof Worker === "undefined") return { result: Promise.resolve(sets.map((s) => scorePlans(plan(modes, s, bw, settings)))), cancel: () => {} };
  let w: Worker | null = null;
  try {
    w = new Worker(new URL("./planWorker.ts", import.meta.url), { type: "module" });
  } catch {
    return { result: Promise.resolve(sets.map((s) => scorePlans(plan(modes, s, bw, settings)))), cancel: () => {} };
  }
  const worker = w;
  const result = new Promise<PlanScore[]>((resolve, reject) => {
    worker.onmessage = (e: MessageEvent<{ scores: PlanScore[] }>) => {
      resolve(e.data.scores);
      worker.terminate();
    };
    worker.onerror = (e) => {
      reject(e);
      worker.terminate();
    };
    worker.postMessage({ kind: "score", id: 1, modes, sets, bw, settings });
  });
  return { result, cancel: () => worker.terminate() };
}
