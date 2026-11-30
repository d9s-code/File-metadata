import { useEffect, useRef, useState, type FormEvent } from "react";
import { useEmitterModes, useUpdateMode } from "../../state/hooks/useModes";
import { ApiRequestError } from "../../api/client";
import type { Mode, Source } from "../../types/domain";
import { lineValuesFrom, type LineValues } from "./modeLine";
import { useModeDefaults } from "../../state/hooks/useDwells";
import { modeSourceIds } from "./modeFormat";
import { SourcesPicker } from "./SourcesPicker";
import { ModeLineFields, friendlyServerError, useModeLine } from "./ModeLineFields";
import { useOperationalModes } from "../../state/hooks/useOperationalModes";
import { useEmitter } from "../../state/hooks/useEmitters";
import { opsOf } from "../operationalModes/links";
import { ModeMoreOptions, groupsPayload, optionsProblem as findOptionsProblem, scanPayload, type MoreOptionsValues } from "./ModeMoreOptions";
import { ModePulseTrain } from "../pulses/ModePulseTrain";
import { SignalEditor } from "../signal/SignalEditor";
import { signalDraftFrom, signalPayload, signalProblem, rangesOf } from "../signal/signal";

import { useEwGroups } from "../../state/hooks/useEwGroups";

/** Edits an existing Mode's line in place, including its PRI type — changing
 * type always submits a full new line for it (the old type's fields, e.g.
 * Fixed's jitter, are meaningless under a new one), same as the backend
 * requires. The same fields as adding a Mode. */
export function ModeEditForm({
  emitterId,
  mode,
  sources,
  onDone,
  lineChange,
  derivedFromTestRecord,
}: {
  emitterId: string;
  mode: Mode;
  sources?: Source[];
  onDone: () => void;
  /** Starts with these line values changed (e.g. widened to cover a near miss). */
  lineChange?: Partial<LineValues>;
  /** The edit is always recorded as derived from this test run. */
  derivedFromTestRecord?: { id: string; title: string };
}) {
  const updateMode = useUpdateMode(emitterId);
  const { data: emitterModes } = useEmitterModes(emitterId);
  const [name, setName] = useState(mode.name);
  const [nameProblem, setNameProblem] = useState<string | null>(null);
  // Another Mode in the same EW Group with the name typed.
  const clash =
    name.trim() !== mode.name &&
    (emitterModes ?? []).some((m) => m.id !== mode.id && m.ew_group_id === mode.ew_group_id && m.name === name.trim());
  const { defaults } = useModeDefaults();
  // A Fixed Mode switched to Stagger starts with the default frame-time margin.
  const line = useModeLine(
    { ...lineValuesFrom(mode.pri_type, mode.line, defaults.frame_time_delta_us), ...lineChange },
    mode.line?.explicit_frame_time_us,
  );
  const [sourceIds, setSourceIds] = useState<string[]>(modeSourceIds(mode));
  const [options, setOptions] = useState<MoreOptionsValues>({
    quality: String(mode.confirmation_quality),
    quantity: String(mode.confirmation_quantity),
    notes: mode.notes ?? "",
    derivedFrom: new Set(),
    scanId: mode.scan_id ?? "",
    groupPulses: mode.group_pulses != null ? String(mode.group_pulses) : "",
    groupOffMs: mode.group_off_ms != null ? String(mode.group_off_ms) : "",
    operationalModeIds: opsOf(mode),
  });
  const { data: operationalModes } = useOperationalModes(emitterId);
  const { data: emitter } = useEmitter(emitterId);
  const { data: ewGroups } = useEwGroups(emitterId);
  const group = ewGroups?.find((g) => g.id === mode.ew_group_id);
  const [optionsForced, setOptionsForced] = useState(false);
  const [signal, setSignal] = useState(() => signalDraftFrom(mode.signal));
  const [error, setError] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  // The cursor starts in the name.
  useEffect(() => {
    nameRef.current?.focus();
  }, []);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    line.reveal();
    const optionsProblem = findOptionsProblem(options) ?? signalProblem(signal, line.values.priType === "fixed");
    setOptionsForced(!!optionsProblem);
    const badName = !name.trim() ? "Give the Mode a name" : clash ? "Another Mode in this EW Group already has this name" : null;
    setNameProblem(badName);
    if (!line.valid || optionsProblem || badName) {
      setTimeout(() => formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(), 0);
      return;
    }
    const priType = line.values.priType;
    try {
      await updateMode.mutateAsync({
        ewGroupId: mode.ew_group_id,
        modeId: mode.id,
        input: {
          name: name.trim() !== mode.name ? name.trim() : undefined,
          notes: options.notes.trim() || null,
          source_ids: sourceIds.join() !== modeSourceIds(mode).join() ? sourceIds : undefined,
          pri_type: priType !== mode.pri_type ? priType : undefined,
          confirmation_quality: Number(options.quality),
          confirmation_quantity: Number(options.quantity),
          ...scanPayload(options),
      ...groupsPayload(options),
      signal: signalPayload(signal, line.values.priType === "fixed"),
          operational_mode_ids: options.operationalModeIds ?? [],
          line: line.payload(),
          derived_from_test_record_ids: [
            ...new Set([...options.derivedFrom, ...(derivedFromTestRecord ? [derivedFromTestRecord.id] : [])]),
          ],
        },
      });
      onDone();
    } catch (err) {
      setError(err instanceof ApiRequestError ? friendlyServerError(err.message) : "Couldn't save the Mode");
    }
  }

  return (
    <form className="card mode-form mode-edit-form" onSubmit={handleSubmit} noValidate ref={formRef}>
      <div className="mode-form-head">
        <h2 className="as-h4">Editing {mode.name}</h2>
        <span className="hint-text">Takes effect as soon as you save.</span>
      </div>
      {derivedFromTestRecord && (
        <p className="mode-edit-derived">
          Saved as derived from the test &ldquo;{derivedFromTestRecord.title}&rdquo;
          {lineChange && Object.keys(lineChange).length > 0 && " — the value it missed on is widened to cover what was logged"}.
        </p>
      )}

      <div className="mode-form-grid">
        <label className="mode-form-name">
          Name
          <input
            ref={nameRef}
            value={name}
            aria-invalid={!!nameProblem || undefined}
            onChange={(e) => {
              setName(e.target.value);
              setNameProblem(null);
            }}
          />
          {nameProblem ? (
            <span className="line-row-problem">{nameProblem}</span>
          ) : clash ? (
            <span className="mode-form-warning">Another Mode in this EW Group already has this name.</span>
          ) : (
            name.trim() !== mode.name &&
            name.trim() && <span className="hint-text">Renaming from &ldquo;{mode.name}&rdquo;</span>
          )}
        </label>
        {sources && sources.length > 0 && (
          <div className="mode-form-sources">
            <span className="mode-form-label">Sources</span>
            <SourcesPicker sources={sources} value={sourceIds} onChange={setSourceIds} />
          </div>
        )}
      </div>

      <ModeLineFields line={line} />
      <ModePulseTrain
        priType={line.values.priType}
        line={line.valid ? line.payload() : null}
        groupPulses={groupsPayload(options).group_pulses}
        groupOffMs={groupsPayload(options).group_off_ms}
      />
      <SignalEditor
        draft={signal}
        onChange={setSignal}
        priType={line.values.priType}
        ranges={line.valid ? rangesOf(line.values.priType, line.payload()) : null}
        forceOpen={optionsForced && !!signalProblem(signal, line.values.priType === "fixed")}
      />

      <ModeMoreOptions
        values={options}
        onChange={(part) => setOptions((o) => ({ ...o, ...part }))}
        emitterId={emitterId}
        showDerived
        forceOpen={optionsForced}
        groupScan={group && { min: group.scan_min, max: group.scan_max }}
        operationalModes={operationalModes}
        emitterIlluminationMs={emitter?.illumination_time_ms}
      />

      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
      <div className="mode-form-actions">
        <button type="submit" disabled={updateMode.isPending}>
          {updateMode.isPending ? "Saving…" : "Save"}
        </button>
        <button type="button" className="button secondary" onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}
