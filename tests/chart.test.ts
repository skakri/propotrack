// The chart's requests as the Worker itself answers them.
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { hours } from "../web/shared/bands.ts";
import { minute } from "../web/shared/time.ts";
import { series } from "../web/weather/weather.ts";
import { fakeDatabase } from "./database.ts";
import { ask, fakeCaches, fakeKv } from "./server.ts";

// This project has the types of the Worker, which lack what only browsers know.
declare global {
  interface RequestInit {
    cache?: string;
  }
}

const hour = 60 * minute;
const now = Date.UTC(2026, 11, 21, 12, 7);
const signal = new AbortController().signal;
const floor = (time: number, step: number) => Math.floor(time / (step * minute)) * step * minute;
const drap = (time: number) => {
  const rows = Array.from({ length: 90 }, (_, i) => `${89 - 2 * i} | ${"1 ".repeat(90)}`);
  const stamp = new Date(time).toISOString().slice(0, 16).replace("T", " ");
  return `# Product Valid At : ${stamp} UTC\n# Proton Message : Normal Proton Flux\n${rows.join("\n")}`;
};

// A page and a server at one moment. Every edge starts cold. `lost` slots were never collected.
function visit(t: TestContext, { empty = false, lost = [] as string[] } = {}) {
  t.mock.timers.enable({ apis: ["Date"], now });
  fakeDatabase(t);
  const values: Record<string, string> = { drap: drap(floor(now, 5)) };
  for (let time = floor(now, 5); !empty && time > now - 30 * hour; time -= 5 * minute) {
    values[`drap/${time}`] = drap(time);
    if (time % (10 * minute) === 0)
      values[`ion/${time}`] = JSON.stringify({
        time,
        flux: [[now / 1000 - 48 * 3600, 82]],
        regions: [],
        cells: [],
      });
  }
  for (const key of lost) delete values[key];
  let kv = fakeKv(values);
  let calls: string[] = [];
  let online = true;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (!online) throw Error("offline");
    const path = url.replace("/api/", "");
    calls.push(path);
    return ask(path, kv.env);
  });
  return {
    disconnect: () => {
      online = false;
    },
    // Fills every column, and returns them with the requests and KV reads they took.
    async chart(centre: number) {
      fakeCaches(t);
      kv = fakeKv(values);
      calls = [];
      const conditions = await series(centre, signal);
      const columns = await Promise.all(hours.map((h) => conditions(centre + h * hour)));
      // What the browser keeps is written without waiting.
      await new Promise((resolve) => setTimeout(resolve, 5));
      return { columns, calls, reads: kv.reads(), failed: 0 };
    },
  };
}

test("a chart asks for its past in few requests, whatever its centre", async (t) => {
  for (const [name, shift, cold] of [
    ["now", 0, 7],
    ["an hour ahead", 1, 7],
    ["six hours ago", -6, 22],
    ["beyond the archive", 25, 5],
  ] as const)
    await t.test(name, async (t) => {
      const page = visit(t);
      const centre = now + shift * hour;
      const first = await page.chart(centre);
      const times = hours.map((h) => centre + h * hour);
      const past = times.flatMap((time, i) => (time <= now && time > now - 29 * hour ? [i] : []));
      for (const i of past) assert.ok(first.columns[i].drap && first.columns[i].ion, `${i}`);
      assert.ok(first.calls.length <= cold, `${first.calls.length}: ${first.calls}`);
      assert.ok(first.reads <= 70, `${first.reads} reads`);
      assert.equal(first.calls.filter((path) => /-day/.test(path)).length, past.length > 1 ? 2 : 0);
      // The second time the browser has them.
      const again = await page.chart(centre);
      assert.deepEqual(
        again.columns.map(({ drap, ion }) => [drap?.valid, ion?.time]),
        first.columns.map(({ drap, ion }) => [drap?.valid, ion?.time]),
      );
      assert.ok(again.calls.length <= 8, `${again.calls.length}: ${again.calls}`);
      t.diagnostic(
        `cold ${first.calls.length} requests, ${first.reads} reads; warm ${again.calls.length}, ${again.reads}`,
      );
    });
});

test("a chart without any records does not ask for each hour", async (t) => {
  const { columns, calls, reads } = await visit(t, { empty: true }).chart(now);
  assert.ok(columns.every(({ ion }) => !ion));
  assert.ok(calls.length <= 16 && reads <= 165, `${calls.length} ${reads}`);
});

test("the chart's Now column does not wait for the archive", async (t) => {
  visit(t);
  fakeCaches(t);
  const usual = globalThis.fetch;
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const live: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url.includes("-day/")) await held;
    if (url === "/api/drap") live.push(url);
    return usual(url);
  });
  // The page's clock is up to five minutes behind.
  for (const centre of [now, now - 4 * minute]) {
    const conditions = await series(centre, signal);
    const [first] = await Promise.all([conditions(centre), conditions(centre + hour)]);
    assert.ok(first.drap && first.ion);
    release();
    assert.ok((await conditions(centre - hour)).drap);
  }
  // The hours ahead need the same grid for a proton event.
  assert.equal(live.length, 1);
});

test("a chart leaves its corrections for hours without a snapshot of their own", async (t) => {
  const key = (h: number, late: number) => `ion/${floor(now - h * hour, 10) - late * minute}`;
  const page = visit(t, { lost: [key(3, 0), key(5, 0), key(5, 10)] });
  const { columns } = await page.chart(now);
  const { weather } = await import("../web/weather/weather.ts");
  page.disconnect();
  for (const [h, late] of [
    [2, 0],
    [3, 10],
    [5, 20],
  ]) {
    const time = floor(now - h * hour, 10) - late * minute;
    assert.equal(columns[24 - h].ion?.time, time);
    assert.equal((await weather(now - h * hour, false, signal)).ion?.time, time, `${h} h ago`);
  }
});

test("an hour that the server does not have may still be in the browser", async (t) => {
  const page = visit(t);
  await page.chart(now);
  const stored = floor(now - 4 * hour, 10);
  // The next chart finds an empty archive, for example after the collector had to start afresh.
  const usual = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const response = await usual(url);
    if (!url.includes("ion-day/")) return response;
    const parts = (await response.text()).split("\x1e").map((part) => part.split(" ")[0]);
    return new Response(parts.map((key) => `${key} 0\n`).join("\x1e"));
  });
  const later = now + 5 * minute;
  t.mock.timers.setTime(later);
  const { columns } = await page.chart(later);
  assert.equal(columns[20].ion?.time, stored);
});
