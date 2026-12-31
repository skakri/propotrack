import assert from "node:assert/strict";
import test from "node:test";
import { minute } from "../web/shared/time.ts";
import { ionosphere } from "../web/weather/feeds.ts";
import { layers, regions } from "../worker/es.ts";

const time = Date.UTC(2026, 11, 20, 13, 30);
const reading = {
  source: "giro",
  time: "2026-12-20T13:25:00",
  foes: 3,
  cs: 80,
  station: { latitude: "50", longitude: "14.6" },
};
test("Es cells aggregate nearby measurements and exclude invalid, stale and future reports", () => {
  assert.deepEqual(
    regions(
      [
        reading,
        { ...reading, foes: 5, station: { latitude: "49.8", longitude: "14.2" } },
        { ...reading, cs: 0 },
        { ...reading, source: "other" },
        { ...reading, foes: NaN },
        { ...reading, time: "2026-12-20T13:31:00Z" },
        { ...reading, time: "2026-12-20T13:09:00" },
      ],
      time,
    ),
    [{ lat: 50, lon: 14, muf: 22 }],
  );
});
test("Es playback rejects malformed, old and future estimates", () => {
  const text = JSON.stringify({ time, cells: regions([reading], time) });
  assert.equal(ionosphere(text, time + minute)?.es?.cells[0].muf, 16);
  assert.equal(ionosphere(text, time - minute), undefined);
  assert.equal(ionosphere(text, time + 21 * minute)?.es, undefined);
  assert.equal(ionosphere(text.replace('"lat":50', '"lat":100'), time)?.es, undefined);
});

test("F2 regions average fresh foF2 and M(3000)F2 in two-degree bins", () => {
  const f2 = { ...reading, fof2: 6, md: "3.0" };
  assert.deepEqual(
    layers(
      [
        f2,
        { ...f2, fof2: 6.5, md: "3.3", station: { latitude: "49.8", longitude: "14.2" } },
        { ...f2, foes: Number.NaN, md: "9", station: { latitude: "-34", longitude: "19" } },
        { ...f2, fof2: null },
        { ...f2, fof2: 40 },
        { ...f2, cs: 0 },
        { ...f2, source: "other" },
        { ...f2, time: "2026-12-20T13:09:00" },
      ],
      time,
    ),
    [
      { lat: 50, lon: 14, fo: 6.3, m: 3.15 },
      { lat: -34, lon: 20, fo: 6 },
    ],
  );
});
test("F2 regions reach the model only when valid", () => {
  const region = { lat: 50, lon: 14, fo: 6.3 };
  const parse = (regions: unknown) => ionosphere(JSON.stringify({ time, regions }), time)?.regions;
  assert.deepEqual(parse([region, { ...region, m: 3.1 }])?.length, 8);
  assert.deepEqual([...(parse([region]) ?? [])], [50, 14, 6.3, 0]);
  assert.equal(parse([{ ...region, fo: -1 }]), undefined);
  assert.equal(parse(undefined), undefined);
});
