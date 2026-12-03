/** The planner's results for these Modes and dwells — worked out in a Web Worker where there is one, so the page
 * stays usable while hundreds of Modes are played; the last results stay up (busy) until the new ones come. */
import { useEffect, useMemo, useRef, useState } from "react";
import { plan, type ModePlan, type PlannerDwell, type PlannerMode, type PlannerSettings } from "./dwellPlanner";

function makeWorker(): Worker | null {
  if (typeof Worker === "undefined") return null;
  try {
    return new Worker(new URL("./planWorker.ts", import.meta.url), { type: "module" });
  } catch {
    return null;
  }
}

export function usePlans(
  modes: PlannerMode[] | undefined,
  dwells: PlannerDwell[],
  bw: number,
  settings: PlannerSettings,
): { plans: ModePlan[] | undefined; busy: boolean } {
  const hasWorker = typeof Worker !== "undefined";
  const worker = useRef<Worker | null>(null);
  const [state, setState] = useState<{ plans: ModePlan[] | undefined; busy: boolean }>({ plans: undefined, busy: false });
  const seq = useRef(0);

  // Without a worker (tests, old browsers): right here.
  const direct = useMemo(() => (!hasWorker && modes ? plan(modes, dwells, bw, settings) : undefined), [hasWorker, modes, dwells, bw, settings]);

  useEffect(() => {
    if (!hasWorker) return;
    if (!modes) {
      setState({ plans: undefined, busy: false });
      return;
    }
    const w = (worker.current ??= makeWorker());
    const id = ++seq.current;
    if (!w) {
      setState({ plans: plan(modes, dwells, bw, settings), busy: false });
      return;
    }
    setState((s) => ({ plans: s.plans, busy: true }));
    const onMessage = (e: MessageEvent<{ id: number; plans: ModePlan[] }>) => {
      if (e.data.id === seq.current) setState({ plans: e.data.plans, busy: false });
    };
    const onError = () => {
      // The worker failed: work it out here instead.
      if (id === seq.current) setState({ plans: plan(modes, dwells, bw, settings), busy: false });
    };
    w.addEventListener("message", onMessage);
    w.addEventListener("error", onError);
    w.postMessage({ id, modes, dwells, bw, settings });
    return () => {
      w.removeEventListener("message", onMessage);
      w.removeEventListener("error", onError);
    };
  }, [hasWorker, modes, dwells, bw, settings]);

  // Gone: the worker with it (a remount makes a new one).
  useEffect(
    () => () => {
      worker.current?.terminate();
      worker.current = null;
    },
    [],
  );
  return hasWorker ? state : { plans: direct, busy: false };
}
