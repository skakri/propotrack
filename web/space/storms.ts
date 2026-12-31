import { at } from "../shared/at.ts";
import { hour } from "../shared/time.ts";
import type { KpRow } from "../weather/kp.ts";

// What NOAA's and GFZ's Kp values mean.
const official = (row: KpRow) => row.observed === "observed";
export const isForecast = (row: KpRow) => !official(row) && row.observed !== "Hp30";
// Official three-hour values that were complete at that time.
export const measured = (rows: KpRow[], time: number) =>
  rows.filter((row) => official(row) && row.to <= time).sort((a, b) => a.from - b.from);

// Mean Hp30 of a finished three-hour interval. NOAA leaves the interval out until it has a Kp.
export function halfHours(rows: KpRow[], from: number) {
  const found = rows.filter(
    (row) => row.observed === "Hp30" && row.from >= from && row.from < from + 3 * hour,
  );
  if (found.length >= 4) return found.reduce((sum, { kp }) => sum + kp, 0) / found.length;
}

const thirds = (kp: number) => Math.round(kp * 3);
// NOAA's G level of a three-hour Kp. G1 is Kp 5, which starts at 5− (4.67). Only 9 itself is G5.
export const scale = (kp: number) =>
  [14, 17, 20, 23, 27].filter((start) => thirds(kp) >= start).length;
export function condition(row: Pick<KpRow, "kp" | "observed">) {
  const storm = scale(row.kp);
  // A half-hourly peak is no storm by NOAA's definition.
  if (storm) return row.observed === "Hp30" ? "High" : `G${storm} storm`;
  return thirds(row.kp) >= 11 ? "Active" : thirds(row.kp) >= 8 ? "Unsettled" : "Quiet";
}

const ap = [
  0, 2, 3, 4, 5, 6, 7, 9, 12, 15, 18, 22, 27, 32, 39, 48, 56, 67, 80, 94, 111, 132, 154, 179, 207,
  236, 300, 400,
];
// The planetary A index of the last eight measured intervals. At midnight it is that day's A.
export function aIndex(rows: KpRow[], time: number) {
  const last = measured(rows, time).slice(-8);
  if (last.length < 8 || at(last, 0).from < time - 32 * hour) return;
  return Math.round(last.reduce((sum, { kp }) => sum + at(ap, thirds(kp)), 0) / 8);
}

// The highest measured Kp of the last hours. NOAA lists an interval up to a few hours late, so two
// may be absent. With more missing nobody knows the peak.
export function peak(rows: KpRow[], time: number, hours: number) {
  const known = measured(rows, time).filter(({ to }) => to > time - hours * hour);
  if (known.length >= hours / 3 - 2) return Math.max(...known.map(({ kp }) => kp));
}

export type Storm = { from: number; to: number; level: number };
export function storms(rows: KpRow[], time: number): Storm[] {
  const found: Storm[] = [];
  for (const { from, to, kp } of measured(rows, time)) {
    const level = scale(kp);
    if (!level) continue;
    const last = found.at(-1);
    // A lull of up to six hours belongs to the same storm.
    if (last && from - last.to <= 6 * hour) {
      last.to = to;
      last.level = Math.max(last.level, level);
    } else found.push({ from, to, level });
  }
  return found;
}
