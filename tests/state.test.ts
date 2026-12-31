import assert from "node:assert/strict";
import test from "node:test";
import { project } from "../web/shared/geo.ts";
import { minute } from "../web/shared/time.ts";
import { createState } from "../web/state.ts";

const riga = { lat: 56.95, lon: 24.1 };
const start = Date.UTC(2026, 11, 31, 12);
const page = () => createState(riga, () => start);

test("the time follows the clock and the slider", () => {
  const state = page();
  assert.equal(state.current.time, start);
  assert.equal(state.current.live, true);
  state.shift(-90);
  assert.equal(state.current.time, start - 90 * minute);
  assert.equal(state.current.live, false);
});

test("a link pins its own time until the page returns to now", () => {
  const state = page();
  state.shift(60);
  state.pin(start - 5000 * minute);
  assert.equal(state.current.time, start - 5000 * minute);
  assert.equal(state.current.pinned, true);
  assert.equal(state.current.live, false);
  state.pin(undefined);
  assert.equal(state.current.time, start);
  assert.equal(state.current.live, true);
});

test("frequencies stay in the HF range", () => {
  const state = page();
  const tuned = [0.5, 14.07449, 99, Number.NaN, 0].map((mhz) => {
    state.tune(mhz);
    return state.current.mhz;
  });
  assert.deepEqual(tuned, [1.8, 14.074, 30, 7.074, 7.074]);
});

test("a new station keeps only a destination that came with it", () => {
  const state = page();
  state.choose([100, 200], "JO62");
  state.settle(riga, "KO26");
  assert.equal(state.current.pick, undefined);
  assert.equal(state.current.to, undefined);
  state.settle(riga, "KO26", "KO26BW");
  assert.equal(state.current.to, "KO26BW");
  assert.ok(Math.hypot(...(state.current.pick ?? [])) < 100);
});

test("a typed destination stays exact when the station moves", () => {
  const london = { lat: 51.5, lon: -0.1 };
  const typed = { lat: 51.501, lon: -0.101 };
  const exact = project(london, typed);
  const state = page();
  // Before the station is known, and once it was.
  state.wait();
  state.name("IO91WM", typed);
  state.settle(london, "IO91WM", state.current.to);
  assert.deepEqual(state.current.pick, exact);
  state.settle(riga, "KO26", state.current.to);
  state.settle(london, "IO91WM", state.current.to);
  assert.deepEqual(state.current.pick, exact);
  assert.equal(state.current.to, "IO91WM");
  // Another point with the same grid is not the typed one.
  state.choose([1, 2]);
  state.name("IO91WM");
  state.settle(london, "IO91WM", state.current.to);
  assert.notDeepEqual(state.current.pick, exact);
});

test("four letters stay as entered and anything else becomes the exact grid", () => {
  const state = page();
  state.settle(riga, "KO26");
  assert.equal(state.current.grid, "KO26");
  state.settle(riga, "Riga (demo)");
  assert.equal(state.current.grid, "KO26BW");
});

test("while the station is unknown a destination waits without a path", () => {
  const state = page();
  state.choose([100, 200]);
  state.wait("JO62");
  const { waiting, to, pick } = state.current;
  assert.deepEqual([waiting, to, pick], [true, "JO62", undefined]);
  state.settle(riga, "KO26", to);
  assert.equal(state.current.waiting, false);
  assert.ok(state.current.pick);
});
