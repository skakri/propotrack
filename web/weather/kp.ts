import type { Kp } from "../../worker/kp.ts";
import { minute } from "../shared/time.ts";

export type KpRow = { from: number; to: number; kp: number; observed: string };
export function kpRows(text: string): KpRow[] {
  const rows: Kp[] = JSON.parse(text);
  return (
    rows
      .map(({ time_tag, kp, observed, minutes = 180 }) => {
        const from = Date.parse(time_tag.replace(/Z?$/, "Z"));
        return { from, to: from + minutes * minute, kp, observed };
      })
      .filter(({ from, kp }) => Number.isFinite(from) && Number.isFinite(kp) && kp >= 0)
      // Hp30 has no upper end.
      .map((row) => ({ ...row, kp: Math.min(9, row.kp) }))
  );
}
// Hp30 comes first in the series and stands in until NOAA has measured the three hours. The newest
// half hour lasts longer and may reach into measured ones.
export function kpAt(rows: KpRow[], time: number) {
  const fits = rows.filter(({ from, to }) => from <= time && time < to);
  return fits.find(({ observed }) => observed === "observed") ?? fits[0];
}
