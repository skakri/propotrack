import assert from "node:assert/strict";
import test from "node:test";
import { hourCell, monthCell } from "../web/forecast/cells.ts";

const path = { km: 1500, hops: 1, loss: 5, muf: 20 };
const support = { mhz: 14.074, band: 20, score: 0.9, path, station: undefined };

test("an hour says what was assumed", () => {
  const { title, shade } = hourCell(support, Date.UTC(2026, 11, 31, 9), {});
  assert.equal(
    title,
    "20m, 31 Dec, 09:00 UTC: Support 0.90, Kp unavailable, flux used 120 assumed, No D-RAP",
  );
  assert.match(shade, /^rgb/);
});

test("the chance of being heard and real contacts come first", () => {
  const { title } = hourCell(
    { ...support, station: { watts: 100, mode: "FT8" } },
    Date.UTC(2026, 11, 31, 9),
    { kp: 2, flux: 150, drap: 1, pairs: "3–9 pairs" },
  );
  assert.match(title, /UTC: Heard (about|over|under).*, Support 0\.90, WSPR now 3–9 pairs, Kp 2, /);
});

test("closed bands are dark and months are named", () => {
  const { title, shade } = monthCell({ ...support, score: 0 }, 2, 7, 141.6);
  assert.equal(title, "20m, Feb 07:00 UTC: Support 0.00, SFI 142");
  assert.equal(shade, "#292f31");
});
