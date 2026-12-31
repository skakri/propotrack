import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { minute } from "../web/shared/time.ts";
import { series, space, weather } from "../web/weather/weather.ts";

const hour = 60 * minute;
const now = Date.UTC(2026, 11, 21, 12, 7);
const floor = (time: number, step: number) => Math.floor(time / (step * minute)) * step * minute;
const signal = new AbortController().signal;
const drap = (time: number, proton = "Normal") => {
  const rows = Array.from({ length: 90 }, (_, i) => `${89 - 2 * i} | ${"1 ".repeat(90)}`);
  const stamp = new Date(time).toISOString().slice(0, 16).replace("T", " ");
  return `# Product Valid At : ${stamp} UTC\n# Proton Message : ${proton} Proton Flux\n${rows.join("\n")}`;
};
const ion = (time: number) =>
  JSON.stringify({ time, flux: [[now / 1000 - 48 * 3600, 82]], regions: [], cells: [] });

// Serve every archive slot except the missing ones, singly and as the combined day.
function serve(t: TestContext, missing: string[] = [], day = true, proton?: string) {
  t.mock.timers.enable({ apis: ["Date"], now });
  const requests: string[] = [];
  const archive = (name: string, slot: number, period: number) => {
    for (let i = 0; i < 3; i++) {
      const time = slot - i * period * minute;
      if (!missing.includes(`${name}/${time}`))
        return { time, body: name === "drap" ? drap(time, proton) : ion(time) };
    }
  };
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const key = url.replace("/api/", "");
    requests.push(key);
    const [name, slot] = key.split("/");
    if (name.endsWith("-day")) {
      if (!day) return new Response(null, { status: 503 });
      const kind = name.slice(0, -4);
      const parts = Array.from({ length: 24 }, (_, i) => {
        const wanted = Number(slot) - (i + 1) * hour;
        const found = archive(kind, wanted, kind === "drap" ? 5 : 10);
        return `${kind}/${wanted} ${found?.time ?? 0}\n${found?.body ?? ""}`;
      });
      return new Response(parts.join("\x1e"));
    }
    if (missing.includes(key) || name === "solar" || name === "kp")
      return new Response(null, { status: 404 });
    const time = slot ? Number(slot) : floor(now, 5);
    return new Response(name === "drap" ? drap(time, proton) : ion(time), {
      headers: { "X-Collected": String(time) },
    });
  });
  return requests;
}
// Answers some requests differently, and the others as before.
function instead(t: TestContext, bodies: Record<string, string | undefined>) {
  const usual = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const response = await usual(url);
    const body = await response.text();
    const key = url.replace("/api/", "");
    if (/-day\//.test(key)) {
      const parts = body.split("\x1e").map((part) => {
        const [head] = part.split("\n");
        const other = bodies[head.split(" ")[0]];
        return other === undefined ? part : `${head}\n${other}`;
      });
      return new Response(parts.join("\x1e"));
    }
    const { status, headers } = response;
    return new Response(status === 200 ? (bodies[key] ?? body) : null, { status, headers });
  });
}
const past = Array.from({ length: 24 }, (_, i) => now - (i + 1) * hour);

test("the chart loads its past day in two requests", async (t) => {
  const requests = serve(t);
  const conditions = await series(now, signal);
  const hours = await Promise.all(past.map(conditions));
  assert.ok(hours.every((c) => c.ion && c.drap && c.flux === 82 && c.effective));
  assert.deepEqual(requests.filter((key) => key !== "solar" && key !== "kp").sort(), [
    `drap-day/${floor(now, 5)}`,
    `ion-day/${floor(now, 10)}`,
    `ion/${floor(now, 10)}`,
  ]);
  // The hours ahead share one more.
  requests.length = 0;
  await Promise.all(past.map((time) => conditions(2 * now - time)));
  assert.deepEqual(requests, ["drap"]);
});
test("the chart still works without the combined request", async (t) => {
  serve(t, [], false);
  const conditions = await series(now, signal);
  assert.ok((await Promise.all(past.map(conditions))).every((c) => c.ion && c.drap));
});
test("map and chart use the same inputs, also around missing slots", async (t) => {
  const event = "Moderate";
  const gap = [
    `ion/${floor(now - 2 * hour, 10)}`,
    `drap/${floor(now - 2 * hour, 5)}`,
    ...[0, 10, 20].map((m) => `ion/${floor(now - 5 * hour, 10) - m * minute}`),
  ];
  serve(t, gap, true, event);
  const live = await series(now, signal);
  for (const h of [-24, -5, -2, -1, 0, 1, 12, 24]) {
    const time = now + h * hour;
    const [map, chart] = await Promise.all([weather(time, false, signal), live(time)]);
    const inputs = (c: typeof map | typeof chart) => [
      c.flux,
      c.effective,
      c.ion?.time,
      c.drap?.valid,
    ];
    assert.deepEqual(inputs(chart), inputs(map), `${h} h`);
    // The proton event goes on after the last measurement.
    if (h > 0) assert.match(`${map.drap?.status}`, /held/);
  }
  assert.equal((await live(now - 5 * hour)).ion, undefined);
  // A shared link centres the chart on a past moment.
  const pinned = now - 6 * hour;
  const chart = await series(pinned, signal);
  for (const h of [-3, 0, 4])
    assert.equal(
      (await chart(pinned + h * hour)).ion?.time,
      (await weather(pinned + h * hour, false, signal)).ion?.time,
    );
});

test("a damaged or stale archive entry falls back to the one before, in the chart too", async (t) => {
  const requests = serve(t);
  const at = (h: number) => floor(now, 5) - h * hour;
  const ions = (h: number) => floor(now - h * hour, 10);
  instead(t, {
    [`drap/${at(1)}`]: drap(at(1) - 3 * hour),
    [`drap/${at(2)}`]: drap(at(2)).slice(0, 9000),
    [`ion/${ions(3)}`]: ion(ions(3)).slice(0, 40),
  });
  const chart = await series(now, signal);
  requests.length = 0;
  for (const h of [1, 2, 3, 4]) {
    const time = now - h * hour;
    const [there, map] = [await chart(time), await weather(time, false, signal)];
    assert.equal(there.drap?.valid, h < 3 ? at(h) - 5 * minute : at(h), `D-RAP ${h}`);
    assert.equal(there.ion?.time, h === 3 ? ions(h) - 10 * minute : ions(h), `ion ${h}`);
    assert.deepEqual([map.drap?.valid, map.ion?.time], [there.drap?.valid, there.ion?.time]);
  }
});

test("a past moment does not see what was measured after it", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now });
  const slot = floor(now, 10);
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const [name, stamp] = url.replace("/api/", "").split("/");
    if (name !== "ion") return new Response(null, { status: 404 });
    return new Response(ion(Number(stamp)), { headers: { "X-Collected": stamp } });
  });
  t.mock.timers.setTime(slot + 4 * minute);
  for (const [age, wanted] of [
    [-1, slot],
    [0, slot],
    [1, slot - 10 * minute],
  ]) {
    const time = slot - age * minute;
    const map = await weather(time, false, signal);
    const chart = await (await series(time, signal))(time);
    assert.equal(map.ion?.time, wanted, `map ${age}`);
    assert.equal(map.es?.time, wanted, `Es ${age}`);
    assert.equal(chart.ion?.time, wanted, `chart ${age}`);
  }
  // A forecast starts from the newest.
  assert.equal((await weather(slot + 60 * minute, false, signal)).ion?.time, slot);
});

test("a new slot is not asked for before the server has had time to fill it", async (t) => {
  const requests = serve(t);
  const slot = floor(now, 10) + 10 * minute;
  for (const [age, wanted] of [
    [0, slot - 10 * minute],
    [1, slot - 10 * minute],
    [9, slot],
  ]) {
    t.mock.timers.setTime(slot + age * minute);
    requests.length = 0;
    await weather(Date.now(), true, signal);
    const asked = requests.filter((key) => /^(ion|aurora)\//.test(key));
    assert.ok(asked.includes(`ion/${wanted}`) && asked.includes(`aurora/${wanted}`), `${age} min`);
    assert.ok(!asked.some((key) => Number(key.split("/")[1]) > wanted), `${age} min`);
  }
});

test("a stalled server holds the map up for one timeout, not one per slot", async (t) => {
  t.mock.method(
    globalThis,
    "fetch",
    (_: string, { signal }: RequestInit) =>
      new Promise((_, reject) =>
        signal?.addEventListener("abort", () => reject(Error("aborted")), { once: true }),
      ),
  );
  const start = performance.now();
  const conditions = await weather(Date.now(), true, signal);
  assert.ok(performance.now() - start < 4000);
  assert.equal(conditions.flux, undefined);
});

test("older snapshots stand in while the server has no new ones", async (t) => {
  const slots = [0, 10, 20, 60].map((age) => `ion/${floor(now, 10) - age * minute}`);
  serve(t, slots);
  const found = await weather(now, false, signal);
  assert.equal(found.collected, floor(now, 10) - 3 * hour);
  assert.deepEqual([found.flux, found.effective], [82, true]);
  // Sporadic E is too short-lived for that.
  assert.equal(found.es, undefined);
});

// As much of IndexedDB as idb-keyval uses. It opens the database once, so all tests share it.
const stored = new Map<string, unknown>();
function fakeDatabase(t: TestContext) {
  stored.clear();
  const answer = (result?: unknown) => {
    const request: Record<string, unknown> = { result };
    queueMicrotask(() => ((request.onsuccess ?? request.oncomplete) as () => void)?.());
    return request;
  };
  const objectStore = () => ({
    transaction: answer(),
    get: (key: string) => answer(stored.get(key)),
    put: (value: unknown, key: string) => void stored.set(key, value),
  });
  Object.defineProperty(globalThis, "indexedDB", {
    configurable: true,
    value: { open: () => answer({ transaction: () => ({ objectStore }) }) },
  });
  t.after(() => Reflect.deleteProperty(globalThis, "indexedDB"));
}

test("an older snapshot found in the archive stays when the connection goes", async (t) => {
  const slots = [0, 10, 20].map((age) => `ion/${floor(now, 10) - age * minute}`);
  fakeDatabase(t);
  serve(t, slots);
  const online = (value: boolean) =>
    Object.defineProperty(navigator, "onLine", { configurable: true, value });
  const before = await weather(now, false, signal);
  assert.equal(before.collected, floor(now, 10) - hour);
  t.mock.method(globalThis, "fetch", async () => {
    throw Error("offline");
  });
  online(false);
  t.after(() => Reflect.deleteProperty(navigator, "onLine"));
  const after = await weather(now, false, signal);
  assert.deepEqual([after.collected, after.flux, after.es], [before.collected, 82, undefined]);
});

test("a stored copy that does not reach the chosen time is not downloaded again", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now });
  fakeDatabase(t);
  const bodies: Record<string, unknown> = {
    kp: [{ time_tag: "2026-12-21T12:00:00", kp: 2, observed: "predicted" }],
    solar: [{ "time-tag": "2026-12", "predicted_f10.7": 118 }],
  };
  const asked: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const name = url.replace("/api/", "");
    if (!bodies[name]) return new Response(null, { status: 404 });
    asked.push(name);
    return new Response(JSON.stringify(bodies[name]), { headers: { "X-Collected": `${now}` } });
  });
  for (const days of [20, 21, 22])
    assert.equal((await weather(now + days * 24 * hour, false, signal)).kp, undefined);
  const present = await weather(now, false, signal);
  assert.deepEqual([present.kp?.kp, present.flux], [2, 118]);
  assert.deepEqual(asked.sort(), ["kp", "solar"]);
});

test("a copy from a clock that ran ahead does not count as fresh", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: now + 4 * hour });
  fakeDatabase(t);
  let asked = 0;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url !== "/api/kp") return new Response(null, { status: 404 });
    asked++;
    const rows = [{ time_tag: "2026-12-21T12:00:00", kp: 2, observed: "predicted" }];
    return new Response(JSON.stringify(rows), { headers: { "X-Collected": `${now}` } });
  });
  await weather(now, false, signal);
  t.mock.timers.setTime(now);
  await weather(now, false, signal);
  assert.equal(asked, 2);
});

test("an open page asks for flux and the solar cycle once the server has collected them again", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now });
  fakeDatabase(t);
  // The server collects flux every three hours and the solar cycle forecast at midnight.
  const midnight = Date.UTC(2026, 11, 22);
  const asked: [string, number][] = [];
  const bodies: Record<string, unknown> = {
    solar: [{ "time-tag": "2026-12", "predicted_f10.7": 118 }],
    flux: { measured: [[now - 16 * hour, 111]] },
  };
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const name = url.replace("/api/", "");
    if (!bodies[name]) return new Response(null, { status: 404 });
    const time = Date.now();
    asked.push([name, time]);
    const collected = floor(time, name === "flux" ? 180 : 1440);
    return new Response(JSON.stringify(bodies[name]), {
      headers: { "X-Collected": String(collected) },
    });
  });
  for (let time = now; time < midnight + 10 * minute; time += minute) {
    t.mock.timers.setTime(time);
    await weather(time, false, signal);
    await space(signal);
  }
  const at = (wanted: string) => asked.flatMap(([name, time]) => (name === wanted ? [time] : []));
  assert.deepEqual(at("solar"), [now, midnight + 3 * minute]);
  assert.deepEqual(at("flux"), [now, ...[15, 18, 21, 24].map((h) => Date.UTC(2026, 11, 21, h, 3))]);
});
