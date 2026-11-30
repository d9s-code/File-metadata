/** The radar as a tree: its operational modes (TRACK → Track 1, 2, 3…) with
 * the Modes under each, and each parameter shown at the highest level where
 * everything below agrees — the RF range Track 1–3 share on TRACK, the PRI
 * that differs on each Mode. Pure, so it can be tested on its own. */
import type { OperationalMode } from "../../api/operationalModes";
import type { Mode } from "../../types/domain";
import { priTypeLabel } from "../modes/modeFormat";
import { opsOf, scansOf } from "./links";

/** The parameters a radar is described by, in the order they're shown. */
export const PARAMS = ["pri_type", "rf", "pri", "jitter", "pw", "scan"] as const;
export type ParamKey = (typeof PARAMS)[number];
export const PARAM_LABEL: Record<ParamKey, string> = {
  pri_type: "PRI type",
  rf: "RF",
  pri: "PRI",
  jitter: "Jitter",
  pw: "PW",
  scan: "Scan",
};

const n = (v: number) => String(Number(v.toFixed(4)));
const range = (lo: number | null | undefined, hi: number | null | undefined, unit: string, delta?: number | null) => {
  if (lo == null && hi == null) return null;
  const a = lo ?? hi!;
  const b = hi ?? lo!;
  return `${a === b ? n(a) : `${n(a)}–${n(b)}`} ${unit}${delta ? ` ±${n(delta)}` : ""}`;
};

/** A Mode's value for each parameter, as shown ("—": it has none — a CW's PRI, say); its scan by name (its own, else its operational mode's). */
export function modeParams(m: Mode, scanName?: string | null): Record<ParamKey, string> {
  const l = m.line;
  const none = "—";
  const pri =
    m.pri_type === "fixed"
      ? range(l?.pri_min_us, l?.pri_max_us, "µs", l?.pri_delta)
      : m.pri_type === "stagger" && l?.pri_stagger_values_us?.length
        ? `${l.pri_stagger_values_us.map(n).join("/")} µs`
        : null;
  const jitter = m.pri_type === "fixed" && (l?.jitter_max_us || l?.jitter_min_us) ? range(l?.jitter_min_us, l?.jitter_max_us, "µs", l?.jitter_delta) : null;
  return {
    pri_type: priTypeLabel(m.pri_type),
    rf: (l && range(l.rf_min_mhz, l.rf_max_mhz, "MHz", l.rf_delta)) ?? none,
    pri: pri ?? none,
    jitter: jitter ?? none,
    pw: (l && range(l.pw_min_us, l.pw_max_us, "µs", l.pw_delta)) ?? none,
    scan: scanName ?? none,
  };
}

export interface TreeNode {
  op: OperationalMode;
  depth: number;
  /** "TRACK › Track 2". */
  path: string;
  children: TreeNode[];
  /** Linked to it directly (a Mode can be under several). */
  modes: Mode[];
  /** It and everything below it, each once. */
  allModes: Mode[];
  /** Parameters every Mode below agrees on, with the value. */
  shared: Partial<Record<ParamKey, string>>;
  /** …of those, the ones not already shown on its parent — shown here. */
  shownHere: Partial<Record<ParamKey, string>>;
  /** The scans its Modes can be in unless one has its own: its own, else the nearest above it with some ([]: none). */
  scanIds: string[];
  /** The first of them (null: none). */
  scanId: string | null;
  /** The operational mode they're set on (it, or one above it). */
  scanFrom: string | null;
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, undefined, { numeric: true });

function sharedOf(modes: Mode[], scanOf: (m: Mode) => string | null): Partial<Record<ParamKey, string>> {
  if (!modes.length) return {};
  const all = modes.map((m) => modeParams(m, scanOf(m)));
  const out: Partial<Record<ParamKey, string>> = {};
  // All "—" (none has one) counts as shared too, so it isn't repeated on each Mode — and isn't shown.
  for (const k of PARAMS) if (all.every((p) => p[k] === all[0][k])) out[k] = all[0][k];
  return out;
}

/** The tree, sorted (siblings by their order, then by name, numbers as numbers), and the Modes linked to none; `scanNames`: the Emitter's scans' names by id. */
export function buildTree(
  ops: OperationalMode[],
  modes: Mode[],
  scanNames: Map<string, string> = new Map(),
): {
  roots: TreeNode[];
  unlinked: Mode[];
  byId: Map<string, TreeNode>;
  scanOf: (m: Mode) => string | null;
  scanIdsOf: (m: Mode) => string[];
} {
  const ids = new Set(ops.map((o) => o.id));
  const kids = new Map<string | null, OperationalMode[]>();
  for (const o of ops) {
    // A parent that isn't there (or a loop) puts it at the top.
    const parent = o.parent_id && ids.has(o.parent_id) && o.parent_id !== o.id ? o.parent_id : null;
    kids.set(parent, [...(kids.get(parent) ?? []), o]);
  }
  const linked = new Map<string, Mode[]>();
  const unlinked: Mode[] = [];
  for (const m of [...modes].sort(byName)) {
    const in_ = opsOf(m).filter((id) => ids.has(id));
    for (const id of in_) linked.set(id, [...(linked.get(id) ?? []), m]);
    if (!in_.length) unlinked.push(m);
  }
  const byId = new Map<string, TreeNode>();
  const seen = new Set<string>();

  function build(o: OperationalMode, depth: number, parent: TreeNode | null): TreeNode {
    seen.add(o.id);
    const node: TreeNode = {
      op: o,
      depth,
      path: parent ? `${parent.path} › ${o.name}` : o.name,
      children: [],
      modes: linked.get(o.id) ?? [],
      allModes: [],
      shared: {},
      shownHere: {},
      scanIds: [],
      scanId: null,
      scanFrom: null,
    };
    const own = scansOf(o).filter((id) => scanNames.has(id));
    node.scanIds = own.length ? own : (parent?.scanIds ?? []);
    node.scanId = node.scanIds[0] ?? null;
    node.scanFrom = own.length ? o.name : (parent?.scanFrom ?? null);
    byId.set(o.id, node);
    const children = [...(kids.get(o.id) ?? [])].filter((c) => !seen.has(c.id));
    children.sort((a, b) => a.sort_order - b.sort_order || byName(a, b));
    node.children = children.map((c) => build(c, depth + 1, node));
    const all = new Map<string, Mode>();
    for (const m of [...node.modes, ...node.children.flatMap((c) => c.allModes)]) all.set(m.id, m);
    node.allModes = [...all.values()];
    return node;
  }
  const tops = [...(kids.get(null) ?? [])].sort((a, b) => a.sort_order - b.sort_order || byName(a, b));
  const roots = tops.map((o) => build(o, 0, null));
  // Anything only reachable through a loop: at the top.
  for (const o of ops) if (!seen.has(o.id)) roots.push(build(o, 0, null));

  /** Every scan a Mode can be in: its own, else each its operational modes give it. */
  const scanIdsOf = (m: Mode): string[] => {
    if (m.scan_id && scanNames.has(m.scan_id)) return [m.scan_id];
    return [...new Set(opsOf(m).flatMap((id) => byId.get(id)?.scanIds ?? []))];
  };
  /** …by name ("Rotate / Sector"; null: none). */
  const scanOf = (m: Mode): string | null => {
    const names = scanIdsOf(m).map((id) => scanNames.get(id) ?? "?");
    return names.length ? names.join(" / ") : null;
  };
  function factor(node: TreeNode, parentShared: Partial<Record<ParamKey, string>>) {
    node.shared = sharedOf(node.allModes, scanOf);
    node.shownHere = Object.fromEntries(
      Object.entries(node.shared).filter(([k, v]) => v !== "—" && parentShared[k as ParamKey] !== v),
    ) as Partial<Record<ParamKey, string>>;
    node.children.forEach((c) => factor(c, node.shared));
  }
  roots.forEach((r) => factor(r, {}));
  return { roots, unlinked, byId, scanOf, scanIdsOf };
}

/** The other operational modes a Mode is in, besides this one (by path). */
export function alsoIn(m: Mode, nodeId: string | null, byId: Map<string, TreeNode>): string[] {
  return opsOf(m)
    .filter((id) => id !== nodeId && byId.has(id))
    .map((id) => byId.get(id)!.path);
}

/** A Mode's own parameters: those its operational mode's Modes don't all share. */
export function ownParams(m: Mode, node: TreeNode | null, scanName?: string | null): Partial<Record<ParamKey, string>> {
  const p = modeParams(m, scanName);
  // Not in one: what it has (a "—" says nothing there).
  return Object.fromEntries(PARAMS.filter((k) => (node ? node.shared[k] === undefined : p[k] !== "—")).map((k) => [k, p[k]])) as Partial<
    Record<ParamKey, string>
  >;
}

/** The tree flattened in display order, each with its depth — for a picker. */
export function flatten(roots: TreeNode[]): TreeNode[] {
  return roots.flatMap((r) => [r, ...flatten(r.children)]);
}

/** It and every operational mode under it. */
export function below(node: TreeNode): Set<string> {
  return new Set(flatten([node]).map((x) => x.op.id));
}
