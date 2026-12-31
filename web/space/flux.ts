import { date, day, isPast } from "../shared/time.ts";
import type { Flux } from "../weather/outlook.ts";

const predicted = (flux: Flux, time: number) =>
  flux.forecast.find((row) => row.time <= time && time < row.time + day);
export function fluxAt(flux: Flux | undefined, time: number, now: number) {
  const ahead = time > now && flux && predicted(flux, time);
  if (ahead) return { time: ahead.time, flux: ahead.flux, measured: false };
  const row = flux?.measured.filter((row) => row.time <= time).at(-1);
  // The next noon value can take more than a day to arrive. Three days mean that it did not.
  if (row && time - row.time <= 3 * day) return { ...row, measured: true };
}

// A change worth a sentence.
export function trend(flux: Flux, time: number, now: number) {
  const present = fluxAt(flux, time, now);
  if (!present) return;
  const notable = (a: number, b: number) => Math.abs(b - a) >= 0.1 * a;
  const next = isPast(time, now) ? undefined : predicted(flux, time + 2 * day);
  // Comparing two forecasts would show their difference, not a trend.
  const comparable = present.measured || next?.issued === predicted(flux, time)?.issued;
  if (next && comparable && notable(present.flux, next.flux)) {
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
