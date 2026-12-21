import { Engine } from "../pkg/propotrack";
import { type F2, minute } from "./feeds";
import type { Point } from "./types";

type Conditions = { flux?: number; kp?: number; drap?: Float32Array; f2?: F2 };

// Corrections fade as the ionosphere moves on. Over three days in December 2026 the best
// weights for a GloTEC correction were about 0.9 after 1 hour, 0.6 after 3 and 0.4 after 6.
const fade = 6 * 60 * minute;

export function model(home: Point, time: number, { flux, kp, drap, f2 }: Conditions) {
  const engine = new Engine(
    home.lat,
    home.lon,
    new Date(time).getUTCMonth() + 1,
    time,
    flux ?? 120,
    kp ?? 0,
    drap ?? new Float32Array(),
  );
  if (f2) engine.assimilate(Math.exp(-Math.abs(time - f2.time) / fade), f2.time, f2.fo, f2.cover);
  return engine;
}
