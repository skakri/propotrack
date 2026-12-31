import { Engine } from "../../pkg/propotrack.js";
import { minute } from "../shared/time.ts";
import type { Point } from "../shared/types.ts";
import type { Ionosphere } from "../weather/feeds.ts";

type Conditions = {
  flux?: number | undefined;
  kp?: number | undefined;
  drap?: Float32Array | undefined;
  ion?: Ionosphere | undefined;
};

// Corrections fade as the ionosphere moves on. Over three days in December 2026 the best
// weights for a GloTEC correction were about 0.9 after 1 hour, 0.6 after 3 and 0.4 after 6.
const fade = (age: number) => Math.exp(-Math.abs(age) / (6 * 60 * minute));

export function model(home: Point, time: number, { flux, kp, drap, ion }: Conditions) {
  const engine = new Engine(
    home.lat,
    home.lon,
    new Date(time).getUTCMonth() + 1,
    time,
    flux ?? 120,
    kp ?? 0,
    drap ?? new Float32Array(),
  );
  if (ion) {
    const { f2, regions } = ion;
    // GloTEC trails the ionosonde regions by about half an hour, so it has faded a little more.
    const lag = f2 ? fade(ion.time - f2.time) : 0;
    engine.assimilate(
      fade(time - ion.time),
      f2?.time ?? ion.time,
      f2?.fo ?? new Float32Array(),
      f2?.cover.map((c) => c * lag) ?? new Float32Array(),
      ion.time,
      regions ?? new Float64Array(),
    );
  }
  return engine;
}
