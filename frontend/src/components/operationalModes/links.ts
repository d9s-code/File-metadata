/** A Mode's operational modes and an operational mode's scans, as lists: a
 * Mode can be in several operational modes, an operational mode can use
 * several scans. The single operational_mode_id / scan_id is the first of
 * each; something saved before the lists has only that. */
import type { OperationalMode } from "../../api/operationalModes";
import type { Mode } from "../../types/domain";

/** Every operational mode a Mode is in, in order. */
export function opsOf(m: Pick<Mode, "operational_mode_id" | "operational_mode_ids">): string[] {
  if (m.operational_mode_ids?.length) return m.operational_mode_ids;
  return m.operational_mode_id ? [m.operational_mode_id] : [];
}

/** Every scan an operational mode uses itself, in order. */
export function scansOf(o: Pick<OperationalMode, "scan_id" | "scan_ids">): string[] {
  if (o.scan_ids?.length) return o.scan_ids;
  return o.scan_id ? [o.scan_id] : [];
}
