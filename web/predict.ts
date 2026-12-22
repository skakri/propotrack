import init from "../pkg/propotrack";
import { bands, hours, type Prediction } from "./bands";
import { toPath } from "./chance";
import { minute } from "./feeds";
import { model } from "./model";
import type { Point } from "./types";
import { series } from "./weather";

const ready = init();
type Query = { home: Point; pick: number[]; now: number };
globalThis.onmessage = async ({ data }: MessageEvent<Query>) => {
  const { home, pick, now } = data;
  const [conditions] = await Promise.all([series(now, new AbortController().signal), ready]);
  // Draw the live and future columns first, even when the archive is unavailable.
  const order = [...hours.slice(24), ...hours.slice(0, 24).reverse()];
  async function run() {
    for (let hour = order.shift(); hour !== undefined; hour = order.shift()) {
      const time = now + hour * 60 * minute;
      const { flux, kp, drap, ion } = await conditions(time);
      const engine = model(home, time, { flux, kp, drap: drap?.grid, ion });
      const flares = drap?.grid.some((f) => f > 0);
      const calm = flares ? model(home, time, { flux, kp, ion }) : engine;
      const infos = bands.map(([, mhz]) => engine.inspect(pick[0], pick[1], mhz));
      const scores = infos.map((info) => info[2]);
      const paths = infos.map((info, i) =>
        toPath(Math.hypot(...pick), info, calm.inspect(pick[0], pick[1], bands[i][1])),
      );
      if (flares) calm.free();
      engine.free();
      postMessage({ hour, scores, paths, kp, flux, drap: drap?.valid } satisfies Prediction);
    }
  }
  await Promise.all(Array.from({ length: 4 }, run));
};
