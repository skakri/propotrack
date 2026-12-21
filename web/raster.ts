import type { Engine } from "../pkg/propotrack";
import type { Viewport } from "./viewport";
export interface RasterInput {
  engine: Engine;
  drap?: Float32Array;
  oval: Uint8Array;
  mhz: number;
  width: number;
  height: number;
  view?: Viewport;
}

export function parameters({ engine, mhz, width, height, view }: RasterInput) {
  const model = engine.parameters();
  const quiet = (677.2 * (1 + 0.0037 * model[6])) / ((mhz + 1.2) ** 1.98 + 10.2);
  const window = view ? [view.left, view.top, view.width, view.height] : [-1, -1, 2, 2];
  return new Float32Array([...model, ...window, width, height, mhz, quiet]);
}
