import type { ModeSignal } from "../components/signal/signal";
export type Role = "admin" | "editor" | "viewer";

/** A status key — Admins set up the statuses (names, colours, moves); see api/statuses. */
export type EmitterStatus = string;

export type MdfStatus = string;

/** lab_bench/live_range/field_exercise only appear on older records — new tests are simulation or intercept. */
export type TestType = "simulation" | "lab_bench" | "live_range" | "field_exercise" | "intercept";
export const LOGGABLE_TEST_TYPES = ["simulation", "intercept"] as const;
export type LoggableTestType = (typeof LOGGABLE_TEST_TYPES)[number];
export type TestResult = "pass" | "fail" | "partial" | "inconclusive";

export type PriType = "fixed" | "stagger" | "cw" | "xlet";

export type ElementType = "rf" | "pw" | "pri" | "scan";
export type ElementVariant = "typical" | "discrete" | "most_probable" | "extreme" | "intercept" | "analysis" | "other";

export interface User {
  id: string;
  username: string;
  role: Role;
  is_active: boolean;
  created_at: string;
  last_login_at: string | null;
  /** Their own settings: which optional features they see. */
  preferences: UserPreferences;
}

export interface UserPreferences {
  /** The ✦ chat button in the corner. */
  ai_chat: boolean;
  /** The chat is told which page you're on. */
  ai_chat_page: boolean;
  /** Explain / Summarise with AI on the ambiguity page. */
  ai_drafts: boolean;
}

export interface EmitterSummary {
  rf_min_mhz: number | null;
  rf_max_mhz: number | null;
  pw_min_us: number | null;
  pw_max_us: number | null;
  pri_min_us: number | null;
  pri_max_us: number | null;
  /** Same extremes, computed from each contributing Mode Line's engineered
   * (raw +/- delta) range instead of its raw range — differs from the plain
   * fields above whenever any contributing Mode has a delta set. */
  engineered_rf_min_mhz: number | null;
  engineered_rf_max_mhz: number | null;
  engineered_pw_min_us: number | null;
  engineered_pw_max_us: number | null;
  engineered_pri_min_us: number | null;
  engineered_pri_max_us: number | null;
  /** A Fixed line's jitter widened by its delta (never below 0). */
  engineered_jitter_min_us?: number | null;
  engineered_jitter_max_us?: number | null;
  scan_min: number | null;
  scan_max: number | null;
  mode_count: number;
  /** SIM Test Lines, and how many were correct in the latest run that included them. */
  sim_lines: number;
  sim_lines_correct: number;
  /** Lines whose latest result no longer counts: a Mode it involved was deleted since. */
  sim_lines_outdated: number;
}

export interface EmitterNote {
  id: string;
  author_id: string | null;
  author_username: string | null;
  body: string;
  /** The document it was imported from (a general comment in an import file). */
  imported_from?: string | null;
  created_at: string;
}

export interface SourceNote {
  id: string;
  author_id: string | null;
  author_username: string | null;
  body: string;
  /** What it's about, from an import's parameter comments: rf, pri, pw, scan or sequence. */
  parameter?: string | null;
  /** The document it was imported from. */
  imported_from?: string | null;
  created_at: string;
}

export interface MdfNote {
  id: string;
  author_id: string | null;
  author_username: string | null;
  body: string;
  created_at: string;
}

/** Same shape as an MDF's analyst note. */
export type PlatformNote = MdfNote;

export interface Emitter {
  id: string;
  name: string;
  designation: string | null;
  /** How long its beam lights up a Platform each scan (ms) — for the dwell
   * planner only. Null: worked out from the planner's beamwidth setting. */
  illumination_time_ms?: number | null;
  description: string | null;
  status: EmitterStatus;
  /** Set from the required note when moving Operational -> Needs rework;
   * cleared on any transition away from Needs rework. */
  rework_note: string | null;
  is_deleted: boolean;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
  /** Whole-Emitter edit lock — see useEmitterCheckoutState. */
  checked_out_by_id: string | null;
  checked_out_by_username: string | null;
  checked_out_at: string | null;
  /** Who's responsible for this Emitter — not part of its saved versions. */
  assignee_id: string | null;
  assignee_username: string | null;
  /** What kind of emitter it is (an Admin-kept function code), for threat priorities. */
  function_code_id: string | null;
  forked_from_emitter_id: string | null;
  forked_from_version_id: string | null;
  forked_at_version_number: number | null;
  summary: EmitterSummary;
  /** Headline validation state — the most recent Test Record that assessed
   * this Emitter's Test Lines (simulated-signal intercept correctness).
   * Null until at least one Test Line has been logged against. */
  last_validated_at: string | null;
  last_validated_result: TestResult | null;
  last_validated_test_record_id: string | null;
  /** Its latest test run of any kind, and the SIM created date of its latest simulation run. */
  last_tested_at: string | null;
  last_tested_test_record_id: string | null;
  sim_created_date: string | null;
  /** The Platforms it's pinned on, by name. */
  platforms: { id: string; name: string; pinned_version_number?: number | null }[];
}

export interface EwGroup {
  id: string;
  emitter_id: string;
  name: string;
  scan_min: number | null;
  scan_max: number | null;
  scan_delta: number | null;
  engineered_scan_min: number | null;
  engineered_scan_max: number | null;
  threat_priority: number | null;
  /** Seconds — descriptive/reference value only, no automated behavior. */
  ageout: number | null;
  /** Effective radiated power, dBm (min–max) — analysis only, never exported. */
  erp_min_dbm?: number | null;
  erp_max_dbm?: number | null;
  sort_order: number;
  modes_count: number;
  created_at: string;
  updated_at: string;
}

export interface Source {
  id: string;
  emitter_id: string;
  name: string;
  description: string | null;
  rf_legacy_term: string | null;
  pri_legacy_term: string | null;
  source_type: string | null;
  source_date: string;
  import_batch_id: string | null;
  group_id: string | null;
  /** Set when this Source stands for an Intercept. */
  intercept_id: string | null;
  intercept_name: string | null;
  created_at: string;
  updated_at: string;
}

export interface SourceGroup {
  id: string;
  name: string;
  description: string | null;
  created_at: string;
  updated_at: string;
  source_count: number;
  last_updated_source_date: string | null;
  last_edited_at: string | null;
  rf_min_mhz: number | null;
  rf_max_mhz: number | null;
  pw_min_us: number | null;
  pw_max_us: number | null;
  pri_min_us: number | null;
  pri_max_us: number | null;
  pri_stagger_count: number;
}

export interface ModeLineFields {
  rf_min_mhz: number;
  rf_max_mhz: number;
  pw_min_us: number;
  pw_max_us: number;
  /** Set per parameter, not per Mode — required. An instant PATCH like the
   * rest of the line, gated only by the Emitter's checkout lock. */
  rf_range_matching: boolean;
  pw_range_matching: boolean;
  pri_range_matching: boolean;
  rf_delta?: number | null;
  pw_delta?: number | null;
  pri_delta?: number | null;
  pri_min_us?: number | null;
  pri_max_us?: number | null;
  jitter_min_us?: number | null;
  jitter_max_us?: number | null;
  /** Fixed only: ± on the jitter range (null — none). */
  jitter_delta?: number | null;
  pri_stagger_values_us?: number[] | null;
  frame_time_delta_us?: number | null;
  /** Stagger only — a frame time written in by hand, overriding the sum of
   * the stagger values. Null means "use the sum". Cut to 3 decimals. */
  explicit_frame_time_us?: number | null;
  type_data?: Record<string, unknown> | null;
}

export interface ModeLine extends ModeLineFields {
  id: string;
  mode_id: string;
  dsl_text: string | null;
  created_at: string;
  engineered_rf_min_mhz: number | null;
  engineered_rf_max_mhz: number | null;
  engineered_pw_min_us: number | null;
  engineered_pw_max_us: number | null;
  engineered_pri_min_us: number | null;
  engineered_pri_max_us: number | null;
  /** A Fixed line's jitter widened by its delta (never below 0). */
  engineered_jitter_min_us?: number | null;
  engineered_jitter_max_us?: number | null;
  frame_time_us: number | null;
  engineered_frame_time_min_us: number | null;
  engineered_frame_time_max_us: number | null;
}

export interface TestRecordBrief {
  id: string;
  title: string;
  test_type: TestType;
  result: TestResult;
  test_date: string;
}

export interface InterceptEntryFields {
  rf_min_mhz?: number | null;
  rf_max_mhz?: number | null;
  rf_mean_mhz: number;
  pw_min_us?: number | null;
  pw_max_us?: number | null;
  /** Null for a CW entry — no pulses. */
  pw_mean_us: number | null;
  /** Literal PRI mean when pri_type is fixed; the stagger frame-time mean
   * (same field, contextual meaning) when pri_type is stagger. Null for CW. */
  pri_min_us?: number | null;
  pri_max_us?: number | null;
  pri_mean_us: number | null;
  /** Fixed only — a single flat mean, not a min/max jitter bound. */
  jitter_mean_us?: number | null;
  /** Stagger only (ordered). */
  stagger_values?: number[] | null;
  notes?: string | null;
  /** What the analyst thinks this group of reports is ("Search, mode 2?"). */
  hypothesis?: string | null;
  /** What an imported entry was built from — absent on entries typed in by
   * hand. Times are mission times as written in the file (UTC). */
  first_seen_at?: string | null;
  last_seen_at?: string | null;
  report_count?: number | null;
  tracks?: string[] | null;
  source_file?: string | null;
}

export interface InterceptEntry extends InterceptEntryFields {
  id: string;
  intercept_id: string;
  pri_type: PriType;
  created_at: string;
  /** Modes this entry was used to derive — traceability in the entry ->
   * Mode direction. */
  derived_mode_ids: string[];
  /** Left out of coverage: kept, but never flagged as not covered. */
  left_out?: boolean;
}

export interface InterceptEntryBrief {
  id: string;
  intercept_id: string;
  pri_type: PriType;
  created_at: string;
  rf_mean_mhz: number;
  pw_mean_us: number | null;
  pri_mean_us: number | null;
  /** The Intercept the entry belongs to. */
  intercept_name: string | null;
}

export interface InterceptNote {
  id: string;
  author_id: string | null;
  author_username: string | null;
  body: string;
  created_at: string;
}

export interface Intercept {
  id: string;
  emitter_id: string;
  name: string;
  description: string | null;
  /** When the signal was recorded (YYYY-MM-DD) — created_at is only when it
   * was logged here. Null on Intercepts logged before this existed. */
  intercepted_on: string | null;
  /** Who/what recorded it, free text (e.g. "P-8A / ESM suite"). */
  collected_by: string | null;
  created_at: string;
  updated_at: string;
  entry_count: number;
  /** Reports kept from imported files — what the entries can be regrouped from. */
  report_count: number;
  /** Bumped whenever which report is in which entry changes. */
  grouping_version: number;
  /** The Source made from it with "Turn into Source", if any. */
  source_id: string | null;
  source_name: string | null;
  /** The Intercept's own Notes — one long free text, apart from the comment feed. */
  analysis_notes: string | null;
  /** The whole recording it was snipped from, if any (null once that recording is deleted). */
  recording_id: string | null;
  recording_name: string | null;
  /** The filters it was snipped with (see RecordingFilters). */
  snip: Record<string, unknown> | null;
}

/** One report kept from an imported file. */
export interface InterceptReport {
  id: string;
  /** The entry it's in, or null when it's in none. */
  entry_id: string | null;
  source_file: string | null;
  file_line: number;
  mission_time: string | null;
  track: string | null;
  mode_track: string | null;
  power: number | null;
  designation: string | null;
  mode_name: string | null;
  ambiguity_count: number | null;
  pri_type: PriType;
  rf_mhz: number;
  pri_us: number | null;
  pw_us: number | null;
  jitter_us: number | null;
  stagger_us: number[] | null;
}

export interface Mode {
  id: string;
  ew_group_id: string;
  /** The first of source_ids. */
  source_id: string;
  /** Every Source the Mode comes from (one or more), in order, with their names. */
  source_ids: string[];
  source_names: string[];
  name: string;
  pri_type: PriType;
  notes: string | null;
  sort_order: number;
  /** 0–100, default 100 — written to the PRS export's ConfirmationQuality. */
  confirmation_quality: number;
  /** 1 or more, default 2 — written to the PRS export's ConfirmationQuantity. */
  confirmation_quantity: number;
  /** Its own scan (one of its Emitter's), ahead of its operational mode's — for the dwell planner only. */
  scan_id?: string | null;
  /** Sent in pulse groups: this many pulses, then off this long (ms) — for the dwell planner only. */
  group_pulses?: number | null;
  group_off_ms?: number | null;
  /** How its signal behaves beyond its ranges (RF, PRI, PW, inside a pulse, polarisation) — analysis only, never exported. */
  signal?: ModeSignal | null;
  /** The radar's operational mode it's transmitted in (one of its Emitter's): the first of operational_mode_ids. */
  operational_mode_id?: string | null;
  /** Every operational mode it's transmitted in, in order (it can be in several). */
  operational_mode_ids?: string[];
  generation_batch_id: string | null;
  created_at: string;
  updated_at: string;
  line: ModeLine | null;
  /** Computed on read from test history — see backend mode_test_status_service. */
  last_tested_at: string | null;
  last_test_result: TestResult | null;
  last_test_record_id: string | null;
  /** "Last seen": runs it was seen in (reported for a SIM line, or rated
   * in an intercept run), by outcome. */
  seen_counts?: Record<string, number>;
  /** Test Record(s) whose findings explain this Mode's values (empty for a
   * Mode that came from a Source instead). Computed on read; only populated
   * on list endpoints — see backend mode_test_status_service. */
  derived_from_test_records: TestRecordBrief[];
  /** Intercept Entry/Entries this Mode's values were pre-filled from (empty
   * for a Mode that came from a Source or a test instead). Computed on read;
   * only populated on list endpoints. */
  derived_from_intercepts: InterceptEntryBrief[];
}

export interface ModeGenerationBatch {
  id: string;
  ew_group_id: string;
  source_id: string;
  name_prefix: string;
  created_at: string;
  mode_count: number;
}

export interface ModeElement {
  id: string;
  source_id: string;
  element_type: ElementType;
  variant: ElementVariant | null;
  value_min: number | null;
  value_max: number | null;
  stagger_values: number[] | null;
  jitter_min: number | null;
  jitter_max: number | null;
  delta: number | null;
  details: string | null;
  engineered_min: number | null;
  engineered_max: number | null;
  frametime_us: number | null;
  engineered_frame_time_min_us: number | null;
  engineered_frame_time_max_us: number | null;
  label: string | null;
  sort_order: number;
}

export interface ParameterSequenceStep {
  order: number;
  rf_mhz?: number | null;
  pw_us?: number | null;
  pri_us?: number | null;
  scan_value?: number | null;
  dwell_s?: number | null;
  /** A range instead of the single value above — kept by a JSON import of a
   * sequence that mixes parameter types. */
  rf_min_mhz?: number | null;
  rf_max_mhz?: number | null;
  pw_min_us?: number | null;
  pw_max_us?: number | null;
  pri_min_us?: number | null;
  pri_max_us?: number | null;
}

export interface ParameterSequence {
  id: string;
  source_id: string;
  label: string | null;
  variant: ElementVariant | null;
  steps: ParameterSequenceStep[];
  sort_order: number;
  created_at: string;
  /** Symmetric +/- tolerance margin applied to whichever of a selected
   * step's rf_mhz/pw_us/pri_us gets used in Cartesian Product — not
   * applicable to a PRI-only sequence (every step sets only pri_us). */
  rf_delta: number | null;
  pw_delta: number | null;
  pri_delta: number | null;
  /** A stagger (its PRI steps are one train) or a dwell & switch (each step a
   * Fixed Mode); null until someone sets it — then `guessed_kind` stands in. */
  kind: SequenceKind | null;
  guessed_kind: SequenceKind;
}

export type SequenceKind = "stagger" | "dwell_switch";
export const SEQUENCE_KIND_LABEL: Record<SequenceKind, string> = { stagger: "Stagger", dwell_switch: "Dwell & switch" };

export interface SequenceStepSelection {
  sequence_id: string;
  order: number;
}

export interface CartesianProductInput {
  ew_group_id: string;
  rf_element_ids: string[];
  pw_element_ids: string[];
  pri_element_ids: string[];
  sequence_steps?: SequenceStepSelection[];
  name_prefix: string;
  batch_note?: string | null;
  /** Per-element delta override for this run only — keyed by element id,
   * takes precedence over that element's own stored delta. */
  rf_delta_overrides?: Record<string, number>;
  pw_delta_overrides?: Record<string, number>;
  pri_delta_overrides?: Record<string, number>;
  /** Applied uniformly to every Mode Line this run generates. */
  rf_range_matching?: boolean;
  pw_range_matching?: boolean;
  pri_range_matching?: boolean;
}

export type AuditAction =
  | "create"
  | "update"
  | "delete"
  | "restore"
  | "status_change"
  | "commit"
  | "login"
  | "login_failed"
  | "logout"
  | "checkout"
  | "checkin"
  | "discard"
  | "revert"
  | "fork"
  | "download";

export interface AuditLogEntry {
  id: string;
  actor_id: string | null;
  actor_username: string | null;
  action: AuditAction;
  entity_type: string;
  entity_id: string | null;
  summary: string;
  changes: Record<string, unknown> | null;
  created_at: string;
}

export interface AuditGroupCount {
  entity_type: string;
  count: number;
}

export interface AuditActionCount {
  action: AuditAction;
  count: number;
}

export interface AuditEntitySearchResult {
  entity_type: string;
  entity_id: string;
  name: string;
}

export interface ApiError {
  detail: string | { msg: string }[];
}
