import type { ChatLink } from "./ai";
import { api } from "./client";

/** One section of an Emitter's synopsis, as it stands — the AI's, or an analyst's edit of it. */
export interface SynopsisSection {
  key: string;
  title: string;
  text: string;
  /** What the AI wrote, when an analyst has edited it since — and what in it is in nothing the AI read. */
  written_text: string | null;
  written_flagged: string[];
  /** Numbers in the AI's text that aren't in anything it read. */
  flagged: string[];
  links: ChatLink[];
  edited_by_name: string | null;
  edited_at: string | null;
  /** A rewrite kept the analyst's version and wrote a new one of its own, not looked at yet. */
  new_ai_version: boolean;
}

export interface SynopsisProgress {
  step: number;
  total: number;
  label: string;
}

export interface SynopsisMeta {
  model: string | null;
  seconds: number;
  calls: number;
  read_in: number;
  condensed: boolean;
}

/** The AI's synopsis of an Emitter. App-only: not in the Emitter's versions or export. */
export interface Synopsis {
  emitter_id: string;
  status: "none" | "running" | "done" | "failed";
  progress: SynopsisProgress | null;
  error: string | null;
  sections: SynopsisSection[];
  /** What it read: sources, values, sequences, source_notes, emitter_notes, operational_modes, modes, corrections. */
  read_counts: Record<string, number> | null;
  /** What changed since it was written ("Sources", "corrections" …). */
  changed_since: string[];
  meta: SynopsisMeta | null;
  written_at: string | null;
  written_by_name: string | null;
  /** The one before the last rewrite, to go back to. */
  previous_written_at: string | null;
  ai_enabled: boolean;
}

const base = (emitterId: string) => `/emitters/${emitterId}/synopsis`;

export const synopsisApi = {
  get: (emitterId: string) => api.get<Synopsis>(base(emitterId)),
  write: (emitterId: string) => api.post<Synopsis>(`${base(emitterId)}/write`),
  edit: (emitterId: string, key: string, text: string) => api.patch<Synopsis>(`${base(emitterId)}/sections/${key}`, { text }),
  revert: (emitterId: string, key: string) => api.post<Synopsis>(`${base(emitterId)}/sections/${key}/revert`),
  keep: (emitterId: string, key: string) => api.post<Synopsis>(`${base(emitterId)}/sections/${key}/keep`),
  restore: (emitterId: string) => api.post<Synopsis>(`${base(emitterId)}/restore`),
};
