import { get, set } from "idb-keyval";
import {
  absorption,
  effectiveFlux,
  ionosphere,
  kpSeries,
  minute,
  oval,
  planetary,
  solar,
  solarSeries,
} from "./feeds.ts";

// `time` is when the server collected the data, `fetched` when this browser downloaded it.
type Snapshot = { body: string; time: number; fetched?: number };
// Slightly shorter than the live refresh interval, so that a refresh always asks again.
const reuse = 4 * minute;
async function read<T>(
  key: string,
  time: number,
  parse: (s: string, t: number) => T,
  signal: AbortSignal,
) {
  // Bounded ring in IndexedDB. Verify the slot before using an older entry.
  const [name, slot] = key.split("/");
  const id = slot ? name + (Number(slot) % (30 * 60 * minute)) : name;
  const stored = await get<Snapshot>(id).catch(() => undefined);
  function decode(item?: Snapshot) {
    if (!item || (slot && item.time !== Number(slot))) return;
    try {
      return parse(item.body, time);
    } catch {
      return;
    }
  }

  const local = decode(stored);
  if (local && stored && (slot || Date.now() - (stored.fetched ?? 0) < reuse)) return local;
  // Keep the timeout and cancellation working on browsers without AbortSignal.any.
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal.throwIfAborted();
  signal.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(cancel, 3000);
  try {
    const response = await fetch(`/api/${key}`, {
      // Bypass previously cached live responses, including older four-hour entries.
      cache: slot ? "default" : "no-store",
      signal: controller.signal,
    });
    if (response.ok) {
      const item = {
        body: await response.text(),
        time: Number(response.headers.get("X-Collected")),
        fetched: Date.now(),
      };

      const result = decode(item);
      if (result !== undefined) {
        void set(id, item).catch(() => {});
        return result;
      }
    }
  } catch {
    signal.throwIfAborted();
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  }
  return local;
}

async function grid<T>(
  name: string,
  period: number,
  time: number,
  parse: (s: string, t: number) => T,
  signal: AbortSignal,
) {
  const now = Date.now();
  if (time < now - 30 * 60 * minute || time > now + 90 * minute) return;
  if (name === "drap" && time >= now - minute) {
    const latest = await read(name, time, parse, signal);
    if (latest) return latest;
    // A cold edge may have a missing or stale latest key. Try the archive.
  }
  const step = period * minute;
  const slot = Math.floor(Math.min(now, time) / step) * step;
  for (let i = 0; i < 3; i++) {
    const value = await read(`${name}/${slot - step * i}`, time, parse, signal);
    if (value) return value;
  }
}

export async function weather(
  time: number,
  aurora: boolean,
  esEnabled: boolean,
  signal: AbortSignal,
) {
  const now = Date.now();
  // The newest snapshot also serves forecasts and carries a week of flux history.
  const live = time > now - 10 * minute;
  const newest = grid("ion", 10, now, ionosphere, signal);
  const [predicted, kp, drap, forecast, latest, ion] = await Promise.all([
    read("solar", time, solar, signal),
    read("kp", time, planetary, signal),
    time <= now ? grid("drap", 5, time, absorption, signal) : undefined,
    aurora ? grid("aurora", 10, time, oval, signal) : undefined,
    newest,
    live ? newest : grid("ion", 10, time, ionosphere, signal),
  ]);
  const effective = effectiveFlux(latest?.flux, time);
  return {
    flux: effective ?? predicted,
    effective: effective !== undefined,
    kp,
    drap,
    forecast,
    ion: ion && time - ion.time <= 24 * 60 * minute ? ion : undefined,
    es: esEnabled && time <= now ? ion?.es : undefined,
  };
}

// Resolve the multi-day products once for the whole chart. Archive requests
// use one slot per past hour, keeping a missing day from causing 72 retries.
export async function series(now: number, signal: AbortSignal) {
  const current = Date.now();
  const [flux, kp, latest] = await Promise.all([
    read("solar", now, solarSeries, signal),
    read("kp", now, kpSeries, signal),
    grid("ion", 10, current, ionosphere, signal),
  ]);
  return async (time: number) => {
    const slot = Math.floor(time / (5 * minute)) * 5 * minute;
    const drap =
      time > current || time < current - 30 * 60 * minute
        ? undefined
        : await read(time >= current - minute ? "drap" : `drap/${slot}`, time, absorption, signal);
    const past =
      time < current - 10 * minute && time > current - 30 * 60 * minute
        ? await read(
            `ion/${Math.floor(time / (10 * minute)) * 10 * minute}`,
            time,
            ionosphere,
            signal,
          )
        : undefined;
    const ion = time < current - 10 * minute ? past : latest;
    return {
      ion,
      flux: effectiveFlux(latest?.flux, time) ?? flux?.(time),
      kp: kp?.(time)?.kp,
      drap,
    };
  };
}
