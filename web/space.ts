import { minute } from "./feeds.ts";

// What the space weather panel says. None of it reaches the propagation model.
const hour = 60 * minute;
const day = 24 * hour;

export type KpRow = { from: number; to: number; kp: number; observed: string };
export function kpRows(text: string): KpRow[] {
  const rows: { time_tag: string; kp: number; observed: string; minutes?: number }[] =
    JSON.parse(text);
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
// Hp30 comes first in the series and stands in until NOAA has measured the three hours.
export const kpAt = (rows: KpRow[], time: number) =>
  rows.find(({ from, to }) => from <= time && time < to);
const official = (row: KpRow) => row.observed === "observed";
const forecast = (row: KpRow) => !official(row) && row.observed !== "Hp30";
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
  if (last.length < 8 || last[0].from < time - 32 * hour) return;
  return Math.round(last.reduce((sum, { kp }) => sum + ap[thirds(kp)], 0) / 8);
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

export type Flux = {
  measured: { time: number; flux: number }[];
  // One value per UTC day, from the day after the last measurement.
  forecast: { time: number; flux: number; issued: number }[];
};
export function fluxOutlook(text: string): Flux {
  type Rows = [number, number][];
  const {
    measured = [],
    near,
    far,
  }: Partial<Record<"near" | "far", { issued: number; rows: Rows }>> & {
    measured?: Rows;
  } = JSON.parse(text);
  const days = new Map<number, Flux["forecast"][number]>();
  // The 3-day prediction is newer and closer than the 27-day outlook and replaces its days.
  for (const source of [far, near])
    for (const [time, flux] of source?.rows ?? [])
      days.set(time, { time, flux, issued: source?.issued ?? 0 });
  const last = measured.at(-1)?.[0] ?? 0;
  return {
    measured: measured.map(([time, flux]) => ({ time, flux })),
    forecast: [...days.values()].filter(({ time }) => time > last).sort((a, b) => a.time - b.time),
  };
}
const predicted = (flux: Flux, time: number) =>
  flux.forecast.find((row) => row.time <= time && time < row.time + day);
export function fluxAt(flux: Flux | undefined, time: number, now: number) {
  const ahead = time > now && flux && predicted(flux, time);
  if (ahead) return { time: ahead.time, flux: ahead.flux, measured: false };
  const row = flux?.measured.filter((row) => row.time <= time).at(-1);
  // The next noon value can take more than a day to arrive. Three days mean that it did not.
  if (row && time - row.time <= 3 * day) return { ...row, measured: true };
}

export const date = (time: number) =>
  new Date(time).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
export const stamp = (time: number) =>
  `${date(time)} ${new Date(time).toISOString().slice(11, 16)} UTC`;
// A minute's grace: the page's "now" trails the clock.
export const isPast = (time: number, now: number) => time < now - 10 * minute;

function trend(flux: Flux, time: number, now: number) {
  const present = fluxAt(flux, time, now);
  if (!present) return;
  const notable = (a: number, b: number) => Math.abs(b - a) >= 0.1 * a;
  const next = isPast(time, now) ? undefined : predicted(flux, time + 2 * day);
  // Comparing two issues would show their difference, not a trend.
  const newest = Math.max(...flux.forecast.map(({ issued }) => issued));
  if (next?.issued === newest && notable(present.flux, next.flux)) {
    const verb = next.flux > present.flux ? "rise" : "fall";
    return `Solar flux is expected to ${verb} from ${present.flux} to ${next.flux} by ${date(next.time)}.`;
  }
  if (!present.measured) return;
  const before = flux.measured.find((row) => Math.abs(present.time - row.time - 3 * day) < day / 2);
  if (before && notable(before.flux, present.flux)) {
    const verb = present.flux > before.flux ? "risen" : "fallen";
    return `Solar flux has ${verb} from ${before.flux} to ${present.flux} since ${date(before.time)}.`;
  }
}

type Conditions = {
  time: number;
  now: number;
  kp?: KpRow[];
  flux?: Flux;
  // NOAA's reason for D-RAP absorption (see status() in feeds.ts).
  absorption?: string;
};
// Plain sentences, the most urgent first. Nothing is said about data that are missing, except Kp.
export function summary({ time, now, kp = [], flux, absorption = "" }: Conditions) {
  const past = isPast(time, now);
  const found = kpAt(kp, time);
  // For a past moment only a measurement counts.
  const row = found && past && forecast(found) ? undefined : found;
  const lines = [absorbed(absorption), present(row, time, now, past)];
  const next = past ? undefined : coming(kp, row, time, now);
  const last = row && scale(row.kp) ? undefined : aftermath(kp, time, now);
  if (next) lines.push(next);
  else if (last) {
    const word = row && condition(row);
    // A full stop would hide that the two belong together.
    if (word === "Quiet" || word === "Unsettled")
      lines.push(`${lines.pop()?.slice(0, -1)}, ${word === "Quiet" ? "but" : "and"} the ${last}`);
    else lines.push(`The ${last}`);
  }
  if (flux) lines.push(trend(flux, time, now));
  return lines.filter((line) => line !== undefined).slice(0, 3);
}

function absorbed(reason: string) {
  const flare = /strong flare/i.test(reason)
    ? "A strong solar flare may black out daylight paths."
    : /flare/i.test(reason)
      ? "Solar flare absorption weakens daylight paths, the lower bands most."
      : "";
  const proton = /held/.test(reason)
    ? "The proton event may still absorb signals near the poles."
    : /proton/i.test(reason)
      ? "A proton event is absorbing signals near the poles."
      : "";
  return [flare, proton].filter(Boolean).join(" ") || undefined;
}

function present(row: KpRow | undefined, time: number, now: number, past: boolean) {
  if (!row)
    return past
      ? "No measured geomagnetic data for this time."
      : time > now
        ? "No geomagnetic forecast for this time."
        : "No current geomagnetic data.";
  const word = condition(row);
  const ahead = forecast(row) || time > now;
  const is = ahead ? "is expected to be" : "is";
  const harm = "may disturb paths, most of all near the poles.";
  if (word === "High") return `Geomagnetic activity ${is} high and ${harm}`;
  if (scale(row.kp)) {
    // NOAA's scale calls HF sporadic at G4 and impossible in many areas at G5.
    const reach =
      scale(row.kp) >= 4 ? "may disrupt HF paths in many areas, not only near the poles." : harm;
    return ahead ? `NOAA expects a ${word} at this time. It ${reach}` : `A ${word} ${reach}`;
  }
  if (word === "Active")
    return `Elevated geomagnetic activity ${ahead ? "is expected and " : ""}may degrade polar paths.`;
  return `Geomagnetic activity ${is} ${word.toLowerCase()}.`;
}

// Storms that NOAA expects within a day, if they are worse than the present.
function coming(rows: KpRow[], row: KpRow | undefined, time: number, now: number) {
  const level = row && row.observed !== "Hp30" ? scale(row.kp) : 0;
  const storms = rows
    .filter((r) => forecast(r) && scale(r.kp) > level && r.to > time && r.from <= time + day)
    .sort((a, b) => a.from - b.from);
  const [first] = storms;
  if (!first) return;
  const top = Math.max(...storms.map(({ kp }) => scale(kp)));
  // Hp30 can be low in an interval for which NOAA still expects a storm.
  const begun = first.from <= time;
  if (scale(first.kp) < top) {
    if (!begun) return `NOAA expects storms up to G${top} from ${stamp(first.from)}.`;
    const worst = storms.find(({ kp }) => scale(kp) === top);
    return `NOAA expects a G${top} storm from ${stamp(worst?.from ?? first.from)}.`;
  }
  if (!begun) return `NOAA expects a G${top} storm from ${stamp(first.from)}.`;
  if (first.observed === "warning" && time <= now)
    return `A NOAA G${top} storm warning is in force.`;
  return `NOAA expects a G${top} storm before ${stamp(first.to)}.`;
}

// The strongest storm of the last three days, or of the last day for G1. These limits only decide
// how long it is mentioned. "Until" because the next interval may not have been measured yet.
function aftermath(rows: KpRow[], time: number, now: number) {
  const [last] = storms(rows, Math.min(time, now))
    .filter(({ to, level }) => time - to <= (level > 1 ? 3 : 1) * day)
    .sort((a, b) => b.level - a.level || b.to - a.to);
  return (
    last && `G${last.level} storm measured until ${stamp(last.to)} may still affect some paths.`
  );
}
