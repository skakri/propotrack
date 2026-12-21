import assert from "node:assert/strict";
import test from "node:test";
import { ionosphere, minute } from "../web/feeds.ts";
import { regions } from "../worker/es.ts";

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
