import { layers, regions } from "./es.ts";
import { type F2, type Flux, fluxHistory, glotec } from "./f2.ts";
import { daily, type FluxDays, monthly, noon, solarMonths } from "./flux.ts";
import { type Alert, type Hp30, type Kp, mergeKp, readings, warnings } from "./kp.ts";
import { archive, type Feed, fluxLife, minute, periods } from "./periods.ts";

const retention = archive * 3600;
// A download that outlives its tick could overwrite newer data.
const patience = 20000;
const noaa = "https://services.swpc.noaa.gov";
// Receiving and parsing GloTEC takes most of the CPU limit. A separate invocation gives the
// ionosphere snapshot its own limit and protects the other feeds.
const ionCron = "1-56/5 * * * *";
const feeds: { name: Feed; path?: string; marker?: string; min?: number }[] = [
  { name: "ion" },
  {
    name: "drap",
    path: "text/drap_global_frequencies.txt",
    marker: "Valid At :",
    min: 40000,
  },
  {
    name: "aurora",
    path: "json/ovation_aurora_latest.json",
    marker: '"Forecast Time"',
    min: 800000,
  },
  {
    name: "kp",
    path: "products/noaa-planetary-k-index-forecast.json",
    marker: '"predicted"',
    min: 500,
  },
  {
    name: "solar",
    path: "json/solar-cycle/predicted-solar-cycle.json",
    marker: '"predicted_f10.7"',
    min: 500,
  },
  { name: "flux" },
];
// These have no latest copy, just an entry for each slot.
const slotted = (name: string) => name === "ion" || name === "aurora";

async function download(
  name: string,
  url: string,
  signal = AbortSignal.timeout(patience),
  headers?: HeadersInit,
) {
  const response = await fetch(url, { signal, ...(headers && { headers }) });
  if (!response.ok) throw Error(`${name} ${response.status}`);
  return response;
}
const json = async <T>(name: string, url: string) => (await download(name, url)).json<T>();
const kc2g = <T>(name: string) => json<T>(name, `https://prop.kc2g.com/api/${name}.json`);

// The index lists a month of files and ends with the newest. Fetch just its tail.
async function newestGlotec(now: number) {
  // Both requests share one limit.
  const signal = AbortSignal.timeout(patience);
  const list = `${noaa}/products/glotec/geojson_2d_urt.json`;
  const index = await download("glotec", list, signal, { Range: "bytes=-400" });
  const entry = /"(\/products\/glotec\/[\w/.]+)", "time_tag": "([\dT:-]+Z)"\}\]\s*$/.exec(
    await index.text(),
  );
  const time = Date.parse(entry?.[2] ?? "");
  // The product normally trails real time by about half an hour.
  if (!entry || !(Math.abs(now - time) <= 90 * minute)) throw Error("Stale glotec");
  const { body } = await download("glotec", noaa + entry[1], signal);
  if (!body) throw Error("Invalid glotec");
  return glotec(body, time);
}

const fulfilled = <T>(result: PromiseSettledResult<T>) =>
  result.status === "fulfilled" ? result.value : undefined;

// Throw one error naming every failure, after all the work has settled.
function report(results: PromiseSettledResult<unknown>[]) {
  const errors = results.flatMap((r) => (r.status === "rejected" ? [r.reason] : []));
  if (errors.length) throw new AggregateError(errors, errors.map((e) => e.message).join("; "));
}

type Snapshot = {
  time: number;
  measured?: number;
  flux?: Flux | undefined;
  f2?: F2 | undefined;
};

// Flux and GloTEC carry their own timestamps and the browser fades them with age, so an earlier
// value beats none. Regional readings are only good for minutes and are never reused.
async function lastGood(time: number, kv: KVNamespace): Promise<Partial<Snapshot>> {
  // Six hours, in case the collector missed some time.
  for (let i = 1; i <= 36; i++) {
    const found = await kv.get<Snapshot>(`ion/${time - i * periods.ion * minute}`, "json");
    if (!found) continue;
    const { flux, f2, measured = found.time } = found;
    return { measured, flux, f2: f2 && time - f2.time <= 360 * minute ? f2 : undefined };
  }
  return {};
}

// One compact snapshot holds everything derived from ionospheric measurements.
// Sources fail independently. A missing field tells the browser to do without it.
async function collectIon(time: number, kv: KVNamespace) {
  const results = await Promise.allSettled([
    kc2g<Parameters<typeof fluxHistory>[0]>("essn").then((data) => fluxHistory(data, time)),
    newestGlotec(time).then((f2) => ({ f2 })),
    kc2g<Parameters<typeof regions>[0]>("stations").then((rows) => ({
      cells: regions(rows, time),
      regions: layers(rows, time),
    })),
  ]);
  const [fetched, f2, stations] = [
    fulfilled(results[0]),
    fulfilled(results[1]),
    fulfilled(results[2]),
  ];
  const newest = (flux: Flux | undefined) => (flux?.at(-1)?.[0] ?? 0) * 1000;
  // KC2G fits every 15 minutes. It may answer with an older fit than the last snapshot holds.
  const current = time - newest(fetched) <= 30 * minute;
  const { measured, ...previous } = current && f2 ? {} : await lastGood(time, kv);
  const flux = newest(fetched) >= newest(previous.flux) ? fetched : undefined;
  const snapshot = { ...previous, ...(flux && { flux }), ...f2, ...stations };
  const fitted = newest(snapshot.flux);
  // GloTEC checks its own age. A source may also answer with nothing or with old data.
  const fresh =
    f2 ||
    stations?.cells.length ||
    stations?.regions.length ||
    (flux && time - fitted <= 90 * minute);
  // Without any of them the map says how old its data is, until the flux has expired too.
  const age = fresh ? {} : { measured: Math.max(measured ?? 0, fitted) };
  if (fresh || time - fitted <= fluxLife * 60 * minute)
    await kv.put(`ion/${time}`, JSON.stringify({ time, ...age, ...snapshot }), {
      metadata: { time },
      expirationTtl: retention,
    });
  report(results);
}

// NOAA's table is required. Warnings, the live index and the last series only improve it.
async function collectKp(table: Kp[], time: number, kv: KVNamespace) {
  const stamp = (at: number) => `${new Date(at).toISOString().slice(0, 19)}Z`;
  const range = `start=${stamp(time - 240 * minute)}&end=${stamp(time)}`;
  const [storms, live, previous] = await Promise.allSettled([
    json<Alert[]>("alerts", `${noaa}/products/alerts.json`).then(warnings),
    json<Hp30>("Hp30", `https://kp.gfz.de/app/json/?${range}&index=Hp30`).then(readings),
    kv.get<Kp[]>("kp", "json").then((rows) => rows ?? []),
  ]);
  const rows = mergeKp(table, fulfilled(storms), fulfilled(live), time, fulfilled(previous));
  await kv.put("kp", JSON.stringify(rows), { metadata: { time } });
  report([storms, live, previous]);
}

// Measured and predicted F10.7 for the space weather panel. The model never sees them.
async function collectFlux(time: number, kv: KVNamespace) {
  const load = (path: string) => download(path, `${noaa}/${path}`);
  const results = await Promise.allSettled([
    load("json/f107_cm_flux.json").then(async (r) => ({ measured: noon(await r.json()) })),
    load("text/3-day-solar-geomag-predictions.txt").then(async (r) => ({
      near: daily(await r.text()),
    })),
    load("text/27-day-outlook.txt").then(async (r) => ({ far: monthly(await r.text()) })),
  ]);
  const fresh = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
  if (fresh.length) {
    // Every value carries its date, so an old part cannot pass for a new one.
    const previous = fresh.length < 3 ? await kv.get<FluxDays>("flux", "json") : {};
    const days: FluxDays = Object.assign({ ...previous }, ...fresh);
    await kv.put("flux", JSON.stringify(days), { metadata: { time } });
  }
  report(results);
}

async function collect(feed: (typeof feeds)[number], time: number, kv: KVNamespace) {
  if (feed.name === "ion") return collectIon(time, kv);
  if (feed.name === "flux") return collectFlux(time, kv);
  const response = await download(feed.name, `${noaa}/${feed.path}`);
  // Check the envelope here. Full grid validation runs in the browser.
  const body = await response.arrayBuffer();
  const sample = new TextDecoder().decode(feed.name === "aurora" ? body.slice(0, 512) : body);
  if (!feed.min || !feed.marker || body.byteLength < feed.min || !sample.includes(feed.marker))
    throw Error(`Invalid ${feed.name}`);
  if (feed.name === "kp" || feed.name === "solar") {
    // These replace the only copy, and a cut-off file would last until the next collection.
    let series: Kp[];
    try {
      series = JSON.parse(sample);
    } catch {
      throw Error(`Invalid ${feed.name}`);
    }
    if (feed.name === "kp") return collectKp(series, time, kv);
    // The year chart needs a year of it.
    const months = solarMonths(series);
    const month = new Date(time).toISOString().slice(0, 7);
    if (!months.has(month) || months.size < 12) throw Error("Invalid solar");
  }
  const options = { metadata: { time } };
  if (feed.name === "aurora" || feed.name === "drap") {
    await kv.put(`${feed.name}/${time}`, body, { ...options, expirationTtl: retention });
    if (feed.name === "aurora") return;
  }
  await kv.put(feed.name, body, options);
}

// Stores every feed that is due.
export async function collectDue(cron: string, scheduledTime: number, kv: KVNamespace) {
  const slot = Math.floor(scheduledTime / (5 * minute)) * 5;
  const due = feeds.filter((feed) => (feed.name === "ion") === (cron === ionCron));
  // Let every feed finish before reporting a failure. The runtime may cancel
  // pending work once this handler rejects.
  const results = await Promise.allSettled(
    due.map(async (feed) => {
      const late = slot % periods[feed.name];
      const time = (slot - late) * minute;
      // A run may arrive twice, or after a later one.
      const key = slotted(feed.name) ? `${feed.name}/${time}` : feed.name;
      const existing = await kv.getWithMetadata<{ time: number }>(key, "stream");
      await existing.value?.cancel();
      if (existing.metadata && existing.metadata.time >= time) return;
      await collect(feed, slotted(feed.name) ? time : slot * minute, kv);
    }),
  );
  report(results);
}
