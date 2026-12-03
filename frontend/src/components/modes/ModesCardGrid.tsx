import { useState } from "react";
import { MenuButton } from "../common/MenuButton";
import type { EwGroup, Mode, ModeGenerationBatch, Source } from "../../types/domain";
import { HoverInfo } from "../common/InfoPopover";
import { RequireRole } from "../../auth/RequireAuth";
import {
  EwGroupHoverDetail,
  latestSource,
  ModeHoverDetail,
  ModeSourcesList,
  StaggerSequenceBox,
} from "./ModeHoverDetails";
import { TestDerivedBadge } from "./TestDerivedBadge";
import { InterceptDerivedBadge } from "./InterceptDerivedBadge";
import { LastTestedCell } from "./LastTestedCell";
import { ModeDuplicateDialog, ModeEditDialog } from "./ModeDialogs";
import { useEmitter } from "../../state/hooks/useEmitters";
import { useEmitterCheckoutState } from "../../state/hooks/useEmitterCheckout";
import {
  batchSpan,
  groupModesForDisplay,
  mergedName,
  jitterOrFrameTimeDisplay,
  priDisplay,
  priTypeLabel,
  pwDisplay,
  rangeMatchingTags,
  rfDisplay,
  spanText,
} from "./modeFormat";

function span(min: number | null, max: number | null): string {
  if (min == null && max == null) return "—";
  if (max == null || min === max) return String(min ?? max);
  return `${min}–${max}`;
}

export function ModesCardGrid({
  emitterId,
  modes,
  batches,
  collapseBatches,
  ewGroupsById,
  sourcesById,
  onDelete,
  selected,
  onToggleSelect,
  onToggleSelectBatch,
  showEngineered,
}: {
  emitterId: string;
  modes: Mode[];
  batches: ModeGenerationBatch[];
  collapseBatches: boolean;
  ewGroupsById: Record<string, EwGroup>;
  sourcesById: Record<string, Source>;
  onDelete: (modeId: string, ewGroupId: string, name: string) => void;
  selected: Set<string>;
  onToggleSelect: (modeId: string) => void;
  onToggleSelectBatch: (modeIds: string[]) => void;
  showEngineered: boolean;
}) {
  const [editingModeId, setEditingModeId] = useState<string | null>(null);
  const [duplicatingModeId, setDuplicatingModeId] = useState<string | null>(null);
  const [expandedBatchIds, setExpandedBatchIds] = useState<Set<string>>(new Set());
  const { data: emitter } = useEmitter(emitterId);
  const { canEdit } = useEmitterCheckoutState(emitter);
  const editTitle = canEdit ? undefined : "Start editing this Emitter first";
  const batchNameById = Object.fromEntries(batches.map((b) => [b.id, b.name_prefix]));

  function toggleExpandBatch(batchId: string) {
    setExpandedBatchIds((prev) => {
      const next = new Set(prev);
      if (next.has(batchId)) next.delete(batchId);
      else next.add(batchId);
      return next;
    });
  }

  function renderModeCard(m: Mode) {
        const ewGroup = ewGroupsById[m.ew_group_id];
        const source = latestSource(m, sourcesById);
        const rf = rfDisplay(m, showEngineered);
        const pw = pwDisplay(m, showEngineered);
        const pri = priDisplay(m, showEngineered);
        const jft = jitterOrFrameTimeDisplay(m, showEngineered);
        return (
          <div key={m.id} className="mode-card">
            <div className="mode-card-header">
              <input
                type="checkbox"
                checked={selected.has(m.id)}
                onChange={() => onToggleSelect(m.id)}
                aria-label={`Select ${m.name}`}
              />
              <strong>
                <HoverInfo label={m.name}>
                  <ModeHoverDetail mode={m} source={source} />
                </HoverInfo>
                <TestDerivedBadge emitterId={emitterId} records={m.derived_from_test_records} />
                <InterceptDerivedBadge intercepts={m.derived_from_intercepts} />
              </strong>
              <RequireRole minimum="editor">
                <MenuButton
                  label="⋯"
                  className="row-menu-button"
                  ariaLabel={`Actions for ${m.name}`}
                  items={[
                    { label: "Edit", onSelect: () => setEditingModeId(m.id), disabled: !canEdit, title: editTitle },
                    {
                      label: "Duplicate",
                      onSelect: () => setDuplicatingModeId(m.id),
                      disabled: !canEdit,
                      title: editTitle ?? "Start a new Mode pre-filled with this one's line",
                    },
                    {
                      label: "Delete",
                      onSelect: () => onDelete(m.id, m.ew_group_id, m.name),
                      disabled: !canEdit,
                      title: editTitle,
                      danger: true,
                    },
                  ]}
                />
              </RequireRole>
            </div>
            <div className="mode-card-badges">
              <span className="status-badge">
                {ewGroup ? (
                  <HoverInfo label={ewGroup.name}>
                    <EwGroupHoverDetail ewGroup={ewGroup} />
                  </HoverInfo>
                ) : (
                  "—"
                )}
              </span>
              <span className="status-badge">
                <ModeSourcesList emitterId={emitterId} mode={m} sourcesById={sourcesById} />
              </span>
            </div>
            <dl className="mode-card-params">
              <dt>RF</dt>
              <dd>
                {span(rf.min, rf.max)} <span className="hint-text">MHz</span>
                {!!rf.delta && <span className="hint-text"> ±{rf.delta}</span>}
              </dd>
              <dt>PRI</dt>
              <dd>
                <span className="mode-card-pri-type">{priTypeLabel(m.pri_type)}</span>{" "}
                {m.pri_type === "fixed" ? (
                  <>
                    {span(pri.min, pri.max)} <span className="hint-text">µs</span>
                    {!!pri.delta && <span className="hint-text"> ±{pri.delta}</span>}
                    {jft.label === "jitter" && <span className="hint-text"> · jitter {span(jft.min, jft.max)}</span>}
                  </>
                ) : m.pri_type === "stagger" ? (
                  <>
                    <StaggerSequenceBox mode={m} />
                    {jft.label === "frametime" && (
                      <span className="hint-text">
                        {" "}
                        · frame time {span(jft.min, jft.max)} µs{jft.delta ? ` ±${jft.delta}` : ""}
                      </span>
                    )}
                  </>
                ) : m.pri_type === "cw" ? (
                  <span className="hint-text">constant</span>
                ) : null}
              </dd>
              <dt>PW</dt>
              <dd>
                {span(pw.min, pw.max)} <span className="hint-text">µs</span>
                {!!pw.delta && <span className="hint-text"> ±{pw.delta}</span>}
              </dd>
            </dl>
            <div className="mode-card-footer">
              {rangeMatchingTags(m).map((tag) => (
                <span key={tag} className="status-badge range-matching-tag" title="Range matching">
                  {tag}
                </span>
              ))}
              <span className="mode-card-tested">
                {m.last_tested_at ? (
                  <LastTestedCell
                    emitterId={emitterId}
                    date={m.last_tested_at}
                    result={m.last_test_result}
                    testRecordId={m.last_test_record_id}
                    counts={m.seen_counts}
                  />
                ) : (
                  <span className="hint-text">never seen in a test</span>
                )}
              </span>
            </div>
          </div>
        );
  }

  const displayRows = groupModesForDisplay(modes, collapseBatches);
  const editingMode = modes.find((m) => m.id === editingModeId);
  const duplicatingMode = modes.find((m) => m.id === duplicatingModeId);

  return (
    <div className="mode-card-grid">
      {displayRows.map((row) => {
        if (row.type === "mode") return renderModeCard(row.mode);
        // A merged Mode (the same Mode across RF / PW) shows like a batch, under its name.
        const rowKey = row.type === "merged" ? `merged:${row.groupId}` : row.batchId;
        const label =
          row.type === "merged"
            ? `${mergedName(row.modes.map((m) => m.name))} — merged, ${row.modes.length} Modes`
            : `${batchNameById[row.batchId] ?? "Generation batch"} — ${row.modes.length} Modes`;

        const isExpanded = expandedBatchIds.has(rowKey);
        const batchIds = row.modes.map((m) => m.id);
        const allSelected = batchIds.every((id) => selected.has(id));
        const someSelected = batchIds.some((id) => selected.has(id));
        return (
          <div key={rowKey} className="mode-card-grid-batch">
            <div className="mode-card batch-summary-row">
              <div className="mode-card-header">
                <input
                  type="checkbox"
                  checked={allSelected}
                  ref={(el) => {
                    if (el) el.indeterminate = !allSelected && someSelected;
                  }}
                  onChange={() => onToggleSelectBatch(batchIds)}
                  aria-label={`Select all Modes in ${label}`}
                />
                <button type="button" className="link-button" onClick={() => toggleExpandBatch(rowKey)}>
                  {isExpanded ? "▼" : "▶"} {label}
                </button>
              </div>
              <BatchSpanLine modes={row.modes} engineered={showEngineered} />
            </div>
            {isExpanded && row.modes.map((m) => renderModeCard(m))}
          </div>
        );
      })}
      {editingMode && canEdit && (
        <ModeEditDialog
          emitterId={emitterId}
          mode={editingMode}
          sources={Object.values(sourcesById)}
          onClose={() => setEditingModeId(null)}
        />
      )}
      {duplicatingMode && canEdit && (
        <ModeDuplicateDialog
          emitterId={emitterId}
          mode={duplicatingMode}
          ewGroups={Object.values(ewGroupsById)}
          sources={Object.values(sourcesById)}
          onClose={() => setDuplicatingModeId(null)}
        />
      )}
    </div>
  );
}

/** A collapsed batch's lowest and highest RF, PRI and PW across its Modes. */
function BatchSpanLine({ modes, engineered }: { modes: Mode[]; engineered: boolean }) {
  const s = batchSpan(modes, engineered);
  const parts = [
    ["RF", spanText(s.rf, "MHz")],
    ["PRI", spanText(s.pri, "µs")],
    ["PW", spanText(s.pw, "µs")],
  ].filter(([, v]) => v !== "—");
  if (!parts.length) return null;
  return (
    <div className="batch-span-line" title={`Lowest to highest across the batch's ${modes.length} Modes`}>
      {parts.map(([k, v]) => (
        <span key={k}>
          <span className="hint-text">{k}</span> {v}
        </span>
      ))}
    </div>
  );
}
