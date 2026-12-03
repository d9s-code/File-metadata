import type { RfBehaviour } from "../components/signal/signal";
import type { TimelineStep } from "../components/pulses/pulseTrain";
import type { EmitterScan } from "./scans";
import { api } from "./client";
/** As the PRS XML writes them. */
export type Hostility = "UNKNOWN" | "FRIEND" | "HOSTILE" | "NEUTRAL";
export type Base = "SEA" | "GROUND" | "SUBSURFACE" | "UNKNOWN" | "AIR";
export type SpeedUnit = "kmh" | "knots";

export interface Platform {
  id: string;
  name: string;
  description: string | null;
  /** Its own status (a key of the Platform statuses Admins set up). */
  status: string;
  /** The PRS XML's Hostility and Base, as written there. */
  hostility: Hostility;
  base: Base;
  /** Its speed, a range in speed_unit; either end may be unset. The PRS XML's Speed. */
  speed_min: number | null;
  speed_max: number | null;
  speed_unit: SpeedUnit;
  is_deleted: boolean;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
  /** On the list only. */
  summary?: PlatformSummary;
}

/** What the Platforms list shows about one Platform. */
export interface PlatformSummary {
  emitter_count: number;
  /** Live statuses of the pinned Emitters, and the worst of them. */
  status_counts: Record<string, number>;
  worst_status: string | null;
  /** How far the pinned Emitters are towards Operational, on average, as a
   * percent (In progress 0, Testing 33, Partially operational 67,
   * Operational 100, Needs rework 0); null without Emitters. */
  emitter_progress?: number | null;
  outdated_pins: number;
  /** Modes in the pinned Emitter versions. */
  mode_count: number;
  mdf_count: number;
  latest_version_number: number | null;
  /** "3", or "3.1" for a minor version. */
  latest_version_label?: string | null;
  latest_version_at: string | null;
  /** From the latest finished ambiguity check; null when never checked. */
  ambiguity_checked_at: string | null;
  ambiguous_emitters: number | null;
  open_ambiguities: number | null;
}

export interface PlatformLink {
  id: string;
  platform_id: string;
  emitter_id: string;
  emitter_version_id: string;
  added_at: string;
  /** The pinned version's number and the Emitter's latest saved one; the pin is outdated when latest > pinned. */
  pinned_version_number?: number | null;
  latest_version_number?: number | null;
  latest_version_id?: string | null;
  /** The pinned version's frequency range, deltas applied. */
  rf_min_mhz?: number | null;
  rf_max_mhz?: number | null;
  /** The pinned version's Mode names — for a test's mix-ups. */
  pinned_mode_names?: string[];
}

/** True when the Emitter has a newer saved version than the one pinned. */
export function isOutdatedPin(link: PlatformLink): boolean {
  return (
    link.pinned_version_number != null &&
    link.latest_version_number != null &&
    link.latest_version_number > link.pinned_version_number
  );
}

export interface PlatformCreateInput {
  name: string;
  description?: string;
  hostility?: Hostility;
  base?: Base;
  speed_min?: number | null;
  speed_max?: number | null;
  speed_unit?: SpeedUnit;
}

/** An Emitter as offered for pinning. */
export interface PinCandidate {
  emitter_id: string;
  name: string;
  designation: string | null;
  status: string;
  /** Null: never saved, so it can't be pinned yet. */
  latest_version_number: number | null;
  /** The version this Platform pins, if it does. */
  pinned_version_number: number | null;
}

export const platformsApi = {
  list: (includeDeleted = false) =>
    api.get<Platform[]>(`/platforms${includeDeleted ? "?include_deleted=true" : ""}`),
  get: (id: string) => api.get<Platform>(`/platforms/${id}`),
  create: (input: PlatformCreateInput) => api.post<Platform>("/platforms", input),
  update: (id: string, input: Partial<PlatformCreateInput>) => api.patch<Platform>(`/platforms/${id}`, input),
  delete: (id: string, hard = false) => api.delete<void>(`/platforms/${id}${hard ? "?hard=true" : ""}`),
  restore: (id: string) => api.post<Platform>(`/platforms/${id}/restore`),
  transitionStatus: (id: string, newStatus: string, note?: string, confirmUnmet = false) =>
    api.post<Platform>(`/platforms/${id}/status`, { new_status: newStatus, note, confirm_unmet: confirmUnmet }),

  listLinks: (platformId: string) => api.get<PlatformLink[]>(`/platforms/${platformId}/links`),
  /** Without a version: the Emitter's latest saved one. */
  pinEmitter: (platformId: string, emitterId: string, emitterVersionId?: string) =>
    api.post<PlatformLink>(`/platforms/${platformId}/links`, {
      emitter_id: emitterId,
      emitter_version_id: emitterVersionId ?? null,
    }),
  pinCandidates: (platformId: string) => api.get<PinCandidate[]>(`/platforms/${platformId}/pin-candidates`),
  repinLatest: (platformId: string) => api.post<PlatformLink[]>(`/platforms/${platformId}/links/repin-latest`, {}),
  unpinEmitter: (platformId: string, emitterId: string) =>
    api.delete<void>(`/platforms/${platformId}/links/${emitterId}`),
  exportXml: (platformId: string) =>
    api.post<Blob>(`/platforms/${platformId}/export/xml`, {}),
  exportPrs: (platformId: string, versionNumber: number) =>
    api.get<Blob>(`/platforms/${platformId}/versions/${versionNumber}/export/prs`),
};

/** One Mode's ranges as of a pinned Emitter version: raw and engineered (± delta). */
export interface CoverageMode {
  /** The Mode's id (missing only on very old snapshots). */
  id?: string | null;
  name: string;
  /** Merged with the Emitter's other Modes that share it: the planner plays them as one Mode across their RF ranges. */
  merge_group_id?: string | null;
  pri_type: string;
  rf: [number, number];
  rf_raw: [number, number];
  pri: [number, number] | null;
  pri_raw: [number, number] | null;
  pw: [number, number] | null;
  pw_raw: [number, number] | null;
  /** What the dwell planner needs of it (missing on an MDF version's old snapshot read). */
  planner?: {
    /** Longest gap between its pulses, µs: a Fixed PRI's longest with its jitter, a stagger's longest step. */
    longest_interval_us: number | null;
    stagger_steps: number;
    /** A stagger's longest frame time, µs. */
    frame_us: number | null;
    /** Its average gap between pulses, µs (an ESA dwell of N pulses lasts N × this). */
    mean_interval_us?: number | null;
    /** Its scan (pattern, values, beamwidths): its own, else its operational mode's (or the nearest above it); null: none. */
    scan?: Pick<EmitterScan, "id" | "name" | "pattern" | "params" | "beam_az_deg" | "beam_el_deg" | "illumination_ms" | "blanked_sectors"> | null;
    /** Where that scan comes from: the Mode's own, or an operational mode's. */
    scan_from?: "mode" | "operational" | null;
    /** When it's an operational mode's: which one it's set on. */
    scan_from_operational?: string | null;
    /** Every scan it can be in (the first is `scan`): its own, else each its operational modes give it. */
    scans?: {
      scan: NonNullable<NonNullable<CoverageMode["planner"]>["scan"]>;
      scan_from: "mode" | "operational";
      scan_from_operational: string | null;
      operational_mode: string | null;
    }[];
    /** Its EW Group's overall scan range, s (with the delta) — what's used without a scan. */
    scan_s: [number, number] | null;
    group_scan_s?: [number, number] | null;
    priority: number | null;
    confirmation_quantity: number | null;
    group_name: string | null;
    /** The radar's operational mode(s) it's transmitted in ("TRACK › Track 2"; several joined by "; "). */
    operational_mode?: string | null;
    operational_modes?: string[];
    /** How its RF behaves (agile, hopping, swept, several at once); null: fixed. */
    rf_behaviour?: RfBehaviour | null;
    /** Its gaps between pulses, µs, as the planner counts them (a Fixed PRI's longest; a stagger's steps). */
    steps_us?: number[];
    /** Sent in pulse groups: this many pulses, then off this long (ms). */
    group_pulses?: number | null;
    group_off_ms?: number | null;
    /** Its operational mode's on/off periods, s [on, off], and which one they're set on. */
    on_off_s?: [number, number] | null;
    on_off_from?: string | null;
    /** The timeline it's sent in, when an operational mode sequences it. */
    timeline?: { operational_mode: string; steps: TimelineStep[] } | null;
  };
}

/** What one pinned Emitter version covers. */
export interface EmitterCoverage {
  emitter_id: string;
  emitter_name: string;
  designation: string | null;
  version_number: number;
  /** For the dwell planner: how long its beam lights up a Platform each scan, ms, where set. */
  illumination_time_ms?: number | null;
  /** Its beamwidth (azimuth, °): the narrowest of its scans', where any has one. */
  beam_az_deg?: number | null;
  modes: CoverageMode[];
  /** On an MDF's coverage: the Emitter's status now and its latest saved version. */
  status?: string | null;
  latest_version_number?: number | null;
}

export const platformCoverageApi = {
  get: (platformId: string) => api.get<EmitterCoverage[]>(`/platforms/${platformId}/coverage`),
};

/** A Platform version pinned on an MDF, with what its Emitters cover. */
export interface PlatformCoverage {
  platform_id: string;
  platform_name: string;
  version_number: number;
  version_label?: string;
  emitters: EmitterCoverage[];
}

export const mdfCoverageApi = {
  get: (mdfId: string) => api.get<PlatformCoverage[]>(`/mdfs/${mdfId}/coverage`),
};
