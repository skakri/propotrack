import { regions } from "./es.ts";

interface Env {
  WEATHER: KVNamespace;
}
const minute = 60000;
const retention = 30 * 3600;
const feeds = [
  { name: "es", period: 10, path: "https://prop.kc2g.com/api/stations.json" },
  {
    name: "drap",
    path: "text/drap_global_frequencies.txt",
    period: 5,
    marker: "Valid At :",
    min: 40000,
  },
  {
    name: "aurora",
    path: "json/ovation_aurora_latest.json",
    period: 10,
    marker: '"Forecast Time"',
    min: 800000,
  },
  {
    name: "kp",
    path: "products/noaa-planetary-k-index-forecast.json",
    period: 15,
    marker: '"predicted"',
    min: 500,
  },
  {
    name: "solar",
    path: "json/solar-cycle/predicted-solar-cycle.json",
    period: 1440,
    marker: '"predicted_f10.7"',
    min: 500,
  },
];

async function collect(feed: (typeof feeds)[number], time: number, kv: KVNamespace) {
  const response = await fetch(
    feed.name === "es" ? feed.path : `https://services.swpc.noaa.gov/${feed.path}`,
  );
  if (!response.ok) throw Error(`${feed.name} ${response.status}`);
  if (feed.name === "es") {
    const cells = regions(await response.json<Parameters<typeof regions>[0]>(), time);
    await kv.put(`es/${time}`, JSON.stringify({ time, cells }), {
      metadata: { time },
      expirationTtl: retention,
    });
    return;
  }
  // Check the envelope here. Full grid validation runs in the browser.
  const body = await response.arrayBuffer();
  const sample = new TextDecoder().decode(feed.name === "aurora" ? body.slice(0, 512) : body);
  if (!feed.min || !feed.marker || body.byteLength < feed.min || !sample.includes(feed.marker))
    throw Error(`Invalid ${feed.name}`);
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

export default {
  async scheduled(event, env) {
    const slot = Math.floor(event.scheduledTime / (5 * minute)) * 5;
    // Let every feed finish before reporting a failure. The runtime may cancel
    // pending work once this handler rejects.
    const results = await Promise.allSettled(
      feeds.map(async (feed) => {
        const time = (slot - (slot % feed.period)) * minute;
        if (slot % feed.period !== 0) {
          const key = feed.period === 10 ? `${feed.name}/${time}` : feed.name;
          const existing = await env.WEATHER.getWithMetadata<{ time: number }>(key, "stream");
          await existing.value?.cancel();
          if (existing.metadata && existing.metadata.time >= time) return;
        }
        await collect(feed, feed.period === 10 ? time : slot * minute, env.WEATHER);
      }),
    );
    const errors = results.flatMap((r) => (r.status === "rejected" ? [r.reason] : []));
    if (errors.length) throw new AggregateError(errors, errors.map(String).join("; "));
  },
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const match = /^\/api\/(solar|kp|drap|aurora|es)(?:\/(\d{13}))?$/.exec(url.pathname);
    if (request.method !== "GET" || !match || url.search)
      return new Response(null, { status: 404 });
    const [, name, stamp] = match;
    const period = name === "aurora" || name === "es" ? 10 : 5;
    if (
      (period === 10 && !stamp) ||
      (stamp &&
        (!["drap", "aurora", "es"].includes(name) ||
          Number(stamp) % (period * minute) !== 0 ||
          Number(stamp) > Date.now() ||
          Number(stamp) < Date.now() - retention * 1000))
    )
      return new Response(null, { status: 404 });
    const cached = await caches.default.match(request);
    if (cached) return forBrowser(cached, Boolean(stamp));
    const data = await env.WEATHER.getWithMetadata<{ time: number }>(
      url.pathname.slice(5),
      "stream",
    );
    if (!data.value) return new Response(null, { status: 404 });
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
