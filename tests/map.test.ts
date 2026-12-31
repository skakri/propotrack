import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { legend, tint } from "../web/engine/raster.ts";
import { turns } from "../web/engine/turns.ts";
import { outlines } from "../web/shared/geo.ts";

test("coastlines keep their shape with far fewer points", () => {
  let points = 0;
  const lines: number[][][] = [];
  Object.assign(globalThis, {
    Path2D: class {
      moveTo(x: number, y: number) {
        points++;
        lines.push([[x, y]]);
      }
      lineTo(x: number, y: number) {
        points++;
        lines.at(-1)?.push([x, y]);
      }
    },
  });
  const file = readFileSync("public/map_outlines.bin");
  const data = file.buffer.slice(file.byteOffset, file.byteOffset + file.length) as ArrayBuffer;
  const home = { lat: 56.95, lon: 24.1 };
  outlines(data, home, 0);
  const full = lines.splice(0);
  const before = points;
  points = 0;
  outlines(data, home);
  assert.ok(points < before * 0.6, `${points} of ${before}`);
  // Lines still start and end in the same places, so borders meet and rings close.
  assert.equal(lines.length, full.length);
  lines.forEach((line, i) => {
    assert.deepEqual([line[0], line.at(-1)], [full[i][0], full[i].at(-1)]);
  });
});

test("a render waits for the one before and skips superseded ones", async () => {
  const turn = turns();
  const order: string[] = [];
  let finish = () => {};
  const live = new AbortController().signal;
  const stale = new AbortController();
  const first = turn(live, async () => {
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    order.push("first");
    throw Error("lost");
  });
  const second = turn(stale.signal, async () => order.push("second"));
  const third = turn(live, async () => order.push("third"));
  stale.abort();
  await new Promise((resolve) => setTimeout(resolve));
  assert.deepEqual(order, []);
  finish();
  await assert.rejects(first, /lost/);
  await assert.rejects(second, { name: "AbortError" });
  await third;
  assert.deepEqual(order, ["first", "third"]);
});
test("night darkens the background and not the data", () => {
  const colour = (...pixel: number[]) => {
    const out = new Uint8ClampedArray(4);
    tint(Uint8Array.of(...pixel, 255), out, true, true);
    return [...out];
  };
  const shift = (support: number) => {
    const sum = (night: number) => colour(support, night, 0).reduce((a, b) => a + b) - 255;
    return 1 - sum(255) / sum(0);
  };
  assert.ok(Math.abs(shift(0) - 0.4) < 0.01);
  assert.ok(shift(255) < 0.05, String(shift(255)));
  // Aurora stays on top of both.
  assert.deepEqual(colour(255, 255, 255), [208, 99, 243, 255]);
  // With both layers off only the background is left.
  const plain = new Uint8ClampedArray(4);
  tint(Uint8Array.of(255, 255, 0, 255), plain, false, false);
  assert.deepEqual([...plain], [49, 62, 68, 255]);
});

test("neighbouring levels look alike, so that faint data has no edges", () => {
  const levels = Uint8Array.from({ length: 1024 }, (_, i) => [i >> 2, 0, 0, 255][i % 4]);
  const out = new Uint8ClampedArray(1024);
  tint(levels, out, true, false);
  for (let i = 4; i < 1024; i++) assert.ok(Math.abs(out[i] - out[i - 4]) <= 3, `level ${i >> 2}`);
});

test("the legend has the colours of the map, whose pixels hold square roots", () => {
  const stops = legend.map(({ at, color }) => ({
    at,
    rgb: (color.match(/\d+/g) ?? []).map(Number),
  }));
  assert.deepEqual([stops[0].at, stops.at(-1)?.at], [0, 1]);
  for (let value = 0; value <= 1; value += 0.01) {
    const drawn = new Uint8ClampedArray(4);
    tint(Uint8Array.of(Math.round(Math.sqrt(value) * 255), 0, 0, 255), drawn, true, true);
    const i = Math.max(
      1,
      stops.findIndex(({ at }) => value <= at),
    );
    const [from, to] = [stops[i - 1], stops[i]];
    const part = (value - from.at) / (to.at - from.at);
    from.rgb.forEach((c, k) => {
      const off = Math.abs(c + (to.rgb[k] - c) * part - drawn[k]);
      assert.ok(off < 20, `${value.toFixed(2)}: ${off}`);
    });
  }
});
