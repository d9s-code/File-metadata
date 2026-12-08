import { Activity, Fragment, useEffect, useRef, useState } from "react";
import { Icon } from "../components/common/Icon";
import { BackLink } from "../components/common/BackLink";
import { useParams, useSearchParams } from "react-router-dom";
import { PlannerInputsCard } from "../components/emitters/PlannerInputsCard";
import type { InputFix } from "../components/emitters/plannerInputs";
import { useEmitter, useUpdateEmitter } from "../state/hooks/useEmitters";
import { useEmitterCheckoutState } from "../state/hooks/useEmitterCheckout";
import { useHasRole } from "../auth/RequireAuth";
import { useAttachments } from "../state/hooks/useAttachments";
import { FilesPanel } from "../components/files/FilesPanel";
import { useEwGroups } from "../state/hooks/useEwGroups";
import { useSources } from "../state/hooks/useSources";
import { useCreateEmitterNote, useDeleteEmitterNote, useEmitterNotes } from "../state/hooks/useEmitterNotes";
import { OperationalModesPanel } from "../components/operationalModes/OperationalModesPanel";
import { ScansCard } from "../components/scans/ScansCard";
import { EwGroupsTable } from "../components/ewGroups/EwGroupsTable";
import { ElementOverview } from "../components/sources/ElementOverview";
import { ElementCoverage } from "../components/sources/ElementCoverage";
import { SourcesTable } from "../components/sources/SourcesTable";
import { ModesSection } from "../components/modes/ModesSection";
import { EmitterIntercepts } from "../components/intercepts/EmitterIntercepts";
import { StatusTransitionControls } from "../components/versioning/StatusTransitionControls";
import { EditModeControls, LiveDiffPanel } from "../components/versioning/EditModeControls";
import { EmitterSummaryStrip } from "../components/emitters/EmitterSummaryStrip";
import { EntityHeader } from "../components/common/EntityHeader";
import { MenuButton } from "../components/common/MenuButton";
import { exportEmitterXml } from "../components/emitters/exportXml";
import { EmitterTestHistory } from "../components/testing/EmitterTestHistory";
import { EntityAuditTrail } from "../components/audit/EntityAuditTrail";
import { LoadingState } from "../components/common/LoadingState";
import { Modal } from "../components/common/Modal";
import { NotesFeed } from "../components/common/NotesFeed";
import { NotesDrawer, useNotesDrawerOpen } from "../components/common/NotesDrawer";
import { AssigneeControl } from "../components/tasks/AssigneeControl";
import { FunctionCodeControl } from "../components/emitters/FunctionCodeControl";
import { TasksButton } from "../components/tasks/TasksButton";
import { MilestonesButton } from "../components/status/MilestonesButton";
import { DuplicateEmitterModal } from "../components/emitters/DuplicateEmitterModal";
import { EmitterPinsChip } from "../components/emitters/EmitterPinsChip";
import { LatestVersion } from "../components/versioning/SaveVersionButton";
import { useEmitterVersions } from "../state/hooks/useEmitterVersions";
import { EmitterAiCorrections } from "../components/ai/AiCorrections";
import { EmitterSynopsis } from "../components/ai/EmitterSynopsis";

type Tab = "modes" | "operational" | "setup" | "synopsis" | "intercepts" | "tests" | "files" | "audit";
const TABS: readonly Tab[] = ["modes", "operational", "setup", "synopsis", "intercepts", "tests", "files", "audit"];

/** The tab a link asks for with ?tab=…, if it names one. */
function linkedTab(params: URLSearchParams): Tab | null {
  const t = params.get("tab");
  return TABS.includes(t as Tab) ? (t as Tab) : null;
}

export function EmitterEditorPage() {
  const { emitterId } = useParams<{ emitterId: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const [tab, setTab] = useState<Tab>(linkedTab(searchParams) ?? "modes");
  const highlightTestRecordId = searchParams.get("testRecord") ?? undefined;

  // useState's initializer only runs on mount, but a Test-Derived badge links
  // to ?tab=tests while already on this page (same route, no remount) — so
  // react to the param changing too, not just its value at mount time.
  useEffect(() => {
    const linked = linkedTab(searchParams);
    if (linked) setTab(linked);
  }, [searchParams]);
  const { data: emitter, isLoading } = useEmitter(emitterId);
  const { canEdit, isMine } = useEmitterCheckoutState(emitter);
  const isEditor = useHasRole("editor");
  const { data: files } = useAttachments("emitter", emitterId ?? "");
  const { data: ewGroups, isLoading: ewGroupsLoading } = useEwGroups(emitterId ?? "");
  const { data: sources, isLoading: sourcesLoading } = useSources(emitterId ?? "");
  const { mutate: updateEmitter, isPending: isUpdating } = useUpdateEmitter();
  const { data: emitterNotes, isLoading: notesLoading } = useEmitterNotes(emitterId ?? "");
  const { mutateAsync: createEmitterNote, isPending: isAddingNote } = useCreateEmitterNote(emitterId ?? "");
  const { mutateAsync: deleteEmitterNote } = useDeleteEmitterNote(emitterId ?? "");

  const [exportError, setExportError] = useState<string | null>(null);
  const [isEditing, setIsEditing] = useState(false);
  const [editName, setEditName] = useState("");
  const [editDesignation, setEditDesignation] = useState("");
  const [editIllumination, setEditIllumination] = useState("");
  const [editDescription, setEditDescription] = useState("");
  // Bumped after "Discard changes" to remount every tab, so open edit forms
  // and other local state holding discarded values are thrown away too.
  const [contentVersion, setContentVersion] = useState(0);

  // Auto-switch to the Setup tab once, only if setup looks incomplete on first load — never
  // force a tab switch again afterward, so it doesn't yank the user away mid-interaction the
  // moment they finish adding the first EW Group/Source.
  const [showReworkNote, setShowReworkNote] = useState(false);
  const [duplicating, setDuplicating] = useState(false);
  const { data: versions } = useEmitterVersions(emitterId ?? "");
  const [notesOpen, setNotesOpen] = useNotesDrawerOpen();
  const [showChanges, setShowChanges] = useState(false);
  const autoOpenDecided = useRef(false);
  useEffect(() => {
    if (!ewGroupsLoading && !sourcesLoading && !autoOpenDecided.current) {
      autoOpenDecided.current = true;
      if (!linkedTab(searchParams) && ((ewGroups ?? []).length === 0 || (sources ?? []).length === 0)) {
        setTab("setup");
      }
    }
  }, [ewGroupsLoading, sourcesLoading, ewGroups, sources, searchParams]);

  if (isLoading || !emitter) return <LoadingState label="Loading emitter…" />;

  // Only shown while genuinely incomplete — once there's at least one
  // Source, one EW Group, and one Mode, this disappears entirely rather
  // than lingering as clutter on a mature Emitter.
  const sourceCount = sources?.length ?? 0;
  const ewGroupCount = ewGroups?.length ?? 0;
  const modeCount = emitter.summary.mode_count;
  const setupIncomplete = sourceCount === 0 || ewGroupCount === 0 || modeCount === 0;

  const illuminationProblem =
    editIllumination.trim() && !(Number(editIllumination) > 0) ? "A number of milliseconds above 0, or leave it empty" : null;

  const handleStartEdit = () => {
    setEditName(emitter.name);
    setEditDesignation(emitter.designation ?? "");
    setEditIllumination(emitter.illumination_time_ms != null ? String(emitter.illumination_time_ms) : "");
    setEditDescription(emitter.description ?? "");
    setIsEditing(true);
  };

  /** From "What the dwell planner uses": go to where a value is set. */
  const handlePlannerFix = (fix: InputFix, modeName?: string) => {
    if (fix === "details") return handleStartEdit();
    if (fix === "groups") return setTab("setup");
    if (fix === "mode") {
      setSearchParams((p) => {
        const next = new URLSearchParams(p);
        next.set("tab", "modes");
        if (modeName) next.set("mode", modeName);
        return next;
      });
      return;
    }
    const target = document.querySelector(fix === "scans" ? ".scans-card" : ".op-panel");
    target?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const handleCancelEdit = () => {
    setIsEditing(false);
  };

  const handleExportXml = async () => {
    setExportError(null);
    try {
      await exportEmitterXml(emitter);
    } catch (err) {
      setExportError(err instanceof Error ? `Couldn't export the XML archive: ${err.message}` : "Couldn't export the XML archive.");
    }
  };

  const handleSaveEdit = () => {
    updateEmitter(
      {
        id: emitter.id,
        input: {
          name: editName,
          designation: editDesignation || undefined,
          illumination_time_ms: editIllumination.trim() ? Number(editIllumination) : null,
          description: editDescription || undefined,
        },
      },
      {
        onSuccess: () => setIsEditing(false),
      }
    );
  };

  return (
    <div className="page">
      <BackLink to="/emitters">Emitters</BackLink>
      <EntityHeader
        title={emitter.name}
        subtitle={emitter.designation}
        editing={isMine}
        actions={
          <>
            {canEdit && (
              <button type="button" className="button secondary" onClick={handleStartEdit}>
                Edit details
              </button>
            )}
            <EditModeControls
              emitter={emitter}
              onDiscarded={() => setContentVersion((v) => v + 1)}
              showingChanges={showChanges}
              onToggleChanges={() => setShowChanges((v) => !v)}
            />
            <MenuButton
              label="⋯"
              className="button secondary more-button"
              ariaLabel="More actions"
              title="More actions"
              items={[
                { label: "Export XML", onSelect: () => void handleExportXml() },
                { label: "Version history", to: `/emitters/${emitter.id}/versions` },
                { label: "Compare with another Emitter", to: `/emitters/compare?a=${emitter.id}` },
                { label: "Compare with an earlier version", to: `/emitters/compare?a=${emitter.id}&b=${emitter.id}` },
                { label: "Ambiguity check", to: `/ambiguity/emitter/${emitter.id}` },
                ...(isEditor ? [{ label: "Duplicate…", onSelect: () => setDuplicating(true) }] : []),
                {
                  label: "Edit details",
                  onSelect: handleStartEdit,
                  disabled: !canEdit,
                  title: canEdit ? undefined : "Start editing this Emitter first",
                },
              ]}
            />
          </>
        }
        status={
          <>
            <StatusTransitionControls emitterId={emitter.id} status={emitter.status} />
            <LatestVersion versions={versions} />
            <EmitterPinsChip
              platforms={emitter.platforms ?? []}
              latestVersion={versions?.length ? versions[versions.length - 1].version_number : null}
            />
            {emitter.status === "deprecated" && emitter.rework_note && (
              <button className="rework-note-button" onClick={() => setShowReworkNote(true)}>
                <Icon name="alert" /> Rework note
              </button>
            )}
            <FunctionCodeControl emitter={emitter} />
            <AssigneeControl emitter={emitter} />
            <TasksButton type="emitter" id={emitter.id} name={emitter.name} />
            <MilestonesButton type="emitter" id={emitter.id} status={emitter.status} />
            {exportError && <span className="error-text">{exportError}</span>}
          </>
        }
      >
        {emitter.description && <p className="muted emitter-description">{emitter.description}</p>}
        <EmitterSummaryStrip
          emitter={emitter}
          notes={emitterNotes ?? []}
          notesOpen={notesOpen}
          onToggleNotes={() => setNotesOpen(!notesOpen)}
          onOpenTests={() => setTab("tests")}
        />
      </EntityHeader>

      {isEditing && (
        <Modal title="Edit details" onClose={handleCancelEdit} wide>
          <div className="edit-fields">
            <label>
              Name
              <input
                type="text"
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                placeholder="Emitter Name"
                className="edit-input"
              />
            </label>
            <label>
              Designation
              <input
                type="text"
                value={editDesignation}
                onChange={(e) => setEditDesignation(e.target.value)}
                placeholder="Designation"
                className="edit-input"
              />
            </label>
            <label>
              Illumination time (ms)
              <input
                type="number"
                step="any"
                min="0"
                value={editIllumination}
                onChange={(e) => setEditIllumination(e.target.value)}
                placeholder="From the planner's beamwidth"
                className="edit-input"
                aria-invalid={!!illuminationProblem || undefined}
              />
              {illuminationProblem ? (
                <span className="line-row-problem">{illuminationProblem}</span>
              ) : (
                <span className="hint-text">
                  How long its beam lights up a Platform each scan — for the dwell planner. Empty: worked out from the
                  planner&apos;s beamwidth and the scan period. Not exported.
                </span>
              )}
            </label>
            <label>
              Description
              <textarea
                value={editDescription}
                onChange={(e) => setEditDescription(e.target.value)}
                placeholder="Description"
                className="edit-input"
                rows={12}
              />
            </label>
          </div>
          <div className="modal-actions">
            <button className="button secondary" onClick={handleCancelEdit} disabled={isUpdating}>
              Cancel
            </button>
            <button className="button primary" onClick={handleSaveEdit} disabled={isUpdating || !!illuminationProblem}>
              {isUpdating ? "Saving…" : "Save"}
            </button>
          </div>
        </Modal>
      )}

      {duplicating && (
        <DuplicateEmitterModal emitterId={emitter.id} emitterName={emitter.name} onClose={() => setDuplicating(false)} />
      )}
      {showReworkNote && (
        <Modal title="Needs rework" onClose={() => setShowReworkNote(false)}>
          <p>{emitter.rework_note}</p>
        </Modal>
      )}

      {!ewGroupsLoading && !sourcesLoading && setupIncomplete && (
        <div className="setup-progress-banner">
          <span className={sourceCount > 0 ? "setup-step-done" : "setup-step-todo"}>
            {sourceCount > 0 ? "✓" : "○"} {sourceCount} Source{sourceCount === 1 ? "" : "s"}
          </span>
          <span className={ewGroupCount > 0 ? "setup-step-done" : "setup-step-todo"}>
            {ewGroupCount > 0 ? "✓" : "○"} {ewGroupCount} EW Group{ewGroupCount === 1 ? "" : "s"}
          </span>
          <span className={modeCount > 0 ? "setup-step-done" : "setup-step-todo"}>
            {modeCount > 0 ? "✓" : "○"} {modeCount} Mode{modeCount === 1 ? "" : "s"}
          </span>
          {" — "}
          {sourceCount === 0 || ewGroupCount === 0 ? (
            <button type="button" className="link-button" onClick={() => setTab("setup")}>
              set up EW Groups & Sources before testing anything
            </button>
          ) : (
            <button type="button" className="link-button" onClick={() => setTab("modes")}>
              add a Mode to start testing
            </button>
          )}
        </div>
      )}

      <NotesDrawer count={emitterNotes?.length ?? 0} subject={emitter.name} draftKey={`notes-draft:emitter:${emitter.id}`}>
        <NotesFeed
          key={emitter.id}
          draftKey={`notes-draft:emitter:${emitter.id}`}
          notes={emitterNotes}
          isLoading={notesLoading}
          placeholder="Your own running notes/observations about this Emitter — separate from the description."
          onAdd={(body) => createEmitterNote(body)}
          isAdding={isAddingNote}
          onDelete={(noteId) => deleteEmitterNote(noteId)}
          inDrawer
        />
      </NotesDrawer>

      {isMine && showChanges && (
        <div className="card">
          <h2 className="as-h4">Changes since the last saved version</h2>
          <LiveDiffPanel emitterId={emitter.id} />
        </div>
      )}

      <div className="tab-bar">
        <button className={tab === "modes" ? "tab active" : "tab"} onClick={() => setTab("modes")}>
          Modes <span className="tab-count">{modeCount}</span>
        </button>
        <button className={tab === "operational" ? "tab active" : "tab"} onClick={() => setTab("operational")}>
          Operational modes
        </button>
        <button className={tab === "setup" ? "tab active" : "tab"} onClick={() => setTab("setup")}>
          Groups & Sources
        </button>
        <button className={tab === "synopsis" ? "tab active" : "tab"} onClick={() => setTab("synopsis")}>
          Synopsis
        </button>
        <button className={tab === "intercepts" ? "tab active" : "tab"} onClick={() => setTab("intercepts")}>
          Intercepts
        </button>
        <button className={tab === "tests" ? "tab active" : "tab"} onClick={() => setTab("tests")}>
          Test History
        </button>
        <button className={tab === "files" ? "tab active" : "tab"} onClick={() => setTab("files")}>
          Files <span className="tab-count">{files?.length ?? 0}</span>
        </button>
        <button className={tab === "audit" ? "tab active" : "tab"} onClick={() => setTab("audit")}>
          Audit
        </button>
      </div>

      {/* Each tab keeps its state while hidden (<Activity>, not a JSX
          conditional) — so switching tabs never resets a Mode search filter or
          a form the user hasn't saved yet — but a hidden tab's data isn't
          live: it isn't fetched until the tab is first shown, nor refetched
          after every change while it's out of sight (a big Emitter's page
          otherwise sent every tab's requests after each action). */}
      <Fragment key={contentVersion}>
      <Activity mode={tab === "modes" ? "visible" : "hidden"}>
      <div>
        <ModesSection
          emitterId={emitter.id}
          ewGroups={ewGroups ?? []}
          sources={sources ?? []}
          linkedModeName={searchParams.get("mode") ?? undefined}
        />
      </div>
      </Activity>

      <Activity mode={tab === "operational" ? "visible" : "hidden"}>
      <div>
        <PlannerInputsCard emitterId={emitter.id} canEdit={canEdit} onFix={handlePlannerFix} />
        <ScansCard emitterId={emitter.id} />
        <OperationalModesPanel emitterId={emitter.id} />
      </div>
      </Activity>

      <Activity mode={tab === "setup" ? "visible" : "hidden"}>
      <div>
        <EwGroupsTable emitterId={emitter.id} ewGroups={ewGroups ?? []} />
        <SourcesTable
          emitterId={emitter.id}
          sources={sources ?? []}
          ewGroups={ewGroups ?? []}
          linkedSourceId={searchParams.get("source") ?? undefined}
        />
        <ElementOverview emitterId={emitter.id} ewGroups={ewGroups ?? []} />
        <ElementCoverage emitterId={emitter.id} />
        <EmitterAiCorrections emitterId={emitter.id} />
      </div>
      </Activity>

      <Activity mode={tab === "synopsis" ? "visible" : "hidden"}>
      <div>
        <EmitterSynopsis emitterId={emitter.id} emitterName={emitter.name} />
      </div>
      </Activity>

      <Activity mode={tab === "intercepts" ? "visible" : "hidden"}>
      <div>
        <EmitterIntercepts emitterId={emitter.id} />
      </div>
      </Activity>

      <Activity mode={tab === "tests" ? "visible" : "hidden"}>
      <div>
        <EmitterTestHistory emitterId={emitter.id} highlightTestRecordId={highlightTestRecordId} />
      </div>
      </Activity>
      {/* Only while shown: pasting a file anywhere on the page adds it. */}
      {tab === "files" && (
        <FilesPanel
          owner="emitter"
          ownerId={emitter.id}
          ownerName={emitter.name}
          canEdit={isEditor && !emitter.deleted_at}
          readOnlyReason={emitter.deleted_at ? "In the Trash — restore it to change its files." : undefined}
        />
      )}
      <Activity mode={tab === "audit" ? "visible" : "hidden"}>
      <div>
        <EntityAuditTrail entityType="emitter" entityId={emitter.id} emitterId={emitter.id} />
      </div>
      </Activity>
      </Fragment>

    </div>
  );
}
