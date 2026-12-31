import { date, day, hour, stamp } from "../shared/time.ts";
import type { KpRow } from "../weather/kp.ts";
import type { Flux } from "../weather/outlook.ts";
import { halfHours, measured, scale } from "./storms.ts";

export type Bar = {
  from: number;
  value: number | undefined;
  ahead?: boolean;
  storm?: boolean;
  title: string;
};

// Three days of Kp and the forecast. Nothing after `known` counts as measured.
export function kpBars(rows: KpRow[], known: number, past: boolean): Bar[] {
  const step = 3 * hour;
  const done = new Map(measured(rows, known).map((row) => [row.from, row]));
  const expected = past
    ? []
    : rows.filter(({ observed, to, from }) => observed !== "Hp30" && to - from === step);
  const ahead = new Map(expected.map((row) => [row.from, row]));
  const end = Math.max(Math.ceil(known / step) * step, ...expected.map(({ to }) => to));
  const bars: Bar[] = [];
  for (let from = Math.floor((known - 72 * hour) / step) * step; from < end; from += step) {
    const row = done.get(from) ?? ahead.get(from);
    const mean = !row && from + step <= known ? halfHours(rows, from) : undefined;
    if (mean !== undefined) {
      const title = `${stamp(from)}: Hp30 ${mean.toFixed(2)} on average, no Kp yet`;
      bars.push({ from, value: mean, title });
      continue;
    }
    const forecast = !done.has(from);
    const g = row && scale(row.kp);
    const value = row
      ? `Kp ${row.kp.toFixed(2)}${g ? ` (G${g})` : ""}${forecast ? " forecast" : ""}`
      : "no data";
    bars.push({
      from,
      value: row?.kp,
      ahead: forecast,
      storm: Boolean(g),
      title: `${stamp(from)}: ${value}`,
    });
  }
  return bars;
}

// Three weeks of solar flux and the forecast.
export function fluxBars(flux: Flux, known: number, past: boolean): Bar[] {
  const start = (time: number) => Math.floor(time / day) * day;
  const done = new Map(
    flux.measured.filter(({ time }) => time <= known).map((row) => [start(row.time), row.flux]),
  );
  const ahead = new Map(past ? [] : flux.forecast.map((row) => [row.time, row.flux]));
  const bars: Bar[] = [];
  for (
    let from = start(known) - 20 * day;
    from <= start(known) + (past ? 0 : 7) * day;
    from += day
  ) {
    const forecast = !done.has(from);
    const value = done.get(from) ?? ahead.get(from);
    const words = value === undefined ? "no data" : `${value}${forecast ? " forecast" : ""}`;
    bars.push({ from, value, ahead: forecast, title: `${date(from)}: ${words}` });
  }
  return bars;
}
