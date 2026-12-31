import { collectDue } from "./collect.ts";
import { heard } from "./heard.ts";
import { archive, isFeed, minute, periods } from "./periods.ts";

interface Env {
  WEATHER: KVNamespace;
}

// Keep the edge cache independent of the zone's browser cache TTL.
// Archived slots are immutable. Live keys must reach the edge on refresh.
function forBrowser(response: Response, archived: boolean) {
  if (archived) return response;
  const result = new Response(response.body, response);
  result.headers.set("Cache-Control", "private, no-store");
  return result;
}

// One archive at the same minute of each of the last 24 hours, for the 48-hour chart. This saves
// requests, but both archives together would exceed the CPU limit. The Free plan allows 100,000
// requests and as many KV reads a day. An archive that is not in the edge cache takes at least 24
// reads, so with many open charts the reads can run out first.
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
  scheduled: (event, env) => collectDue(event.cron, event.scheduledTime, env.WEATHER),
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const reports = /^\/api\/heard\/(\d{13})$/.exec(url.pathname);
    if (reports && request.method === "GET" && !url.search)
      return heard(request, Number(reports[1]), ctx);
    // Everything from the archive needs a slot, and only D-RAP has a latest copy as well.
    const match =
      /^\/api\/(?:(solar|flux|kp|drap)|(?:(drap|aurora|ion)|(drap|ion)-day)\/(\d{13}))$/.exec(
        url.pathname,
      );
    if (request.method !== "GET" || !match || url.search)
      return new Response(null, { status: 404 });
    const [, live, archived, day, stamp] = match;
    const name = live ?? archived ?? day;
    if (!isFeed(name)) return new Response(null, { status: 404 });
    const step = periods[name] * minute;
    const slot = Number(stamp);
    const age = Date.now() - slot;
    if (stamp && (slot % step !== 0 || age < 0 || age > (day ? 3600 : archive * 3600) * 1000))
      return new Response(null, { status: 404 });
    const cached = await caches.default.match(request);
    if (cached) return forBrowser(cached, Boolean(stamp));
    if (day) {
      const body = await pastDay(name, slot, step, env.WEATHER);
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
