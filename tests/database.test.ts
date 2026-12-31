// In a process of its own, because the library opens the database once.
import assert from "node:assert/strict";
import test from "node:test";
import { minute } from "../web/shared/time.ts";
import { weather } from "../web/weather/weather.ts";
import { fakeDatabase } from "./database.ts";

test("a database that does not open costs one short wait, and is used once it does", async (t) => {
  const now = Date.UTC(2026, 11, 21, 12, 7);
  const open = fakeDatabase(t, true);
  t.mock.method(Date, "now", () => now);
  let asked = 0;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    asked++;
    if (url !== "/api/kp") return new Response(null, { status: 404 });
    const rows = [{ time_tag: "2026-12-21T12:00:00", kp: 2, observed: "predicted" }];
    return new Response(JSON.stringify(rows), { headers: { "X-Collected": `${now}` } });
  });
  const map = async () => {
    const start = performance.now();
    const { kp } = await weather(now, true, new AbortController().signal);
    assert.equal(kp?.kp, 2);
    return performance.now() - start;
  };
  const first = await map();
  assert.ok(first < 1500, `${first} ms`);
  const second = await map();
  assert.ok(second < 300, `${second} ms`);
  // It opens after all, and what was downloaded meanwhile is stored.
  open();
  await new Promise((resolve) => setTimeout(resolve, 20));
  await map();
  const before = asked;
  t.mock.method(globalThis, "fetch", async () => {
    throw Error("offline");
  });
  await map();
  assert.ok(before > 0);
  // Without a connection there is nothing else to wait for.
  t.mock.method(Date, "now", () => now + 10 * minute);
  await map();
});
