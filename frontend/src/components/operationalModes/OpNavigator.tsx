/** The left of the Operational modes tab: the operational modes as a short
 * tree — each with a status dot (✓ its Modes cover its plan, ⚠ something
 * doesn't, grey nothing planned) and how many Modes it has — a search, a
 * filter, "Not in any", and the plan parameters, one of which can be picked
 * to light up the operational modes that use it. A Mode dragged onto a row
 * is added to that operational mode too. */
import { useState } from "react";
import type { TreeNode } from "./opTree";
import { KIND_LABEL, itemText, planItems, type PlanParameter } from "./planParams";

export type NodeStatus = "ok" | "warn" | "none";
export const NONE_ID = "__none";
export const MODE_DRAG = "application/x-mode-id";

/** Its own plan in a line: "RF 9400–9450 · PRI 100 / 110 / 115" (units left off; null: none planned here). */
function planLine(n: TreeNode): string | null {
  const parts = (["rf", "pri", "pw"] as const)
    .map((k) => {
      const items = planItems(n.op.plan).filter((x) => (k === "pri" ? ["pri", "stagger", "jittered"].includes(x.kind) : x.kind === k));
      return items.length ? `${k.toUpperCase()} ${items.map((x) => itemText(x.kind, x.item).replace(/ (MHz|µs)$/, "")).join(" / ")}` : null;
    })
    .filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

export function OpNavigator({
  roots,
  unlinkedCount,
  selectedId,
  onSelect,
  statusOf,
  library,
  highlight,
  onHighlight,
  onRenameParam,
  canEdit,
  onDropMode,
}: {
  roots: TreeNode[];
  unlinkedCount: number;
  selectedId: string | null;
  onSelect: (id: string) => void;
  statusOf: (node: TreeNode) => NodeStatus;
  library: PlanParameter[];
  /** The parameter lit up (its id), if one is. */
  highlight: string | null;
  onHighlight: (id: string | null) => void;
  onRenameParam: (p: PlanParameter) => void;
  canEdit: boolean;
  onDropMode: (modeId: string, opId: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"all" | "missing" | "empty">("all");
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [paramsOpen, setParamsOpen] = useState(true);
  const [dropOn, setDropOn] = useState<string | null>(null);
  const lit = highlight ? new Set(library.find((p) => p.id === highlight)?.usedBy.map((o) => o.id) ?? []) : null;
  const q = query.trim().toLowerCase();

  /** It, or one under it, answers the search and the filter. */
  const shown = (n: TreeNode): boolean => {
    const self =
      (!q || n.op.name.toLowerCase().includes(q) || n.allModes.some((m) => m.name.toLowerCase().includes(q))) &&
      (filter === "all" || (filter === "missing" ? statusOf(n) === "warn" && !n.children.some((c) => statusOf(c) === "warn") : !n.allModes.length));
    return self || n.children.some(shown);
  };
  const searching = !!q || filter !== "all";

  const dropProps = (id: string) =>
    canEdit
      ? {
          onDragOver: (e: React.DragEvent) => {
            if (!e.dataTransfer.types.includes(MODE_DRAG)) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "copy";
            if (dropOn !== id) setDropOn(id);
          },
          onDragLeave: () => setDropOn((d) => (d === id ? null : d)),
          onDrop: (e: React.DragEvent) => {
            e.preventDefault();
            setDropOn(null);
            const modeId = e.dataTransfer.getData(MODE_DRAG);
            if (modeId) onDropMode(modeId, id);
          },
        }
      : {};

  const row = (n: TreeNode) => {
    if (!shown(n)) return null;
    const open = searching || !collapsed.has(n.op.id);
    const st = statusOf(n);
    return (
      <li key={n.op.id}>
        <div
          className={[
            "opnav-row",
            selectedId === n.op.id ? "sel" : "",
            lit?.has(n.op.id) ? "lit" : "",
            dropOn === n.op.id ? "drop" : "",
            n.depth === 0 ? "top" : "",
          ].join(" ")}
          style={{ paddingLeft: `${0.35 + n.depth * 1.05}rem` }}
          {...dropProps(n.op.id)}
        >
          {n.children.length ? (
            <button
              type="button"
              className="opnav-twist"
              aria-expanded={open}
              aria-label={`${open ? "Fold" : "Open"} ${n.op.name}`}
              onClick={() =>
                setCollapsed((s) => {
                  const x = new Set(s);
                  if (x.has(n.op.id)) x.delete(n.op.id);
                  else x.add(n.op.id);
                  return x;
                })
              }
            >
              {open ? "▾" : "▸"}
            </button>
          ) : (
            <span className="opnav-twist" />
          )}
          <button
            type="button"
            className="opnav-name"
            aria-current={selectedId === n.op.id ? "true" : undefined}
            onClick={() => onSelect(n.op.id)}
            title={`${n.path}${st === "warn" ? " — something planned has no Mode" : ""}`}
          >
            <span
              className={`opnav-dot ${st}`}
              aria-hidden
              title={st === "ok" ? "Its Modes cover its plan" : st === "warn" ? "Something planned has no Mode" : "Nothing planned"}
            />
            {n.op.name}
          </button>
          <span className="opnav-count" title={`${n.allModes.length} Mode${n.allModes.length === 1 ? "" : "s"} in it and under it`}>
            {n.allModes.length}
          </span>
        </div>
        {planLine(n) && (
          <div className="opnav-plan" style={{ paddingLeft: `${1.95 + n.depth * 1.05}rem` }} title={planLine(n)!}>
            {planLine(n)}
          </div>
        )}
        {open && n.children.length > 0 && <ul>{n.children.map(row)}</ul>}
      </li>
    );
  };

  const kinds = [...new Set(library.map((p) => p.kind))];
  return (
    <nav className="opnav" aria-label="Operational modes list">
      <input
        type="search"
        className="opnav-search"
        placeholder="Search…"
        aria-label="Search operational modes or Modes"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <div className="opnav-filters" role="group" aria-label="Show">
        {(
          [
            ["all", "All"],
            ["missing", "⚠ Missing a Mode"],
            ["empty", "Empty"],
          ] as const
        ).map(([k, label]) => (
          <button key={k} type="button" className={filter === k ? "button primary small" : "button secondary small"} aria-pressed={filter === k} onClick={() => setFilter(k)}>
            {label}
          </button>
        ))}
      </div>
      <ul className="opnav-tree">{roots.map(row)}</ul>
      {!roots.some(shown) && <p className="hint-text opnav-nothing">{roots.length ? "None matches." : "No operational modes yet."}</p>}
      <div className={`opnav-row opnav-unlinked${selectedId === NONE_ID ? " sel" : ""}`}>
        <span className="opnav-twist" />
        <button type="button" className="opnav-name" aria-current={selectedId === NONE_ID ? "true" : undefined} onClick={() => onSelect(NONE_ID)}>
          Not in any
        </button>
        <span className="opnav-count">{unlinkedCount}</span>
      </div>
      {library.length > 0 && (
        <section className="opnav-params" aria-label="Plan parameters">
          <button type="button" className="opnav-params-head" aria-expanded={paramsOpen} onClick={() => setParamsOpen((o) => !o)}>
            {paramsOpen ? "▾" : "▸"} Plan parameters <span className="opnav-count">{library.length}</span>
          </button>
          {paramsOpen && (
            <>
              <p className="hint-text">Every value planned is one — pick it in another plan to link it. Click one to see where it&apos;s used.</p>
              {kinds.map((k) => (
                <div key={k} className="opnav-param-group">
                  <span className="opnav-kind">{KIND_LABEL[k]}</span>
                  {library
                    .filter((p) => p.kind === k)
                    .map((p) => (
                      <div key={p.id} className={`opnav-param${highlight === p.id ? " lit" : ""}`}>
                        <button
                          type="button"
                          className="opnav-param-value"
                          aria-pressed={highlight === p.id}
                          title={`Used in ${p.usedBy.map((o) => o.name).join(", ")}`}
                          onClick={() => onHighlight(highlight === p.id ? null : p.id)}
                        >
                          {p.name && <strong>{p.name} </strong>}
                          <span className="mono">{p.text}</span>
                        </button>
                        <span className="opnav-used">{p.usedBy.length > 1 ? `🔗 ${p.usedBy.length}` : p.usedBy[0]?.name}</span>
                        {canEdit && !p.id.includes(":") && (
                          <button type="button" className="link-button opnav-rename" aria-label={`Name ${p.text}`} onClick={() => onRenameParam(p)}>
                            ✎
                          </button>
                        )}
                      </div>
                    ))}
                </div>
              ))}
            </>
          )}
        </section>
      )}
      {canEdit && <p className="hint-text opnav-tip">Drag a Mode from the right onto one here to add it to that one too.</p>}
    </nav>
  );
}
