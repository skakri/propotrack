import { get, set, setMany } from "idb-keyval";
import { archive, type Feed, periods } from "../../worker/periods.ts";
import { grace, minute } from "../shared/time.ts";
import {
  absorption,
  effectiveFlux,
  held,
  type Ionosphere,
  ionosphere,
  oval,
  solarSeries,
} from "./feeds.ts";
import { kpAt, kpRows } from "./kp.ts";
import { fluxOutlook } from "./outlook.ts";

// `time` is when the server collected the data, `fetched` when this browser downloaded it.
type Snapshot = { body: string; time: number; fetched?: number };
// Slightly shorter than the live refresh interval, so that a refresh always asks again.
const reuse = 4 * minute;
// A map without the newest data beats no map. Looking back shares one allowance.
const patience = 3000;
// How long the server takes to collect a new slot and spread it (see "scheduled" in worker/index.ts).
const settling = 3 * minute;
const slotOf = (time: number, name: Feed) => {
  const step = periods[name] * minute;
  return Math.floor(time / step) * step;
};
// Flux and the solar cycle are collected so rarely that a copy lasts until the next one is due.
const lasts = (name: string, time: number) =>
  (name === "flux" || name === "solar") &&
  Date.now() < slotOf(time, name) + periods[name] * minute + settling;
// Bounded ring in IndexedDB, one entry per slot of the archive. Aurora is on by default and takes
// 0.9 MB, so only the last one stays. The HTTP cache covers a short look back.
const place = (name: string, slot?: string) =>
  slot && name !== "aurora" ? name + (Number(slot) % (archive * 60 * minute)) : name;

// Keep the timeout and cancellation working on browsers without AbortSignal.any.
async function within<T>(
  ms: number,
  signal: AbortSignal,
  work: (signal: AbortSignal) => Promise<T>,
) {
  signal.throwIfAborted();
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(cancel, ms);
  try {
    return await work(controller.signal);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  }
}

// Some privacy modes throw on any use of IndexedDB. The map works without its copies.
async function stored<T>(use: () => Promise<T>) {
  try {
    return await use();
  } catch {
    return;
  }
}

function decode<T>(item: Snapshot | undefined, time: number, parse: (s: string, t: number) => T) {
  if (!item) return;
  try {
    return parse(item.body, time);
  } catch {
    return;
  }
}

async function read<T>(
  key: string,
  time: number,
  parse: (s: string, t: number) => T,
  signal: AbortSignal,
  deadline = Date.now() + patience,
) {
  const [name = "", slot] = key.split("/");
  const id = place(name, slot);
  const kept = await stored(() => get<Snapshot>(id));
  // Verify the slot before using an entry. It may be left over from an earlier day.
  const fits = (item?: Snapshot) => (!slot || item?.time === Number(slot) ? item : undefined);
  const local = decode(fits(kept), time, parse);
  if (
    local &&
    kept &&
    (slot || lasts(name, kept.time) || Math.abs(Date.now() - (kept.fetched ?? 0)) < reuse)
  )
    return local;
  if (Date.now() >= deadline) return local;
  try {
    const item = await within(deadline - Date.now(), signal, async (signal) => {
      // Bypass previously cached live responses, including older four-hour entries.
      const response = await fetch(`/api/${key}`, { cache: slot ? "default" : "no-store", signal });
      if (!response.ok) return;
      const time = Number(response.headers.get("X-Collected"));
      return { body: await response.text(), time, fetched: Date.now() };
    });
    const result = decode(fits(item), time, parse);
    if (result !== undefined) {
      void stored(() => set(id, item));
      return result;
    }
  } catch {
    signal.throwIfAborted();
  }
  return local;
}

// Archived snapshots by the slot asked for. An undefined value is known to be missing.
type Known = Map<string, Snapshot | undefined>;

// One archive for the chart's whole past day (see pastDay in worker/index.ts).
async function pastDay(name: Feed, slot: number, signal: AbortSignal): Promise<Known | undefined> {
  try {
    const text = await within(15000, signal, async (signal) => {
      const response = await fetch(`/api/${name}-day/${slot}`, { signal });
      return response.ok ? response.text() : undefined;
    });
    if (text === undefined) return;
    const known: Known = new Map();
    for (const part of text.split("\x1e")) {
      const end = part.indexOf("\n");
      const [key = "", time] = part.slice(0, end).split(" ");
      known.set(key, Number(time) ? { body: part.slice(end + 1), time: Number(time) } : undefined);
    }
    // Selecting a chart cell then needs no further requests.
    const entries = [...known].flatMap(([key, item]): [string, Snapshot][] => {
      const [name = "", wanted] = key.split("/");
      return item?.time === Number(wanted) ? [[place(name, wanted), item]] : [];
    });
    void stored(() => setMany(entries));
    return known;
  } catch {
    return;
  }
}

async function grid<T>(
  name: Feed,
  time: number,
  parse: (s: string, t: number) => T,
  signal: AbortSignal,
  known?: Known,
) {
  const now = Date.now();
  const deadline = now + patience;
  if (time < now - archive * 60 * minute || time > now + 90 * minute) return;
  if (name === "drap" && time >= now - minute) {
    const latest = await read(name, time, parse, signal, deadline);
    if (latest) return latest;
    // A cold edge may have a missing or stale latest key. Try the archive.
  }
  const step = periods[name] * minute;
  const slot = slotOf(Math.min(now - settling, time), name);
  const oldest = slot - 2 * step;
  let next = slot;
  if (known?.has(`${name}/${slot}`)) {
    const item = known.get(`${name}/${slot}`);
    const value = decode(item, time, parse);
    // The server has already looked for the others.
    if (value || !item) return value;
    // It cannot tell that this one is damaged or stale.
    next = item.time - step;
  }
  for (; next >= oldest; next -= step) {
    const value = await read(`${name}/${next}`, time, parse, signal, deadline);
    if (value) return value;
  }
}

// The newest snapshot also serves forecasts and carries a week of flux history. Without a
// connection the last one received stands in. The model fades its corrections with age.
async function newest(now: number, signal: AbortSignal): Promise<Ionosphere | undefined> {
  const deadline = Date.now() + patience;
  const found = await grid("ion", now, ionosphere, signal);
  if (found) {
    void stored(() => set("ionosphere", found));
    return found;
  }
  const kept = await stored(() => get<Ionosphere>("ionosphere"));
  const last = kept && kept.time <= now ? { ...kept, es: undefined } : undefined;
  if (navigator.onLine === false) return last;
  // The collector may have stopped. Its last snapshots are still in the archive.
  const slot = slotOf(now - settling, "ion");
  for (const hours of [1, 3, 6, 12, 24]) {
    const time = slot - hours * 60 * minute;
    if (last && last.time >= time) break;
    const older = await read(`ion/${time}`, time, ionosphere, signal, deadline);
    if (!older) continue;
    const found = { ...older, es: undefined };
    void stored(() => set("ionosphere", found));
    return found;
  }
  return last;
}

// Ahead of now only a proton event counts. All hours of the chart share one grid.
function ahead(now: number, signal: AbortSignal) {
  let latest: ReturnType<typeof grid<ReturnType<typeof absorption>>> | undefined;
  return async (time: number) => {
    latest ??= grid("drap", now, absorption, signal);
    const found = await latest;
    return found && held(found, time);
  };
}

const isLive = (time: number, now: number) => time > now - grace;

// The newest snapshot serves the present and the future. A moment just before it needs an earlier one.
async function snapshotAt(
  time: number,
  now: number,
  last: ReturnType<typeof newest>,
  signal: AbortSignal,
  known?: Promise<Known | undefined>,
) {
  if (isLive(time, now)) {
    const latest = await last;
    if (!latest || latest.time <= time) return latest;
  }
  return grid("ion", time, ionosphere, signal, await known);
}

// Its correction has faded to 2% by then.
const usable = <T extends { time: number }>(ion: T | undefined, time: number) =>
  ion && time - ion.time <= 24 * 60 * minute ? ion : undefined;

export async function weather(time: number, aurora: boolean, signal: AbortSignal) {
  const now = Date.now();
  const last = newest(now, signal);
  const [predicted, kp, drap, forecast, latest, ion] = await Promise.all([
    read("solar", time, solarSeries, signal),
    read("kp", time, kpRows, signal),
    time <= now ? grid("drap", time, absorption, signal) : ahead(now, signal)(time),
    aurora ? grid("aurora", time, oval, signal) : undefined,
    last,
    snapshotAt(time, now, last, signal),
  ]);
  const effective = effectiveFlux(latest?.flux, time);
  return {
    flux: effective ?? predicted?.(time),
    effective: effective !== undefined,
    collected: latest?.measured ?? latest?.time,
    kp: kp && kpAt(kp, time),
    drap,
    forecast,
    ion: usable(ion, time),
    es: time <= now ? ion?.es : undefined,
  };
}

// For the space weather panel only.
export async function space(signal: AbortSignal) {
  const now = Date.now();
  const [kp, flux] = await Promise.all([
    read("kp", now, kpRows, signal),
    read("flux", now, fluxOutlook, signal),
  ]);
  return { kp, flux };
}

// NOAA's monthly forecast of the solar cycle. It is smoothed, like the index the CCIR maps expect.
export const cycle = (signal: AbortSignal) => read("solar", Date.now(), solarSeries, signal);

// The same inputs as weather() for every hour of the chart, which spans 24 hours either side of
// `centre`. The multi-day products are resolved once and each archive comes in one request.
export async function series(centre: number, signal: AbortSignal) {
  const now = Date.now();
  // A chart centred on the past needs other slots and asks for them one by one.
  const day = (name: Feed) =>
    isLive(centre, now) ? pastDay(name, slotOf(centre, name), signal) : undefined;
  const drapDay = day("drap");
  const ionDay = day("ion");
  const proton = ahead(now, signal);
  const last = newest(now, signal);
  const [flux, kp, latest] = await Promise.all([
    read("solar", centre, solarSeries, signal),
    read("kp", centre, kpRows, signal),
    last,
  ]);
  return async (time: number) => {
    const [drap, ion] = await Promise.all([
      time <= now ? grid("drap", time, absorption, signal, await drapDay) : proton(time),
      snapshotAt(time, now, last, signal, ionDay),
    ]);
    const effective = effectiveFlux(latest?.flux, time);
    return {
      ion: usable(ion, time),
      flux: effective ?? flux?.(time),
      effective: effective !== undefined,
      kp: kp && kpAt(kp, time)?.kp,
      drap,
    };
  };
}
