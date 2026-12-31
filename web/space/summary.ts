import { day, isPast, stamp } from "../shared/time.ts";
import { type KpRow, kpAt } from "../weather/kp.ts";
import type { Flux } from "../weather/outlook.ts";
import { trend } from "./flux.ts";
import { condition, isForecast, scale, storms } from "./storms.ts";

type Conditions = {
  time: number;
  now: number;
  kp?: KpRow[] | undefined;
  flux?: Flux | undefined;
  // NOAA's reason for D-RAP absorption (see status() in feeds.ts).
  absorption?: string | undefined;
};
// Plain sentences, the most urgent first. Nothing is said about data that are missing, except Kp.
export function summary({ time, now, kp = [], flux, absorption = "" }: Conditions) {
  const past = isPast(time, now);
  const found = kpAt(kp, time);
  // For a past moment only a measurement counts.
  const row = found && past && isForecast(found) ? undefined : found;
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
  const ahead = isForecast(row) || time > now;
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
    .filter((r) => isForecast(r) && scale(r.kp) > level && r.to > time && r.from <= time + day)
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
