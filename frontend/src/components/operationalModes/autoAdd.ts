/** Auto-add: the Emitter's Modes put in the operational modes whose plan they
 * match — by the same rule the Plan column ticks a combination with (a Mode
 * covers a combination when its ranges, with their deltas, hold every part
 * of it; PRI as the ambiguity check has it). A Mode can go in several. It
 * goes in the deepest ones it matches: one under another both match takes it,
 * and the one above counts it through that. Nothing is added where it already
 * counts (in it, or in one under it). One that matches only the part of a plan
 * an operational mode with planned ones under it has (TRACK's RF and PW, none
 * of its Tracks' PRIs) is suggested there, unchosen — unless it matches a
 * whole plan elsewhere. Pure, so it can be tested on its own. */
import type { Mode } from "../../types/domain";
import { flatten, type TreeNode } from "./opTree";
import { combinations, coversAll, effectivePlan, planCoverage, type Combination } from "./planCoverage";

export interface AutoAddLink {
  node: TreeNode;
  mode: Mode;
  /** The combinations of its plan the Mode covers. */
  combos: Combination[];
  /** It matches this one's plan but none of the ones under it that plan for themselves —
   * likely a Mode the plan hasn't got yet: suggested, not chosen to start with. */
  onlyAbove: boolean;
}

export interface StillMissing {
  node: TreeNode;
  /** Its combinations no Mode in it (or under it) covers. */
  combos: Combination[];
  total: number;
}

const key = (nodeId: string, modeId: string) => `${nodeId}:${modeId}`;

/** Every Mode → operational mode link the plans call for that isn't there yet, in tree order, by Mode name. */
export function autoAddLinks(roots: TreeNode[], byId: Map<string, TreeNode>, modes: Mode[], tol: number): AutoAddLink[] {
  // The operational modes that plan something themselves, with every combination of their plan.
  const planned = flatten(roots)
    .filter((n) => planCoverage(n, byId, tol))
    .map((node) => ({ node, combos: combinations(effectivePlan(node, byId)) }))
    .filter((x) => x.combos.length);
  const under = new Map(planned.map(({ node }) => [node.op.id, new Set(flatten([node]).map((x) => x.op.id).filter((id) => id !== node.op.id))]));
  const out: AutoAddLink[] = [];
  for (const m of [...modes].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) {
    const matched = planned
      .map(({ node, combos }) => ({ node, combos: combos.filter((c) => coversAll(m, c, tol)) }))
      .filter((x) => x.combos.length);
    const ids = new Set(matched.map((x) => x.node.op.id));
    const plannedBelow = (id: string) => planned.some((p) => under.get(id)!.has(p.node.op.id));
    // It matches a whole plan somewhere (one with nothing planned under it): a partial match above is noise.
    const matchesWhole = matched.some((x) => !plannedBelow(x.node.op.id));
    for (const x of matched) {
      // Deepest only: one under it matches as well.
      if ([...under.get(x.node.op.id)!].some((id) => ids.has(id))) continue;
      // Already counts there.
      if (x.node.allModes.some((y) => y.id === m.id)) continue;
      const onlyAbove = plannedBelow(x.node.op.id);
      if (onlyAbove && matchesWhole) continue;
      out.push({ node: x.node, mode: m, combos: x.combos, onlyAbove });
    }
  }
  const order = new Map(flatten(roots).map((n, i) => [n.op.id, i]));
  return out.sort((a, b) => order.get(a.node.op.id)! - order.get(b.node.op.id)!);
}

/** The operational modes that plan something and would still have a
 * combination no Mode covers, once the chosen links are made. */
export function stillMissing(
  roots: TreeNode[],
  byId: Map<string, TreeNode>,
  links: AutoAddLink[],
  chosen: Set<string>,
  tol: number,
): StillMissing[] {
  const added = new Map<string, Mode[]>();
  for (const l of links) if (chosen.has(linkKey(l))) added.set(l.node.op.id, [...(added.get(l.node.op.id) ?? []), l.mode]);
  const out: StillMissing[] = [];
  for (const node of flatten(roots)) {
    if (!planCoverage(node, byId, tol)) continue;
    const combos = combinations(effectivePlan(node, byId));
    if (!combos.length) continue;
    const modes = [...node.allModes, ...flatten([node]).flatMap((x) => added.get(x.op.id) ?? [])];
    const open = combos.filter((c) => !modes.some((m) => coversAll(m, c, tol)));
    if (open.length) out.push({ node, combos: open, total: combos.length });
  }
  return out;
}

export const linkKey = (l: { node: TreeNode; mode: Mode }) => key(l.node.op.id, l.mode.id);
