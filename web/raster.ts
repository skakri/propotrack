import type { Engine } from "../pkg/propotrack";
import type { ChanceTable } from "./chance";
import type { Viewport } from "./viewport";
export interface RasterInput {
  engine: Engine;
  drap?: Float32Array;
  oval: Uint8Array;
  mhz: number;
  width: number;
  height: number;
  view?: Viewport;
  // Draw the chance of being heard instead of path support. Only graphics chips do this.
  shade?: ChanceTable;
}

export function parameters({ engine, mhz, width, height, view, shade, drap }: RasterInput) {
  const model = engine.parameters();
  const quiet = (677.2 * (1 + 0.0037 * model[6])) / ((mhz + 1.2) ** 1.98 + 10.2);
  const window = view ? [view.left, view.top, view.width, view.height] : [-1, -1, 2, 2];
  const flares = drap?.some((f) => f > 0) ? 2 : 1;
  const heard = shade ? [...shade.loss, flares] : [0, 0, 0, 0];
  return new Float32Array([...model, ...window, width, height, mhz, quiet, ...heard]);
}

// Map colour for support, night and aurora from 0 to 1. Night lies under the data, so that a colour
// means the same on both sides of the terminator.
export function tint(support: number, night: number, aurora: number) {
  const strength = Math.sqrt(support) * 0.85;
  const t = Math.max(0, Math.min(1, (support - 0.28) / 0.58));
  const shade = 1 - night * 0.4;
  const channel = (base: number, weak: number, strong: number, pink: number) =>
    ((1 - strength) * base * shade + strength * (weak + (strong - weak) * t)) * (1 - aurora) +
    pink * aurora;
  return [channel(49, 240, 40, 208), channel(62, 157, 204, 99), channel(68, 45, 144, 243)];
}
