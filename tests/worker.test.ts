import assert from "node:assert/strict";
import test from "node:test";
import worker from "../worker/index.ts";

// Cloudflare runs the two schedules as separate invocations.
const main = "*/5 * * * *";
const ion = "1-56/5 * * * *";

const days =
  ":Issued: 2026 Dec 19 2200 UTC\n:Prediction_dates:   2026 Dec 20   2026 Dec 21   2026 Dec 22\n:10cm_flux:\n  82  84  86\n";
const outlook = ":Issued: 2026 Dec 14 0739 UTC\n2026 Dec 23     88           5          2\n";
const december = (day: number, hours = 0) => Date.UTC(2026, 11, day, hours);
const near = {
  issued: december(19, 22),
  rows: [
    [december(20), 82],
    [december(21), 84],
    [december(22), 86],
  ],
};

function noaa(url: string) {
  if (url.includes("alerts")) return Response.json([]);
  if (url.includes("gfz")) return Response.json({ datetime: [], Hp30: [] });
  if (url.includes("k-index"))
    return new Response(
      JSON.stringify([{ time_tag: "2026-12-20T06:00:00", kp: 2, observed: "predicted" }]).padEnd(
        600,
      ),
    );
  if (url.includes("solar-cycle"))
    return new Response(JSON.stringify([{ "predicted_f10.7": 120 }]).padEnd(600));
  if (url.includes("f107"))
    return Response.json([
      { time_tag: "2026-12-19T20:00:00", flux: 84, reporting_schedule: "Noon" },
    ]);
  if (url.includes("3-day-solar")) return new Response(days);
  if (url.includes("27-day")) return new Response(outlook);
  return new Response('Valid At : "Forecast Time"'.padEnd(800000));
}

test("cold start fills all feeds and later ticks respect the KV budget", async (t) => {
  const store = new Map();
  const env = {
    WEATHER: {
      async put(key: string, body: ArrayBuffer, options: { expirationTtl?: number }) {
        if (key.includes("/")) assert.equal(options.expirationTtl, 108000);
        store.set(key, { ...options, value: null, body });
      },
      async getWithMetadata(key: string) {
        return store.get(key) ?? { metadata: null, value: null };
      },
      async get() {
        return null;
      },
    },
  };
  const fetch = t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url.endsWith("essn.json"))
      return Response.json({ "24h": [{ time: start / 1000 - 600, ssn: 24.6 }] });
    if (url.includes("prop.kc2g.com"))
      return Response.json([
        {
          source: "giro",
          time: "2026-12-20T05:55:00",
          cs: 90,
          foes: 4,
          station: { latitude: "50", longitude: "350" },
        },
      ]);
    if (url.includes("glotec")) return new Response(null, { status: 404 });
    return noaa(url);
  });
  const start = Date.UTC(2026, 11, 20, 6, 5);
  // GloTEC is down throughout. The other sources still fill the snapshot.
  const run = async (offset: number) => {
    const scheduledTime = start + offset * 60000;
    await worker.scheduled({ cron: main, scheduledTime }, env);
    const late = { cron: ion, scheduledTime: scheduledTime + 60000 };
    await Promise.resolve(worker.scheduled(late, env)).catch((error: Error) =>
      assert.match(error.message, /^glotec 404$/),
    );
  };
  await run(0);
  assert.equal(fetch.mock.callCount(), 12);
  assert.ok(store.has("kp") && store.has("solar") && store.has("drap"));
  assert.ok(store.has(`drap/${start}`));
  await run(5);
  assert.equal(fetch.mock.callCount(), 17);
  await run(10);
  assert.equal(fetch.mock.callCount(), 21);
  const slot = start - 5 * 60000;
  assert.deepEqual(JSON.parse(store.get(`ion/${slot}`).body), {
    time: slot,
    flux: [[start / 1000 - 600, 82.2]],
    cells: [{ lat: 50, lon: -10, muf: 22 }],
    regions: [],
  });
});

test("a failing feed is reported only after the other feeds are stored", async (t) => {
  const store = new Set<string>();
  const env = {
    WEATHER: {
      async put(key: string) {
        store.add(key);
      },
      async getWithMetadata() {
        return { metadata: null, value: null };
      },
    },
  };
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url.includes("k-index")) return new Response(null, { status: 503 });
    // Let the failure settle first.
    await new Promise((resolve) => setTimeout(resolve, 5));
    return noaa(url);
  });
  const time = Date.UTC(2026, 11, 20, 6);
  await assert.rejects(
    async () => worker.scheduled({ cron: main, scheduledTime: time }, env),
    /: kp 503$/,
  );
  assert.deepEqual([...store].sort(), [`aurora/${time}`, "drap", `drap/${time}`, "flux", "solar"]);
});

test("Kp is stored without the sources that failed", async (t) => {
  const stored = new Map<string, string>();
  const env = {
    WEATHER: {
      async put(key: string, body: string) {
        stored.set(key, body);
      },
      async getWithMetadata() {
        return { metadata: null, value: null };
      },
      // The last series still has an interval that NOAA's table now leaves out.
      async get(key: string) {
        assert.equal(key, "kp");
        return [{ time_tag: "2026-12-20T09:00:00", kp: 4, observed: "predicted" }];
      },
    },
  };
  t.mock.method(globalThis, "fetch", async (url: string) =>
    url.includes("alerts") || url.includes("gfz") ? new Response(null, { status: 503 }) : noaa(url),
  );
  const time = Date.UTC(2026, 11, 20, 6);
  await assert.rejects(
    async () => worker.scheduled({ cron: main, scheduledTime: time }, env),
    /alerts 503; Hp30 503/,
  );
  const kp = JSON.parse(stored.get("kp") ?? "").map((row: { kp: number }) => row.kp);
  assert.deepEqual(kp, [2, 4]);
});

test("the flux feed keeps the last good part of a source that fails", async (t) => {
  const time = december(20, 6);
  const run = async (down: string[]) => {
    let stored = "";
    const env = {
      WEATHER: {
        async put(key: string, body: string) {
          if (key === "flux") stored = body;
        },
        async getWithMetadata() {
          return { metadata: null, value: null };
        },
        async get(key: string) {
          if (key !== "flux") return null;
          return { far: { issued: 1, rows: [] }, near: { issued: 2, rows: [] } };
        },
      },
    };
    const fetch = t.mock.method(globalThis, "fetch", async (url: string) =>
      down.some((part) => url.includes(part)) ? new Response(null, { status: 503 }) : noaa(url),
    );
    const failed = await Promise.resolve(
      worker.scheduled({ cron: main, scheduledTime: time }, env),
    ).then(
      () => "",
      (error: Error) => error.message,
    );
    fetch.mock.restore();
    return [stored && JSON.parse(stored), failed];
  };
  const measured = [[december(19, 20), 84]];
  const far = { issued: Date.UTC(2026, 11, 14, 7, 39), rows: [[december(23), 88]] };
  assert.deepEqual(await run([]), [{ measured, near, far }, ""]);
  const [kept, failed] = await run(["27-day"]);
  assert.deepEqual(kept, { measured, near, far: { issued: 1, rows: [] } });
  assert.match(failed, /27-day-outlook.txt 503/);
  // Without anything new the next tick tries again.
  assert.equal((await run(["f107", "3-day-solar", "27-day"]))[0], "");
});

test("a truncated series is rejected and a silent server is abandoned", async (t) => {
  const stored: string[] = [];
  const signals: (AbortSignal | undefined)[] = [];
  const env = {
    WEATHER: {
      async put(key: string) {
        stored.push(key);
      },
      async getWithMetadata() {
        return { metadata: null, value: null };
      },
    },
  };
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    signals.push(init?.signal ?? undefined);
    const body = await noaa(url).text();
    const cut = url.includes("k-index") || url.includes("solar-cycle");
    return new Response(cut ? body.trimEnd().slice(0, -1).padEnd(600) : body);
  });
  const time = Date.UTC(2026, 11, 20, 6);
  await assert.rejects(
    async () => worker.scheduled({ cron: main, scheduledTime: time }, env),
    /Invalid kp; Invalid solar/,
  );
  assert.deepEqual(stored.sort(), [`aurora/${time}`, "drap", `drap/${time}`, "flux"]);
  assert.ok(signals.length === 7 && signals.every(Boolean));
});

test("the ionosphere snapshot keeps the sources that worked", async (t) => {
  const time = Date.UTC(2026, 11, 20, 6);
  let stored = "";
  const env = {
    WEATHER: {
      async put(key: string, body: string) {
        if (key.startsWith("ion/")) stored = body;
      },
      async getWithMetadata() {
        return { metadata: null, value: null };
      },
      async get() {
        return null;
      },
    },
  };
  t.mock.method(globalThis, "fetch", async (url: string) =>
    url.endsWith("essn.json")
      ? Response.json({ "24h": [{ time: time / 1000, ssn: 35 }] })
      : new Response(null, { status: 503 }),
  );
  await assert.rejects(
    async () => worker.scheduled({ cron: ion, scheduledTime: time }, env),
    /glotec 503.*stations 503/,
  );
  assert.deepEqual(JSON.parse(stored), { time, flux: [[time / 1000, 90.3]] });
});

test("a failed source carries over its last good value until it is too old", async (t) => {
  const slot = Date.UTC(2026, 11, 20, 6);
  const minute = 60000;
  const flux = [[slot / 1000 - 1200, 90]];
  const run = async (previous: Record<string, object>) => {
    let stored = "";
    const env = {
      WEATHER: {
        async get(key: string) {
          return previous[key] ?? null;
        },
        async put(_: string, body: string) {
          stored = body;
        },
        async getWithMetadata() {
          return { metadata: null, value: null };
        },
      },
    };
    await assert.rejects(async () => worker.scheduled({ cron: ion, scheduledTime: slot }, env));
    return stored && JSON.parse(stored);
  };
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 503 }));
  // The slot before may be missing. Regional readings are too short-lived to reuse.
  const f2 = { time: slot - 50 * minute, fo: [1], cover: [2] };
  const older = { time: slot - 20 * minute, cells: [], regions: [], flux, f2 };
  assert.deepEqual(await run({ [`ion/${older.time}`]: older }), { time: slot, flux, f2 });
  const stale = { ...older, f2: { ...f2, time: slot - 361 * minute } };
  assert.deepEqual(await run({ [`ion/${older.time}`]: stale }), { time: slot, flux });
  assert.equal(await run({}), "");
});

test("live feeds bypass browser caching on both edge misses and hits", async () => {
  const original = globalThis.caches;
  const store = new Map();
  globalThis.caches = {
    default: {
      async match(request: Request) {
        return store.get(request.url)?.clone();
      },
      async put(request: Request, response: Response) {
        store.set(request.url, response);
      },
    },
  };
  const env = {
    WEATHER: {
      async getWithMetadata() {
        return { value: "valid", metadata: { time: Date.now() } };
      },
    },
  };
  const ctx = { waitUntil() {} };
  try {
    for (const name of ["drap", "kp", "solar", "flux"]) {
      const request = new Request(`https://example.test/api/${name}`);
      for (let i = 0; i < 2; i++) {
        const response = await worker.fetch(request, env, ctx);
        assert.equal(response.headers.get("Cache-Control"), "private, no-store");
        assert.equal(await response.text(), "valid");
        assert.equal(store.get(request.url).headers.get("Cache-Control"), "public, max-age=60");
      }
    }
  } finally {
    globalThis.caches = original;
  }
});

test("one request returns the chart's past day, looking back like the map does", async () => {
  const minute = 60000;
  const slot = Math.floor(Date.now() / (5 * minute)) * 5 * minute;
  const hour = 60 * minute;
  const ionSlot = (time: number) => Math.floor(time / (10 * minute)) * 10 * minute;
  const values = new Map<string, string>();
  for (let h = 1; h <= 24; h++) {
    values.set(`drap/${slot - h * hour}`, `drap ${h}`);
    values.set(`ion/${ionSlot(slot - h * hour)}`, `ion ${h}`);
  }
  // Hour 2 has only the slot before, hour 3 has nothing recent enough.
  values.delete(`drap/${slot - 2 * hour}`);
  values.set(`drap/${slot - 2 * hour - 5 * minute}`, "earlier");
  values.delete(`ion/${ionSlot(slot - 3 * hour)}`);
  const original = globalThis.caches;
  const cache = new Map<string, Response>();
  globalThis.caches = {
    default: {
      async match(request: Request) {
        return cache.get(request.url)?.clone();
      },
      async put(request: Request, response: Response) {
        cache.set(request.url, response);
      },
    },
  };
  let reads = 0;
  const env = {
    WEATHER: {
      async get(key: string) {
        reads++;
        const value = values.get(key);
        return value === undefined ? null : new TextEncoder().encode(value).buffer;
      },
    },
  };
  const ctx = { waitUntil() {} };
  const ask = (name: string, stamp: number) =>
    worker.fetch(new Request(`https://example.test/api/${name}/${stamp}`), env, ctx);
  const day = async (name: string, stamp: number) => {
    const parts = (await (await ask(name, stamp)).text()).split("\x1e").map((part) => {
      const end = part.indexOf("\n");
      return [part.slice(0, end), part.slice(end + 1)] as const;
    });
    assert.equal(parts.length, 24);
    return new Map(parts);
  };
  try {
    const drap = await day("drap-day", slot);
    assert.equal(drap.get(`drap/${slot - hour} ${slot - hour}`), "drap 1");
    assert.equal(drap.get(`drap/${slot - 2 * hour} ${slot - 2 * hour - 5 * minute}`), "earlier");
    const ion = await day("ion-day", ionSlot(slot));
    assert.equal(ion.get(`ion/${ionSlot(slot) - hour} ${ionSlot(slot) - hour}`), "ion 1");
    // Known to be missing, so the browser need not ask again.
    assert.equal(ion.get(`ion/${ionSlot(slot) - 3 * hour} 0`), "");
    const before = reads;
    await day("drap-day", slot);
    assert.equal(reads, before);
    for (const bad of [slot + 5 * minute, slot + 1, slot - 2 * hour])
      assert.equal((await ask("drap-day", bad)).status, 404);
    assert.equal((await ask("ion-day", ionSlot(slot) - 5 * minute)).status, 404);
  } finally {
    globalThis.caches = original;
  }
});

test("data that is not there is an empty answer, and only a wrong address is an error", async () => {
  const original = globalThis.caches;
  globalThis.caches = { default: { async match() {}, async put() {} } };
  const env = {
    WEATHER: { getWithMetadata: async () => ({ value: null, metadata: null }) },
  };
  const ask = (path: string) =>
    worker.fetch(new Request(`https://example.test/api/${path}`), env, { waitUntil() {} });
  const slot = Math.floor(Date.now() / 600000) * 600000;
  try {
    for (const path of ["kp", `ion/${slot}`, `aurora/${slot}`, `drap/${slot}`]) {
      const response = await ask(path);
      assert.equal(response.status, 204, path);
      // The data may arrive any moment.
      assert.equal(response.headers.get("Cache-Control"), "no-store");
    }
    for (const path of ["ion", `ion/${slot + 1}`, `ion/${slot + 600000}`, "other"])
      assert.equal((await ask(path)).status, 404, path);
  } finally {
    globalThis.caches = original;
  }
});

test("live reports are one cached query for everyone and carry no callsigns", async (t) => {
  const minute = 60000;
  const slot = Math.floor((Date.now() - 6 * minute) / (10 * minute)) * 10 * minute;
  const original = globalThis.caches;
  const cache = new Map<string, Response>();
  globalThis.caches = {
    default: {
      async match(request: Request) {
        return cache.get(request.url)?.clone();
      },
      async put(request: Request, response: Response) {
        cache.set(request.url, response);
      },
    },
  };
  let answer = () => new Response('7,"JO","KO",12\n');
  const fetch = t.mock.method(globalThis, "fetch", async (_: string) => answer());
  const ctx = { waitUntil() {} };
  const ask = (path: string) =>
    worker.fetch(new Request(`https://example.test/api/heard${path}`), {}, ctx);
  try {
    for (let i = 0; i < 2; i++) {
      const response = await ask(`/${slot}`);
      assert.equal(await response.text(), '7,"JO","KO",12\n');
      assert.equal(response.headers.get("Cache-Control"), "public, max-age=600");
    }
    assert.equal(fetch.mock.callCount(), 1);
    const query = new URL(fetch.mock.calls[0].arguments[0]).searchParams.get("query") ?? "";
    assert.ok(query.includes(`toDateTime(${slot / 1000 - 1200},'UTC')`));
    // Too early, too old, or not a slot: never forwarded.
    for (const path of ["", `/${slot + 10 * minute}`, `/${slot - 60 * minute}`, `/${slot + 1}`])
      assert.equal((await ask(path)).status, 404, path);
    assert.equal(fetch.mock.callCount(), 1);
    // Anything but field pairs stays here, and a failure is not retried for a minute.
    for (const bad of [
      () => new Response('7,"YL3ASK","KO",12\n'),
      () => new Response("DB::Exception"),
      () => new Response("busy", { status: 429 }),
    ]) {
      cache.clear();
      answer = bad;
      const calls = fetch.mock.callCount();
      for (let i = 0; i < 2; i++) {
        const response = await ask(`/${slot}`);
        assert.equal(response.status, 502);
        assert.equal(await response.text(), "");
        assert.equal(response.headers.get("Cache-Control"), "public, max-age=60");
      }
      assert.equal(fetch.mock.callCount(), calls + 1);
    }
  } finally {
    globalThis.caches = original;
  }
});
