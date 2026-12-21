import assert from "node:assert/strict";
import test from "node:test";
import { effectiveFlux, ionosphere, minute } from "../web/feeds.ts";
import { fluxHistory, glotec } from "../worker/f2.ts";

const time = Date.UTC(2026, 11, 20, 12);
const hour = 60 * minute;
test("effective flux history is thinned to hourly values ending with the newest", () => {
  const rows = Array.from({ length: 9 }, (_, i) => ({ time: i * 900, sfi: 80 + i / 100 }));
  assert.deepEqual(fluxHistory({ "24h": rows }), [
    [0, 80],
    [3600, 80],
    [7200, 80.1],
  ]);
  assert.throws(() => fluxHistory({ "24h": [] }), /Invalid/);
  assert.throws(() => fluxHistory({ "24h": [{ time: 0, sfi: 900 }] }), /Invalid/);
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

// Same layout as the upstream file: metadata first, then cells west to east and south to north.
function upstream(change = (_: number) => ({}), shift = (_: number) => 0) {
  const text = JSON.stringify({
    type: "FeatureCollection",
    metadata: { variables: { NmF2: { units: "el/m^3" } } },
    features: Array.from({ length: 72 * 72 }, (_, i) => ({
      geometry: {
        coordinates: [-177.5 + 5 * (i % 72) + shift(i), -88.75 + 2.5 * Math.floor(i / 72)],
      },
      properties: { NmF2: 1e12, quality_flag: i < 36 * 72 ? 0 : 5, ...change(i) },
    })),
  }).replaceAll('":', '": ');
  return new TextEncoder().encode(text);
}
test("GloTEC is resampled to the model grid with its coverage", () => {
  const f2 = glotec(upstream(), time);
  assert.equal(f2.fo.length, 37 * 72);
  assert.ok(f2.fo.every((fo) => fo === 898));
  // Rows are 5 degrees apart. The equator straddles both halves.
  assert.deepEqual([f2.cover[0], f2.cover[18 * 72], f2.cover[36 * 72]], [0, 10, 20]);
  // The antimeridian averages the first and last columns.
  const seam = glotec(
    upstream((i) => (i % 72 === 71 ? { NmF2: 4e12 } : {})),
    time,
  );
  assert.deepEqual([seam.fo[720], seam.fo[721], seam.fo[720 + 71]], [1347, 898, 1347]);
});
test("GloTEC rejects a grid that starts or ends elsewhere", () => {
  const moved = (cell: number) =>
    upstream(
      (i) => (i === cell ? { NmF2: 1e12 } : {}),
      (i) => (i === cell ? 1 : 0),
    );
  assert.throws(() => glotec(moved(0), time), /Invalid glotec/);
  assert.throws(() => glotec(moved(72 * 72 - 1), time), /Invalid glotec/);
});
test("GloTEC rejects truncated or implausible grids", () => {
  assert.throws(() => glotec(upstream().slice(0, -5000), time), /Invalid glotec/);
  assert.throws(
    () =>
      glotec(
        upstream((i) => (i === 9 ? { NmF2: null } : {})),
        time,
      ),
    /Invalid/,
  );
});
test("F2 grids are decoded only when complete", () => {
  const f2 = { time, fo: Array(37 * 72).fill(898), cover: Array(37 * 72).fill(10) };
  const parsed = ionosphere(JSON.stringify({ time, f2 }), time)?.f2;
  assert.ok(parsed && Math.abs(parsed.fo[5] - 8.98) < 1e-6 && parsed.cover[5] === 0.5);
  f2.fo.pop();
  assert.equal(ionosphere(JSON.stringify({ time, f2 }), time)?.f2, undefined);
});
