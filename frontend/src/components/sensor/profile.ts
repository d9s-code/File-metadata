/** What a sensor profile says — what the sensor can tell apart — each value with where it comes from. */

export type ProfileKey =
  | "pri_tol_us"
  | "pri_tol_pct"
  | "min_pulses"
  | "min_frames"
  | "max_positions"
  | "max_elements"
  | "window_ms"
  | "jitter_fixed_pct"
  | "rf_sep_mhz"
  | "pw_sep_us"
  | "rf_acc_mhz"
  | "pri_acc_us"
  | "pw_acc_us";

export type ValueSource = "documented" | "measured" | "estimate";

export interface ProfileValue {
  value: number | null;
  source: ValueSource;
  note?: string | null;
  /** The characterization test that measured it. */
  test_id?: string | null;
}

export type ProfileValues = Partial<Record<ProfileKey, ProfileValue>>;

export interface SensorProfile {
  id: string;
  name: string;
  description: string | null;
  is_default: boolean;
  values: ProfileValues;
  tests_count: number;
  created_at: string;
  updated_at: string;
}

export interface ProfileField {
  key: ProfileKey;
  label: string;
  unit: string;
  /** What it means, in a line. */
  hint: string;
  group: "PRI" | "Dwell & switch / stagger" | "RF and PW";
  integer?: boolean;
}

export const PROFILE_FIELDS: ProfileField[] = [
  { key: "pri_tol_us", label: "PRI tolerance", unit: "µs", group: "PRI", hint: "Two PRIs (stagger steps, dwell & switch elements) closer than this are read as one. Leave blank if it's relative." },
  { key: "pri_tol_pct", label: "PRI tolerance", unit: "%", group: "PRI", hint: "…or as a share of the PRI. Given both, the larger counts." },
  { key: "jitter_fixed_pct", label: "Jitter read as fixed below", unit: "%", group: "PRI", hint: "A PRI jittering less than this (± of its PRI) is reported as a fixed PRI." },
  { key: "min_pulses", label: "Pulses to accept a PRI", unit: "pulses", group: "Dwell & switch / stagger", integer: true, hint: "A dwell & switch element with fewer pulses is dropped." },
  { key: "min_frames", label: "Frames to accept a stagger", unit: "frames", group: "Dwell & switch / stagger", integer: true, hint: "Whole stagger frames it must see within its window." },
  { key: "max_positions", label: "Most stagger positions", unit: "", group: "Dwell & switch / stagger", integer: true, hint: "Positions per frame it still recovers." },
  { key: "max_elements", label: "Most dwell & switch elements", unit: "", group: "Dwell & switch / stagger", integer: true, hint: "Elements per cycle it still recovers." },
  { key: "window_ms", label: "Time window", unit: "ms", group: "Dwell & switch / stagger", hint: "How long it looks at pulses together; a longer cycle may come apart into several emitters." },
  { key: "rf_sep_mhz", label: "RF separation", unit: "MHz", group: "RF and PW", hint: "Two RFs of one emitter closer than this are read as one." },
  { key: "pw_sep_us", label: "PW separation", unit: "µs", group: "RF and PW", hint: "Two PWs of one emitter closer than this are read as one." },
  { key: "rf_acc_mhz", label: "RF accuracy (95%)", unit: "± MHz", group: "RF and PW", hint: "How far a reported RF can be from the truth: a Mode should allow this much." },
  { key: "pri_acc_us", label: "PRI accuracy (95%)", unit: "± µs", group: "PRI", hint: "How far a reported PRI can be from the truth." },
  { key: "pw_acc_us", label: "PW accuracy (95%)", unit: "± µs", group: "RF and PW", hint: "How far a reported PW can be from the truth." },
];

export const SOURCE_LABEL: Record<ValueSource, string> = { documented: "Documented", measured: "Measured", estimate: "Estimate" };

/** A profile value, when it has one. */
export function valueOf(values: ProfileValues | null | undefined, key: ProfileKey): number | null {
  const v = values?.[key]?.value;
  return v != null && Number.isFinite(v) ? v : null;
}
