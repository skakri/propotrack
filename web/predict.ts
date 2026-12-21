import init, { Engine } from "../pkg/propotrack";
import { bands, hours, type Prediction } from "./bands";
import { minute } from "./feeds";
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
      const { flux, kp, drap } = await conditions(time);
      const engine = new Engine(
        home.lat,
        home.lon,
        new Date(time).getUTCMonth() + 1,
        time,
        flux ?? 120,
        kp ?? 0,
        drap?.grid ?? new Float32Array(),
      );
      const scores = bands.map(([, mhz]) => engine.inspect(pick[0], pick[1], mhz)[2]);
      engine.free();
      postMessage({ hour, scores, kp, flux, drap: drap?.valid } satisfies Prediction);
    }
  }
  await Promise.all(Array.from({ length: 4 }, run));
};
