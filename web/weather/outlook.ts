import type { FluxDays } from "../../worker/flux.ts";

// Measured and predicted F10.7.
export type Flux = {
  measured: { time: number; flux: number }[];
  // One value per UTC day, from the day after the last measurement.
  forecast: { time: number; flux: number; issued: number }[];
};
export function fluxOutlook(text: string): Flux {
  const { measured = [], near, far }: FluxDays = JSON.parse(text);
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
