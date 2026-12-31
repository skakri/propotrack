import type { Engine } from "../../pkg/propotrack.js";
import { at } from "../shared/at.ts";
import type { Viewport } from "../shared/viewport.ts";
import type { ChanceTable } from "./chance.ts";
export interface RasterInput {
  engine: Engine;
  drap?: Float32Array | undefined;
  oval: Uint8Array;
  mhz: number;
  width: number;
  height: number;
  view?: Viewport | undefined;
  // Draw the chance of being heard instead of path support. Only graphics chips do this.
  shade?: ChanceTable | undefined;
}

export function parameters({ engine, mhz, width, height, view, shade, drap }: RasterInput) {
  const model = engine.parameters();
  const quiet = (677.2 * (1 + 0.0037 * at(model, 6))) / ((mhz + 1.2) ** 1.98 + 10.2);
  const window = view ? [view.left, view.top, view.width, view.height] : [-1, -1, 2, 2];
  const flares = drap?.some((f) => f > 0) ? 2 : 1;
  const heard = shade ? [...shade.loss, flares] : [0, 0, 0, 0];
  return new Float32Array([...model, ...window, width, height, mhz, quiet, ...heard]);
}

type Rgb = readonly [red: number, green: number, blue: number];
const base: Rgb = [49, 62, 68];
const weak: Rgb = [240, 157, 45];
const strong: Rgb = [40, 204, 144];
const pink: Rgb = [208, 99, 243];
const channels = [0, 1, 2] as const;

// Map colours for the square root of support, night and aurora, which run from 0 to 255 in the first three channels.
// Night lies under the data, so that a colour means the same on both sides of the terminator.
export function tint(pixels: Uint8Array, out: Uint8ClampedArray, support: boolean, night: boolean) {
  // The base that shows through and the data on top, by support.
  const under = new Float64Array(256);
  const over = new Float64Array(3 * 256);
  for (let v = 0; v < 256; v++) {
    const strength = (v / 255) * 0.85;
    const t = Math.max(0, Math.min(1, ((v / 255) ** 2 - 0.28) / 0.58));
    under[v] = 1 - strength;
    for (const c of channels) over[3 * v + c] = strength * (weak[c] + (strong[c] - weak[c]) * t);
  }
  // Runs for every pixel. Indexes stay in range, and `?? 0` is faster here than at().
  for (let i = 0; i < pixels.length; i += 4) {
    const v = support ? (pixels[i] ?? 0) : 0;
    const shade = night ? 1 - ((pixels[i + 1] ?? 0) / 255) * 0.4 : 1;
    const aurora = (pixels[i + 2] ?? 0) / 255;
    const dim = (under[v] ?? 0) * shade;
    const mix = (light: number, glow: number, data = 0) =>
      (dim * light + data) * (1 - aurora) + glow * aurora;
    out[i] = mix(base[0], pink[0], over[3 * v]);
    out[i + 1] = mix(base[1], pink[1], over[3 * v + 1]);
    out[i + 2] = mix(base[2], pink[2], over[3 * v + 2]);
    out[i + 3] = pixels[i + 3] ?? 0;
  }
}

// The map's colours by day along the legend, which runs evenly over support or chance. The pixels
// hold square roots, so the steps are closer together at the low end.
export const legend = Array.from({ length: 6 }, (_, i) => {
  const out = new Uint8ClampedArray(4);
  tint(Uint8Array.of(51 * i, 0, 0, 255), out, true, false);
  return { at: (i / 5) ** 2, color: `rgb(${out.subarray(0, 3).join()})` };
});
