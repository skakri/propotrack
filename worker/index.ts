import { layers, regions } from "./es.ts";
import { type F2, type Flux, fluxHistory, glotec } from "./f2.ts";
import { daily, type FluxDays, monthly, noon } from "./flux.ts";
import { heard } from "./heard.ts";
import {
  type Alert,
  type Hp30,
  type Kp,
  mergeKp,
  type Reading,
  readings,
  type Warning,
  warnings,
} from "./kp.ts";
import { type Feed, periods } from "./periods.ts";

interface Env {
  WEATHER: KVNamespace;
}
const minute = 60000;
const retention = 30 * 3600;
// A download that outlives its tick could overwrite newer data.
const patience = 20000;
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

async function kc2g<T>(name: string) {
  const response = await fetch(`https://prop.kc2g.com/api/${name}.json`, {
    signal: AbortSignal.timeout(patience),
  });
  if (!response.ok) throw Error(`${name} ${response.status}`);
  return response.json<T>();
}

// The index lists a month of files and ends with the newest. Fetch just its tail.
async function newestGlotec(now: number) {
  const base = "https://services.swpc.noaa.gov";
  const signal = AbortSignal.timeout(patience);
  const index = await fetch(`${base}/products/glotec/geojson_2d_urt.json`, {
    headers: { Range: "bytes=-400" },
    signal,
  });
  if (!index.ok) throw Error(`glotec ${index.status}`);
  const entry = /"(\/products\/glotec\/[\w/.]+)", "time_tag": "([\dT:-]+Z)"\}\]\s*$/.exec(
    await index.text(),
  );
  const time = Date.parse(entry?.[2] ?? "");
  // The product normally trails real time by about half an hour.
  if (!entry || !(Math.abs(now - time) <= 90 * minute)) throw Error("Stale glotec");
  const response = await fetch(base + entry[1], { signal });
  if (!response.ok || !response.body) throw Error(`glotec ${response.status}`);
  return glotec(response.body, time);
}

// Throw one error naming every failure, after all the work has settled.
function report(results: PromiseSettledResult<unknown>[]) {
  const errors = results.flatMap((r) => (r.status === "rejected" ? [r.reason] : []));
  if (errors.length) throw new AggregateError(errors, errors.map((e) => e.message).join("; "));
}

type Snapshot = { flux?: Flux; f2?: F2 };

// Flux and GloTEC carry their own timestamps and the browser fades them with age, so an earlier
// value beats none. Regional readings are only good for minutes and are never reused.
async function lastGood(time: number, kv: KVNamespace): Promise<Snapshot> {
  for (let i = 1; i <= 3; i++) {
    const found = await kv.get<Snapshot>(`ion/${time - 10 * i * minute}`, "json");
    if (!found) continue;
    const { flux, f2 } = found;
    return { flux, f2: f2 && time - f2.time <= 360 * minute ? f2 : undefined };
  }
  return {};
}

// One compact snapshot holds everything derived from ionospheric measurements.
// Sources fail independently. A missing field tells the browser to do without it.
async function collectIon(time: number, kv: KVNamespace) {
  const results = await Promise.allSettled([
    kc2g<Parameters<typeof fluxHistory>[0]>("essn").then((data) => ({ flux: fluxHistory(data) })),
    newestGlotec(time).then((f2) => ({ f2 })),
    kc2g<Parameters<typeof regions>[0]>("stations").then((rows) => ({
      cells: regions(rows, time),
      regions: layers(rows, time),
    })),
  ]);
  const [flux, f2] = results;
  const previous =
    flux.status === "rejected" || f2.status === "rejected" ? await lastGood(time, kv) : {};
  const snapshot = Object.assign(
    { ...previous },
    ...results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : [])),
  );
  if (Object.values(snapshot).some(Boolean))
    await kv.put(`ion/${time}`, JSON.stringify({ time, ...snapshot }), {
      metadata: { time },
      expirationTtl: retention,
    });
  report(results);
}

async function json<T>(name: string, url: string) {
  const response = await fetch(url, { signal: AbortSignal.timeout(patience) });
  if (!response.ok) throw Error(`${name} ${response.status}`);
  return response.json<T>();
}

// NOAA's table is required. Warnings, the live index and the last series only improve it.
async function collectKp(table: Kp[], time: number, kv: KVNamespace) {
  const stamp = (at: number) => `${new Date(at).toISOString().slice(0, 19)}Z`;
  const range = `start=${stamp(time - 240 * minute)}&end=${stamp(time)}`;
  const extras = await Promise.allSettled([
    json<Alert[]>("alerts", "https://services.swpc.noaa.gov/products/alerts.json").then(warnings),
    json<Hp30>("Hp30", `https://kp.gfz.de/app/json/?${range}&index=Hp30`).then(readings),
    kv.get<Kp[]>("kp", "json").then((rows) => rows ?? []),
  ]);
  const [storms, live, previous] = extras.map((r) => (r.status === "fulfilled" ? r.value : []));
  const rows = mergeKp(table, storms as Warning[], live as Reading[], time, previous as Kp[]);
  await kv.put("kp", JSON.stringify(rows), { metadata: { time } });
  report(extras);
}

// Measured and predicted F10.7 for the space weather panel. The model never sees them.
async function collectFlux(time: number, kv: KVNamespace) {
  const load = async <T>(path: string, parse: (response: Response) => Promise<T>) => {
    const response = await fetch(`https://services.swpc.noaa.gov/${path}`, {
      signal: AbortSignal.timeout(patience),
    });
    if (!response.ok) throw Error(`${path} ${response.status}`);
    return parse(response);
  };
  const results = await Promise.allSettled([
    load("json/f107_cm_flux.json", async (r) => ({ measured: noon(await r.json()) })),
    load("text/3-day-solar-geomag-predictions.txt", async (r) => ({ near: daily(await r.text()) })),
    load("text/27-day-outlook.txt", async (r) => ({ far: monthly(await r.text()) })),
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
  const response = await fetch(`https://services.swpc.noaa.gov/${feed.path}`, {
    signal: AbortSignal.timeout(patience),
  });
  if (!response.ok) throw Error(`${feed.name} ${response.status}`);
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
  }
  const options = { metadata: { time } };
  if (feed.name === "aurora" || feed.name === "drap") {
    await kv.put(`${feed.name}/${time}`, body, { ...options, expirationTtl: retention });
    if (feed.name === "aurora") return;
  }
  await kv.put(feed.name, body, options);
}

// Keep the edge cache independent of the zone's browser cache TTL.
// Archived slots are immutable. Live keys must reach the edge on refresh.
function forBrowser(response: Response, archived: boolean) {
  if (archived) return response;
  const result = new Response(response.body, response);
  result.headers.set("Cache-Control", "private, no-store");
  return result;
}

// One archive at the same minute of each of the last 24 hours, for the 48-hour chart. Requests are
// the scarcest quota on the Free plan, but both archives together would exceed its CPU limit.
// Parts are separated by U+001E and start with a line holding the key and the time actually
// found, which may be up to two slots earlier. Zero means there is nothing to find.
async function pastDay(name: string, slot: number, step: number, kv: KVNamespace) {
  const encoder = new TextEncoder();
  const parts = await Promise.all(
    Array.from({ length: 24 }, async (_, hour) => {
      const time = slot - (hour + 1) * 60 * minute;
      for (let i = 0; i < 3; i++) {
        const found = time - i * step;
        const body = await kv.get(`${name}/${found}`, "arrayBuffer");
        if (body) return [encoder.encode(`${name}/${time} ${found}\n`), new Uint8Array(body)];
      }
      return [encoder.encode(`${name}/${time} 0\n`)];
    }),
  );
  const separator = encoder.encode("\u001e");
  const pieces = parts.flatMap((part, i) => (i ? [separator, ...part] : part));
  const result = new Uint8Array(pieces.reduce((sum, piece) => sum + piece.length, 0));
  let at = 0;
  for (const piece of pieces) {
    result.set(piece, at);
    at += piece.length;
  }
  return result;
}

export default {
  async scheduled(event, env) {
    const slot = Math.floor(event.scheduledTime / (5 * minute)) * 5;
    const due = feeds.filter((feed) => (feed.name === "ion") === (event.cron === ionCron));
    // Let every feed finish before reporting a failure. The runtime may cancel
    // pending work once this handler rejects.
    const results = await Promise.allSettled(
      due.map(async (feed) => {
        const late = slot % periods[feed.name];
        const time = (slot - late) * minute;
        if (late) {
          const key = slotted(feed.name) ? `${feed.name}/${time}` : feed.name;
          const existing = await env.WEATHER.getWithMetadata<{ time: number }>(key, "stream");
          await existing.value?.cancel();
          if (existing.metadata && existing.metadata.time >= time) return;
        }
        await collect(feed, slotted(feed.name) ? time : slot * minute, env.WEATHER);
      }),
    );
    report(results);
  },
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const reports = /^\/api\/heard\/(\d{13})$/.exec(url.pathname);
    if (reports && request.method === "GET" && !url.search)
      return heard(request, Number(reports[1]), ctx);
    const match = /^\/api\/(solar|flux|kp|drap|aurora|ion|drap-day|ion-day)(?:\/(\d{13}))?$/.exec(
      url.pathname,
    );
    if (request.method !== "GET" || !match || url.search)
      return new Response(null, { status: 404 });
    const [, name, stamp] = match;
    const day = name.endsWith("-day");
    const feed = name.replace("-day", "") as Feed;
    const step = periods[feed] * minute;
    if (
      ((slotted(name) || day) && !stamp) ||
      (stamp &&
        ((!day && !["drap", "aurora", "ion"].includes(name)) ||
          Number(stamp) % step !== 0 ||
          Number(stamp) > Date.now() ||
          Number(stamp) < Date.now() - (day ? 3600 : retention) * 1000))
    )
      return new Response(null, { status: 404 });
    const cached = await caches.default.match(request);
    if (cached) return forBrowser(cached, Boolean(stamp));
    if (day) {
      const body = await pastDay(feed, Number(stamp), step, env.WEATHER);
      const headers = { "Content-Type": "text/plain", "Cache-Control": "public, max-age=1800" };
      ctx.waitUntil(caches.default.put(request, new Response(body, { headers })));
      return new Response(body, { headers });
    }
    const data = await env.WEATHER.getWithMetadata<{ time: number }>(
      url.pathname.slice(5),
      "stream",
    );
    // Not collected yet, or a gap. The browser looks further back.
    if (!data.value)
      return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
    const response = new Response(data.value, {
      headers: {
        "Content-Type": name === "drap" ? "text/plain" : "application/json",
        "X-Collected": String(data.metadata?.time),
        "Cache-Control": `public, max-age=${stamp ? 1800 : 60}`,
      },
    });
    ctx.waitUntil(caches.default.put(request, response.clone()));
    return forBrowser(response, Boolean(stamp));
  },
} satisfies ExportedHandler<Env>;
