import assert from "node:assert/strict";
import test from "node:test";
import { effectiveFlux, ionosphere, minute } from "../web/feeds.ts";
import { fluxHistory } from "../worker/f2.ts";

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
