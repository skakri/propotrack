import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Engine, initSync } from "../pkg/propotrack.js";
import { chance, chanceTable, colour, type Station, scale, toPath } from "../web/engine/chance.ts";
import { rim } from "../web/shared/geo.ts";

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
      engine = new Engine(56.95, 24.1, time, 90 + 5 * month, month % 9, new Float32Array());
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
    new Engine(56.95, 24.1, Date.UTC(2026, 11, 20, 8), 120, 2, drap);
  const quiet = model(new Float32Array());
  const flare = model(new Float32Array(8100).fill(10));
  assert.ok(flare.inspect(500, 200, 7)[4] > quiet.inspect(500, 200, 7)[4]);
  const base = quiet.rows(7, 3, 1, 2, new Uint8Array(), new Float64Array(), new Float32Array());
  const overlay = quiet.rows(
    7,
    3,
    1,
    2,
    new Uint8Array(360 * 181).fill(55),
    new Float64Array(),
    new Float32Array(),
  );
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
    const engine = new Engine(60, 0, time, 120, 2, new Float32Array());
    const pixels = engine.rows(
      7,
      size,
      0,
      rows,
      oval,
      new Float64Array([...view, rows]),
      new Float32Array(),
    );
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
  const engine = new Engine(56.95, 24.1, Date.UTC(2026, 11, 20, 8), 120, 2, new Float32Array());
  const oval = new Uint8Array();
  const globe = engine.rows(7.074, 64, 0, 64, oval, new Float64Array(), new Float32Array());
  const window = new Float64Array([-0.5, -0.75, 1, 0.5, 16]);
  const detail = engine.rows(7.074, 32, 0, 16, oval, window, new Float32Array());
  for (let row = 0; row < 16; row++) {
    const start = ((row + 8) * 64 + 16) * 4;
    assert.deepEqual(detail.slice(row * 128, (row + 1) * 128), globe.slice(start, start + 128));
  }
  engine.free();
});

test("a storm lowers the chance of being heard at high latitudes only", () => {
  const time = Date.UTC(2026, 11, 24, 16);
  const at = (lat: number, lon: number, kp: number) => {
    const engine = new Engine(lat, lon, time, 90, kp, new Float32Array());
    const info = engine.inspect(0, 1500, 7.074);
    engine.free();
    return chance({ watts: 100, mode: "FT8" }, 7.074, toPath(1500, info)) ?? Number.NaN;
  };
  // Tromsø to Svalbard and beyond, then Nairobi to Ethiopia.
  assert.equal(at(69.6, 19, 4), at(69.6, 19, 0));
  assert.ok(Math.abs(at(69.6, 19, 9) / at(69.6, 19, 0) - 0.6) < 0.01);
  assert.ok(at(69.6, 19, 6) < at(69.6, 19, 5));
  assert.equal(at(-1.3, 36.8, 9), at(-1.3, 36.8, 0));
});

test("more absorption lowers the chance, also when another mode becomes the strongest", () => {
  const time = Date.UTC(2026, 11, 20, 8);
  const station: Station = { watts: 100, mode: "FT8" };
  const mhz = 21.074;
  const table = chanceTable(station, mhz);
  assert.ok(table);
  const size = 60;
  let last = 1;
  let above: ArrayLike<number> = new Uint8Array(size * size * 4).fill(255);
  let changed = 0;
  for (const drap of [0, 3, 6, 7, 8, 10, 14, 20, 30]) {
    const engine = new Engine(56.95, 24.1, time, 120, 2, new Float32Array(8100).fill(drap));
    const info = engine.inspect(10000, -3500, mhz);
    const path = toPath(Math.hypot(10000, -3500), info);
    if (info[5] !== path.hops) changed++;
    const now = chance(station, mhz, path) ?? Number.NaN;
    assert.ok(drap === 0 || now < last, `${drap} MHz: ${last} to ${now}`);
    const paths = new Float32Array(size * size * 5);
    const pixels = engine.rows(mhz, size, 0, size, new Uint8Array(), new Float64Array(), paths);
    colour(pixels, paths, table, mhz, size);
    for (let i = 0; i < pixels.length; i += 4) assert.ok(pixels[i] <= above[i], `${drap}`);
    last = now;
    above = pixels;
    engine.free();
  }
  assert.ok(changed > 0);
});

test("the map keeps the path of every pixel for the chance of being heard", () => {
  const drap = Float32Array.from({ length: 8100 }, (_, i) => (i % 90) / 9);
  const time = Date.UTC(2026, 5, 20, 3);
  const engine = new Engine(-33.9, 151.2, time, 150, 6, drap);
  const station: Station = { watts: 50, mode: "FT8", type: "vertical" };
  const mhz = 14.074;
  const table = chanceTable(station, mhz);
  assert.ok(table);
  for (const view of [
    { left: -1, top: -1, width: 2, height: 2 },
    { left: -0.02, top: -0.02, width: 0.04, height: 0.04 },
  ]) {
    const size = 48;
    const paths = new Float32Array(size * size * 5);
    const window = new Float64Array([view.left, view.top, view.width, view.height, size]);
    const pixels = engine.rows(mhz, size, 0, size, new Uint8Array(), window, paths);
    const before = pixels.slice();
    colour(pixels, paths, table, mhz, size, view);
    let seen = 0;
    for (let i = 0; i < size * size; i++) {
      assert.deepEqual(pixels.slice(4 * i + 1, 4 * i + 4), before.slice(4 * i + 1, 4 * i + 4));
      if (!pixels[4 * i + 3]) continue;
      const x = (view.left + (((i % size) + 0.5) * view.width) / size) * rim;
      const y = -(view.top + ((Math.floor(i / size) + 0.5) * view.height) / size) * rim;
      const distance = Math.hypot(x, y);
      const km = Math.min(0.999 * rim, Math.max(200.01, distance));
      const info = engine.inspect((x * km) / distance, (y * km) / distance, mhz);
      const p = chance(station, mhz, toPath(km, info)) ?? Number.NaN;
      assert.ok(Math.abs(pixels[4 * i] - Math.sqrt(scale(p)) * 255) < 2, `${x} ${y}`);
      seen++;
    }
    assert.ok(seen > 1500);
  }
  engine.free();
});
