import assert from "node:assert/strict";
import test from "node:test";
import {
  antenna,
  chance,
  chanceTable,
  colour,
  describe,
  limit,
  type Station,
  scale,
} from "../web/engine/chance.ts";

const path = (km: number, hops: number, loss: number, muf: number) => ({ km, hops, loss, muf });
const watts = (dbm: number) => 10 ** (dbm / 10 - 3);

test("the chance matches the model fitted to WSPR reports", () => {
  // Band, path, loss, frequency over MUF, dBm and the result of the Python fit.
  for (const [mhz, km, hops, loss, ratio, dbm, expected] of [
    [7.074, 1500, 1, 3.2, 0.7, 41.76, 0.719],
    [7.074, 800, 1, 8, 0.95, 37, 0.5799],
    [14.074, 7000, 3, 9.5, 1.05, 43, 0.0743],
    [28.074, 2500, 1, 1.2, 1.3, 50, 0.3442],
    [1.84, 600, 1, 22, 0.4, 40, 0.3039],
    [21.074, 13500, 5, 14, 0.88, 47, 0.3048],
    [10.136, 9999, 4, 30.5, 0.6, 30, 0.0078],
    [3.573, 499, 1, 12, 0.64, 23, 0.2403],
  ]) {
    const station: Station = { watts: watts(dbm), mode: "WSPR" };
    const result = chance(station, mhz, path(km, hops, loss, mhz / ratio));
    assert.ok(result !== undefined && Math.abs(result - expected) < 0.01, `${mhz} ${km} ${result}`);
  }
});

test("power, mode, flares and the antenna move the chance the right way", () => {
  const p = path(1500, 1, 3, 10);
  const at = (station: object, extra = {}) =>
    chance({ watts: 15, mode: "FT8", ...station }, 7.074, { ...p, ...extra }) ?? NaN;
  assert.ok(at({ watts: 100 }) > at({}));
  const byMode = ["WSPR", "FT8", "FT4", "CW", "SSB"].map((mode) => at({ mode }));
  for (let i = 1; i < byMode.length; i++) assert.ok(byMode[i] < byMode[i - 1], `${byMode}`);
  assert.ok(at({ type: "wire", height: 3 }) < at({}));
  // The fit never saw a flare. It must lower the chance on every band.
  for (const mhz of [3.573, 14.074, 21.074, 28.074]) {
    const flare = (dB: number) =>
      chance({ watts: 15, mode: "FT8" }, mhz, { ...p, muf: 30, flare: dB }) ?? NaN;
    assert.ok(flare(10) < flare(0));
  }
  // A geomagnetic storm takes at most two fifths, at high latitudes.
  assert.equal(at({}, { storm: 0 }), at({}));
  assert.ok(Math.abs(at({}, { storm: 1 }) / at({}) - 0.6) < 1e-9);
  // No power, or closer than the shortest path in the data: no answer.
  assert.equal(chance({ mode: "FT8" }, 7.074, p), undefined);
  assert.equal(chance({ watts: 15, mode: "FT8" }, 7.074, path(150, 1, 3, 10)), undefined);
});

test("antenna details are optional and stay within a rough range", () => {
  assert.equal(antenna({}, 7.074, 1500, 1), 0);
  assert.ok(Math.abs(antenna({ type: "wire" }, 7.074, 1500, 1)) < 1e-9);
  assert.equal(antenna({ type: "wire", height: 10 }, 7.074, 1500, 1), 0);
  // A 20 m wire 3 m up on 40 m loses most to its height, a 14 m one somewhat more.
  const wire = (length: number) => antenna({ type: "wire", height: 3, length }, 7.074, 1500, 1);
  assert.ok(wire(20) < -7 && wire(20) > -11);
  assert.ok(wire(14) < wire(20) - 2);
  // Verticals gain on distant paths and lose on steep ones.
  const vertical = (km: number, hops: number) => antenna({ type: "vertical" }, 3.573, km, hops);
  assert.ok(vertical(6000, 2) > 3 && vertical(250, 1) < 0);
  assert.equal(antenna({ type: "beam" }, 14.074, 1500, 1), 6);
  for (const height of [0.1, 3, 30, 100])
    for (const mhz of [1.84, 7.074, 28.074])
      for (const km of [200, 1000, 3500]) {
        const gain = antenna({ type: "wire", height, length: 1 }, mhz, km, 1);
        assert.ok(gain >= -20 && gain <= 12, `${height} ${mhz} ${km} ${gain}`);
      }
});

test("percentages are no more precise than the check that supports them", () => {
  assert.equal(describe(0.002), "under 5%");
  assert.equal(describe(0.41), "about 40%");
  assert.equal(describe(0.93), "over 55%");
  // A higher chance does not read as a lower one.
  const words = Array.from({ length: 101 }, (_, i) => describe(i / 100));
  assert.deepEqual(
    [...new Set(words)],
    ["under 5%", ...Array.from({ length: 11 }, (_, i) => `about ${5 * (i + 1)}%`), "over 55%"],
  );
});

test("a closed band gets almost no chance, also on short paths", () => {
  // The first fit counted only stations heard on the band and gave this path 25%.
  const night = path(1375, 1, 0, 5.6);
  const station: Station = {
    watts: 15,
    mode: "FT8",
    type: "wire",
    height: 3,
    length: 20,
  };
  const at = (mhz: number) => chance(station, mhz, night) ?? NaN;
  assert.ok(at(14.074) < 0.05 && at(21.074) < 0.05);
  assert.ok(at(3.573) > at(7.074) && at(7.074) > at(14.074));
});

test("colouring from the table gives the same chance", () => {
  for (const type of [undefined, "wire", "dipole", "beam", "vertical"] as const)
    for (const mhz of [1.84, 7.074, 14.074, 28.074]) {
      const station: Station = { watts: 15, mode: "FT4", type, height: 3, length: 20 };
      const table = chanceTable(station, mhz);
      assert.ok(table);
      for (const km of [200.01, 900, 2400, 7777, 19990])
        for (const hops of [1, 3, 8])
          for (const loss of [0, 12, 95])
            for (const [muf, storm] of [
              [2.1, 0],
              [6.9, 1],
              [7.2, 0.3],
              [25, 0.7],
            ]) {
              const pixel = Uint8Array.of(9, 9, 9, 255);
              // One pixel at this distance.
              const view = { left: km / limit.km, top: 0, width: 0, height: 0 };
              colour(pixel, Float32Array.of(muf, loss, hops, 5, storm), table, mhz, 1, view);
              const p =
                chance(station, mhz, { km, hops, loss, muf, flare: 5, storm }) ?? Number.NaN;
              const off = Math.abs(pixel[0] - Math.sqrt(scale(p)) * 255);
              assert.ok(off < 2.5, `${type} ${mhz} ${km} ${hops} ${muf} ${off}`);
              assert.deepEqual([...pixel.slice(1)], [9, 9, 255]);
            }
    }
});
