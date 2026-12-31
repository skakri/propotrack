import init from "../../pkg/propotrack.js";
import { bands, hours } from "../shared/bands.ts";
import { minute } from "../shared/time.ts";
import type { Point } from "../shared/types.ts";
import { cycle, series } from "../weather/weather.ts";
import { toPath } from "./chance.ts";
import type { Prediction } from "./messages.ts";
import { model } from "./model.ts";

const ready = init();
type Query = { home: Point; pick: number[]; now: number; yearly: boolean; today: number };
// Nobody knows the weather of a coming month. This is a quiet to normal day.
const usual = 2;
globalThis.onmessage = ({ data }: MessageEvent<Query>) => {
  // The page only hears of errors outside promises.
  predict(data).catch(reportError);
};

async function predict({ home, pick, now, yearly, today }: Query) {
  const inspect = (time: number, conditions: Parameters<typeof model>[2]) => {
    const engine = model(home, time, conditions);
    const infos = bands.map(([, mhz]) => engine.inspect(pick[0], pick[1], mhz));
    engine.free();
    return {
      scores: infos.map((info) => info[2]),
      paths: infos.map((info) => toPath(Math.hypot(...pick), info)),
    };
  };
  if (yearly) {
    const first = new Date(today);
    const [predicted] = await Promise.all([cycle(new AbortController().signal), ready]);
    for (let row = 0; row < 12; row++) {
      for (let hour = 0; hour < 24; hour++) {
        const time = Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + row, 15, hour);
        const month = new Date(time).getUTCMonth() + 1;
        const flux = predicted?.(time);
        const result = inspect(time, { flux, kp: usual });
        postMessage({ month, hour, ...result, kp: usual, flux } satisfies Prediction);
      }
    }
    return;
  }
  const [conditions] = await Promise.all([series(now, new AbortController().signal), ready]);
  // Draw the live and future columns first, even when the archive is unavailable.
  const order = [...hours.slice(24), ...hours.slice(0, 24).reverse()];
  async function run() {
    for (let hour = order.shift(); hour !== undefined; hour = order.shift()) {
      const time = now + hour * 60 * minute;
      const { flux, kp, drap, ion } = await conditions(time);
      const result = inspect(time, { flux, kp, drap: drap?.grid, ion });
      postMessage({ hour, ...result, kp, flux, drap: drap?.valid } satisfies Prediction);
    }
  }
  await Promise.all(Array.from({ length: 4 }, run));
}
