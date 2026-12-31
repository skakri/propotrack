import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";
import { ionosphere, saved } from "../web/weather/feeds.ts";
import worker from "../worker/index.ts";

// Cloudflare runs the two schedules as separate invocations.
const [main, ion] = JSON.parse(readFileSync("wrangler.jsonc", "utf8")).triggers.crons as string[];

// As much of KV as the Worker uses, with the keys it asked for. Values are text or JSON.
function fakeKv(values: Record<string, unknown> = {}) {
  type Entry = { value: string; metadata: { time: number } | null };
  const store = new Map<string, Entry>();
  for (const [key, value] of Object.entries(values))
    store.set(key, {
      value: typeof value === "string" ? value : JSON.stringify(value),
      metadata: null,
    });
  const puts: string[] = [];
  const gets: string[] = [];
  let checks = 0;
  const WEATHER = {
    async put(
      key: string,
      body: string | ArrayBuffer,
      options: { metadata: { time: number }; expirationTtl?: number },
    ) {
      // Only the archive may expire.
      assert.equal(options.expirationTtl, key.includes("/") ? 108000 : undefined);
      puts.push(key);
      store.set(key, { value: await new Response(body).text(), metadata: options.metadata });
    },
    async get(key: string, type: "json" | "arrayBuffer") {
      gets.push(key);
      const entry = store.get(key);
      return entry ? new Response(entry.value)[type]() : null;
    },
    async getWithMetadata(key: string) {
      checks++;
      const entry = store.get(key);
      return {
        value: entry ? new Response(entry.value).body : null,
        metadata: entry?.metadata ?? null,
      };
    },
  };
  const json = (key: string) => JSON.parse(store.get(key)?.value ?? "null");
  return {
    env: { WEATHER: WEATHER as unknown as KVNamespace },
    puts,
    gets,
    json,
    reads: () => gets.length + checks,
  };
}

// The edge cache, by address. Node has none.
function fakeCaches(t: TestContext) {
  const store = new Map<string, Response>();
  const cache = {
    async match(request: Request) {
      return store.get(request.url)?.clone();
    },
    async put(request: Request, response: Response) {
      store.set(request.url, response);
    },
  };
  Object.assign(globalThis, { caches: { default: cache } });
  t.after(() => Reflect.deleteProperty(globalThis, "caches"));
  return store;
}

type Env = { WEATHER: KVNamespace };
const scheduled = async (cron: string, scheduledTime: number, env: Env) =>
  worker.scheduled({ cron, scheduledTime, noRetry() {} }, env);
const ask = (path: string, env: Env, method = "GET") => {
  const url = `https://example.test/api/${path}`;
  const request = new Request<unknown, IncomingRequestCfProperties>(url, { method });
  return worker.fetch(request, env, { waitUntil() {} } as unknown as ExecutionContext);
};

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

const solar = (flux: unknown) =>
  Array.from({ length: 24 }, (_, i) => ({
    "time-tag": new Date(Date.UTC(2026, 6 + i)).toISOString().slice(0, 7),
    "predicted_f10.7": flux,
  }));

// Every source works except GloTEC.
function upstream(url: string) {
  if (url.endsWith("essn.json"))
    return Response.json({ "24h": [{ time: december(20, 5) / 1000 + 3300, ssn: 24.6 }] });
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
  if (url.includes("alerts")) return Response.json([]);
  if (url.includes("gfz")) return Response.json({ datetime: [], Hp30: [] });
  if (url.includes("k-index"))
    return new Response(
      JSON.stringify([{ time_tag: "2026-12-20T06:00:00", kp: 2, observed: "predicted" }]).padEnd(
        600,
      ),
    );
  if (url.includes("solar-cycle")) return new Response(JSON.stringify(solar(120)).padEnd(600));
  if (url.includes("f107"))
    return Response.json([
      { time_tag: "2026-12-19T20:00:00", flux: 84, reporting_schedule: "Noon" },
    ]);
  if (url.includes("3-day-solar")) return new Response(days);
  if (url.includes("27-day")) return new Response(outlook);
  return new Response('Valid At : "Forecast Time"'.padEnd(800000));
}

test("cold start fills all feeds and later ticks respect the KV budget", async (t) => {
  const kv = fakeKv();
  const fetch = t.mock.method(globalThis, "fetch", async (url: string) => upstream(url));
  const start = Date.UTC(2026, 11, 20, 6, 5);
  // GloTEC is down throughout. The other sources still fill the snapshot.
  const run = async (offset: number) => {
    const scheduledTime = start + offset * 60000;
    await scheduled(main, scheduledTime, kv.env);
    await scheduled(ion, scheduledTime + 60000, kv.env).catch((error: Error) =>
      assert.match(error.message, /^glotec 404$/),
    );
  };
  await run(0);
  assert.equal(fetch.mock.callCount(), 12);
  for (const key of ["kp", "solar", "drap", `drap/${start}`]) assert.ok(kv.puts.includes(key));
  await run(5);
  assert.equal(fetch.mock.callCount(), 17);
  await run(10);
  assert.equal(fetch.mock.callCount(), 21);
  const slot = start - 5 * 60000;
  assert.deepEqual(kv.json(`ion/${slot}`), {
    time: slot,
    flux: [[start / 1000 - 600, 82.2]],
    cells: [{ lat: 50, lon: -10, muf: 22 }],
    regions: [],
  });
});

test("a day of collecting stays within 1,000 KV writes", async (t) => {
  let time = december(20);
  t.mock.method(globalThis, "fetch", async (url: string) =>
    url.endsWith("essn.json")
      ? Response.json({ "24h": [{ time: time / 1000 - 600, ssn: 24.6 }] })
      : upstream(url),
  );
  const kv = fakeKv();
  for (let i = 0; i < 288; i++) {
    time = december(20) + i * 300000;
    await scheduled(main, time, kv.env);
    // GloTEC is down, which costs no extra write.
    await scheduled(ion, time + 60000, kv.env).catch(() => {});
  }
  // Two for each D-RAP map, and one each for aurora, the ionosphere, Kp, flux and the solar cycle.
  assert.equal(kv.puts.length, 2 * 288 + 144 + 144 + 96 + 8 + 1);
  assert.equal(kv.puts.length, 969);
  // The visitors share 100,000 reads a day with these.
  assert.ok(kv.reads() < 2100, `${kv.reads()}`);
});

test("a failing feed is reported only after the other feeds are stored", async (t) => {
  const kv = fakeKv();
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url.includes("k-index")) return new Response(null, { status: 503 });
    // Let the failure settle first.
    await new Promise((resolve) => setTimeout(resolve, 5));
    return upstream(url);
  });
  const time = Date.UTC(2026, 11, 20, 6);
  await assert.rejects(scheduled(main, time, kv.env), /: kp 503$/);
  assert.deepEqual(kv.puts.sort(), [`aurora/${time}`, "drap", `drap/${time}`, "flux", "solar"]);
});

test("Kp is stored without the sources that failed", async (t) => {
  // The last series still has an interval that NOAA's table now leaves out.
  const kv = fakeKv({ kp: [{ time_tag: "2026-12-20T09:00:00", kp: 4, observed: "predicted" }] });
  t.mock.method(globalThis, "fetch", async (url: string) =>
    url.includes("alerts") || url.includes("gfz")
      ? new Response(null, { status: 503 })
      : upstream(url),
  );
  const time = Date.UTC(2026, 11, 20, 6);
  await assert.rejects(scheduled(main, time, kv.env), /alerts 503; Hp30 503/);
  assert.deepEqual(kv.gets, ["kp"]);
  assert.deepEqual(
    kv.json("kp").map((row: { kp: number }) => row.kp),
    [2, 4],
  );
});

test("the flux feed keeps the last good part of a source that fails", async (t) => {
  const time = december(20, 6);
  const run = async (down: string[]) => {
    const kv = fakeKv({
      flux: { far: { issued: 1, rows: [] }, near: { issued: 2, rows: [] } },
    });
    const fetch = t.mock.method(globalThis, "fetch", async (url: string) =>
      down.some((part) => url.includes(part)) ? new Response(null, { status: 503 }) : upstream(url),
    );
    const failed = await scheduled(main, time, kv.env).then(
      () => "",
      (error: Error) => error.message,
    );
    fetch.mock.restore();
    return [kv.puts.includes("flux") && kv.json("flux"), failed];
  };
  const measured = [[december(19, 20), 84]];
  const far = { issued: Date.UTC(2026, 11, 14, 7, 39), rows: [[december(23), 88]] };
  assert.deepEqual(await run([]), [{ measured, near, far }, ""]);
  const [kept, failed] = await run(["27-day"]);
  assert.deepEqual(kept, { measured, near, far: { issued: 1, rows: [] } });
  assert.match(failed, /27-day-outlook.txt 503/);
  // Without anything new the next tick tries again.
  assert.equal((await run(["f107", "3-day-solar", "27-day"]))[0], false);
});

test("a truncated series is rejected and a silent server is abandoned", async (t) => {
  const kv = fakeKv();
  const signals: (AbortSignal | undefined)[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    signals.push(init?.signal ?? undefined);
    const body = await upstream(url).text();
    const cut = url.includes("k-index") || url.includes("solar-cycle");
    return new Response(cut ? body.trimEnd().slice(0, -1).padEnd(600) : body);
  });
  const time = Date.UTC(2026, 11, 20, 6);
  await assert.rejects(scheduled(main, time, kv.env), /Invalid kp; Invalid solar/);
  assert.deepEqual(kv.puts.sort(), [`aurora/${time}`, "drap", `drap/${time}`, "flux"]);
  assert.ok(signals.length === 7 && signals.every(Boolean));
});

test("the ionosphere snapshot keeps the sources that worked", async (t) => {
  const time = Date.UTC(2026, 11, 20, 6);
  const kv = fakeKv();
  t.mock.method(globalThis, "fetch", async (url: string) =>
    url.endsWith("essn.json")
      ? Response.json({ "24h": [{ time: time / 1000, ssn: 35 }] })
      : new Response(null, { status: 503 }),
  );
  await assert.rejects(scheduled(ion, time, kv.env), /glotec 503.*stations 503/);
  assert.deepEqual(kv.json(`ion/${time}`), { time, flux: [[time / 1000, 90.3]] });
});

test("a solar cycle with unusable values does not replace the last good one", async (t) => {
  for (const [name, series] of [
    ["text for numbers", solar("110")],
    ["no month names", solar(110).map((row) => ({ ...row, "time-tag": "soon" }))],
    ["ends before today", solar(110).slice(0, 5)],
    ["not a list", { "predicted_f10.7": 110 }],
  ] as const) {
    const good = JSON.stringify(solar(120));
    const kv = fakeKv({ solar: good });
    const fetch = t.mock.method(globalThis, "fetch", async (url: string) =>
      url.includes("solar-cycle")
        ? new Response(JSON.stringify(series).padEnd(600))
        : upstream(url),
    );
    await assert.rejects(scheduled(main, december(20, 6), kv.env), /Invalid solar/, name);
    assert.deepEqual(kv.json("solar"), JSON.parse(good));
    fetch.mock.restore();
  }
});

test("an older effective flux does not replace a newer one", async (t) => {
  const slot = december(20, 6);
  const minute = 60000;
  const seconds = (age: number) => (slot - age * minute) / 1000;
  const run = async (age: number, before: number) => {
    const time = slot - 10 * minute;
    const flux = [[seconds(before), 123]];
    const kv = fakeKv({ [`ion/${time}`]: { time, flux } });
    const fetch = t.mock.method(globalThis, "fetch", async (url: string) =>
      url.endsWith("essn.json")
        ? Response.json({ "24h": [{ time: seconds(age), ssn: 24.2 }] })
        : new Response(null, { status: 503 }),
    );
    await scheduled(ion, slot, kv.env).catch(() => {});
    fetch.mock.restore();
    return kv.json(`ion/${slot}`);
  };
  // The kept value counts as saved, since nothing new came in.
  const time = slot;
  const kept = { time, measured: slot - 10 * minute, flux: [[seconds(20), 123]] };
  assert.deepEqual(await run(300, 20), kept);
  assert.deepEqual(await run(10, 20), { time, flux: [[seconds(10), 81.9]] });
});

test("both GloTEC requests share one time limit", async (t) => {
  const signals: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    if (!url.includes("glotec")) return upstream(url);
    signals.push(init?.signal);
    if (!url.endsWith("geojson_2d_urt.json")) return new Response(null, { status: 503 });
    assert.equal(new Headers(init?.headers).get("Range"), "bytes=-400");
    return new Response('"/products/glotec/a.geojson", "time_tag": "2026-12-20T05:30:00Z"}]');
  });
  await assert.rejects(
    scheduled(ion, december(20, 6), fakeKv().env),
    /^AggregateError: glotec 503$/,
  );
  assert.equal(signals.length, 2);
  assert.ok(signals[0] && signals[0] === signals[1]);
});

test("a failed source carries over its last good value until it is too old", async (t) => {
  const slot = Date.UTC(2026, 11, 20, 6);
  const minute = 60000;
  const flux = [[slot / 1000 - 1200, 90]];
  const run = async (previous: Record<string, object>) => {
    const kv = fakeKv(previous);
    await assert.rejects(scheduled(ion, slot, kv.env));
    return kv.json(`ion/${slot}`);
  };
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 503 }));
  // The slot before may be missing. Regional readings are too short-lived to reuse.
  const f2 = { time: slot - 50 * minute, fo: [1], cover: [2] };
  const older = { time: slot - 20 * minute, cells: [], regions: [], flux, f2 };
  const kept = { time: slot, measured: older.time, flux };
  assert.deepEqual(await run({ [`ion/${older.time}`]: older }), { ...kept, f2 });
  const stale = { ...older, f2: { ...f2, time: slot - 361 * minute } };
  assert.deepEqual(await run({ [`ion/${older.time}`]: stale }), kept);
  // The collector may have missed most of an hour.
  const gap = { ...older, time: slot - 50 * minute };
  assert.deepEqual(await run({ [`ion/${gap.time}`]: gap }), {
    ...kept,
    f2,
  });
  assert.equal(await run({}), null);
});

test("an outage keeps the age of the last measurement and ends after three days", async (t) => {
  const start = december(20, 6);
  const minute = 60000;
  const kv = fakeKv();
  let up = (_: string) => true;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (!up(url)) return new Response(null, { status: 503 });
    if (!url.endsWith("essn.json")) return upstream(url);
    return Response.json({ "24h": [{ time: Math.min(Date.now(), frozen) / 1000, ssn: 24.6 }] });
  });
  let frozen = Number.POSITIVE_INFINITY;
  t.mock.timers.enable({ apis: ["Date"], now: start });
  // Every slot, as in production. Returns the snapshot of the last one.
  let at = start - 10 * minute;
  const until = async (minutes: number) => {
    while (at < start + minutes * minute) {
      at += 10 * minute;
      t.mock.timers.setTime(at);
      await scheduled(ion, at, kv.env).catch(() => {});
    }
    return kv.json(`ion/${at}`);
  };
  // Beside flux, the readings of upstream() are fresh at the start only.
  const label = (snapshot: object) => {
    const found = ionosphere(JSON.stringify(snapshot), at);
    return saved(found?.measured ?? found?.time, at, true);
  };
  assert.equal(label(await until(0)), undefined);
  up = () => false;
  assert.equal(label(await until(40)), undefined);
  assert.equal(label(await until(50)), "Old data 06:00 UTC");
  const later = await until(360);
  assert.equal(label(later), "Old data 06:00 UTC");
  // The history stays for looking back.
  assert.deepEqual(later.flux, [[start / 1000, 82.2]]);
  // A source that answers with old data does not end the outage.
  frozen = start;
  up = (url) => url.endsWith("essn.json");
  assert.equal(label(await until(380)), "Old data 06:00 UTC");
  up = () => false;
  assert.match(`${label(await until(72 * 60))}`, /^Old data 20 Dec/);
  const writes = kv.puts.length;
  assert.equal(await until(73 * 60), null);
  assert.equal(kv.puts.length, writes);
  // Any source that measures again ends it.
  frozen = Number.POSITIVE_INFINITY;
  up = (url) => url.endsWith("essn.json");
  const back = await until(73 * 60 + 10);
  assert.equal(label(back), undefined);
  assert.equal(back.measured, undefined);
});

test("a run that arrives twice or late does not replace newer data", async (t) => {
  t.mock.method(globalThis, "fetch", async (url: string) => upstream(url));
  const kv = fakeKv();
  const time = december(20, 6);
  const minute = 60000;
  await scheduled(main, time + 5 * minute, kv.env);
  await scheduled(main, time + 10 * minute, kv.env);
  const { length } = kv.puts;
  await scheduled(main, time + 5 * minute, kv.env);
  await scheduled(main, time + 10 * minute, kv.env);
  assert.deepEqual(kv.puts.slice(length), []);
  t.mock.timers.enable({ apis: ["Date"], now: time + 10 * minute });
  fakeCaches(t);
  assert.equal((await ask("drap", kv.env)).headers.get("X-Collected"), String(time + 10 * minute));
});

test("live feeds bypass browser caching on both edge misses and hits", async (t) => {
  const cache = fakeCaches(t);
  const names = ["drap", "kp", "solar", "flux"];
  const { env } = fakeKv(Object.fromEntries(names.map((name) => [name, "valid"])));
  for (const name of names)
    for (let i = 0; i < 2; i++) {
      const response = await ask(name, env);
      assert.equal(response.headers.get("Cache-Control"), "private, no-store");
      assert.equal(await response.text(), "valid");
      const kept = cache.get(`https://example.test/api/${name}`);
      assert.equal(kept?.headers.get("Cache-Control"), "public, max-age=60");
    }
});

test("the browser learns when each answer was collected", async (t) => {
  t.mock.method(globalThis, "fetch", async (url: string) => upstream(url));
  const kv = fakeKv();
  const time = december(20, 6);
  t.mock.timers.enable({ apis: ["Date"], now: time });
  fakeCaches(t);
  await scheduled(main, time, kv.env);
  for (const path of ["drap", `drap/${time}`, "kp"])
    assert.equal((await ask(path, kv.env)).headers.get("X-Collected"), String(time), path);
});

test("one request returns the chart's past day, looking back like the map does", async (t) => {
  const minute = 60000;
  const slot = Math.floor(Date.now() / (5 * minute)) * 5 * minute;
  const hour = 60 * minute;
  const ionSlot = (time: number) => Math.floor(time / (10 * minute)) * 10 * minute;
  const values: Record<string, string> = {};
  for (let h = 1; h <= 24; h++) {
    values[`drap/${slot - h * hour}`] = `drap ${h}`;
    values[`ion/${ionSlot(slot - h * hour)}`] = `ion ${h}`;
  }
  // Hour 2 has only the slot before, hour 3 has nothing recent enough.
  delete values[`drap/${slot - 2 * hour}`];
  values[`drap/${slot - 2 * hour - 5 * minute}`] = "earlier";
  delete values[`ion/${ionSlot(slot - 3 * hour)}`];
  fakeCaches(t);
  const kv = fakeKv(values);
  const day = async (name: string, stamp: number) => {
    const parts = (await (await ask(`${name}/${stamp}`, kv.env)).text())
      .split("\x1e")
      .map((part) => {
        const end = part.indexOf("\n");
        return [part.slice(0, end), part.slice(end + 1)] as const;
      });
    assert.equal(parts.length, 24);
    return new Map(parts);
  };
  const drap = await day("drap-day", slot);
  assert.equal(drap.get(`drap/${slot - hour} ${slot - hour}`), "drap 1");
  assert.equal(drap.get(`drap/${slot - 2 * hour} ${slot - 2 * hour - 5 * minute}`), "earlier");
  const ion = await day("ion-day", ionSlot(slot));
  assert.equal(ion.get(`ion/${ionSlot(slot) - hour} ${ionSlot(slot) - hour}`), "ion 1");
  // Known to be missing, so the browser need not ask again.
  assert.equal(ion.get(`ion/${ionSlot(slot) - 3 * hour} 0`), "");
  const before = kv.gets.length;
  await day("drap-day", slot);
  assert.equal(kv.gets.length, before);
  for (const bad of [slot + 5 * minute, slot + 1, slot - 2 * hour])
    assert.equal((await ask(`drap-day/${bad}`, kv.env)).status, 404);
  assert.equal((await ask(`ion-day/${ionSlot(slot) - 5 * minute}`, kv.env)).status, 404);
});

test("a chart that no edge cache knows takes a fixed number of KV reads", async (t) => {
  fakeCaches(t);
  const slot = Math.floor(Date.now() / 600000) * 600000;
  const values: Record<string, string> = {};
  for (let h = 1; h <= 24; h++)
    for (const name of ["drap", "ion"]) values[`${name}/${slot - h * 3600000}`] = "found";
  for (const [kv, reads] of [
    [fakeKv(values), 48],
    [fakeKv(), 144],
  ] as const) {
    for (const name of ["drap", "ion"]) await ask(`${name}-day/${slot}`, kv.env);
    assert.equal(kv.reads(), reads);
    fakeCaches(t);
  }
});

test("data that is not there is an empty answer, and only a wrong address is an error", async (t) => {
  fakeCaches(t);
  const { env } = fakeKv();
  const slot = Math.floor(Date.now() / 600000) * 600000;
  for (const path of ["kp", `ion/${slot}`, `aurora/${slot}`, `drap/${slot}`]) {
    const response = await ask(path, env);
    assert.equal(response.status, 204, path);
    // The data may arrive any moment.
    assert.equal(response.headers.get("Cache-Control"), "no-store");
  }
  for (const path of ["ion", `ion/${slot + 1}`, `ion/${slot + 600000}`, "other"])
    assert.equal((await ask(path, env)).status, 404, path);
});

test("every address is either a product with the slot it needs or not found", async (t) => {
  const minute = 60000;
  const now = Date.UTC(2026, 11, 20, 6, 7);
  t.mock.timers.enable({ apis: ["Date"], now });
  fakeCaches(t);
  const { env } = fakeKv();
  const five = now - 2 * minute;
  const ten = now - 7 * minute;
  const status = async (path: string) => (await ask(path, env)).status;
  const live = ["solar", "flux", "kp", "drap"];
  for (const path of [...live, `drap/${five}`, `drap/${ten}`, `ion/${ten}`, `aurora/${ten}`])
    assert.equal(await status(path), 204, path);
  for (const path of [`drap-day/${five}`, `ion-day/${ten}`]) assert.equal(await status(path), 200);
  const hours = (count: number) => ten - count * 60 * minute;
  assert.equal(await status(`ion/${hours(29)}`), 204);
  for (const path of [
    ...["ion", "aurora", "drap-day", "ion-day", "aurora-day", "heard", "other", ""],
    ...["solar", "flux", "kp", "aurora-day", "kp-day", "other"].map((name) => `${name}/${ten}`),
    ...["ion", "aurora", "ion-day"].map((name) => `${name}/${five}`),
    ...["drap", "ion", "aurora"].flatMap((name) => [
      `${name}/${hours(30)}`,
      `${name}/${hours(-1)}`,
    ]),
    ...["drap-day", "ion-day"].flatMap((name) => [`${name}/${hours(1)}`, `${name}/${hours(-1)}`]),
    ...["kp/", "KP", "kp?a=1", `ion/${ten}?a=1`, `ion/${ten}/`, `ion/${ten}0`, "ion/123", "/kp"],
  ])
    assert.equal(await status(path), 404, path);
  assert.equal((await ask("kp", env, "POST")).status, 404);
});

test("live reports are one cached query for everyone and carry no callsigns", async (t) => {
  const minute = 60000;
  const slot = Math.floor((Date.now() - 6 * minute) / (10 * minute)) * 10 * minute;
  const cache = fakeCaches(t);
  const { env } = fakeKv();
  let answer = () => new Response('7,"JO","KO",12\n');
  const fetch = t.mock.method(globalThis, "fetch", async (_: string) => answer());
  for (let i = 0; i < 2; i++) {
    const response = await ask(`heard/${slot}`, env);
    assert.equal(await response.text(), '7,"JO","KO",12\n');
    assert.equal(response.headers.get("Cache-Control"), "public, max-age=600");
  }
  assert.equal(fetch.mock.callCount(), 1);
  const query = new URL(`${fetch.mock.calls[0].arguments[0]}`).searchParams.get("query") ?? "";
  assert.ok(query.includes(`toDateTime(${slot / 1000 - 1200},'UTC')`));
  assert.ok(query.includes("HAVING uniqExact(sa) >= 3 AND uniqExact(sb) >= 3"));
  // Too early, too old, or not a slot: never forwarded.
  for (const path of ["", `/${slot + 10 * minute}`, `/${slot - 60 * minute}`, `/${slot + 1}`])
    assert.equal((await ask(`heard${path}`, env)).status, 404, path);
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
      const response = await ask(`heard/${slot}`, env);
      assert.equal(response.status, 502);
      assert.equal(await response.text(), "");
      assert.equal(response.headers.get("Cache-Control"), "public, max-age=60");
    }
    assert.equal(fetch.mock.callCount(), calls + 1);
  }
});
