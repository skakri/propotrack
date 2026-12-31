import { get, getMany, set } from "idb-keyval";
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

// Set while the database does not answer. Opening it can take forever, for example when another tab
// holds on to it.
let stuck = false;

// Some privacy modes throw on any use of IndexedDB. The map works without its copies, so it does not
// wait long for them. Without a connection there is nothing else.
async function stored<T>(use: () => Promise<T>) {
  if (stuck) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(
      () => {
        stuck = true;
        resolve(undefined);
      },
      navigator.onLine === false ? patience : 1000,
    );
  });
  const work = (async () => use())().catch(() => undefined);
  void work.then(() => {
    clearTimeout(timer);
    stuck = false;
  });
  return Promise.race([work, late]);
}

// Nobody waits for a copy to be written.
function keep(id: string, value: unknown) {
  (async () => set(id, value))().catch(() => {});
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
      keep(id, item);
      return result;
    }
  } catch {
    signal.throwIfAborted();
  }
  return local;
}

// The chart's past day by the slot asked for: the copies in this browser, and one archive for the
// rest (see pastDay in worker/index.ts). An undefined value is known to be missing.
type Day = {
  slots: Set<number>;
  local: Promise<Map<number, Snapshot>>;
  remote: Promise<Map<number, Snapshot | undefined>>;
};
// For fewer missing hours than this, single requests cost less than the archive.
const worthwhile = 8;

function pastDay(name: Feed, centre: number, now: number, signal: AbortSignal): Day {
  const hour = 60 * minute;
  const middle = slotOf(centre, name);
  // The server only answers for the last hour. Its archive ends an hour before that slot.
  const last = middle + Math.floor((now - middle) / hour) * hour;
  const slots = Array.from({ length: 24 }, (_, i) => last - (i + 1) * hour).filter(
    (slot) => Math.abs(slot - middle) <= 24 * hour,
  );
  const local = (async () => {
    const ids = slots.map((slot) => place(name, String(slot)));
    const found = slots.length ? await stored(() => getMany<Snapshot>(ids)) : undefined;
    return new Map(
      slots.flatMap((slot, i): [number, Snapshot][] => {
        const item = found?.[i];
        return item?.time === slot ? [[slot, item]] : [];
      }),
    );
  })();
  const remote = (async () => {
    const known = new Map<number, Snapshot | undefined>();
    if (slots.length - (await local).size < worthwhile) return known;
    const text = await within(15000, signal, async (signal) => {
      const response = await fetch(`/api/${name}-day/${last}`, { signal });
      return response.ok ? response.text() : "";
    }).catch(() => "");
    for (const part of text ? text.split("\x1e") : []) {
      const end = part.indexOf("\n");
      const [key = "", time] = part.slice(0, end).split(" ");
      const item = Number(time) ? { body: part.slice(end + 1), time: Number(time) } : undefined;
      known.set(Number(key.split("/")[1]), item);
    }
    return known;
  })();
  return { slots: new Set(slots), local, remote };
}

async function grid<T>(
  name: Feed,
  time: number,
  parse: (s: string, t: number) => T,
  signal: AbortSignal,
  day?: Day,
) {
  const now = Date.now();
  let deadline = now + patience;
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
  if (day?.slots.has(slot)) {
    const kept = decode((await day.local).get(slot), time, parse);
    if (kept) return kept;
    const known = await day.remote;
    deadline = Date.now() + patience;
    const item = known.get(slot);
    const value = decode(item, time, parse);
    if (item && value) {
      // Selecting this cell then needs no further requests. The snapshot may be from a slot before.
      keep(place(name, String(item.time)), item);
      return value;
    }
    // The server cannot tell that a snapshot is damaged or stale. It has already looked for missing
    // ones, which leaves the copies in this browser.
    if (item) next = item.time - step;
    else if (known.has(slot)) deadline = 0;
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
    keep("ionosphere", found);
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
    keep("ionosphere", found);
    return found;
  }
  return last;
}

// Ahead of now only a proton event counts.
async function ahead(latest: Promise<ReturnType<typeof absorption>>, time: number) {
  const found = await latest;
  return found && held(found, time);
}

const isLive = (time: number, now: number) => time > now - grace;

// The newest snapshot serves the present and the future. A moment just before it needs an earlier one.
async function snapshotAt(
  time: number,
  now: number,
  last: ReturnType<typeof newest>,
  signal: AbortSignal,
  day?: Day,
) {
  if (isLive(time, now)) {
    const latest = await last;
    if (!latest || latest.time <= time) return latest;
  }
  return grid("ion", time, ionosphere, signal, day);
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
    time <= now
      ? grid("drap", time, absorption, signal)
      : ahead(grid("drap", now, absorption, signal), time),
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
  const drapDay = pastDay("drap", centre, now, signal);
  const ionDay = pastDay("ion", centre, now, signal);
  // All hours from now on share one grid.
  let live: Promise<ReturnType<typeof absorption>> | undefined;
  const latestDrap = () => {
    live ??= grid("drap", now, absorption, signal);
    return live;
  };
  const drapAt = async (time: number) => {
    if (time > now) return ahead(latestDrap(), time);
    const shared = time >= now - minute ? await latestDrap() : undefined;
    return shared && shared.valid <= time
      ? shared
      : grid("drap", time, absorption, signal, drapDay);
  };
  const last = newest(now, signal);
  const [flux, kp, latest] = await Promise.all([
    read("solar", centre, solarSeries, signal),
    read("kp", centre, kpRows, signal),
    last,
  ]);
  return async (time: number) => {
    const [drap, ion] = await Promise.all([
      drapAt(time),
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
