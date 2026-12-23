import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Engine, initSync } from "../pkg/propotrack.js";

initSync({ module: readFileSync("pkg/propotrack_bg.wasm") });
test("Wasm matches FT8YL at the JavaScript boundary", () => {
  const lines = readFileSync("tests/ft8yl.csv", "utf8").trim().split("\n");
  assert.equal(lines.length, 120);
  let engine: Engine | undefined;
  let previous = 0;
  for (const line of lines) {
    const [month, time, mhz, x, y, ...expected] = line.split(",").map(Number);
    if (!engine || previous !== time) {
      engine?.free();
      engine = new Engine(56.95, 24.1, month, time, 90 + 5 * month, month % 9, new Float32Array());
      previous = time;
    }
    const result = engine.inspect(x, y, mhz);
    expected.forEach((value, i) => {
      assert.ok(Math.abs(value - result[i + 2]) < 1e-6, line);
    });
  }
  engine?.free();
});
test("D-RAP adds loss and OVATION only changes the aurora channel", () => {
  const model = (drap: Float32Array) =>
    new Engine(56.95, 24.1, 12, Date.UTC(2026, 11, 20, 8), 120, 2, drap);
  const quiet = model(new Float32Array());
  const flare = model(new Float32Array(8100).fill(10));
  assert.ok(flare.inspect(500, 200, 7)[4] > quiet.inspect(500, 200, 7)[4]);
  const base = quiet.rows(7, 3, 1, 2, new Uint8Array(), new Float64Array());
  const overlay = quiet.rows(7, 3, 1, 2, new Uint8Array(360 * 181).fill(55), new Float64Array());
  assert.equal(overlay[6], 216);
  assert.equal(overlay[4], base[4]);
  quiet.free();
  flare.free();
});

test("aurora blends between NOAA's whole degrees, also across Greenwich", () => {
  const time = Date.UTC(2026, 11, 20, 8);
  const none = new Uint8Array();
  // About 0.05° per pixel, centred on the station.
  const strip = (oval: Uint8Array, view: number[], size: number, rows: number) => {
    const engine = new Engine(60, 0, 12, time, 120, 2, new Float32Array());
    const pixels = engine.rows(7, size, 0, rows, oval, new Float64Array([...view, rows]));
    engine.free();
    return Array.from({ length: size * rows }, (_, i) => pixels[i * 4 + 2]);
  };
  const steps = (values: number[]) =>
    Math.max(...values.slice(1).map((v, i) => Math.abs(v - values[i])));
  // Rises 10 points per degree of latitude, about 39 levels per degree on the map.
  const north = Uint8Array.from({ length: 360 * 181 }, (_, i) =>
    Math.max(0, Math.min(60, ((i % 181) - 147) * 10)),
  );
  const column = strip(north, [-0.0001, -0.015, 0.0002, 0.03], 1, 100);
  assert.ok(Math.max(...column) - Math.min(...column) > 150);
  assert.ok(steps(column) <= 3, `${steps(column)}`);
  // 0 at 0° E and 60 at 359° E are neighbours.
  const west = Uint8Array.from({ length: 360 * 181 }, (_, i) => (i >= 359 * 181 ? 60 : 0));
  const row = strip(west, [-0.004, -0.0001, 0.004, 0.0002], 100, 1);
  assert.ok(Math.max(...row) > 150);
  assert.ok(steps(row) <= 5, `${steps(row)}`);
  assert.ok(strip(none, [-1, -1, 2, 2], 8, 8).every((v) => v === 0));
});

test("rectangular detail tiles match the same pixels on a full-resolution globe", () => {
  const engine = new Engine(56.95, 24.1, 12, Date.UTC(2026, 11, 20, 8), 120, 2, new Float32Array());
  const oval = new Uint8Array();
  const globe = engine.rows(7.074, 64, 0, 64, oval, new Float64Array());
  const window = new Float64Array([-0.5, -0.75, 1, 0.5, 16]);
  const detail = engine.rows(7.074, 32, 0, 16, oval, window);
  for (let row = 0; row < 16; row++) {
    const start = ((row + 8) * 64 + 16) * 4;
    assert.deepEqual(detail.slice(row * 128, (row + 1) * 128), globe.slice(start, start + 128));
  }
  engine.free();
});
