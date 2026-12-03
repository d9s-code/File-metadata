/// <reference lib="webworker" />
/** Plays Modes against dwells off the page's thread, so hundreds of Modes don't freeze it: every Mode against one
 * set of dwells (`plan`), or a few Modes' totals against several sets (`score`, for ways to raise an Emitter). */
import { plan, type PlannerDwell, type PlannerMode, type PlannerSettings } from "./dwellPlanner";
import { scorePlans } from "./planScore";

type Msg =
  | { kind?: "plan"; id: number; modes: PlannerMode[]; dwells: PlannerDwell[]; bw: number; settings: PlannerSettings }
  | { kind: "score"; id: number; modes: PlannerMode[]; sets: PlannerDwell[][]; bw: number; settings: PlannerSettings };

self.onmessage = (e: MessageEvent<Msg>) => {
  const d = e.data;
  const post = (x: unknown) => (self as unknown as Worker).postMessage(x);
  if (d.kind === "score") post({ id: d.id, scores: d.sets.map((set) => scorePlans(plan(d.modes, set, d.bw, d.settings))) });
  else post({ id: d.id, plans: plan(d.modes, d.dwells, d.bw, d.settings) });
};
