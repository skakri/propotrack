import assert from "node:assert/strict";
import test from "node:test";
import { minute } from "../web/shared/time.ts";
import { effectiveFlux, ionosphere } from "../web/weather/feeds.ts";
import { fluxHistory, glotec } from "../worker/f2.ts";
import worker from "../worker/index.ts";

const time = Date.UTC(2026, 11, 20, 12);
const hour = 60 * minute;
test("effective flux history is thinned to hourly values ending with the newest", () => {
  const rows = Array.from({ length: 9 }, (_, i) => ({ time: i * 900, ssn: i / 8 }));
  assert.deepEqual(fluxHistory({ "24h": rows }, 7200 * 1000), [
    [0, 63.8],
    [3600, 64.1],
    [7200, 64.5],
  ]);
  // The model turns flux back into sunspot number with the same curve. KC2G's own sfi does not.
  const [[, flux]] = fluxHistory({ "24h": [{ time: 0, ssn: 100 }] }, 0);
  assert.equal(
    Math.round((Math.sqrt(0.728 ** 2 + 0.00356 * (flux - 63.75)) - 0.728) / 0.00178),
    100,
  );
  const row = (time: unknown, ssn: unknown) => ({ time, ssn }) as { time: number; ssn: number };
  const now = 1.8e12;
  const newest = now / 1000;
  assert.equal(fluxHistory({ "24h": [row(newest + 600, 100)] }, now).length, 1);
  for (const bad of [
    [],
    [row(newest, 900)],
    // Null counts as 0 in a comparison, which would make up a flux of 63.8.
    [row(newest, null)],
    [row(newest, "100")],
    [row(`${newest}`, 100)],
    // Milliseconds, a clock that is ahead, and rows out of order.
    [row(now, 100)],
    [row(newest + 3600, 100)],
    [row(newest, 100), row(newest - 900, 100)],
  ])
    assert.throws(() => fluxHistory({ "24h": bad }, now), /Invalid/, JSON.stringify(bad));
});
test("effective flux covers its history and persists for three days", () => {
  const flux: [number, number][] = [
    [time / 1000 - 3600, 80],
    [time / 1000, 90],
  ];
  assert.equal(effectiveFlux(flux, time - 30 * minute), 80);
  assert.equal(effectiveFlux(flux, time + 24 * hour), 90);
  assert.equal(effectiveFlux(flux, time - 2 * hour), undefined);
  assert.equal(effectiveFlux(flux, time + 73 * hour), undefined);
  assert.equal(effectiveFlux(undefined, time), undefined);
});
test("ionosphere snapshots expire and drop malformed flux", () => {
  const text = JSON.stringify({ time, flux: [[time / 1000, 90]] });
  assert.deepEqual(ionosphere(text, time)?.flux, [[time / 1000, 90]]);
  assert.equal(ionosphere(text, time)?.es, undefined);
  assert.equal(ionosphere(text, time + 41 * minute), undefined);
  assert.equal(ionosphere(text.replace("90]", "null]"), time)?.flux, undefined);
});

// Same layout as the upstream file: indented, cells west to east and south to north, metadata last.
function upstream(change = (_: number) => ({}), shift = (_: number) => 0) {
  const document = {
    type: "FeatureCollection",
    features: Array.from({ length: 72 * 72 }, (_, i) => ({
      type: "Feature",
      geometry: {
        type: "Point",
        coordinates: [-177.5 + 5 * (i % 72) + shift(i), -88.75 + 2.5 * Math.floor(i / 72)],
      },
      properties: {
        tec: 8.757724541492374,
        anomaly: -0.2043843005965602,
        hmF2: 299.384261518944,
        NmF2: 1e12 + 0.25,
        quality_flag: i < 36 * 72 ? 0 : 5,
        ...change(i),
      },
    })),
    metadata: { variables: { NmF2: { units: "el/m^3" } } },
  };
  return new TextEncoder().encode(JSON.stringify(document, null, 4));
}
// Workers fill the caller's buffer and hand back a view of it, short only at the end.
function download(bytes: Uint8Array) {
  let at = 0;
  const reader = {
    async readAtLeast(_: number, view: Uint8Array<ArrayBuffer>) {
      const part = bytes.subarray(at, at + view.length);
      at += part.length;
      const { byteOffset } = view; // zero once the buffer is transferred
      const value = new Uint8Array(view.buffer.transfer(), byteOffset, part.length);
      value.set(part);
      return { value, done: part.length === 0 };
    },
    async cancel() {},
  };
  return { getReader: () => reader } as unknown as ReadableStream<Uint8Array>;
}
const parse = (bytes: Uint8Array, chunk?: number) => glotec(download(bytes), time, chunk);

test("GloTEC is resampled to the model grid with its coverage", async () => {
  const f2 = await parse(upstream());
  assert.equal(f2.fo.length, 37 * 72);
  assert.ok(f2.fo.every((fo) => fo === 898));
  // Rows are 5 degrees apart. The equator straddles both halves.
  assert.deepEqual([f2.cover[0], f2.cover[18 * 72], f2.cover[36 * 72]], [0, 10, 20]);
  // The antimeridian averages the first and last columns.
  const seam = await parse(upstream((i) => (i % 72 === 71 ? { NmF2: 4e12 } : {})));
  assert.deepEqual([seam.fo[720], seam.fo[721], seam.fo[720 + 71]], [1347, 898, 1347]);
});
test("GloTEC does not depend on where the download is split", async () => {
  // Every cell differs, so a lost, repeated or cut value changes the result.
  const bytes = upstream((i) => ({ NmF2: 1e11 + i * 123456789, quality_flag: i % 6 }));
  const whole = await parse(bytes, bytes.length + 1);
  for (const chunk of [1500, 1999, 4096, 65536])
    assert.deepEqual(await parse(bytes, chunk), whole, String(chunk));
});
test("GloTEC rejects a grid that starts or ends elsewhere", async () => {
  for (const cell of [0, 72 * 72 - 1])
    await assert.rejects(
      parse(
        upstream(
          () => ({}),
          (i) => (i === cell ? 1 : 0),
        ),
      ),
      /Invalid glotec/,
    );
});
test("GloTEC cells without a value leave the rest of the grid usable", async () => {
  // NOAA marks them with -999 and may still give them the best quality flag.
  const gaps = (missing: number[]) => (i: number) => (missing.includes(i) ? { NmF2: -999 } : {});
  const corners = [4287, 4288, 4359, 4360]; // the cells around node 30 x 72 + 40
  const one = await parse(upstream(gaps([4287])));
  assert.deepEqual([one.fo[2200], one.cover[2200]], [898, 15]);
  const all = await parse(upstream(gaps(corners)));
  assert.equal(all.cover[2200], 0);
  assert.ok(all.fo.every((fo, k) => k === 2200 || fo === 898));
  const decoded = ionosphere(JSON.stringify({ time, f2: all }), time)?.f2;
  assert.ok(decoded);
  // Too many gaps mean the file is broken and an older one is better.
  await assert.rejects(parse(upstream((i) => (i % 10 ? {} : { NmF2: -999 }))), /Invalid glotec/);
  await assert.rejects(parse(upstream((i) => (i === 9 ? { NmF2: -5e11 } : {}))), /Invalid glotec/);
});
test("GloTEC rejects truncated or implausible grids", async () => {
  await assert.rejects(parse(upstream().slice(0, -5000)), /Invalid glotec/);
  await assert.rejects(parse(new Uint8Array()), /Invalid glotec/);
  for (const NmF2 of [null, 1, 1e22])
    await assert.rejects(parse(upstream((i) => (i === 9 ? { NmF2 } : {}))), /Invalid glotec/);
  await assert.rejects(parse(upstream((i) => (i === 9 ? { quality_flag: 7 } : {}))), /Invalid/);
});
test("F2 grids are decoded only when complete", () => {
  const f2 = { time, fo: Array(37 * 72).fill(898), cover: Array(37 * 72).fill(10) };
  const parsed = ionosphere(JSON.stringify({ time, f2 }), time)?.f2;
  assert.ok(parsed && Math.abs(parsed.fo[5] - 8.98) < 1e-6 && parsed.cover[5] === 0.5);
  f2.fo.pop();
  assert.equal(ionosphere(JSON.stringify({ time, f2 }), time)?.f2, undefined);
});

test("the collector stores the newest GloTEC grid, unless it is stale", async (t) => {
  const file = upstream();
  for (const [stamp, stored] of [
    ["2026-12-20T11:30:00Z", Date.UTC(2026, 11, 20, 11, 30)],
    ["2026-12-20T10:00:00Z", undefined],
  ] as const) {
    t.mock.method(globalThis, "fetch", async (url: string) =>
      url.endsWith("geojson_2d_urt.json")
        ? new Response(`"/products/glotec/a.geojson", "time_tag": "${stamp}"}]`)
        : url.endsWith("a.geojson")
          ? { ok: true, body: download(file) }
          : new Response(null, { status: 503 }),
    );
    let snapshot = "{}";
    const WEATHER = {
      get: async () => null,
      getWithMetadata: async () => ({ value: null, metadata: null }),
      put: async (_: string, body: string) => {
        snapshot = body;
      },
    } as unknown as KVNamespace;
    const event = { cron: "1-56/5 * * * *", scheduledTime: time, noRetry() {} };
    await assert.rejects(async () => worker.scheduled(event, { WEATHER }), /essn 503/);
    assert.equal(JSON.parse(snapshot).f2?.time, stored);
  }
});
