import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Engine, initSync } from "../pkg/propotrack.js";
import { model } from "../web/engine/model.ts";
import { parameters } from "../web/engine/raster.ts";
import type { Ionosphere } from "../web/weather/feeds.ts";

initSync({ module: readFileSync("pkg/propotrack_bg.wasm") });
const hour = 3600e3;
const now = Date.UTC(2026, 11, 20, 12);
const home = { lat: 50, lon: 10 };
const none = new Float32Array();
const close = (a: number, b: number, error: number) =>
  assert.ok(Math.abs(a / b - 1) < error, `${a} ${b}`);

test("without data the model takes a flux of 120 and no storm", () => {
  const plain = new Engine(50, 10, now, 120, 0, none);
  const engine = model(home, now, {});
  assert.deepEqual(engine.parameters(), plain.parameters());
  assert.deepEqual(engine.layers(), plain.layers());
});

test("measurements fade with a time constant of six hours", () => {
  // The node at 50° N, 10° E.
  const i = 28 * 73 + 38;
  const layers = (time: number) => model(home, time, {}).layers();
  for (const [lag, age] of [
    [0, 0],
    [1, 3],
    [2, 0],
    [0, -6],
  ]) {
    const observed = now - age * hour;
    const measured = observed - lag * hour;
    const without = {
      measured: undefined,
      flux: undefined,
      f2: undefined,
      regions: undefined,
      es: undefined,
    };
    const ratio = (ion: Partial<Pick<Ionosphere, "f2" | "regions">>) =>
      model(home, now, { ion: { ...without, time: observed, ...ion } }).layers()[2 * i] /
      layers(now)[2 * i];
    // GloTEC reads twice the modelled foF2 everywhere.
    const then = layers(measured);
    const fo = Float32Array.from({ length: 37 * 72 }, (_, k) => {
      return 2 * then[2 * (Math.floor(k / 72) * 73 + (k % 72))];
    });
    const f2 = { time: measured, fo, cover: new Float32Array(fo.length).fill(1) };
    close(ratio({ f2 }), 2 ** Math.exp(-(lag + Math.abs(age)) / 6), 1e-3);
    // One region shares its weight equally with the model.
    const regions = new Float64Array([50, 10, 2 * layers(observed)[2 * i], 0]);
    close(ratio({ regions }), 2 ** (Math.exp(-Math.abs(age) / 6) / 2), 1e-3);
  }
});

test("the GPU gets the quiet-day loss of the Wasm engine", () => {
  const [, , , , declination, lon] = model(home, now, {}).parameters();
  for (const flux of [70, 200])
    for (const mhz of [1.84, 7, 28]) {
      const engine = model({ lat: (declination * 180) / Math.PI, lon }, now, { flux });
      const quiet = parameters({ engine, oval: new Uint8Array(), mhz, width: 1, height: 1 })[15];
      // Under the Sun a hop of 50 km crosses the D layer at 4.7° from vertical.
      close(engine.inspect(0, 1, mhz)[4], quiet / Math.cos((4.7 * Math.PI) / 180), 1e-3);
    }
});
