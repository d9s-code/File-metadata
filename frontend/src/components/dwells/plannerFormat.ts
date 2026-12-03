/** How the planner writes times, shares and frequencies. */
import { num } from "./DwellChart";

/** "12.5 ms", "1.25 s", "—" for none or never. */
export const ms = (v: number | null) => {
  if (v == null || !Number.isFinite(v)) return "—";
  if (v < 1000) return `${num(Math.round(v * 10) / 10)} ms`;
  const sec = v / 1000;
  return `${num(sec >= 10 ? Math.round(sec * 10) / 10 : Math.round(sec * 100) / 100)} s`;
};
export const pct = (v: number) => `${Math.round(v * 100)}%`;
export const mhz = (r: [number, number]) => (r[1] - r[0] < 1e-9 ? `${num(r[0])} MHz` : `${num(r[0])}–${num(r[1])} MHz`);
/** "10 s", "1 min", "1.5 min". */
export const durText = (sec: number) => (sec >= 60 ? `${num(sec / 60)} min` : `${num(sec)} s`);
/** A POI's colour: good, warn, bad. */
export const tone = (v: number) => (v >= 0.9 ? "good" : v >= 0.5 ? "warn" : "bad");
/** The time allowed's steps, s: up to 5 minutes. */
export const HORIZONS = [1, 2, 5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240, 300];
